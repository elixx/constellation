"""Constellation server API. Serves the review and chart pages and the JSON they read.

Run locally:  .venv/Scripts/python.exe -m api          (127.0.0.1:8766; the container serves 8765)
Environment:  CONSTELLATION_API_HOST (default 127.0.0.1), CONSTELLATION_API_PORT (8766),
              CONSTELLATION_ALLOWED_HOSTS (comma-separated extra Host names),
              CONSTELLATION_MONGO_URI (see store/__init__.py)

Pages:
  GET /                              redirects to the review page
  GET /constellation-review.html     review page (served shell; data from /api/page/review)
  GET /constellation-chart.html      chart page (served shell; data from /api/page/chart)
  GET /assets/lightweight-charts.js  the chart library (pinned by prototype/refresh.py)

JSON (times in /api/series responses are America/New_York ISO 8601 with offsets):
  GET  /api/health                   store reachability
  GET  /api/metrics                  metric catalogue: unit, resolution, count, first, last
  GET  /api/series/{metric}          points for one ET day (day=YYYY-MM-DD) or a range
                                     (start, end ISO with offset; end exclusive), optional
                                     bucket=60..3600 seconds and agg=mean|sum|min|max
  GET  /api/intraday                 the pages' intraday buckets for ET days start..end (exclusive)
  GET  /api/page/{review|chart}      page data: cached snapshot plus the latest intraday window
  GET  /api/status                   Refresh job status
  POST /api/refresh                  start Refresh (needs header X-Constellation: refresh)
  GET  /api/analyst/providers        AI analyst: configured providers and their models (docs/analyst.md)
  POST /api/analyst/ask              AI analyst: one question (needs header X-Constellation: analyst)
  POST /api/analyst/warm             AI analyst: load the model and read the docs before the first question

Access: no authentication. A request is served only when its Host header names loopback or an
allowed host (DNS-rebinding guard). POST /api/refresh also needs a same-origin Origin (when sent)
and the X-Constellation header, which a cross-site page can't send without a CORS preflight that
this server never grants. The data is personal health data: keep the API on loopback or the LAN.
"""
from __future__ import annotations

import os
import threading
import time

import pymongo
from fastapi import FastAPI, HTTPException, Path, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, Response
from starlette.middleware.gzip import GZipMiddleware

import store
from . import queries
from .jobs import RefreshJob
from .pages import PAGES, Pages, SnapshotMissing, intraday_window, parse_keys, render_shell, resolve_days
from .windows import (MAX_RAW_POINTS, TZ_NAME, WindowError, bucket_points, check_metric, iso_et, raw_points,
                      resolve_query)

CATALOG_TTL_S = 600
DEFAULT_ALLOWED = ("127.0.0.1", "localhost", "constellation.local")
CANONICAL_HOST = "constellation.local"
SECURITY_HEADERS = {"X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer"}


def _env_hosts():
    return {h.strip().lower() for h in os.environ.get("CONSTELLATION_ALLOWED_HOSTS", "").split(",") if h.strip()}


def create_app(client=None, allowed_hosts=None, proto_dir=None, job=None, database_name=store.DB_NAME,
               analyst_registry=None):
    """Build the app. `client` defaults to a lazy connection; nothing is contacted until a request needs it.
    `analyst_registry` replaces the analyst's provider registry (tests); by default it loads from config."""
    allowed = set(DEFAULT_ALLOWED) | (set(allowed_hosts) if allowed_hosts is not None else _env_hosts())
    app = FastAPI(title="Constellation API", version="0.2.0", docs_url=None, redoc_url=None,
                  openapi_url=None)
    app.state.client = client if client is not None else store.connect()
    app.state.catalog = None
    app.state.catalog_at = 0.0
    app.state.lock = threading.Lock()
    app.state.pages = Pages(proto_dir) if proto_dir is not None else Pages()
    app.state.job = job if job is not None else RefreshJob()
    # Page data and long intraday windows are JSON of a megabyte and more; it compresses about fivefold.
    app.add_middleware(GZipMiddleware, minimum_size=1024)

    @app.middleware("http")
    async def host_guard(request: Request, call_next):
        host, _, port = (request.headers.get("host") or "").lower().partition(":")
        if host not in allowed:
            return JSONResponse({"detail": "host not allowed"}, status_code=403)
        if host == "localhost" and request.method in ("GET", "HEAD") and not request.url.path.startswith("/api/"):
            # One origin for the pages: logged events live in per-origin localStorage.
            target = f"http://{CANONICAL_HOST}{':' + port if port else ''}{request.url.path}"
            if request.url.query:
                target += "?" + request.url.query
            return RedirectResponse(target, status_code=308)
        response = await call_next(request)
        if request.url.path.startswith(("/api/events", "/api/field_defs", "/api/finding_annotations", "/api/analyst")):
            response.headers["Cache-Control"] = "no-store"
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        return response

    @app.exception_handler(WindowError)
    async def _window_error(request: Request, exc: WindowError):
        return JSONResponse({"detail": str(exc)}, status_code=exc.status)

    @app.exception_handler(pymongo.errors.PyMongoError)
    async def _store_error(request: Request, exc: pymongo.errors.PyMongoError):
        return JSONResponse({"detail": "store unavailable"}, status_code=503)

    @app.exception_handler(SnapshotMissing)
    async def _snapshot_missing(request: Request, exc: SnapshotMissing):
        return JSONResponse({"detail": str(exc)}, status_code=503)

    def db():
        return app.state.client[database_name]

    from .logbook import router as logbook_router
    app.include_router(logbook_router(db))

    from .finding_annotations import router as findings_router
    app.include_router(findings_router(db))

    from .analyst import AnalystError, router as analyst_router

    @app.exception_handler(AnalystError)
    async def _analyst_error(request: Request, exc: AnalystError):
        return JSONResponse({"detail": exc.detail, "code": exc.code}, status_code=exc.status)

    app.include_router(analyst_router(registry=analyst_registry))

    def catalog():
        """Metric catalogue, cached for CATALOG_TTL_S. It changes only when data is loaded."""
        with app.state.lock:
            fresh = app.state.catalog is not None and time.monotonic() - app.state.catalog_at < CATALOG_TTL_S
            if not fresh:
                rows = []
                for r in db().observations.aggregate(queries.catalog_pipeline()):
                    rows.append({
                        "metric": r["_id"], "unit": r.get("unit") or "", "resolution": r.get("resolution") or "",
                        "count": r["n"],
                        "first": iso_et(r["first"]) if r.get("first") else None,
                        "last": iso_et(r["last"]) if r.get("last") else None,
                    })
                app.state.catalog = rows
                app.state.catalog_at = time.monotonic()
            return app.state.catalog or []

    # ------------------------------------------------------------------ pages

    @app.get("/")
    def root():
        return RedirectResponse("/constellation-review.html", status_code=302)

    @app.get("/favicon.ico")
    def favicon():
        return Response(status_code=204)

    def shell(page):
        return HTMLResponse(render_shell(page), headers={"Cache-Control": "no-store"})

    @app.get("/constellation-review.html")
    def review_page():
        return shell("review")

    @app.get("/constellation-chart.html")
    def chart_page():
        return shell("chart")

    @app.get("/assets/lightweight-charts.js")
    def lwc():
        return FileResponse(app.state.pages.lwc_path(), media_type="text/javascript",
                            headers={"Cache-Control": "public, max-age=86400"})

    @app.get("/api/page/{page}")
    def page_data(request: Request, page: str):
        if page not in PAGES:
            raise HTTPException(status_code=404, detail="unknown page")
        etag, body = app.state.pages.payload(page, db())
        headers = {"ETag": etag, "Cache-Control": "no-cache"}
        if request.headers.get("if-none-match") == etag:
            return Response(status_code=304, headers=headers)
        return Response(body, media_type="application/json", headers=headers)

    @app.get("/api/intraday")
    def intraday(
        start: str | None = Query(None, description="first ET day, YYYY-MM-DD"),
        end: str | None = Query(None, description="ET day after the last one, YYYY-MM-DD (exclusive)"),
        keys: str | None = Query(None, description="comma-separated subset of heart_rate,stress,"
                                                   "body_battery,respiration,hrv,steps (default all)"),
        bucket: int | None = Query(None, description="bucket width in seconds: 300,900,1800,3600,7200 or "
                                                     "86400 (one ET calendar day); default each series' own"),
    ):
        s, e = resolve_days(start, end, bucket)
        return intraday_window(db(), s, e, parse_keys(keys), bucket)

    # ------------------------------------------------------------------ refresh job

    @app.get("/api/status")
    def status():
        return app.state.job.status()

    @app.post("/api/refresh")
    def refresh(request: Request):
        origin = request.headers.get("origin")
        if origin and origin.lower() != "http://" + (request.headers.get("host") or "").lower():
            return JSONResponse({"detail": "cross-origin request"}, status_code=403)
        if request.headers.get("x-constellation") != "refresh":
            return JSONResponse({"detail": "missing X-Constellation header"}, status_code=403)
        run_id, started = app.state.job.start()
        return JSONResponse({"run": run_id, "started": started}, status_code=202 if started else 409)

    # ------------------------------------------------------------------ data

    @app.get("/api/health")
    def health():
        try:
            app.state.client.admin.command("ping")
        except pymongo.errors.PyMongoError:
            return JSONResponse({"status": "degraded", "store": "unreachable"}, status_code=503)
        return {"status": "ok", "store": "ok"}

    @app.get("/api/metrics")
    def metrics():
        return {"timezone": TZ_NAME, "metrics": catalog()}

    @app.get("/api/series/{metric}")
    def series(
        metric: str = Path(..., description="metric name, e.g. heart_rate_bpm"),
        day: str | None = Query(None, description="ET calendar day, YYYY-MM-DD"),
        start: str | None = Query(None, description="ISO 8601 with offset; inclusive"),
        end: str | None = Query(None, description="ISO 8601 with offset; exclusive"),
        bucket: int | None = Query(None, description="bucket width in seconds: 60,120,300,600,900,1800,3600"),
        agg: str | None = Query(None, description="mean (default with bucket), sum, min or max"),
    ):
        check_metric(metric)
        s, e, bucket_s, agg_used = resolve_query(day, start, end, bucket, agg)
        cat = {c["metric"]: c for c in catalog()}
        if metric not in cat:
            raise HTTPException(status_code=404, detail="unknown metric")
        if bucket_s is None:
            flt, proj = queries.raw_query(metric, s, e)
            docs = list(db().observations.find(flt, proj).sort("ts_utc", 1).limit(MAX_RAW_POINTS + 1))
            if len(docs) > MAX_RAW_POINTS:
                raise WindowError(f"more than {MAX_RAW_POINTS} raw points; add bucket=", status=413)
            points = raw_points(docs)
        else:
            rows = list(db().observations.aggregate(queries.bucket_pipeline(metric, s, e, bucket_s)))
            points = bucket_points(rows, agg_used)
        c = cat[metric]
        return {
            "metric": metric, "unit": c["unit"], "resolution": c["resolution"], "timezone": TZ_NAME,
            "window": {"start": iso_et(s), "end": iso_et(e)},
            "bucket_s": bucket_s, "agg": agg_used, "points": points,
        }

    return app
