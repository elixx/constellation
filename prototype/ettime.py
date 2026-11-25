"""DST-correct America/New_York helpers for SQLite exports (no tzdata dependency)."""
from datetime import date, datetime, time, timedelta

_DST = {}


def _nth_sunday(y, m, n):
    d = date(y, m, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(days=7 * (n - 1))


def et_offset(utc):
    y = utc.year
    if y not in _DST:
        _DST[y] = (datetime.combine(_nth_sunday(y, 3, 2), time(7)),
                   datetime.combine(_nth_sunday(y, 11, 1), time(6)))
    a, b = _DST[y]
    return -4 if a <= utc < b else -5


def et_date(ts):
    """'YYYY-MM-DD HH:MM:SS' naive UTC -> local ET date string."""
    if not ts:
        return None
    t = datetime.strptime(str(ts)[:19], "%Y-%m-%d %H:%M:%S")
    return (t + timedelta(hours=et_offset(t))).date().isoformat()


def install(conn):
    """Register et_date(ts) on a sqlite3 connection."""
    conn.create_function("et_date", 1, et_date, deterministic=True)
    return conn
