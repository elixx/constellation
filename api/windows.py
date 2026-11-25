"""Window and bucket logic for the series API. Pure functions: no database access.

Days are America/New_York calendar days (store.md: local_date). Stored instants are UTC. Ranges
are start-inclusive and end-exclusive. Buckets are aligned to multiples of their width on the UTC
epoch; every allowed width divides an hour, so bucket edges are whole hours in every offset,
including across DST.
"""
from __future__ import annotations

import datetime as dt
import re
from zoneinfo import ZoneInfo

ET = ZoneInfo("America/New_York")
UTC = dt.timezone.utc
TZ_NAME = "America/New_York"

METRIC_RE = re.compile(r"^[a-z0-9_.]{1,80}$")
BUCKETS = (60, 120, 300, 600, 900, 1800, 3600)
AGGS = ("raw", "mean", "sum", "min", "max")
# A sanity bound only. The real limits are the raw-point and bucket caps, which bound the work for
# any span; a nightly series has one point per night, so a multi-year range is cheap.
MAX_SPAN = dt.timedelta(days=3650)
MAX_RAW_POINTS = 20000
MAX_BUCKETS = 20000


class WindowError(ValueError):
    """A client error. `status` is the HTTP status the API returns."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


def check_metric(name):
    if not METRIC_RE.match(name or ""):
        raise WindowError("metric must be lowercase letters, digits, '_' or '.'")
    return name


def parse_day(text):
    try:
        return dt.date.fromisoformat(text)
    except (TypeError, ValueError):
        raise WindowError("day must be YYYY-MM-DD")


def et_midnight_utc(day):
    """UTC instant of America/New_York midnight at the start of `day`."""
    return dt.datetime(day.year, day.month, day.day, tzinfo=ET).astimezone(UTC)


def et_day_bounds(day):
    """[start, end) for one America/New_York calendar day: 23 h on spring-forward, 25 h on fall-back."""
    return et_midnight_utc(day), et_midnight_utc(day + dt.timedelta(days=1))


def parse_instant(text):
    """ISO 8601 with an explicit offset or 'Z'. Naive times are rejected rather than guessed."""
    try:
        d = dt.datetime.fromisoformat(str(text).replace("Z", "+00:00"))
    except ValueError:
        raise WindowError("start and end must be ISO 8601 with an offset, e.g. 2026-11-09T08:00:00-05:00")
    if d.tzinfo is None:
        raise WindowError("start and end need a UTC offset (for example -05:00 or Z)")
    return d.astimezone(UTC)


def resolve_window(day=None, start=None, end=None):
    """-> (start_utc, end_utc). Give either day, or start and end."""
    if day is not None and (start is not None or end is not None):
        raise WindowError("use either day, or start and end, not both")
    if day is not None:
        s, e = et_day_bounds(parse_day(day))
    elif start is not None and end is not None:
        s, e = parse_instant(start), parse_instant(end)
    else:
        raise WindowError("give day=YYYY-MM-DD, or both start and end")
    if e <= s:
        raise WindowError("end must be after start")
    if e - s > MAX_SPAN:
        raise WindowError(f"window is longer than {MAX_SPAN.days} days", status=413)
    return s, e


def resolve_query(day=None, start=None, end=None, bucket=None, agg=None):
    """-> (start_utc, end_utc, bucket_s or None, agg). Defaults: raw without a bucket, mean with one."""
    s, e = resolve_window(day, start, end)
    if bucket is None:
        if agg not in (None, "raw"):
            raise WindowError("agg needs a bucket size; without one the points are raw")
        return s, e, None, "raw"
    if bucket not in BUCKETS:
        raise WindowError("bucket must be one of " + ", ".join(str(b) for b in BUCKETS) + " seconds")
    agg = agg or "mean"
    if agg not in AGGS or agg == "raw":
        raise WindowError("agg must be one of mean, sum, min, max when a bucket is given")
    if (e - s).total_seconds() / bucket > MAX_BUCKETS:
        raise WindowError(f"too many buckets for this window; use a wider bucket or a shorter window",
                          status=413)
    return s, e, bucket, agg


def as_utc(t):
    """Stored datetimes are UTC. A naive value from a non-aware client is UTC, not local time."""
    return t.replace(tzinfo=UTC) if t.tzinfo is None else t.astimezone(UTC)


def epoch_ms_utc(ms):
    return dt.datetime.fromtimestamp(ms / 1000, UTC)


def iso_et(t):
    """ISO 8601 in America/New_York with the correct offset for that instant, to the second."""
    return as_utc(t).astimezone(ET).isoformat(timespec="seconds")


def raw_points(docs):
    return [{"t": iso_et(as_utc(d["ts_utc"])), "value": d["value"], "n": 1} for d in docs]


def _r(x):
    return None if x is None else round(float(x), 4)


def bucket_points(rows, agg):
    """Rows from bucket_pipeline: {'_id': bucket start in epoch ms, 'v', 's', 'mn', 'mx', 'n'}."""
    pick = {"mean": "v", "sum": "s", "min": "mn", "max": "mx"}[agg]
    return [{"t": iso_et(epoch_ms_utc(r["_id"])), "value": _r(r[pick]), "n": r["n"]} for r in rows]
