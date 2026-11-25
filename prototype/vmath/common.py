"""Shared by every section: check/note bookkeeping, the independent ET time helpers, day ordinals."""
import os
from datetime import date, datetime, time, timedelta


try:
    from zoneinfo import ZoneInfo
    ET = ZoneInfo("America/New_York")
except Exception:  # pragma: no cover
    ET = None

SCR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # prototype/
FAILS = []
NOTES = []


def chk(name, ok, detail=""):
    print(("PASS " if ok else "FAIL ") + name + (("  " + detail) if detail else ""))
    if not ok:
        FAILS.append(name)


def note(msg):
    NOTES.append(msg)
    print("note " + msg)


# ================================================================ time (transcribed from export_derived.py)
def nth_sunday(y, m, n):
    d = date(y, m, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(days=7 * (n - 1))


_DST_CACHE = {}


def et_offset(utc):
    y = utc.year
    if y not in _DST_CACHE:
        _DST_CACHE[y] = (datetime.combine(nth_sunday(y, 3, 2), time(7)),
                         datetime.combine(nth_sunday(y, 11, 1), time(6)))
    a, b = _DST_CACHE[y]
    return -4 if a <= utc < b else -5


def local_to_utc(loc):
    guess = loc + timedelta(hours=5)
    return loc - timedelta(hours=et_offset(guess))


def O(s):
    return date.fromisoformat(s).toordinal()


def S(o):
    return date.fromordinal(o).isoformat()
