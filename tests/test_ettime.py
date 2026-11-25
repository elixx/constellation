"""Tests for ettime: DST-correct America/New_York helpers (no tzdata dependency).

US DST rules since 2007: EDT starts the 2nd Sunday of March at 07:00 UTC
(02:00 local), EST resumes the 1st Sunday of November at 06:00 UTC (02:00 local).
"""
import sqlite3
import sys
import unittest
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import ettime  # noqa: E402


class TestNthSunday(unittest.TestCase):
    def test_known_dates(self):
        # 2nd Sunday of March 2026, 1st Sunday of November 2026
        self.assertEqual(ettime._nth_sunday(2026, 3, 2), date(2026, 3, 8))
        self.assertEqual(ettime._nth_sunday(2026, 11, 1), date(2026, 11, 1))
        # 2025: Mar 9 / Nov 2
        self.assertEqual(ettime._nth_sunday(2025, 3, 2), date(2025, 3, 9))
        self.assertEqual(ettime._nth_sunday(2025, 11, 1), date(2025, 11, 2))

    def test_first_sunday_when_month_starts_sunday(self):
        # 2026-11-01 is itself a Sunday; n=1 must return it.
        self.assertEqual(ettime._nth_sunday(2026, 11, 1).weekday(), 6)


class TestEtOffset(unittest.TestCase):
    def test_winter_and_summer(self):
        self.assertEqual(ettime.et_offset(datetime(2026, 1, 15, 12)), -5)
        self.assertEqual(ettime.et_offset(datetime(2026, 7, 15, 12)), -4)

    def test_spring_forward_boundary_2026(self):
        self.assertEqual(ettime.et_offset(datetime(2026, 3, 8, 6, 59, 59)), -5)
        self.assertEqual(ettime.et_offset(datetime(2026, 3, 8, 7, 0, 0)), -4)

    def test_fall_back_boundary_2026(self):
        self.assertEqual(ettime.et_offset(datetime(2026, 11, 1, 5, 59, 59)), -4)
        self.assertEqual(ettime.et_offset(datetime(2026, 11, 1, 6, 0, 0)), -5)


class TestEtDate(unittest.TestCase):
    def test_utc_to_et_same_date(self):
        # 07:30 UTC on 2026-03-08 is 03:30 EDT, same local date.
        self.assertEqual(ettime.et_date("2026-03-08 07:30:00"), "2026-03-08")

    def test_pre_transition_est(self):
        # 06:30 UTC on 2026-03-08 is still EST (01:30 local), same local date.
        self.assertEqual(ettime.et_date("2026-03-08 06:30:00"), "2026-03-08")

    def test_date_rolls_back_before_midnight_utc(self):
        # 03:30 UTC on 2026-11-01 is 22:30 ET on 2026-10-31.
        self.assertEqual(ettime.et_date("2026-11-01 03:30:00"), "2026-10-31")

    def test_empty_and_none(self):
        self.assertIsNone(ettime.et_date(""))
        self.assertIsNone(ettime.et_date(None))


class TestInstall(unittest.TestCase):
    def test_sqlite_function_registered(self):
        conn = ettime.install(sqlite3.connect(":memory:"))
        rows = conn.execute(
            "SELECT et_date('2026-03-08 07:30:00'), et_date('2026-11-01 03:30:00')"
        ).fetchone()
        self.assertEqual(rows, ("2026-03-08", "2026-10-31"))

    def test_usable_in_group_by(self):
        conn = ettime.install(sqlite3.connect(":memory:"))
        conn.execute("CREATE TABLE t (ts TEXT)")
        conn.executemany("INSERT INTO t VALUES (?)", [
            ("2026-03-08 07:00:00",),  # EDT starts -> 2026-03-08
            ("2026-03-08 10:00:00",),  # 2026-03-08
            ("2026-11-01 03:30:00",),  # rolls back -> 2026-10-31
        ])
        got = dict(conn.execute("SELECT et_date(ts) AS d, COUNT(*) FROM t GROUP BY 1"))
        self.assertEqual(got, {"2026-03-08": 2, "2026-10-31": 1})


if __name__ == "__main__":
    unittest.main()
