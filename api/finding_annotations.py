"""Shared noteworthy-finding annotations: bookmark/dismiss/notes keyed to immutable evidence.

An annotation's identity is (id, evidence_key); the evidence key is the canonical JSON of the
exact calculation inputs/outputs that produced the finding, so a changed rule or evidence is a
different annotation and notes are never transferred. Annotations are shared (not per-device) and
the API stays unauthenticated on the trusted LAN, like the logbook.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import math
import re

import pymongo
from fastapi import APIRouter, Request

from .windows import UTC, WindowError

CATEGORIES = {"unusual", "sustained", "association", "coverage"}
FIELDS = ("id", "evidence_key", "rule_version", "category", "metric", "start", "end",
          "title", "bookmarked", "dismissed", "note", "revision")
MAX_BODY = 65536
MAX_ID = 512
MAX_EVIDENCE = 32768
MAX_NOTE = 4000
PAGE_SIZE = 200
DAY_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
CURSOR_RE = re.compile(r"[0-9a-f]{64}")
# The complete annotation used for retry-equality checks, and the fields an edit may change.
MATCH_FIELDS = ("id", "evidence_key", "rule_version", "category", "metric", "start", "end",
                "title", "bookmarked", "dismissed", "note")
MUTABLE_FIELDS = ("bookmarked", "dismissed", "note")
IDENTITY_FIELDS = tuple(f for f in MATCH_FIELDS if f not in MUTABLE_FIELDS)


def annotation_key(finding_id, evidence_key):
    """Opaque key over the full identity: sha256, never truncated, so no length collision."""
    return hashlib.sha256((finding_id + "\0" + evidence_key).encode("utf-8")).hexdigest()


def _bounded_str(body, field, bound, allow_empty=True):
    value = body[field]
    if not isinstance(value, str) or len(value) > bound or (not allow_empty and not value):
        raise WindowError(f"invalid {field}")
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise WindowError(f"invalid Unicode in {field}") from None
    return value


def _finite(value, depth=0):
    if depth > 32:
        raise WindowError("evidence_key nesting is too deep")
    if isinstance(value, dict):
        for v in value.values():
            _finite(v, depth + 1)
    elif isinstance(value, list):
        for v in value:
            _finite(v, depth + 1)
    elif isinstance(value, float) and not math.isfinite(value):
        raise WindowError("evidence_key has a non-finite value")


def check_evidence(value):
    """Validate the evidence key: a bounded JSON object with finite numbers. Never evaluated."""
    if not isinstance(value, str) or not 0 < len(value) <= MAX_EVIDENCE:
        raise WindowError("invalid evidence_key")
    try:
        parsed = json.loads(value)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise WindowError("evidence_key must be valid JSON") from None
    if not isinstance(parsed, dict):
        raise WindowError("evidence_key must be a JSON object")
    _finite(parsed)
    return value


def _day(body, field):
    value = body[field]
    if not isinstance(value, str) or not DAY_RE.fullmatch(value):
        raise WindowError(f"{field} must be YYYY-MM-DD")
    try:
        dt.date.fromisoformat(value)
    except ValueError:
        raise WindowError(f"{field} must be YYYY-MM-DD") from None
    return value


def normalize(body):
    """Strict allowlist: every field required and explicitly typed, no defaults anywhere."""
    if not isinstance(body, dict):
        raise WindowError("annotation must be an object")
    unknown = set(body) - set(FIELDS)
    if unknown:
        raise WindowError("unknown annotation field: " + sorted(unknown)[0])
    missing = [f for f in FIELDS if f not in body]
    if missing:
        raise WindowError("missing annotation field: " + missing[0])
    finding_id = _bounded_str(body, "id", MAX_ID, allow_empty=False)
    if any(ord(c) < 32 for c in finding_id):
        raise WindowError("invalid id")
    category = body["category"]
    if not isinstance(category, str) or category not in CATEGORIES:
        raise WindowError("unsupported annotation category")
    if type(body["revision"]) is not int or not 0 <= body["revision"] < 2 ** 53 - 1:
        raise WindowError("revision must be a safe non-negative integer (0 creates)")
    for field in ("bookmarked", "dismissed"):
        if not isinstance(body[field], bool):
            raise WindowError(f"{field} must be an explicit boolean")
    evidence = check_evidence(_bounded_str(body, "evidence_key", MAX_EVIDENCE, allow_empty=False))
    start, end = _day(body, "start"), _day(body, "end")
    if end < start:
        raise WindowError("end cannot be before start")
    return {"_id": annotation_key(finding_id, evidence), "subject": "self",
            "id": finding_id, "evidence_key": evidence,
            "rule_version": _bounded_str(body, "rule_version", 80, allow_empty=False),
            "category": category, "metric": _bounded_str(body, "metric", 100),
            "start": start, "end": end,
            "title": _bounded_str(body, "title", 200),
            "bookmarked": body["bookmarked"], "dismissed": body["dismissed"],
            "note": _bounded_str(body, "note", MAX_NOTE)}


def public(doc):
    stamp = doc.get("updated_at") or dt.datetime.now(UTC)
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=UTC)
    result = {k: doc[k] for k in ("id", "evidence_key", "rule_version", "category", "metric",
                                  "start", "end", "title", "bookmarked", "dismissed", "note")}
    result.update(key=doc["_id"], revision=doc.get("revision", 0),
                  updated_at=stamp.astimezone(UTC).isoformat())
    return result


def _now_ms():
    """Store-resolution timestamp: BSON keeps milliseconds, so responses match the store."""
    now = dt.datetime.now(UTC)
    return now.replace(microsecond=(now.microsecond // 1000) * 1000)


def save_annotation(db, body):
    """Save under the opaque (id, evidence_key) hash. revision 0 creates; N>0 edits atomically.

    A retry carrying an outdated revision succeeds only when the desired complete annotation
    already matches what is saved; anything else is a 409 that overwrites nothing.
    """
    doc = normalize(body)
    key = doc["_id"]
    existing = db.finding_annotations.find_one({"_id": key})
    if existing is None:
        if body["revision"] != 0:
            raise WindowError("cannot edit a missing annotation; create it first")
        now = _now_ms()
        doc.update(finding_annotation=True, revision=1, created_at=now, updated_at=now)
        try:
            db.finding_annotations.insert_one(doc)
        except pymongo.errors.DuplicateKeyError:
            return save_annotation(db, body)  # a simultaneous create won; resolve against its doc
        return public(doc)
    if existing.get("subject") != "self" or not existing.get("finding_annotation"):
        raise WindowError("annotation is unavailable", status=409)
    if any(existing.get(f) != doc[f] for f in IDENTITY_FIELDS):
        raise WindowError("annotation identity cannot change", status=409)
    if existing.get("revision") != body["revision"]:
        if all(existing.get(f) == doc[f] for f in MATCH_FIELDS):
            return public(existing)  # exact retry of an already-applied save
        raise WindowError("annotation changed; reload it before editing", status=409)
    update = {f: doc[f] for f in MUTABLE_FIELDS}
    update.update(updated_at=_now_ms(), revision=body["revision"] + 1)
    query = {"_id": key, "subject": "self", "finding_annotation": True, "revision": body["revision"]}
    saved = db.finding_annotations.find_one_and_update(query, {"$set": update},
                                                       return_document=pymongo.ReturnDocument.AFTER)
    if saved is None:
        raise WindowError("annotation changed; reload it before editing", status=409)
    return public(saved)


def write_guard(request):
    origin = request.headers.get("origin")
    if origin and origin.lower() != "http://" + (request.headers.get("host") or "").lower():
        raise WindowError("cross-origin request", status=403)
    if request.headers.get("x-constellation") != "findings":
        raise WindowError("missing X-Constellation header", status=403)


async def read_body(request):
    write_guard(request)
    data = bytearray()
    async for chunk in request.stream():
        data.extend(chunk)
        if len(data) > MAX_BODY:
            raise WindowError("request body too large", status=413)
    try:
        return json.loads(data)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise WindowError("invalid JSON") from None


def router(db):
    routes = APIRouter()

    @routes.get("/api/finding_annotations")
    def annotations(cursor: str | None = None):
        query = {"subject": "self", "finding_annotation": True}
        if cursor is not None:
            if not CURSOR_RE.fullmatch(cursor):
                raise WindowError("invalid cursor")
            query["_id"] = {"$gt": cursor}
        docs = list(db().finding_annotations.find(query).sort("_id", 1).limit(PAGE_SIZE + 1))
        return {"annotations": [public(d) for d in docs[:PAGE_SIZE]],
                "next_cursor": docs[PAGE_SIZE - 1]["_id"] if len(docs) > PAGE_SIZE else None}

    @routes.post("/api/finding_annotations")
    async def upsert(request: Request):
        body = await read_body(request)
        return {"annotation": save_annotation(db(), body)}

    return routes
