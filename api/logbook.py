"""Sparse, provenance-aware logbook events. Source extracts remain read-only."""
from __future__ import annotations

import datetime as dt
import json
import math
import re
import uuid

import pymongo
from fastapi import APIRouter, Request

from .windows import ET, UTC, WindowError, parse_day

KINDS = {"note", "symptom", "gi_symptom", "bowel_movement", "meal", "hydration", "caffeine",
         "environment", "custom", "lifestyle", "nutrition"}
MAX_BODY = 65536
PAGE_SIZE = 500


def logbook_filter():
    return {"subject": "self", "kind": {"$in": sorted(KINDS)}, "deleted_at": {"$exists": False}}


def check_id(value):
    if not isinstance(value, str) or not value or len(value) > 512 or any(ord(c) < 32 for c in value):
        raise WindowError("invalid event id")
    return value


def safe_json(value, depth=0):
    if depth > 8:
        raise WindowError("payload nesting is too deep")
    if isinstance(value, dict):
        if any(not isinstance(k, str) or k.startswith("$") or "." in k for k in value):
            raise WindowError("payload keys cannot contain dots or start with $")
        for v in value.values():
            safe_json(v, depth + 1)
    elif isinstance(value, list):
        if len(value) > 200:
            raise WindowError("too many payload items")
        for v in value:
            safe_json(v, depth + 1)
    elif isinstance(value, float) and not math.isfinite(value):
        raise WindowError("non-finite payload value")
    elif value is not None and not isinstance(value, (str, bool, int, float)):
        raise WindowError("invalid payload value")


def event_time(body):
    """Naive wall times explicitly mean ET, independent of the requesting device's zone."""
    raw = body.get("ts_utc") or body.get("ts_local")
    if not isinstance(raw, str):
        raise WindowError("give ts_local (Eastern time) or offset-aware ts_utc")
    try:
        stamp = dt.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    except ValueError:
        raise WindowError("invalid event timestamp") from None
    if stamp.tzinfo is None:
        if body.get("ts_utc"):
            raise WindowError("ts_utc needs an offset")
        local = stamp.replace(tzinfo=ET)
        if local.astimezone(UTC).astimezone(ET).replace(tzinfo=None) != stamp:
            raise WindowError("this Eastern wall time does not exist (DST); choose another time")
        # Repeated fall-back hour defaults to the first occurrence; an offset disambiguates it.
        stamp = local
    stamp = stamp.astimezone(UTC)
    # BSON datetimes have millisecond precision; normalize before comparison and response shaping.
    stamp = stamp.replace(microsecond=(stamp.microsecond // 1000) * 1000)
    date = stamp.astimezone(ET).date().isoformat()
    if date > dt.datetime.now(ET).date().isoformat():
        raise WindowError("events cannot be logged for a future day")
    if body.get("local_date") and body["local_date"] != date:
        raise WindowError("local_date disagrees with the timestamp's Eastern day")
    return stamp, date


def normalize(body):
    if not isinstance(body, dict):
        raise WindowError("event must be an object")
    kind = body.get("kind")
    if not isinstance(kind, str) or kind not in KINDS:
        raise WindowError("unsupported logbook kind")
    payload, extra, tags = body.get("payload", {}), body.get("extra", {}), body.get("tags", [kind])
    if not isinstance(payload, dict) or not isinstance(extra, dict):
        raise WindowError("payload and extra must be objects")
    safe_json(payload)
    # Legacy field names use dots, but are values in a document, never Mongo query operators.
    if any(not isinstance(k, str) or k.startswith("$") for k in extra):
        raise WindowError("invalid extra field name")
    for v in extra.values():
        safe_json(v)
    if not isinstance(tags, list) or len(tags) > 30 or any(not isinstance(t, str) or len(t) > 100 for t in tags):
        raise WindowError("tags must be a short list of strings")
    if not any(v not in (None, "", [], {}) for v in payload.values()) and not extra:
        raise WindowError("add a note or at least one observation")
    source = body.get("source", "manual")
    if source == "web":
        source = "manual"
    if not isinstance(source, str) or source not in {"manual", "assistant", "garmin"}:
        raise WindowError("invalid event source")
    status = body.get("status", "inferred" if source == "assistant" else "confirmed")
    if not isinstance(status, str) or status not in {"confirmed", "inferred"} or (status == "inferred" and source != "assistant"):
        raise WindowError("only assistant entries can be inferred")
    stamp, date = event_time(body)
    event_id = check_id(body.get("id", "e_" + uuid.uuid4().hex))
    if source != "garmin" and event_id.startswith("garmin|"):
        raise WindowError("Garmin event ids are reserved for the source adapter")
    return {"_id": event_id, "subject": "self", "kind": kind,
            "ts_utc": stamp, "local_date": date, "payload": payload, "extra": extra,
            "tags": tags, "source": source, "status": status, "logbook": True}


def public(doc):
    stamp = doc["ts_utc"]
    if stamp.tzinfo is None:
        stamp = stamp.replace(tzinfo=UTC)
    result = {k: doc[k] for k in ("kind", "local_date", "payload", "extra", "tags", "source",
                                 "manual_edited") if k in doc}
    result.update(id=doc["_id"], ts_utc=stamp.astimezone(UTC).isoformat(),
                  ts_local=stamp.astimezone(ET).isoformat(), revision=doc.get("revision", 0),
                  status=doc.get("status", "confirmed"))
    return result


def save_event(db, body):
    doc = normalize(body)
    old = db.events.find_one({"_id": doc["_id"]})
    if old:
        if old.get("kind") not in KINDS or old.get("subject") != "self" or old.get("deleted_at"):
            raise WindowError("event is unavailable", status=409)
        # Retried creation/import must never overwrite a subsequently edited entry.
        if body.get("revision") is None:
            if all(old.get(k, {} if k == "extra" else None) == v for k, v in doc.items() if k != "logbook"):
                return public(old)
            raise WindowError("event exists; reload it before editing", status=409)
        revision = body["revision"]
        if type(revision) is not int or revision != old.get("revision", 0):
            raise WindowError("event changed; reload it before editing", status=409)
        if body.get("source") is not None and doc["source"] != old["source"]:
            raise WindowError("an event's source cannot be changed")
        doc["source"] = old["source"]
        update = dict(doc)
        update.pop("_id")
        if old["source"] == "garmin":
            update["manual_edited"] = True
            # Original and latest vendor payloads are server-owned, not form fields.
            update["payload"] = {k: v for k, v in doc["payload"].items() if k not in {"garmin_original", "garmin_latest"}}
            update["payload"]["garmin_original"] = old["payload"].get("garmin_original", old["payload"])
            if "garmin_latest" in old["payload"]:
                update["payload"]["garmin_latest"] = old["payload"]["garmin_latest"]
        update.update(updated_at=dt.datetime.now(UTC), revision=revision + 1)
        query = {"_id": doc["_id"], "deleted_at": {"$exists": False}}
        query["revision"] = revision if "revision" in old else {"$exists": False}
        result = db.events.find_one_and_update(query, {"$set": update}, return_document=pymongo.ReturnDocument.AFTER)
        if result is None:
            raise WindowError("event changed; reload it before editing", status=409)
        return public(result)
    if doc["source"] == "garmin":
        raise WindowError("Garmin entries are created only by the source adapter")
    if body.get("revision") is not None:
        raise WindowError("cannot edit a missing event; reload first")
    if doc["source"] == "assistant" and doc["status"] != "inferred":
        raise WindowError("new assistant entries must start as inferred drafts")
    doc.update(revision=1, created_at=dt.datetime.now(UTC), updated_at=dt.datetime.now(UTC))
    try:
        db.events.insert_one(doc)
    except pymongo.errors.DuplicateKeyError:
        return save_event(db, body)
    return public(doc)


def write_guard(request):
    origin = request.headers.get("origin")
    if origin and origin.lower() != "http://" + (request.headers.get("host") or "").lower():
        raise WindowError("cross-origin request", status=403)
    if request.headers.get("x-constellation") != "events":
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
    except (ValueError, UnicodeDecodeError):
        raise WindowError("invalid JSON") from None


def router(db):
    routes = APIRouter()

    @routes.get("/api/events")
    def events(date: str | None = None, cursor: str | None = None):
        query = logbook_filter()
        if date is not None:
            parse_day(date)
            query["local_date"] = date
        if cursor is not None:
            query["_id"] = {"$gt": check_id(cursor)}
        docs = list(db().events.find(query).sort("_id", 1).limit(PAGE_SIZE + 1))
        return {"events": [public(d) for d in docs[:PAGE_SIZE]],
                "next_cursor": docs[PAGE_SIZE - 1]["_id"] if len(docs) > PAGE_SIZE else None}

    @routes.post("/api/events")
    async def upsert(request: Request):
        body = await read_body(request)
        return {"event": save_event(db(), body)}

    @routes.post("/api/events/import")
    async def import_legacy(request: Request):
        body = await read_body(request)
        if not isinstance(body, dict) or not isinstance(body.get("events"), list) or len(body["events"]) > 100:
            raise WindowError("give events as a list of at most 100 legacy entries")
        docs = []
        for item in body["events"]:
            if not isinstance(item, dict) or not item.get("id"):
                raise WindowError("legacy entries need stable ids")
            doc = normalize(item)
            if doc["source"] != "manual":
                raise WindowError("legacy import accepts only browser/manual entries")
            docs.append(doc)
        saved, count = [], 0
        for doc in docs:
            doc.update(revision=1, created_at=dt.datetime.now(UTC), updated_at=dt.datetime.now(UTC))
            try:
                result = db().events.update_one({"_id": doc["_id"]}, {"$setOnInsert": doc}, upsert=True)
                count += int(result.upserted_id is not None)
            except pymongo.errors.DuplicateKeyError:
                pass  # a simultaneous import won; read its canonical entry below
            actual = db().events.find_one({"_id": doc["_id"]})
            if actual and not actual.get("deleted_at") and actual.get("subject") == "self" and actual.get("kind") in KINDS:
                saved.append(public(actual))
        return {"events": saved, "imported": count}

    @routes.delete("/api/events/{event_id:path}")
    def remove(event_id: str, request: Request, revision: int):
        write_guard(request)
        check_id(event_id)
        query = logbook_filter()
        query.update(_id=event_id)
        old = db().events.find_one(query)
        if old is None or old.get("revision", 0) != revision:
            raise WindowError("event changed or is unavailable; reload before deleting", status=409)
        query["revision"] = revision if "revision" in old else {"$exists": False}
        saved = db().events.find_one_and_update(
            query, {"$set": {"deleted_at": dt.datetime.now(UTC), "revision": revision + 1}},
            return_document=pymongo.ReturnDocument.AFTER)
        if saved is None:
            raise WindowError("event changed; reload before deleting", status=409)
        return {"id": event_id, "deleted": True, "revision": saved["revision"]}

    @routes.get("/api/field_defs")
    def fields():
        docs = list(db().field_defs.find({"key": {"$exists": True}}, {"_id": 0, "name": 0}).sort("key", 1).limit(501))
        if len(docs) > 500:
            raise WindowError("too many custom field definitions", status=413)
        return {"field_defs": docs}

    @routes.post("/api/field_defs")
    async def add_field(request: Request):
        body = await read_body(request)
        if not isinstance(body, dict):
            raise WindowError("field definition must be an object")
        key = body.get("key")
        if not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z][a-zA-Z0-9_.]{0,79}", key):
            raise WindowError("invalid field key")
        if not isinstance(body.get("type"), str) or body["type"] not in {"number", "text", "bool", "scale10"}:
            raise WindowError("unsupported field type")
        kinds = body.get("kinds", ["custom"])
        if not isinstance(kinds, list) or not kinds or any(not isinstance(k, str) or k not in KINDS for k in kinds):
            raise WindowError("invalid field kinds")
        label, unit = body.get("label", key), body.get("unit", "")
        if not isinstance(label, str) or len(label) > 100 or not isinstance(unit, str) or len(unit) > 30:
            raise WindowError("invalid field label or unit")
        doc = {"key": key, "name": key, "label": label, "unit": unit, "type": body["type"], "kinds": kinds}
        doc["_id"] = "logbook_field|" + key
        try:
            db().field_defs.update_one({"name": key}, {"$setOnInsert": doc}, upsert=True)
        except pymongo.errors.DuplicateKeyError:
            pass
        actual = db().field_defs.find_one({"name": key}, {"_id": 0, "name": 0})
        return {"field": actual}

    return routes
