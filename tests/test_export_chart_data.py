"""Tests for export_chart_data bucketing/aggregation against in-memory SQLite.

These exercise the real SQL shapes the chart export runs against the Garmin
warehouse, with et_date installed — no warehouse files needed.
"""
import sqlite3
import sys
import unittest
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import ettime  # noqa: E402
import export_chart_data as ecd  # noqa: E402


class TestUtcEpoch(unittest.TestCase):
    def test_epoch_zero(self):
        self.assertEqual(ecd.utc_epoch("1970-01-01 00:00:00"), 0)

    def test_known_instant(self):
        self.assertEqual(ecd.utc_epoch("2026-01-01 00:00:00"), 1767225600)

    def test_strips_subsecond(self):
        self.assertEqual(ecd.utc_epoch("2026-01-01 00:00:00.123456"), 1767225600)


class TestFloorBucket(unittest.TestCase):
    def test_buckets(self):
        self.assertEqual(ecd.floor_bucket(1234, 300), 1200)
        self.assertEqual(ecd.floor_bucket(1200, 300), 1200)
        self.assertEqual(ecd.floor_bucket(1499, 300), 1200)
        self.assertEqual(ecd.floor_bucket(1500, 300), 1500)
        self.assertEqual(ecd.floor_bucket(1767225600 + 723, 300), 1767225600 + 600)


def garmin_mem():
    """In-memory connection shaped like the warehouse: et_date installed."""
    return ettime.install(sqlite3.connect(":memory:"))


class TestDailyFromTs(unittest.TestCase):
    def setUp(self):
        conn = garmin_mem()
        conn.execute("CREATE TABLE stress (timestamp TEXT, value REAL)")
        conn.executemany("INSERT INTO stress VALUES (?, ?)", [
            ("2026-03-07 20:00:00", 10.0),   # 15:00 EST -> Mar 7
            ("2026-03-07 22:00:00", 20.0),   # 17:00 EST -> Mar 7
            ("2026-03-08 06:30:00", 30.0),   # 01:30 EST -> Mar 8 (pre-jump)
            ("2026-03-08 07:30:00", 40.0),   # 03:30 EDT -> Mar 8 (post-jump)
        ])
        self.g = conn.cursor()

    def test_groups_by_et_date_across_dst(self):
        out = ecd.daily_from_ts(self.g, "stress", "value")
        self.assertEqual(out, {
            "2026-03-07": {"avg": 15.0, "min": 10.0, "max": 20.0, "n": 2},
            "2026-03-08": {"avg": 35.0, "min": 30.0, "max": 40.0, "n": 2},
        })


class TestIntra(unittest.TestCase):
    def setUp(self):
        conn = garmin_mem()
        conn.execute("CREATE TABLE heart_rate (timestamp TEXT, value REAL)")
        conn.executemany("INSERT INTO heart_rate VALUES (?, ?)", [
            ("1970-01-01 00:00:10", 10.0),  # epoch 10 -> bucket 0
            ("1970-01-01 00:03:10", 30.0),  # epoch 190 -> bucket 0
            ("1970-01-01 00:00:20", None),  # NULL skipped
            ("1970-01-01 00:05:10", 50.0),  # epoch 310 -> bucket 300
        ])
        self.g = conn.cursor()

    def test_averages_within_bucket_and_skips_nulls(self):
        out = ecd.intra(self.g, "heart_rate", "value", "1970-01-01 00:00:00", bucket_s=300)
        self.assertEqual(out, [{"t": 0, "v": 20.0}, {"t": 300, "v": 50.0}])

    def test_since_filters_rows(self):
        out = ecd.intra(self.g, "heart_rate", "value", "1970-01-01 00:01:00", bucket_s=300)
        self.assertEqual(out, [{"t": 0, "v": 30.0}, {"t": 300, "v": 50.0}])


class TestIntraSteps(unittest.TestCase):
    def setUp(self):
        conn = garmin_mem()
        conn.execute("CREATE TABLE steps (timestamp TEXT, value INTEGER, activity_level TEXT)")
        conn.executemany("INSERT INTO steps VALUES (?, ?, ?)", [
            ("1970-01-01 00:00:00", 10, "low"),       # bucket 0
            ("1970-01-01 00:10:00", 20, "high"),      # epoch 600 -> bucket 0
            ("1970-01-01 00:16:00", 99, None),        # excluded: activity_level NULL
            ("1970-01-01 00:20:00", 99, "none"),      # excluded: 'none'
            ("1970-01-01 00:20:30", 8, "moderate"),   # epoch 1230 -> bucket 900
        ])
        self.g = conn.cursor()

    def test_sums_and_excludes_inactive_rows(self):
        out = ecd.intra_steps(self.g, "1970-01-01 00:00:00", bucket_s=900)
        self.assertEqual(out, [{"t": 0, "v": 30}, {"t": 900, "v": 8}])


class TestEpochHelpersAgree(unittest.TestCase):
    def test_utc_epoch_plus_offset_matches_et_date(self):
        # utc_epoch must be pure UTC so bucketing never mixes in local time.
        ts = "2026-03-08 07:30:00"
        dt = datetime(2026, 3, 8, 7, 30, tzinfo=timezone.utc)
        self.assertEqual(ecd.utc_epoch(ts), int(dt.timestamp()))


if __name__ == "__main__":
    unittest.main()
