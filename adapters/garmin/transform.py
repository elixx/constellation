"""Pure transforms for the Garmin adapter: time handling and document builders.

No database or Mongo imports here, so these run under the stdlib unittest in CI.

Garmin stores timestamps as GMT text ('YYYY-MM-DD HH:MM:SS[.ffffff]'); daily tables carry a
calendar date. Canonical timestamps are UTC (ts_utc); local_date is the America/New_York day
(store.md). Night series keep Garmin's calendar_date label as night_date.
"""
from __future__ import annotations

import datetime as dt
import math
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UTC = dt.timezone.utc
SUBJECT = "self"
SOURCE = "garmin"


def parse_gmt(text: str) -> dt.datetime:
    """Garmin GMT text -> aware UTC datetime."""
    d = dt.datetime.fromisoformat(str(text).strip().replace(" ", "T"))
    if d.tzinfo is None:
        d = d.replace(tzinfo=UTC)
    return d.astimezone(UTC)


def local_date(ts_utc: dt.datetime) -> str:
    """America/New_York calendar day of a UTC instant, YYYY-MM-DD."""
    return ts_utc.astimezone(ET).date().isoformat()


def local_midnight_utc(day: str) -> dt.datetime:
    """UTC instant of America/New_York midnight at the start of `day` (YYYY-MM-DD)."""
    y, m, d = (int(p) for p in day.split("-"))
    return dt.datetime(y, m, d, tzinfo=ET).astimezone(UTC)


def key_time(ts_utc: dt.datetime) -> str:
    return ts_utc.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def clean_value(v):
    """Numeric value for an observation, or None when it should be skipped."""
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return None if math.isnan(f) else f


def plain(v):
    """SQLite value -> Mongo-safe scalar for payloads."""
    if isinstance(v, bytes):
        return v.hex()
    return v


def observation(metric, ts_utc, value, unit, resolution, key, provenance, *, night_date=None, vendor=False):
    """One observation document. `key` makes _id unique within the metric."""
    prov = dict(provenance)
    prov["vendor_score"] = bool(vendor)
    doc = {
        "_id": f"{SOURCE}|{metric}|{key}",
        "subject": SUBJECT,
        "metric": metric,
        "ts_utc": ts_utc,
        "local_date": local_date(ts_utc),
        "value": value,
        "unit": unit,
        "resolution": resolution,
        "source": SOURCE,
        "provenance": prov,
    }
    if night_date is not None:
        doc["night_date"] = night_date
    return doc


def event(kind, ts_utc, payload, key, provenance, *, logbook=False):
    """One event document (ragged payload).

    logbook=True marks the kinds the logbook API serves (hydration, nutrition, caffeine,
    lifestyle): they carry status confirmed and the logbook flag. ts_local is derived by
    the API from ts_utc, never stored.
    """
    doc = {
        "_id": f"{SOURCE}|event|{kind}|{key}",
        "subject": SUBJECT,
        "kind": kind,
        "ts_utc": ts_utc,
        "local_date": local_date(ts_utc),
        "payload": {k: plain(v) for k, v in payload.items()},
        "tags": [kind],
        "source": SOURCE,
        "provenance": dict(provenance),
    }
    if logbook:
        doc["status"] = LOGBOOK_STATUS
        doc["logbook"] = True
    return doc


# ---- logbook write policy ----------------------------------------------------------------
#
# Manual edits (api/logbook.py) mark a Garmin doc manual_edited, keep the user's payload
# (with the original vendor payload saved as payload.garmin_original) and own the doc's
# date/kind/tags/status; deletes leave a deleted_at tombstone. Sync must not clobber any
# of that, and must take part in the revision CAS: a stale form that loaded a doc before
# a vendor correction has to fail with 409, not overwrite the new value. So a sync that
# changes vendor content on an untouched doc bumps revision; refreshing the server-owned
# payload.garmin_latest of an edited doc does not (forms never submit that field).

LOGBOOK_STATUS = "confirmed"
LOGBOOK_CONTENT_FIELDS = ("kind", "ts_utc", "local_date", "tags", "payload", "status")


def merge_logbook_event(existing, incoming):
    """Pure reference for the sync-side write policy; logbook_merge_pipeline mirrors it
    server-side. Returns the doc the store should hold after syncing `incoming`."""
    if existing is None:
        return dict(incoming)
    merged = dict(existing)
    merged["subject"] = incoming["subject"]
    merged["source"] = incoming["source"]
    merged["logbook"] = True
    merged["provenance"] = incoming["provenance"]  # latest run, even when content is held
    if existing.get("deleted_at") is not None:
        return merged  # tombstone: preserved, never resurrected (restore is explicit)
    if existing.get("manual_edited"):
        payload = dict(existing.get("payload") or {})
        payload["garmin_latest"] = incoming["payload"]
        merged["payload"] = payload  # user payload, date, kind, tags, status all stay
        return merged
    same = all(k in existing and existing[k] == incoming[k] for k in LOGBOOK_CONTENT_FIELDS)
    for k in LOGBOOK_CONTENT_FIELDS:
        merged[k] = incoming[k]
    if not same:
        merged["revision"] = (existing.get("revision") or 0) + 1  # vendor content changed
    return merged


def logbook_merge_pipeline(incoming):
    """Aggregation update pipeline for one incoming Garmin logbook event; equivalent to
    merge_logbook_event, evaluated atomically server-side (no read-modify-write race with
    a concurrent manual edit). Upserts start from the bare {_id} skeleton, so $ifNull
    guards make every branch fall through to the incoming literals."""
    def literal(value):
        return {"$literal": value}

    edited = {"$eq": [{"$ifNull": ["$manual_edited", False]}, True]}
    deleted = {"$ne": [{"$ifNull": ["$deleted_at", None]}, None]}
    held = {"$or": [edited, deleted]}  # user-held: keep the user's fields
    exists = {"$ne": [{"$ifNull": ["$source", None]}, None]}  # real doc vs upsert skeleton
    same = {"$eq": [{k: f"${k}" for k in LOGBOOK_CONTENT_FIELDS},
                    literal({k: incoming[k] for k in LOGBOOK_CONTENT_FIELDS})]}
    vendor = {f: {"$cond": [held, f"${f}", literal(incoming[f])]} for f in LOGBOOK_CONTENT_FIELDS}
    return [{
        "$set": {
            "subject": literal(incoming["subject"]),
            "source": literal(incoming["source"]),
            "logbook": True,
            "provenance": literal(incoming["provenance"]),
            **vendor,
            "payload": {"$cond": [
                deleted, "$payload",
                {"$cond": [
                    edited,
                    {"$mergeObjects": ["$payload", literal({"garmin_latest": incoming["payload"]})]},
                    literal(incoming["payload"]),
                ]},
            ]},
            "revision": {"$cond": [
                {"$or": [{"$not": [exists]}, held, same]},
                "$revision",
                {"$add": [{"$ifNull": ["$revision", 0]}, 1]},
            ]},
        },
    }]


def join_key(parts) -> str:
    return "|".join("" if p is None else str(p) for p in parts)
