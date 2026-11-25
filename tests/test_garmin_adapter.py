"""Unit tests for the Garmin adapter's pure parts (no database server, no Mongo)."""
import collections
import contextlib
import datetime as dt
import io
import math
import sqlite3
import tempfile
import unittest
from pathlib import Path

from adapters.garmin import load as L
from adapters.garmin import registry as R
from adapters.garmin.transform import (clean_value, event, join_key, key_time, local_date,
                                       local_midnight_utc, observation, parse_gmt)

# The 47 tables of the Garmin warehouse, plus two the Garmin workspace's
# own loaders add from the archived payloads: `nap` (nap_load.py) and
# `stress_unmeasured` (stress_unmeasured_load.py).
WAREHOUSE_TABLES = {
    "nap", "stress_unmeasured",
    "acclimation", "activity", "activity_event", "activity_hrv", "activity_lap_metric", "activity_path",
    "activity_split_metric", "activity_ts_metric", "activity_ts_metric_downsampled", "body_battery",
    "body_composition", "breathing_disruption", "caffeine", "cycling_agg_metrics", "floors", "heart_rate",
    "hrv", "hydration", "intensity_minutes", "lifestyle_log", "meals", "menstrual_cycle_day",
    "menstrual_cycle_summary", "menstrual_cycle_tag", "nutrition_daily", "personal_record",
    "race_predictions", "respiration", "running_agg_metrics", "running_tolerance", "sleep", "sleep_level",
    "sleep_movement", "sleep_restless_moment", "spo2", "steps", "strength_exercise", "strength_set", "stress",
    "supplemental_activity_metric", "swim_length", "swimming_agg_metrics", "training_load",
    "training_readiness", "user", "user_profile", "vo2_max",
}

GPS_COLUMNS = {"start_latitude", "start_longitude", "end_latitude", "end_longitude",
               "position_lat", "position_long", "start_position_lat", "start_position_long",
               "end_position_lat", "end_position_long", "latitude", "longitude"}


def _mapped_columns():
    names = set()
    for s in R.WIDE:
        names |= {c.col for c in s.cols} | set(s.keys) | {s.time}
    for e in R.EVENTS:
        names |= set(e.payload) | set(e.key)
    for s in R.LONG:
        names |= set(s.allow) | {s.name, s.value} | set(s.keys)
    for d in R.DIMENSIONS:
        names |= set(d["attributes"]) | {d["key"]}
    return names


class TimeTests(unittest.TestCase):
    def test_gmt_text_with_and_without_fraction(self):
        a = parse_gmt("2026-11-09 13:02:00.000000")
        b = parse_gmt("2026-11-09 13:02:00")
        self.assertEqual(a, b)
        self.assertEqual(a.tzinfo, dt.timezone.utc)
        self.assertEqual(a.hour, 13)

    def test_local_date_follows_new_york_across_utc_midnight(self):
        # 04:30 UTC on Nov 9 is 23:30 EST on Nov 8.
        self.assertEqual(local_date(parse_gmt("2026-11-09 04:30:00")), "2026-11-08")
        self.assertEqual(local_date(parse_gmt("2026-11-09 13:02:00")), "2026-11-09")

    def test_local_midnight_follows_dst(self):
        # July is EDT (UTC-4), November is EST (UTC-5).
        self.assertEqual(local_midnight_utc("2026-07-01"),
                         dt.datetime(2026, 7, 1, 4, 0, tzinfo=dt.timezone.utc))
        self.assertEqual(local_midnight_utc("2026-11-09"),
                         dt.datetime(2026, 11, 9, 5, 0, tzinfo=dt.timezone.utc))

    def test_key_time_is_sortable_and_stable(self):
        t = parse_gmt("2026-10-05 23:56:26.000000")
        self.assertEqual(key_time(t), "2026-10-05T23:56:26.000000Z")


class TransformTests(unittest.TestCase):
    def test_clean_value(self):
        self.assertIsNone(clean_value(None))
        self.assertIsNone(clean_value("x"))
        self.assertIsNone(clean_value(float("nan")))
        self.assertEqual(clean_value(3), 3.0)
        self.assertEqual(clean_value("2.5"), 2.5)
        self.assertFalse(math.isnan(clean_value(0) or 0.0))

    def test_observation_id_is_deterministic_and_flags_vendor(self):
        ts = parse_gmt("2026-11-09 13:02:00")
        d1 = observation("body_battery", ts, 58.0, "", "sample", key_time(ts), {"table": "body_battery"},
                         vendor=True)
        d2 = observation("body_battery", ts, 60.0, "", "sample", key_time(ts), {"table": "body_battery"},
                         vendor=True)
        self.assertEqual(d1["_id"], d2["_id"])  # re-running the load replaces, never duplicates
        self.assertEqual(d1["_id"], "garmin|body_battery|2026-11-09T13:02:00.000000Z")
        self.assertTrue(d1["provenance"]["vendor_score"])
        self.assertEqual(d1["local_date"], "2026-11-09")
        self.assertEqual(d1["subject"], "self")

    def test_night_observation_keeps_garmin_night_label(self):
        ts = parse_gmt("2026-11-08 06:00:00")
        d = observation("sleep_total_s", ts, 17520.0, "s", "night", key_time(ts), {"table": "sleep"},
                        night_date="2026-11-08")
        self.assertEqual(d["night_date"], "2026-11-08")

    def test_event_document_shape(self):
        ts = parse_gmt("2026-11-07 13:38:41")
        e = event("activity", ts, {"activity_name": "Cardio", "average_hr": 94.0}, join_key(["123"]),
                  {"table": "activity"})
        self.assertEqual(e["_id"], "garmin|event|activity|123")
        self.assertEqual(e["kind"], "activity")
        self.assertEqual(e["payload"]["average_hr"], 94.0)
        self.assertEqual(e["tags"], ["activity"])


class RegistryTests(unittest.TestCase):
    def test_every_warehouse_table_is_in_exactly_one_place(self):
        in_scope = R.in_scope_tables()
        excluded = set(R.EXCLUDED)
        self.assertEqual(in_scope & excluded, set(), "a table is both in scope and excluded")
        self.assertEqual(in_scope | excluded, WAREHOUSE_TABLES)
        self.assertEqual(len(WAREHOUSE_TABLES), 49)

    def test_counts_match_the_plan(self):
        self.assertEqual(len(R.in_scope_tables()), 44)
        self.assertEqual(len(R.EXCLUDED), 5)
        self.assertTrue(set(R.PENDING) <= R.in_scope_tables())

    def test_no_gps_columns_are_mapped(self):
        mapped = _mapped_columns()
        self.assertEqual(mapped & GPS_COLUMNS, set(), "a GPS column is in a mapping")

    def test_gender_is_not_loaded(self):
        self.assertNotIn("gender", R.USER_PROFILE["attributes"])

    def test_lap_and_split_carry_units(self):
        self.assertEqual(R.ACTIVITY_LAP.units, "units")
        self.assertEqual(R.ACTIVITY_SPLIT.units, "units")

    def test_stress_filters_unmeasurable_samples(self):
        self.assertEqual(R.STRESS.where, "value >= 0")

    def test_steps_drop_placeholder_bins(self):
        self.assertIn("activity_level != 'none'", R.STEPS.where)


class NapTests(unittest.TestCase):
    """Nap windows are an optional warehouse table, mapped to `nap` events the store mirrors."""

    @staticmethod
    def warehouse(with_nap=True):
        con = sqlite3.connect(":memory:")
        con.row_factory = sqlite3.Row
        if with_nap:
            con.execute("CREATE TABLE nap (user_id INTEGER, calendar_date TEXT, start_ts TEXT, end_ts TEXT, "
                        "duration_seconds INTEGER, source TEXT, feedback TEXT)")
            con.execute("INSERT INTO nap VALUES (7, '2026-08-02', '2026-08-02 18:00:00.000000', "
                        "'2026-08-02 19:00:00.000000', 3600, 'automatic', 'LONG_DURATION_LOW_NEED')")
        return con

    def test_nap_is_optional_and_mirrored(self):
        self.assertIn("nap", R.in_scope_tables())
        self.assertIn("nap", R.OPTIONAL)
        self.assertTrue(R.OPTIONAL <= R.in_scope_tables())
        self.assertEqual(R.MIRRORED, {"nap": "nap"})
        self.assertIn(R.NAP, R.EVENTS)
        self.assertFalse(R.NAP.logbook, "naps are telemetry, not logbook entries")

    def test_a_warehouse_without_the_table_skips_it(self):
        self.assertIn("nap", L.absent_optional(self.warehouse(with_nap=False)))
        self.assertNotIn("nap", L.absent_optional(self.warehouse()))

    def test_only_optional_tables_may_be_missing(self):
        self.assertEqual(L.table_errors(WAREHOUSE_TABLES), [])
        self.assertEqual(L.table_errors(WAREHOUSE_TABLES - {"nap"}), [])
        self.assertEqual(L.table_errors(WAREHOUSE_TABLES - {"nap", "stress_unmeasured"}), [])
        self.assertEqual(L.table_errors(WAREHOUSE_TABLES - {"sleep"}),
                         ["registry names a table not in the warehouse: sleep"])
        self.assertEqual(L.table_errors(WAREHOUSE_TABLES | {"mystery"}), ["unmapped warehouse table: mystery"])

    def test_nap_row_becomes_one_event(self):
        import collections
        st = {"rows": 0, "docs": 0, "skipped": collections.Counter()}
        docs = list(L.event_docs(self.warehouse(), R.NAP, "run1", st, 0))
        self.assertEqual((st["rows"], st["docs"]), (1, 1))
        coll, doc = docs[0]
        self.assertEqual(coll, "events")
        self.assertEqual(doc["_id"], "garmin|event|nap|2026-08-02T18:00:00.000000Z|7")
        self.assertEqual(doc["kind"], "nap")
        self.assertEqual(doc["local_date"], "2026-08-02")          # 14:00 in New York
        self.assertEqual(doc["payload"], {"end_ts": "2026-08-02 19:00:00.000000", "duration_seconds": 3600,
                                          "calendar_date": "2026-08-02", "source": "automatic",
                                          "feedback": "LONG_DURATION_LOW_NEED"})
        self.assertNotIn("logbook", doc)
        self.assertEqual(doc["provenance"]["run"], "run1")

    def test_stale_filter_targets_only_this_kind_and_other_runs(self):
        self.assertEqual(L.stale_events_filter("nap", "run1"),
                         {"source": "garmin", "kind": "nap", "provenance.run": {"$ne": "run1"}})


def registry_warehouse(path, without=()):
    """An empty warehouse file with every table the registry names and the columns it reads."""
    cols = collections.defaultdict(set)
    for s in R.WIDE:
        cols[s.table] |= {s.time, *(c.col for c in s.cols), *s.keys} | ({s.night_col} if s.night_col else set())
    for e in R.EVENTS + R.LOGBOOK_EVENTS:
        cols[e.table] |= R.payload_cols(e.payload) | {k for k in e.key if k != "rowid"}
        cols[e.table].add("activity_id" if e.time == "join" else e.time)
    for s in R.LONG:
        cols[s.table] |= {s.name, s.value, *s.keys} | ({s.units} if s.units else set())
        cols[s.table].add("activity_id" if s.time == "join" else s.time)
    for d in R.DIMENSIONS:
        cols[d["table"]] |= {d["key"], *d["attributes"]}
    for t in list(R.PENDING) + list(R.EXCLUDED):
        cols[t].add("x")
    con = sqlite3.connect(path)
    for table, names in cols.items():
        if table not in without:
            con.execute(f"CREATE TABLE {L.q(table)} ({', '.join(L.q(c) for c in sorted(names))})")
    return con


class StressUnmeasuredTests(unittest.TestCase):
    """Garmin's codes for slots without a stress value are an optional warehouse table, mapped to
    a store metric that mirrors the table."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.path = (Path(self.tmp.name) / "warehouse.db").as_posix()

    def tearDown(self):
        self.tmp.cleanup()

    def warehouse(self, without=(), slots=()):
        con = registry_warehouse(self.path, without)
        if slots:
            con.executemany("INSERT INTO stress_unmeasured (timestamp, code) VALUES (?, ?)", slots)
        con.commit()
        con.close()

    def dry_run(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = L.main(["--dry-run", "--db", self.path])
        return code, out.getvalue()

    def test_it_is_an_optional_series_the_store_mirrors(self):
        s = R.STRESS_UNMEASURED
        self.assertIn(s, R.WIDE)
        self.assertEqual(R.OPTIONAL, {"nap", "stress_unmeasured"})
        self.assertTrue(R.OPTIONAL <= R.in_scope_tables())
        self.assertEqual(R.MIRRORED_METRICS, {"stress_unmeasured": ("stress_unmeasured_code",)})
        self.assertEqual((s.table, s.time, s.time_kind, s.resolution, s.where), ("stress_unmeasured", "timestamp", "gmt",
                                                                                 "sample", ""))
        self.assertEqual([(c.col, c.metric, c.unit, c.vendor) for c in s.cols],
                         [("code", "stress_unmeasured_code", "code", False)])

    def test_every_mirrored_metric_belongs_to_its_table(self):
        by_table = {s.table: {c.metric for c in s.cols} for s in R.WIDE}
        for table, metrics in R.MIRRORED_METRICS.items():
            self.assertTrue(set(metrics) <= by_table[table], table)

    def test_a_slot_becomes_one_observation_with_the_code_as_its_value(self):
        self.warehouse(slots=[("2026-11-19 22:45:00.000000", -1)])
        con = L.open_db(self.path)
        st = {"rows": 0, "docs": 0, "skipped": collections.Counter()}
        docs = list(L.wide_docs(con, R.STRESS_UNMEASURED, "run1", st, 0))
        con.close()
        self.assertEqual((st["rows"], st["docs"], dict(st["skipped"])), (1, 1, {}))
        coll, doc = docs[0]
        self.assertEqual(coll, "observations")
        self.assertEqual(doc["_id"], "garmin|stress_unmeasured_code|2026-11-19T22:45:00.000000Z")
        self.assertEqual((doc["metric"], doc["value"], doc["unit"], doc["resolution"]),
                         ("stress_unmeasured_code", -1.0, "code", "sample"))
        self.assertEqual(doc["local_date"], "2026-11-19")          # 17:45 in New York
        self.assertEqual((doc["provenance"]["table"], doc["provenance"]["run"]), ("stress_unmeasured", "run1"))
        self.assertFalse(doc["provenance"]["vendor_score"])

    def test_a_warehouse_without_the_optional_tables_validates_and_reconciles(self):
        self.warehouse(without=("stress_unmeasured", "nap"))
        con = L.open_db(self.path)
        skip = L.absent_optional(con)
        self.assertEqual(skip, {"stress_unmeasured", "nap"})
        self.assertEqual(L.validate(con), [])
        self.assertEqual(set(L.expected_counts(con, 0, skip)) & skip, set())
        con.close()

    def test_a_required_series_table_must_still_exist(self):
        self.warehouse(without=("stress",))
        con = L.open_db(self.path)
        self.assertIn("registry names a table not in the warehouse: stress", L.validate(con))
        con.close()

    def test_a_dry_run_reconciles_the_table(self):
        self.warehouse(slots=[("2026-11-19 22:45:00.000000", -1), ("2026-11-19 22:48:00.000000", -2)])
        code, out = self.dry_run()
        self.assertEqual(code, 0, out)
        line = [ln.split() for ln in out.splitlines() if ln.startswith("stress_unmeasured ")]
        self.assertEqual(line, [["stress_unmeasured", "2", "2", "2", "ok"]])        # rows, docs, expected

    def test_a_dry_run_skips_the_table_a_warehouse_lacks(self):
        self.warehouse(without=("stress_unmeasured",))
        code, out = self.dry_run()
        self.assertEqual(code, 0, out)
        self.assertIn("optional table stress_unmeasured is not in this warehouse; skipped", out)
        self.assertEqual([ln for ln in out.splitlines() if ln.startswith("stress_unmeasured ")], [])

    def test_stale_filter_targets_only_this_metric_and_other_runs(self):
        self.assertEqual(L.stale_observations_filter("stress_unmeasured_code", "run1"),
                         {"source": "garmin", "metric": "stress_unmeasured_code", "provenance.run": {"$ne": "run1"}})

    def test_only_mirrored_tables_loaded_in_full_are_pruned(self):
        self.assertEqual(L.prune_plan("run1", {"nap", "stress_unmeasured", "sleep"}), [
            ("events", "nap", L.stale_events_filter("nap", "run1")),
            ("observations", "stress_unmeasured_code", L.stale_observations_filter("stress_unmeasured_code", "run1"))])
        self.assertEqual(L.prune_plan("run1", {"stress_unmeasured"}), [
            ("observations", "stress_unmeasured_code", L.stale_observations_filter("stress_unmeasured_code", "run1"))])
        self.assertEqual(L.prune_plan("run1", {"sleep", "stress"}), [])
        self.assertEqual(L.prune_plan("run1", set()), [])

    def test_a_partial_or_failed_load_prunes_nothing(self):
        stats = {"nap": {}, "stress_unmeasured": {}, "sleep": {}}
        every = lambda t: True
        self.assertEqual(L.fully_loaded(stats, every, limit=0, mismatches=[]), {"nap", "stress_unmeasured", "sleep"})
        self.assertEqual(L.fully_loaded(stats, every, limit=500, mismatches=[]), set())
        self.assertEqual(L.fully_loaded(stats, every, limit=0, mismatches=["store:observations"]), set())
        self.assertEqual(L.fully_loaded(stats, lambda t: t == "sleep", limit=0, mismatches=[]), {"sleep"})
        self.assertEqual(L.fully_loaded({"sleep": {}}, every, limit=0, mismatches=[]), {"sleep"})


if __name__ == "__main__":
    unittest.main()
