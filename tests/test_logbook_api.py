"""Logbook API integration: uses only a fresh, disposable database when explicitly enabled."""
import os
import unittest
import uuid

from fastapi.testclient import TestClient

import store
from api.app import create_app
from api.logbook import normalize
from api.windows import WindowError

import pymongo

HEADERS = {"host": "127.0.0.1", "X-Constellation": "events"}


class LogbookValidationTests(unittest.TestCase):
    def test_rejects_malformed_sources_statuses_and_nested_operators(self):
        base = {"id": "e_bad", "kind": "note", "ts_local": "2026-07-01T12:00", "payload": {"notes": "fixture"}}
        for change in ({"source": []}, {"status": []}, {"payload": {"nested": {"$set": 2}}},
                       {"ts_local": "2026-03-08T02:30"}, {"local_date": "2026-07-02"},
                       {"ts_local": "2099-01-01T12:00"}, {"payload": {}}, {"payload": {"v": float("nan")}}):
            with self.subTest(change=change), self.assertRaises(WindowError):
                normalize(dict(base, **change))

    def test_write_guards_and_bounds_fail_before_store_access(self):
        mongo = pymongo.MongoClient("mongodb://127.0.0.1:9", serverSelectionTimeoutMS=100)
        try:
            with TestClient(create_app(client=mongo)) as http:
                for url in ("/api/events", "/api/events/import", "/api/field_defs"):
                    self.assertEqual(http.post(url, json={}, headers={"host": "127.0.0.1"}).status_code, 403)
                    headers = dict(HEADERS, origin="https://attacker.example")
                    self.assertEqual(http.post(url, json={}, headers=headers).status_code, 403)
                self.assertEqual(http.post("/api/events", content="x" * 65537, headers=HEADERS).status_code, 413)
                self.assertEqual(http.post("/api/events", content="invalid", headers=HEADERS).status_code, 400)
                self.assertEqual(http.post("/api/events", json=[], headers=HEADERS).status_code, 400)
                self.assertEqual(http.post("/api/field_defs", json={"key": "bad", "type": []}, headers=HEADERS).status_code, 400)
                self.assertEqual(http.get("/api/events?date=2026-02-30", headers=HEADERS).status_code, 400)
                self.assertEqual(http.get("/api/events", headers=dict(HEADERS, host="attacker.example")).status_code, 403)
        finally:
            mongo.close()


@unittest.skipUnless(os.environ.get("CONSTELLATION_TEST_MONGO") == "1", "live Mongo opt-in")
class LogbookRoundTripTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mongo = store.connect()
        cls.mongo.admin.command("ping")
        cls.db_name = "constellation_test_logbook_" + uuid.uuid4().hex
        cls.db = cls.mongo[cls.db_name]
        cls.http = TestClient(create_app(client=cls.mongo, database_name=cls.db_name))

    @classmethod
    def tearDownClass(cls):
        cls.http.close()
        cls.mongo.drop_database(cls.db_name)
        cls.mongo.close()

    def test_backdated_note_round_trips_and_retry_is_idempotent(self):
        event = {"id": "e_roundtrip", "kind": "note", "ts_local": "2026-07-01T23:50",
                 "payload": {"notes": "API test fixture"}, "source": "manual", "status": "confirmed"}
        first = self.http.post("/api/events", json=event, headers=HEADERS)
        self.assertEqual(first.status_code, 200, first.text)
        saved = first.json()["event"]
        self.assertEqual(saved["ts_utc"], "2026-07-02T03:50:00+00:00")
        self.assertEqual(saved["local_date"], "2026-07-01")
        self.assertEqual(saved["revision"], 1)
        again = self.http.post("/api/events", json=event, headers=HEADERS)
        self.assertEqual(again.status_code, 200, again.text)
        self.assertEqual(again.json()["event"]["revision"], 1)
        read = self.http.get("/api/events?date=2026-07-01", headers=HEADERS)
        self.assertEqual(read.status_code, 200, read.text)
        self.assertEqual(read.headers.get("cache-control"), "no-store")
        self.assertEqual([e["id"] for e in read.json()["events"]], ["e_roundtrip"])
        self.assertEqual(self.db.events.count_documents({"_id": "e_roundtrip"}), 1)


    def test_inferred_confirmation_and_stale_edit_conflict(self):
        event = {"id": "e_inferred", "kind": "symptom", "ts_local": "2026-07-03T10:00",
                 "payload": {"changes": {"spasticity": {"regions": {"legs_feet": "worse", "hands_arms": "better"}}}},
                 "source": "assistant"}
        saved = self.http.post("/api/events", json=event, headers=HEADERS).json()["event"]
        self.assertEqual(saved["status"], "inferred")
        saved["status"] = "confirmed"
        edited = self.http.post("/api/events", json=saved, headers=HEADERS)
        self.assertEqual(edited.status_code, 200, edited.text)
        self.assertEqual(edited.json()["event"]["source"], "assistant")
        self.assertEqual(edited.json()["event"]["revision"], 2)
        stale = self.http.post("/api/events", json=saved, headers=HEADERS)
        self.assertEqual(stale.status_code, 409)
        # Retrying a confirmed edit after an ambiguous timeout is safe and does not regress it.
        read = self.http.get("/api/events?date=2026-07-03", headers=HEADERS).json()["events"]
        self.assertEqual(read[0]["status"], "confirmed")

    def test_encoded_slash_in_an_event_id_can_be_deleted(self):
        event = {"id": "e_fixture/part", "kind": "note", "ts_local": "2026-07-04T10:00",
                 "payload": {"notes": "synthetic fixture"}}
        self.assertEqual(self.http.post("/api/events", json=event, headers=HEADERS).status_code, 200)
        self.assertEqual(self.http.delete("/api/events/e_fixture%2Fpart?revision=1", headers=HEADERS).status_code, 200)

    def test_soft_delete_is_reversible_and_revision_guarded(self):
        event = {"id": "e_delete", "kind": "note", "ts_local": "2026-07-04T10:00",
                 "payload": {"notes": "delete fixture"}}
        self.assertEqual(self.http.post("/api/events", json=event, headers=HEADERS).status_code, 200)
        url = "/api/events/e_delete?revision=1"
        self.assertEqual(self.http.delete(url, headers=HEADERS).status_code, 200)
        self.assertTrue(self.db.events.find_one({"_id": "e_delete"}).get("deleted_at"))
        self.assertEqual(self.http.get("/api/events?date=2026-07-04", headers=HEADERS).json()["events"], [])
        self.assertEqual(self.http.post("/api/events", json=event, headers=HEADERS).status_code, 409)


    def test_import_retry_never_overwrites_an_edit_or_resurrects_a_delete(self):
        event = {"id": "e_import", "kind": "note", "ts_local": "2026-07-05T12:00",
                 "payload": {"notes": "old browser copy"}, "source": "web"}
        url = "/api/events/import"
        r = self.http.post(url, json={"events": [event]}, headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        saved = r.json()["events"][0]
        self.assertEqual(saved["source"], "manual")
        saved["payload"]["notes"] = "new server edit"
        edit = self.http.post("/api/events", json=saved, headers=HEADERS).json()["event"]
        retry = self.http.post(url, json={"events": [event]}, headers=HEADERS)
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json()["events"][0]["payload"]["notes"], "new server edit")
        self.http.delete("/api/events/e_import?revision=" + str(edit["revision"]), headers=HEADERS)
        retry = self.http.post(url, json={"events": [event]}, headers=HEADERS)
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json()["events"], [])
        self.assertEqual(retry.json()["imported"], 0)


    def test_custom_field_definitions_persist_without_overwriting_existing(self):
        field = {"key": "custom.test_value", "label": "Test value", "type": "number", "unit": "test", "kinds": ["custom"]}
        r = self.http.post("/api/field_defs", json=field, headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        listed = self.http.get("/api/field_defs", headers=HEADERS)
        self.assertIn(field, listed.json()["field_defs"])
        again = self.http.post("/api/field_defs", json=dict(field, label="stale browser label"), headers=HEADERS)
        self.assertEqual(again.status_code, 200, again.text)
        self.assertEqual(again.json()["field"], field)
        self.assertEqual(self.db.field_defs.count_documents({"name": field["key"]}), 1)


    def test_pagination_excludes_source_telemetry_and_never_loses_rows(self):
        from datetime import datetime, timezone
        stamp = datetime(2026, 7, 6, 16, tzinfo=timezone.utc)
        docs = [{"_id": f"e_page_{i:04d}", "subject": "self", "kind": "note", "ts_utc": stamp,
                 "local_date": "2026-07-06", "source": "manual", "payload": {"notes": "pagination fixture"}}
                for i in range(503)]
        self.db.events.insert_many(docs + [dict(docs[0], _id="e_sleep_fixture", kind="sleep_stage")])
        page = self.http.get("/api/events?date=2026-07-06", headers=HEADERS).json()
        self.assertEqual(len(page["events"]), 500)
        self.assertIsNotNone(page["next_cursor"])
        next_page = self.http.get("/api/events", params={"date": "2026-07-06", "cursor": page["next_cursor"]}, headers=HEADERS).json()
        self.assertIsNone(next_page["next_cursor"])
        ids = [e["id"] for e in page["events"] + next_page["events"]]
        self.assertEqual(len(ids), 503)
        self.assertEqual(len(set(ids)), 503)

    def test_garmin_edit_preserves_provenance_original_and_source(self):
        from datetime import datetime, timezone
        original = {"amount": 2, "sub_type_name": "COFFEE"}
        self.db.events.insert_one({"_id": "garmin|event|caffeine|fixture", "subject": "self", "kind": "caffeine",
                                   "ts_utc": datetime(2026, 7, 7, 16, tzinfo=timezone.utc), "local_date": "2026-07-07",
                                   "payload": original, "source": "garmin", "provenance": {"table": "caffeine"}})
        saved = self.http.get("/api/events?date=2026-07-07", headers=HEADERS).json()["events"][0]
        saved["payload"]["amount"] = 3
        r = self.http.post("/api/events", json=saved, headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        actual = self.db.events.find_one({"_id": saved["id"]})
        self.assertEqual(actual["source"], "garmin")
        self.assertTrue(actual["manual_edited"])
        self.assertEqual(actual["provenance"], {"table": "caffeine"})
        self.assertEqual(actual["payload"]["garmin_original"], original)
        # Changing origin after the fact cannot turn a manual entry into a Garmin entry.
        spoof = dict(r.json()["event"], source="assistant", status="inferred")
        self.assertEqual(self.http.post("/api/events", json=spoof, headers=HEADERS).status_code, 400)


    def test_assistant_cannot_create_an_already_confirmed_entry(self):
        body = {"id": "e_skip_review", "kind": "note", "ts_local": "2026-07-08T12:00",
                "source": "assistant", "status": "confirmed", "payload": {"notes": "synthetic fixture"}}
        for change in ({}, {"revision": 1}):
            r = self.http.post("/api/events", json=dict(body, **change), headers=HEADERS)
            self.assertEqual(r.status_code, 400, r.text)
        self.assertIsNone(self.db.events.find_one({"_id": body["id"]}))

    def test_manual_import_cannot_take_an_adapter_identity(self):
        body = {"id": "garmin|event|caffeine|namespace_fixture", "kind": "note", "ts_local": "2026-07-08T12:00",
                "source": "web", "payload": {"notes": "synthetic fixture"}}
        self.assertEqual(self.http.post("/api/events", json=body, headers=HEADERS).status_code, 400)
        self.assertEqual(self.http.post("/api/events/import", json={"events": [body]}, headers=HEADERS).status_code, 400)
        self.assertIsNone(self.db.events.find_one({"_id": body["id"]}))

    def test_submillisecond_create_response_matches_store_and_retries(self):
        body = {"id": "e_microseconds", "kind": "note", "ts_utc": "2026-07-08T16:00:00.123456+00:00",
                "payload": {"notes": "synthetic fixture"}}
        r = self.http.post("/api/events", json=body, headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(r.json()["event"]["ts_utc"], "2026-07-08T16:00:00.123000+00:00")
        retry = self.http.post("/api/events", json=body, headers=HEADERS)
        self.assertEqual(retry.status_code, 200, retry.text)
        read = self.http.get("/api/events?date=2026-07-08", headers=HEADERS).json()["events"]
        self.assertEqual(read, [r.json()["event"]])


if __name__ == "__main__":
    unittest.main()
