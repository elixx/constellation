"""Garmin logbook events (hydration, nutrition, caffeine, lifestyle) and the sync-side
write policy that preserves manual edits and tombstones.

Pure tests run everywhere. LivePipelineTests additionally exercises the real
aggregation update pipeline against an isolated, randomly named constellation_test_*
database (created and dropped by the test) when CONSTELLATION_TEST_MONGO=1; it never
touches the production database.
"""
import datetime as dt
import os
import unittest
import uuid

from adapters.garmin import load as L
from adapters.garmin import registry as R
from adapters.garmin.transform import (event, join_key, key_time, local_midnight_utc,
                                       merge_logbook_event, parse_gmt)


def hydration_ev():
    return next(e for e in R.LOGBOOK_EVENTS if e.table == "hydration")


def nutrition_ev():
    return next(e for e in R.LOGBOOK_EVENTS if e.table == "nutrition_daily")


def incoming_event(kind="hydration", ml=250.0, run="run2", ts="2026-11-09 13:02:00"):
    t = parse_gmt(ts)
    payload = {"ml": ml} if kind == "hydration" else {"calories": ml}
    return event(kind, t, payload, join_key([key_time(t), "k1"]),
                 {"table": kind, "transform": "direct", "run": run}, logbook=True)


class RegistryLogbookTests(unittest.TestCase):
    def test_hydration_logbook_spec(self):
        e = hydration_ev()
        self.assertEqual(e.kind, "hydration")
        self.assertEqual(e.time, "timestamp")
        self.assertEqual(e.time_kind, "gmt")
        self.assertEqual(e.payload, (("value_ml", "ml"),))
        self.assertEqual(e.where, "value_ml IS NOT NULL")
        self.assertTrue(e.logbook)

    def test_hydration_key_is_unique_per_row(self):
        self.assertEqual(hydration_ev().key, ("timestamp", "calendar_date", "entry_type", "unit"))

    def test_nutrition_logbook_spec(self):
        e = nutrition_ev()
        self.assertEqual(e.kind, "nutrition")
        self.assertEqual(e.time, "calendar_date")
        self.assertEqual(e.time_kind, "date")
        self.assertEqual(e.payload, ("calories",))
        self.assertEqual(e.where, "calories > 0")
        self.assertEqual(e.key, ("calendar_date",))
        self.assertTrue(e.logbook)

    def test_existing_kinds_are_flagged_logbook(self):
        self.assertTrue(R.CAFFEINE.logbook)
        self.assertTrue(R.LIFESTYLE_LOG.logbook)
        self.assertFalse(R.ACTIVITY.logbook)
        self.assertFalse(R.SLEEP_LEVEL.logbook)

    def test_no_new_warehouse_tables(self):
        # The logbook events reuse tables that already feed observations. The in-scope tables beyond
        # the first 42 are nap and stress_unmeasured, which the Garmin workspace's own
        # loaders write; neither belongs to the logbook.
        self.assertTrue({e.table for e in R.LOGBOOK_EVENTS} <= {s.table for s in R.WIDE})
        self.assertEqual(len(R.in_scope_tables()), 44)

    def test_caffeine_payload_stays_raw_units(self):
        names = {p[1] if isinstance(p, tuple) else p for p in R.CAFFEINE.payload}
        self.assertIn("amount", names)
        self.assertIn("sub_type_name", names)
        self.assertNotIn("mg", names)

    def test_lifestyle_payload_keeps_raw_scale_fields(self):
        names = {p[1] if isinstance(p, tuple) else p for p in R.LIFESTYLE_LOG.payload}
        self.assertIn("amount", names)
        self.assertIn("measurement_type", names)
        self.assertIn("details_json", names)


class EventShapeTests(unittest.TestCase):
    def test_logbook_event_document(self):
        t = parse_gmt("2026-11-09 13:02:00")
        e = event("hydration", t, {"ml": 250.0}, "k", {"table": "hydration"}, logbook=True)
        self.assertEqual(e["_id"], "garmin|event|hydration|k")
        self.assertEqual(e["status"], "confirmed")
        self.assertIs(e["logbook"], True)
        self.assertEqual(e["source"], "garmin")
        self.assertEqual(e["tags"], ["hydration"])
        self.assertEqual(e["local_date"], "2026-11-09")

    def test_plain_event_document_is_unchanged(self):
        t = parse_gmt("2026-11-09 13:02:00")
        e = event("activity", t, {"average_hr": 94.0}, "k", {"table": "activity"})
        self.assertNotIn("status", e)
        self.assertNotIn("logbook", e)

    def test_caffeine_event_id_is_stable_and_raw(self):
        t = parse_gmt("2026-11-08 09:17:00")
        key = join_key([key_time(t), "Coffee"])
        e = event("caffeine", t, {"behaviour_name": "Coffee", "sub_type_name": "coffee",
                                  "amount": 1.0}, key, {"table": "caffeine"}, logbook=True)
        self.assertEqual(e["_id"], f"garmin|event|caffeine|{key}")
        self.assertEqual(e["payload"]["amount"], 1.0)
        self.assertNotIn("mg", e["payload"])
        self.assertEqual(e["status"], "confirmed")


class MergePolicyTests(unittest.TestCase):
    def edited_existing(self):
        inc = incoming_event(run="run1")
        old = dict(inc)
        old.update(manual_edited=True, revision=3, extra={"mood": "ok"},
                   updated_at=parse_gmt("2026-11-09 14:00:00"),
                   payload={"note": "half a mug", "garmin_original": inc["payload"]})
        return old

    def test_upsert_inserts_incoming_without_revision(self):
        inc = incoming_event()
        merged = merge_logbook_event(None, inc)
        self.assertEqual(merged, inc)
        self.assertNotIn("revision", merged)

    def test_untouched_identical_content_gets_no_revision_bump(self):
        inc = incoming_event(run="run2")
        old = incoming_event(run="run1")  # same content, older run
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged, inc)
        self.assertNotIn("revision", merged)

    def test_untouched_changed_content_bumps_revision(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = incoming_event(ml=250.0, run="run1")
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["payload"], {"ml": 300.0})
        self.assertEqual(merged["revision"], 1)  # legacy doc without revision
        self.assertEqual(merged["provenance"]["run"], "run2")

    def test_legacy_doc_without_status_gains_status_and_revision(self):
        inc = incoming_event(run="run2")
        old = incoming_event(run="run1")
        del old["status"]
        del old["logbook"]
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["status"], "confirmed")
        self.assertIs(merged["logbook"], True)
        self.assertEqual(merged["revision"], 1)

    def test_untouched_changed_content_increments_existing_revision(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = incoming_event(ml=250.0, run="run1")
        old["revision"] = 4
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["revision"], 5)

    def test_manual_edit_is_preserved_with_garmin_latest(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = self.edited_existing()
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["payload"]["note"], "half a mug")
        self.assertEqual(merged["payload"]["garmin_original"], old["payload"]["garmin_original"])
        self.assertEqual(merged["payload"]["garmin_latest"], inc["payload"])
        self.assertEqual(merged["ts_utc"], old["ts_utc"])
        self.assertEqual(merged["kind"], old["kind"])
        self.assertEqual(merged["tags"], old["tags"])
        self.assertEqual(merged["status"], old["status"])
        self.assertEqual(merged["extra"], {"mood": "ok"})
        self.assertEqual(merged["revision"], 3)  # no bump: vendor snapshot is server-owned
        self.assertTrue(merged["manual_edited"])
        self.assertEqual(merged["provenance"]["run"], "run2")

    def test_manual_edit_replaces_stale_garmin_latest(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = self.edited_existing()
        old["payload"]["garmin_latest"] = {"ml": 260.0}
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["payload"]["garmin_latest"], inc["payload"])

    def test_tombstone_is_never_resurrected(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = self.edited_existing()
        old["deleted_at"] = parse_gmt("2026-11-09 15:00:00")
        merged = merge_logbook_event(old, inc)
        self.assertEqual(merged["deleted_at"], old["deleted_at"])
        self.assertEqual(merged["payload"], old["payload"])
        self.assertEqual(merged["revision"], 3)
        self.assertEqual(merged["provenance"]["run"], "run2")


class PipelineStructureTests(unittest.TestCase):
    def pipeline(self):
        from adapters.garmin.transform import logbook_merge_pipeline
        return logbook_merge_pipeline(incoming_event())

    def test_single_set_stage_with_unconditional_vendor_fields(self):
        p = self.pipeline()
        self.assertEqual(len(p), 1)
        s = p[0]["$set"]
        self.assertEqual(s["provenance"]["$literal"]["run"], "run2")
        self.assertIs(s["logbook"], True)
        self.assertEqual(s["source"], {"$literal": "garmin"})
        self.assertEqual(s["subject"], {"$literal": "self"})

    def test_guards_read_manual_edited_and_deleted_at(self):
        s = self.pipeline()[0]["$set"]
        held = s["kind"]["$cond"][0]
        edited = {"$eq": [{"$ifNull": ["$manual_edited", False]}, True]}
        deleted = {"$ne": [{"$ifNull": ["$deleted_at", None]}, None]}
        self.assertEqual(held, {"$or": [edited, deleted]})

    def test_user_fields_keep_existing_when_held(self):
        inc = incoming_event()
        from adapters.garmin.transform import logbook_merge_pipeline
        s = logbook_merge_pipeline(inc)[0]["$set"]
        for f in ("kind", "ts_utc", "local_date", "tags", "status"):
            cond = s[f]["$cond"]
            self.assertEqual(cond[1], f"${f}", f)
            self.assertEqual(cond[2], {"$literal": inc[f]}, f)

    def test_payload_branches(self):
        s = self.pipeline()[0]["$set"]
        outer = s["payload"]["$cond"]
        self.assertEqual(outer[1], "$payload")  # tombstone keeps payload
        inner = outer[2]["$cond"]
        self.assertEqual(inner[1]["$mergeObjects"],
                         ["$payload", {"$literal": {"garmin_latest": incoming_event()["payload"]}}])
        self.assertEqual(inner[2], {"$literal": incoming_event()["payload"]})

    def test_revision_bump_only_when_existing_untouched_doc_changed(self):
        s = self.pipeline()[0]["$set"]
        cond = s["revision"]["$cond"]
        # skip when the doc is new, user-held, or content is unchanged
        self.assertIn("$or", cond[0])
        self.assertEqual(cond[1], "$revision")
        self.assertEqual(cond[2]["$add"][1], 1)
        self.assertEqual(cond[2]["$add"][0], {"$ifNull": ["$revision", 0]})


class WriterRoutingTests(unittest.TestCase):
    def test_only_garmin_logbook_events_merge(self):
        self.assertTrue(L.is_logbook_event("events", incoming_event()))
        plain = event("activity", parse_gmt("2026-11-09 13:02:00"), {}, "k", {})
        self.assertFalse(L.is_logbook_event("events", plain))
        manual = dict(incoming_event(), source="manual")
        self.assertFalse(L.is_logbook_event("events", manual))
        self.assertFalse(L.is_logbook_event("observations", incoming_event()))


class BuilderTests(unittest.TestCase):
    def setUp(self):
        import sqlite3
        self.con = sqlite3.connect(":memory:")
        self.con.row_factory = sqlite3.Row
        self.con.executescript("""
            CREATE TABLE hydration (user_id TEXT, calendar_date TEXT, timestamp TEXT,
                                    value_ml REAL, goal_ml REAL, unit TEXT, entry_type TEXT);
            CREATE TABLE nutrition_daily (user_id TEXT, calendar_date TEXT, calories REAL,
                                          protein_g REAL, carbs_g REAL, fat_g REAL,
                                          goal_calories REAL, adjusted_goal_calories REAL,
                                          calories_pct REAL);
        """)
        self.stats = lambda: {"rows": 0, "docs": 0, "skipped": {}}

    def test_hydration_events_skip_unknown_ml(self):
        self.con.executemany(
            "INSERT INTO hydration VALUES (?,?,?,?,?,?,?)",
            [("u", "2026-11-08", "2026-11-08 13:02:00", 250.0, 3000.0, "ml", "ALL_DATA"),
             ("u", "2026-11-09", "2026-11-09 12:00:00", None, 3000.0, "ml", "DAILY_STATS"),
             ("u", "2026-11-09", "2026-11-09 13:00:00", 120.0, 3000.0, "ml", "ALL_DATA")])
        st = self.stats()
        docs = list(L.event_docs(self.con, hydration_ev(), "run1", st, 0))
        self.assertEqual(len(docs), 2)
        self.assertEqual(st["docs"], 2)
        doc = docs[0][1]
        self.assertEqual(doc["kind"], "hydration")
        self.assertEqual(doc["payload"], {"ml": 250.0})
        self.assertEqual(doc["status"], "confirmed")
        self.assertIs(doc["logbook"], True)
        self.assertEqual(doc["_id"], "garmin|event|hydration|"
                         + join_key([key_time(parse_gmt("2026-11-08 13:02:00")),
                                     "2026-11-08 13:02:00", "2026-11-08", "ALL_DATA", "ml"]))

    def test_nutrition_events_positive_calories_only(self):
        self.con.executemany(
            "INSERT INTO nutrition_daily (user_id, calendar_date, calories) VALUES (?,?,?)",
            [("u", "2026-11-07", 2100.0), ("u", "2026-11-08", 0.0), ("u", "2026-11-09", None)])
        st = self.stats()
        docs = list(L.event_docs(self.con, nutrition_ev(), "run1", st, 0))
        self.assertEqual(len(docs), 1)
        self.assertEqual(docs[0][1]["kind"], "nutrition")
        self.assertEqual(docs[0][1]["payload"], {"calories": 2100.0})
        self.assertEqual(docs[0][1]["ts_utc"], local_midnight_utc("2026-11-07"))
        self.assertEqual(docs[0][1]["local_date"], "2026-11-07")

    def test_expected_counts_sum_both_families(self):
        from unittest.mock import patch
        self.con.executemany(
            "INSERT INTO hydration (user_id, calendar_date, timestamp, value_ml, goal_ml, unit, entry_type) "
            "VALUES (?,?,?,?,?,?,?)",
            [("u", "2026-11-08", "2026-11-08 13:02:00", 250.0, 3000.0, "ml", "ALL_DATA"),
             ("u", "2026-11-09", "2026-11-09 12:00:00", None, 3000.0, "ml", "DAILY_STATS")])
        self.con.execute("INSERT INTO nutrition_daily (user_id, calendar_date, calories) "
                         "VALUES ('u','2026-11-07',2100.0)")
        with patch.object(R, "WIDE", (R.HYDRATION, R.NUTRITION_DAILY)), \
             patch.object(R, "EVENTS", ()), patch.object(R, "LONG", ()), \
             patch.object(R, "DIMENSIONS", ()):
            exp = L.expected_counts(self.con, 0)
        # observations: value_ml(1) + goal_ml(2) + calories(1); logbook events: ml known(1) + positive(1)
        self.assertEqual(exp["hydration"], 3 + 1)
        self.assertEqual(exp["nutrition_daily"], 1 + 1)


@unittest.skipUnless(os.environ.get("CONSTELLATION_TEST_MONGO") == "1",
                     "set CONSTELLATION_TEST_MONGO=1 to run against an isolated test database")
class LivePipelineTests(unittest.TestCase):
    """The real pipeline against a random constellation_test_* database (created and dropped)."""

    @classmethod
    def setUpClass(cls):
        import pymongo
        from store import MONGO_URI
        cls.client = pymongo.MongoClient(MONGO_URI, serverSelectionTimeoutMS=8000, tz_aware=True)
        cls.server_version = tuple(int(x) for x in cls.client.server_info()["version"].split(".")[:2])
        assert cls.server_version >= (4, 2), "update pipelines need MongoDB >= 4.2"
        cls.db = cls.client[f"constellation_test_lifestyle_{uuid.uuid4().hex}"]

    @classmethod
    def tearDownClass(cls):
        cls.client.drop_database(cls.db.name)
        cls.client.close()

    def setUp(self):
        self.db.events.delete_many({})  # every test starts from an empty events collection

    def apply(self, existing, incoming):
        from adapters.garmin.transform import logbook_merge_pipeline
        if existing is not None:
            self.db.events.insert_one(existing)
        res = self.db.events.update_one({"_id": incoming["_id"]},
                                        logbook_merge_pipeline(incoming), upsert=True)
        doc = self.db.events.find_one({"_id": incoming["_id"]})
        return doc, res

    def test_source_strings_are_literals_not_aggregation_field_references(self):
        inc = incoming_event(run="$source_run")
        inc["payload"]["notes"] = "$keep_this_text"
        doc, _ = self.apply(None, inc)
        self.assertEqual(doc, merge_logbook_event(None, inc))

    def test_upsert(self):
        inc = incoming_event()
        doc, res = self.apply(None, inc)
        self.assertEqual(res.upserted_id, inc["_id"])
        self.assertEqual(doc, merge_logbook_event(None, inc))

    def test_untouched_identical(self):
        inc = incoming_event(run="run2")
        old = incoming_event(run="run1")
        doc, _ = self.apply(old, inc)
        self.assertEqual(doc, merge_logbook_event(old, inc))
        self.assertNotIn("revision", doc)

    def test_untouched_changed_bumps_revision(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = incoming_event(ml=250.0, run="run1")
        doc, _ = self.apply(old, inc)
        self.assertEqual(doc, merge_logbook_event(old, inc))
        self.assertEqual(doc["revision"], 1)

    def test_legacy_doc_without_status_gains_it_and_bumps_revision(self):
        # docs written before logbook fields existed: additive migration on first sync
        inc = incoming_event(run="run2")
        old = incoming_event(run="run1")
        del old["status"]
        del old["logbook"]
        doc, _ = self.apply(old, inc)
        self.assertEqual(doc, merge_logbook_event(old, inc))
        self.assertEqual(doc["status"], "confirmed")
        self.assertIs(doc["logbook"], True)
        self.assertEqual(doc["revision"], 1)

    def test_manual_edit_preserved(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = MergePolicyTests().edited_existing()
        doc, _ = self.apply(old, inc)
        expected = merge_logbook_event(old, inc)
        self.assertEqual(doc, expected)
        self.assertEqual(doc["payload"]["garmin_latest"], inc["payload"])
        self.assertEqual(doc["revision"], 3)

    def test_tombstone_preserved(self):
        inc = incoming_event(ml=300.0, run="run2")
        old = MergePolicyTests().edited_existing()
        old["deleted_at"] = parse_gmt("2026-11-09 15:00:00")
        doc, _ = self.apply(old, inc)
        self.assertEqual(doc, merge_logbook_event(old, inc))
        self.assertIn("deleted_at", doc)

    def test_bulk_update_one_pipeline(self):
        import pymongo
        from adapters.garmin.transform import logbook_merge_pipeline
        inc = incoming_event()
        ops = [pymongo.UpdateOne({"_id": inc["_id"]}, logbook_merge_pipeline(inc), upsert=True)]
        res = self.db.events.bulk_write(ops, ordered=False)
        self.assertEqual(res.upserted_count, 1)
        self.assertEqual(self.db.events.count_documents({"_id": inc["_id"]}), 1)


if __name__ == "__main__":
    unittest.main()
