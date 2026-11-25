"""Unit tests for the API's pure window, bucket and query logic (no database)."""
import datetime as dt
import unittest

from api import queries
from api.windows import (MAX_BUCKETS, WindowError, bucket_points, check_metric, et_day_bounds, iso_et,
                         parse_day, parse_instant, raw_points, resolve_query, resolve_window)

UTC = dt.timezone.utc


class DayBoundsTests(unittest.TestCase):
    def test_normal_day_is_24_hours_and_starts_at_et_midnight(self):
        s, e = et_day_bounds(dt.date(2026, 11, 9))
        self.assertEqual(s, dt.datetime(2026, 11, 9, 5, 0, tzinfo=UTC))
        self.assertEqual(e, dt.datetime(2026, 11, 10, 5, 0, tzinfo=UTC))

    def test_spring_forward_day_is_23_hours(self):
        s, e = et_day_bounds(dt.date(2026, 3, 8))
        self.assertEqual((e - s).total_seconds() / 3600, 23.0)

    def test_fall_back_day_is_25_hours(self):
        s, e = et_day_bounds(dt.date(2026, 11, 1))
        self.assertEqual((e - s).total_seconds() / 3600, 25.0)

    def test_parse_day_rejects_bad_input(self):
        for bad in ("2026-13-01", "09/11/2026", "", None, "2026-11-9x"):
            with self.subTest(bad=bad), self.assertRaises(WindowError):
                parse_day(bad)


class InstantTests(unittest.TestCase):
    def test_offsets_and_z_normalise_to_utc(self):
        self.assertEqual(parse_instant("2026-11-09T08:00:00-05:00"), dt.datetime(2026, 11, 9, 13, 0, tzinfo=UTC))
        self.assertEqual(parse_instant("2026-11-09T13:00:00Z"), dt.datetime(2026, 11, 9, 13, 0, tzinfo=UTC))

    def test_naive_times_are_rejected(self):
        with self.assertRaises(WindowError):
            parse_instant("2026-11-09T08:00:00")

    def test_garbage_is_rejected(self):
        with self.assertRaises(WindowError):
            parse_instant("yesterday")


class WindowTests(unittest.TestCase):
    def test_day_or_range_not_both(self):
        with self.assertRaises(WindowError):
            resolve_window(day="2026-11-09", start="2026-11-09T00:00:00Z", end="2026-11-10T00:00:00Z")

    def test_needs_day_or_full_range(self):
        with self.assertRaises(WindowError):
            resolve_window(start="2026-11-09T00:00:00Z")

    def test_end_must_follow_start(self):
        with self.assertRaises(WindowError):
            resolve_window(start="2026-11-09T10:00:00Z", end="2026-11-09T10:00:00Z")

    def test_multi_year_range_is_allowed_for_sparse_series(self):
        s, e = resolve_window(start="2021-12-01T00:00:00Z", end="2026-11-10T00:00:00Z")
        self.assertEqual(s.year, 2021)

    def test_sanity_span_limit_is_413(self):
        with self.assertRaises(WindowError) as cm:
            resolve_window(start="2000-01-01T00:00:00Z", end="2026-06-01T00:00:00Z")
        self.assertEqual(cm.exception.status, 413)

    def test_range_is_start_inclusive_end_exclusive(self):
        s, e = resolve_window(start="2026-11-09T13:00:00Z", end="2026-11-09T14:00:00Z")
        self.assertEqual((s.hour, e.hour), (13, 14))


class QueryResolutionTests(unittest.TestCase):
    def test_raw_is_the_default_without_bucket(self):
        self.assertEqual(resolve_query(day="2026-11-09")[2:], (None, "raw"))

    def test_bucket_defaults_to_mean(self):
        self.assertEqual(resolve_query(day="2026-11-09", bucket=300)[2:], (300, "mean"))

    def test_agg_without_bucket_is_rejected(self):
        with self.assertRaises(WindowError):
            resolve_query(day="2026-11-09", agg="sum")

    def test_raw_with_bucket_is_rejected(self):
        with self.assertRaises(WindowError):
            resolve_query(day="2026-11-09", bucket=300, agg="raw")

    def test_odd_bucket_widths_are_rejected(self):
        for bad in (0, 7, 90, 7200, -60):
            with self.subTest(bucket=bad), self.assertRaises(WindowError):
                resolve_query(day="2026-11-09", bucket=bad)

    def test_unknown_agg_is_rejected(self):
        with self.assertRaises(WindowError):
            resolve_query(day="2026-11-09", bucket=300, agg="median")

    def test_too_many_buckets_is_413(self):
        # 62 days in 60 s buckets is 89,280 buckets, above the limit.
        with self.assertRaises(WindowError) as cm:
            resolve_query(start="2026-09-01T00:00:00Z", end="2026-11-02T00:00:00Z", bucket=60)
        self.assertEqual(cm.exception.status, 413)
        # The same span in hourly buckets (1,488) is fine.
        self.assertEqual(resolve_query(start="2026-09-01T00:00:00Z", end="2026-11-02T00:00:00Z", bucket=3600)[2], 3600)
        self.assertLessEqual(62 * 86400 / 3600, MAX_BUCKETS)


class MetricNameTests(unittest.TestCase):
    def test_accepts_catalogue_style_names(self):
        for ok in ("heart_rate_bpm", "activity.heart_rate", "supp.steps", "x"):
            self.assertEqual(check_metric(ok), ok)

    def test_rejects_anything_else(self):
        for bad in ("Heart-Rate", "", "a b", "$where", "heart_rate_bpm;", "x" * 81, None):
            with self.subTest(bad=bad), self.assertRaises(WindowError):
                check_metric(bad)


class OutputTests(unittest.TestCase):
    def test_iso_labels_carry_the_et_offset_for_that_instant(self):
        self.assertEqual(iso_et(dt.datetime(2026, 11, 9, 13, 2, tzinfo=UTC)), "2026-11-09T08:02:00-05:00")
        self.assertEqual(iso_et(dt.datetime(2026, 7, 1, 16, 0, tzinfo=UTC)), "2026-07-01T12:00:00-04:00")

    def test_naive_stored_time_is_read_as_utc(self):
        naive = dt.datetime(2026, 11, 9, 13, 2)
        self.assertEqual(iso_et(naive), "2026-11-09T08:02:00-05:00")

    def test_raw_points(self):
        docs = [{"ts_utc": dt.datetime(2026, 11, 9, 13, 2, tzinfo=UTC), "value": 58.0}]
        self.assertEqual(raw_points(docs), [{"t": "2026-11-09T08:02:00-05:00", "value": 58.0, "n": 1}])

    def test_bucket_points_pick_the_requested_aggregate(self):
        rows = [{"_id": int(dt.datetime(2026, 11, 9, 6, tzinfo=UTC).timestamp() * 1000), "v": 61.25,
                 "s": 245.0, "mn": 55.0, "mx": 70.0, "n": 4}]
        # 06:00Z is 01:00 ET (EST after the 2026-11-01 change).
        self.assertEqual(bucket_points(rows, "mean"), [{"t": "2026-11-09T01:00:00-05:00", "value": 61.25, "n": 4}])
        self.assertEqual(bucket_points(rows, "sum")[0]["value"], 245.0)
        self.assertEqual(bucket_points(rows, "min")[0]["value"], 55.0)
        self.assertEqual(bucket_points(rows, "max")[0]["value"], 70.0)

    def test_bucket_labels_fall_on_whole_hours_across_dst(self):
        # One hour buckets across the fall-back transition on 2026-11-01 stay on whole ET hours.
        base = int(dt.datetime(2026, 11, 1, 4, 0, tzinfo=UTC).timestamp() * 1000)
        rows = [{"_id": base + k * 3600_000, "v": 1.0, "s": 1.0, "mn": 1.0, "mx": 1.0, "n": 1} for k in range(25)]
        labels = [p["t"] for p in bucket_points(rows, "mean")]
        self.assertTrue(all(t.endswith(":00:00-04:00") or t.endswith(":00:00-05:00") for t in labels))
        self.assertEqual(len(set(labels)), 25)


class QueryShapeTests(unittest.TestCase):
    def test_raw_query_is_index_friendly(self):
        s = dt.datetime(2026, 11, 9, 5, tzinfo=UTC)
        e = dt.datetime(2026, 11, 10, 5, tzinfo=UTC)
        flt, proj = queries.raw_query("heart_rate_bpm", s, e)
        self.assertEqual(flt, {"metric": "heart_rate_bpm", "ts_utc": {"$gte": s, "$lt": e}})
        self.assertEqual(proj, {"_id": 0, "ts_utc": 1, "value": 1})

    def test_bucket_pipeline_matches_then_groups_on_epoch_buckets(self):
        s = dt.datetime(2026, 11, 9, 5, tzinfo=UTC)
        e = dt.datetime(2026, 11, 10, 5, tzinfo=UTC)
        p = queries.bucket_pipeline("heart_rate_bpm", s, e, 300)
        self.assertEqual(p[0]["$match"]["metric"], "heart_rate_bpm")
        group = p[1]["$group"]
        self.assertIn("$toLong", str(group["_id"]))
        self.assertIn(300000, group["_id"]["$multiply"])
        self.assertEqual(set(group) - {"_id"}, {"v", "s", "mn", "mx", "n"})

    def test_catalog_pipeline_groups_by_metric(self):
        self.assertEqual(queries.catalog_pipeline()[0]["$group"]["_id"], "$metric")

    def test_day_bucket_pipeline_groups_on_the_local_calendar_day(self):
        s, e = et_day_bounds(dt.date(2026, 11, 1))
        p = queries.day_bucket_pipeline("heart_rate_bpm", s, e, "America/New_York")
        self.assertEqual(p[0], {"$match": {"metric": "heart_rate_bpm", "ts_utc": {"$gte": s, "$lt": e}}})
        self.assertEqual(p[1]["$group"]["_id"],
                         {"$dateToString": {"format": "%Y-%m-%d", "date": "$ts_utc", "timezone": "America/New_York"}})
        self.assertEqual(set(p[1]["$group"]) - {"_id"}, {"v", "s", "mn", "mx", "n"})
        self.assertEqual(p[2], {"$sort": {"_id": 1}})


if __name__ == "__main__":
    unittest.main()
