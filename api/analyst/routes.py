"""HTTP surface of the AI analyst. Contract: docs/analyst.md.

The Host guard in api/app.py runs first for every request. POST /api/analyst/ask then needs the same
two things as POST /api/refresh: a same-origin Origin (when one is sent) and an X-Constellation
header, here "analyst". A cross-site page can't send that header without a CORS preflight, which this
server never grants.
"""
from __future__ import annotations

import threading

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from . import ask as ask_mod
from .errors import AnalystError
from .providers import Registry

PREFIX = "/api/analyst"
HEADER_VALUE = "analyst"


def ask_guard(request):
    """None when the request may proceed, else the 403 response (same bodies as Refresh's guard)."""
    origin = request.headers.get("origin")
    if origin and origin.lower() != "http://" + (request.headers.get("host") or "").lower():
        return JSONResponse({"detail": "cross-origin request"}, status_code=403)
    if request.headers.get("x-constellation") != HEADER_VALUE:
        return JSONResponse({"detail": "missing X-Constellation header"}, status_code=403)
    return None


def router(registry=None):
    """The analyst routes. `registry` replaces the provider registry loaded from config (tests)."""
    routes = APIRouter()
    loaded = []
    busy = threading.Lock()  # one question at a time across the server
    warming = threading.Lock()  # one warm-up at a time; a question waits for one in progress

    def configured_registry():
        """The injected registry, or the one from config (loaded once, re-read when the file
        changes; the Registry itself watches the file's mtime)."""
        if registry is not None:
            return registry
        if not loaded:
            loaded.append(Registry.load())
        return loaded[0]

    @routes.get(PREFIX + "/providers")
    def providers():
        # Stream A: the registry's public view with live model lists (docs/analyst.md).
        return configured_registry().public()

    @routes.post(PREFIX + "/ask")
    async def ask(request: Request):
        denied = ask_guard(request)
        if denied is not None:
            return denied
        body = ask_mod.parse_body(await read_body(request, ask_mod.MAX_BODY))
        if not busy.acquire(blocking=False):
            raise AnalystError(409, "busy", "Another question is being answered.")

        def wait_for_warm_up(seconds):
            if warming.acquire(timeout=seconds):
                warming.release()

        try:
            return await run_in_threadpool(ask_mod.run, configured_registry(), body, None, wait_for_warm_up)
        finally:
            busy.release()

    @routes.post(PREFIX + "/warm")
    async def warm(request: Request):
        """Load the chosen model and have it read the docs prompt before the first question (docs/analyst.md)."""
        denied = ask_guard(request)
        if denied is not None:
            return denied
        body = ask_mod.parse_warm(await read_body(request, ask_mod.WARM_MAX_BODY))
        job = await run_in_threadpool(ask_mod.prepare_warm, configured_registry(), body)
        if job is None:
            return JSONResponse({"warming": False, "reason": "not needed for this provider"})
        if busy.locked():
            return JSONResponse({"warming": False, "reason": "busy"})
        if not warming.acquire(blocking=False):
            return JSONResponse({"warming": False, "reason": "already warming"})

        def run():
            try:
                job()
            except Exception:  # noqa: BLE001 - a failed warm-up only means the first answer is slower
                pass
            finally:
                warming.release()

        threading.Thread(target=run, name="analyst-warm-up", daemon=True).start()
        return JSONResponse({"warming": True}, status_code=202)

    return routes


async def read_body(request, limit):
    """The request body, refused as bad_request once it passes `limit` bytes."""
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > limit:
            raise AnalystError(400, "bad_request", "The request is too large.")
    return bytes(raw)
