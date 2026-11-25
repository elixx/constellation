"""Finding-annotation API: strict validation, guards, and disposable-database integration.

Live-Mongo tests run only with CONSTELLATION_TEST_MONGO=1 and use a fresh
constellation_test_findings_<uuid> database that they drop afterwards.
"""
import os
import unittest
import uuid

import pymongo
from fastapi.testclient import TestClient

from api.windows import WindowError

HEADERS = {"host": "127.0.0.1", "X-Constellation": "findings"}

EVIDENCE = ('{"rule":"nightly_hrv","rule_version":"nightly_hrv v3","metric":"hrv_sample_ms",'
            '"window":{"start":"2026-07-01","end":"2026-07-07"},'
            '"baseline":{"median_ms":42.5,"mad_ms":3.1},"observed":{"mean_ms":31.2}}')


def base(**over):
    body = {"id": "f_test", "evidence_key": EVIDENCE, "rule_version": "nightly_hrv v3",
            "category": "unusual", "metric": "hrv_sample_ms", "start": "2026-07-01",
            "end": "2026-07-07", "title": "HRV dip below baseline", "bookmarked": False,
            "dismissed": False, "note": "", "revision": 0}
    body.update(over)
    return body


class FindingAnnotationValidationTests(unittest.TestCase):
    def test_key_is_sha256_of_id_and_evidence(self):
        from api.finding_annotations import annotation_key
        import hashlib
        key = annotation_key("f_test", EVIDENCE)
        self.assertEqual(key, hashlib.sha256(("f_test\0" + EVIDENCE).encode()).hexdigest())
        self.assertEqual(len(key), 64)
        self.assertEqual(key, annotation_key("f_test", EVIDENCE))
        self.assertNotEqual(key, annotation_key("f_other", EVIDENCE))
        self.assertNotEqual(key, annotation_key("f_test", '{"rule":"x"}'))

    def test_normalize_accepts_a_complete_annotation_and_hashes_identity(self):
        from api.finding_annotations import annotation_key, normalize
        doc = normalize(base())
        self.assertEqual(doc["_id"], annotation_key("f_test", EVIDENCE))
        self.assertEqual(doc["subject"], "self")
        self.assertEqual(doc["note"], "")
        self.assertFalse(doc["bookmarked"])
        # Evidence that merely looks like Mongo operators is data, never executed.
        operator_evidence = '{"$where": "sleep(1000)", "$ne": null, "v": "{$gt: 1}"}'
        self.assertEqual(normalize(base(evidence_key=operator_evidence))["evidence_key"],
                         operator_evidence)

    def test_normalize_rejects_missing_and_unknown_fields(self):
        from api.finding_annotations import normalize
        for field in ("id", "evidence_key", "rule_version", "category", "metric", "start", "end",
                      "title", "bookmarked", "dismissed", "note", "revision"):
            body = base()
            del body[field]
            with self.subTest(missing=field), self.assertRaises(WindowError):
                normalize(body)
        for extra in ({"key": "spoofed"}, {"updated_at": "2026-01-01T00:00:00Z"},
                      {"subject": "other"}, {"created_at": 0}):
            with self.subTest(extra=extra), self.assertRaises(WindowError):
                normalize(base(**extra))
        with self.assertRaises(WindowError):
            normalize([])

    def test_normalize_enforces_types_bounds_dates_and_categories(self):
        from api.finding_annotations import normalize
        for change in (
            {"id": 5}, {"id": ""}, {"id": "x" * 513}, {"id": "a\nb"}, {"id": None},
            {"evidence_key": "[1,2]"}, {"evidence_key": '{"a":1'}, {"evidence_key": "null"},
            {"evidence_key": '"text"'}, {"evidence_key": ""}, {"evidence_key": 7},
            {"evidence_key": '{"v":NaN}'}, {"evidence_key": '{"v":Infinity}'},
            {"evidence_key": '{"v":-Infinity}'}, {"evidence_key": '{"v":1e400}'},
            {"evidence_key": '{"pad":"' + "x" * 33000 + '"}'},
            {"rule_version": "x" * 81}, {"rule_version": None},
            {"category": "weird"}, {"category": None}, {"category": "Unusual"},
            {"metric": "x" * 101}, {"metric": None},
            {"start": "2026-02-30"}, {"start": "20260701"}, {"start": "2026-7-1"},
            {"end": "not-a-date"}, {"end": "2026-13-01"}, {"end": None},
            {"title": "x" * 201}, {"title": None},
            {"bookmarked": "false"}, {"bookmarked": 0}, {"bookmarked": None},
            {"dismissed": 1}, {"dismissed": "true"},
            {"note": None}, {"note": 7}, {"note": "x" * 4001},
            {"revision": True}, {"revision": "0"}, {"revision": -1}, {"revision": 1.0},
            {"revision": None}, {"revision": 2 ** 63},
            {"id": "bad\ud800"}, {"note": "bad\ud800"}, {"title": "bad\ud800"},
            {"start": "2026-07-08", "end": "2026-07-01"},
        ):
            with self.subTest(change=change), self.assertRaises(WindowError):
                normalize(base(**change))


class FindingAnnotationGuardTests(unittest.TestCase):
    """Guards and bounds must reject before any store access (dead client: a store touch = 503)."""

    def test_write_guards_and_bounds_fail_before_store_access(self):
        from api.app import create_app
        mongo = pymongo.MongoClient("mongodb://127.0.0.1:9", serverSelectionTimeoutMS=100)
        try:
            with TestClient(create_app(client=mongo)) as http:
                url = "/api/finding_annotations"
                self.assertEqual(http.post(url, json=base(), headers={"host": "127.0.0.1"}).status_code, 403)
                self.assertEqual(http.post(url, json=base(), headers=dict(HEADERS, host="attacker.example")).status_code, 403)
                self.assertEqual(http.get(url, headers={"host": "attacker.example"}).status_code, 403)
                # The logbook's header value must not authorize finding writes.
                self.assertEqual(http.post(url, json=base(), headers=dict(HEADERS, **{"X-Constellation": "events"})).status_code, 403)
                cross = dict(HEADERS, origin="https://attacker.example")
                self.assertEqual(http.post(url, json=base(), headers=cross).status_code, 403)
                self.assertEqual(http.post(url, content=b"x" * 65537, headers=HEADERS).status_code, 413)
                self.assertEqual(http.post(url, content=b"invalid", headers=HEADERS).status_code, 400)
                self.assertEqual(http.post(url, json=[], headers=HEADERS).status_code, 400)
                self.assertEqual(http.post(url, json={"id": "f_partial"}, headers=HEADERS).status_code, 400)
                for cursor in ('{"$gt": ""}', "not-a-key", "abc"):
                    self.assertEqual(http.get(url, params={"cursor": cursor}, headers=HEADERS).status_code, 400)
        finally:
            mongo.close()


@unittest.skipUnless(os.environ.get("CONSTELLATION_TEST_MONGO") == "1", "live Mongo opt-in")
class FindingAnnotationRoundTripTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import store
        from api.app import create_app
        cls.mongo = store.connect()
        cls.mongo.admin.command("ping")
        cls.db_name = "constellation_test_findings_" + uuid.uuid4().hex
        cls.db = cls.mongo[cls.db_name]
        cls.http = TestClient(create_app(client=cls.mongo, database_name=cls.db_name))

    def setUp(self):
        # Each method has independent fixtures, only in this run's disposable database.
        self.assertTrue(self.db_name.startswith('constellation_test_findings_'))
        self.db.finding_annotations.delete_many({})

    @classmethod
    def tearDownClass(cls):
        cls.http.close()
        cls.mongo.drop_database(cls.db_name)
        cls.mongo.close()

    def test_create_round_trips_and_touches_only_finding_annotations(self):
        from api.finding_annotations import annotation_key
        created = self.http.post("/api/finding_annotations", json=base(), headers=HEADERS)
        self.assertEqual(created.status_code, 200, created.text)
        self.assertEqual(created.headers.get("cache-control"), "no-store")
        saved = created.json()["annotation"]
        self.assertEqual(saved["key"], annotation_key("f_test", EVIDENCE))
        self.assertEqual((saved["id"], saved["evidence_key"], saved["rule_version"]),
                         ("f_test", EVIDENCE, "nightly_hrv v3"))
        self.assertEqual((saved["category"], saved["metric"], saved["start"], saved["end"]),
                         ("unusual", "hrv_sample_ms", "2026-07-01", "2026-07-07"))
        self.assertEqual(saved["title"], "HRV dip below baseline")
        self.assertEqual((saved["bookmarked"], saved["dismissed"], saved["note"]), (False, False, ""))
        self.assertEqual(saved["revision"], 1)
        self.assertTrue(saved["updated_at"].endswith("+00:00"))
        listed = self.http.get("/api/finding_annotations", headers=HEADERS)
        self.assertEqual(listed.status_code, 200, listed.text)
        self.assertEqual(listed.headers.get("cache-control"), "no-store")
        page = listed.json()
        self.assertIn(saved, page["annotations"])  # other test methods share this disposable DB
        self.assertIsNone(page["next_cursor"])
        stored = self.db.finding_annotations.find_one({"_id": saved["key"]})
        self.assertEqual(stored["subject"], "self")
        self.assertEqual(stored["note"], "")
        # Writes touch nothing but the annotations collection: no events, logbook or field defs.
        self.assertEqual(set(self.db.list_collection_names()), {"finding_annotations"})

    def test_changed_evidence_key_is_a_distinct_annotation_and_never_transfers_notes(self):
        first = dict(base(id="f_hrv", note="worth watching", bookmarked=True),
                     evidence_key=EVIDENCE)
        second_evidence = EVIDENCE.replace('"rule_version":"nightly_hrv v3"',
                                           '"rule_version":"nightly_hrv v4"').replace(
                                           '"observed":{"mean_ms":31.2}', '"observed":{"mean_ms":30.0}')
        second = dict(base(id="f_hrv", note="", bookmarked=False, rule_version="nightly_hrv v4"),
                      evidence_key=second_evidence)
        r1 = self.http.post("/api/finding_annotations", json=first, headers=HEADERS)
        r2 = self.http.post("/api/finding_annotations", json=second, headers=HEADERS)
        self.assertEqual(r1.status_code, 200, r1.text)
        self.assertEqual(r2.status_code, 200, r2.text)
        a1, a2 = r1.json()["annotation"], r2.json()["annotation"]
        self.assertNotEqual(a1["key"], a2["key"])
        page = self.http.get("/api/finding_annotations", headers=HEADERS).json()
        keys = [a["key"] for a in page["annotations"]]
        self.assertEqual(sorted(keys), sorted([a1["key"], a2["key"]]))
        self.assertEqual(keys, sorted(keys))  # listed in opaque key order
        by_key = {a["key"]: a for a in page["annotations"]}
        self.assertEqual(by_key[a1["key"]]["note"], "worth watching")
        self.assertTrue(by_key[a1["key"]]["bookmarked"])
        self.assertEqual(by_key[a2["key"]]["note"], "")
        self.assertFalse(by_key[a2["key"]]["bookmarked"])
        self.assertEqual(self.db.finding_annotations.count_documents({}), 2)


    def test_revision_edits_conflicts_and_idempotent_retries(self):
        def post(body):
            return self.http.post("/api/finding_annotations", json=body, headers=HEADERS)

        created = post(base(id="f_rev", note="first"))
        self.assertEqual(created.status_code, 200, created.text)
        a1 = created.json()["annotation"]
        edit = base(id="f_rev", note="second", bookmarked=True, revision=1)
        edited = post(edit)
        self.assertEqual(edited.status_code, 200, edited.text)
        a2 = edited.json()["annotation"]
        self.assertEqual(a2["key"], a1["key"])  # identity (id, evidence_key) survives an edit
        self.assertEqual(a2["evidence_key"], a1["evidence_key"])
        self.assertEqual((a2["revision"], a2["note"], a2["bookmarked"]), (2, "second", True))
        self.assertGreaterEqual(a2["updated_at"], a1["updated_at"])
        self.assertEqual(self.db.finding_annotations.count_documents({"id": "f_rev"}), 1)

        # Exact retry of the applied edit is idempotent even with the outdated revision.
        retry = post(edit)
        self.assertEqual(retry.status_code, 200, retry.text)
        self.assertEqual(retry.json()["annotation"], a2)

        # A stale revision with different content must never overwrite the newer state.
        stale = post(base(id="f_rev", note="third", bookmarked=True, revision=1))
        self.assertEqual(stale.status_code, 409)
        # Retrying the original create after an edit is not an exact match either.
        self.assertEqual(post(base(id="f_rev", note="first")).status_code, 409)
        final = [a for a in self.http.get("/api/finding_annotations", headers=HEADERS).json()["annotations"]
                 if a["id"] == "f_rev"]
        self.assertEqual(final, [a2])

        # An exact create retry that matches the saved annotation stays idempotent.
        fresh = post(base(id="f_retry", note="keep"))
        self.assertEqual(fresh.status_code, 200, fresh.text)
        self.assertEqual(post(base(id="f_retry", note="keep")).json()["annotation"],
                         fresh.json()["annotation"])

        # Editing an unknown key is rejected, not silently created at that revision.
        missing = post(base(id="f_missing", revision=3))
        self.assertEqual(missing.status_code, 400)


    def test_pagination_covers_more_than_200_without_silent_truncation(self):
        import json as _json
        from api.finding_annotations import PAGE_SIZE
        for i in range(205):
            evidence = _json.dumps({"rule": "synthetic", "n": i})
            r = self.http.post("/api/finding_annotations",
                               json=base(id=f"f_page_{i:04d}", evidence_key=evidence,
                                         category="coverage", metric="steps",
                                         title=f"coverage gap {i}"),
                               headers=HEADERS)
            self.assertEqual(r.status_code, 200, r.text)
        keys, cursor, pages = [], None, 0
        while True:
            params = {"cursor": cursor} if cursor else {}
            page = self.http.get("/api/finding_annotations", params=params, headers=HEADERS)
            self.assertEqual(page.status_code, 200, page.text)
            body = page.json()
            pages += 1
            keys.extend(a["key"] for a in body["annotations"])
            if pages == 1:
                self.assertEqual(len(body["annotations"]), PAGE_SIZE)
                self.assertIsNotNone(body["next_cursor"])
            self.assertLessEqual(pages, 5)
            cursor = body["next_cursor"]
            if cursor is None:
                break
        self.assertEqual(len(keys), len(set(keys)))
        self.assertEqual(keys, sorted(keys))
        self.assertEqual(len(keys), self.db.finding_annotations.count_documents({}))
        self.assertGreaterEqual(len(keys), 205)
        # Every paged row is the complete annotation, not a truncated projection.
        sample = [a for a in self.http.get("/api/finding_annotations", headers=HEADERS).json()["annotations"]
                  if a["id"] == "f_page_0000"][0]
        self.assertEqual(sample["note"], "")

    def test_annotation_identity_metadata_is_immutable_even_with_current_revision(self):
        created = self.http.post('/api/finding_annotations', json=base(id='f_identity'), headers=HEADERS)
        self.assertEqual(created.status_code, 200, created.text)
        saved = created.json()['annotation']
        for change in ({'rule_version': 'different'}, {'category': 'coverage'}, {'metric': 'different'},
                       {'start': '2026-06-01'}, {'end': '2026-08-01'}, {'title': 'different'}):
            with self.subTest(change=change):
                response = self.http.post('/api/finding_annotations', json=base(id='f_identity', revision=1, **change), headers=HEADERS)
                self.assertEqual(response.status_code, 409, response.text)
        read = self.http.get('/api/finding_annotations', headers=HEADERS).json()['annotations']
        self.assertIn(saved, read)

    def test_operator_shaped_evidence_ids_and_cursors_stay_data(self):
        evil_evidence = '{"$where": "this.id.match(/x/)", "$ne": null, "v": {"$gt": 1}, "l": [{"$expr": 1}]}'
        evil_id = 'f_$ne|"$where"'
        r = self.http.post("/api/finding_annotations",
                           json=base(id=evil_id, evidence_key=evil_evidence,
                                     note='{"$set": {"revision": 999}}', metric="$ne"),
                           headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        saved = r.json()["annotation"]
        self.assertEqual(saved["evidence_key"], evil_evidence)
        listed = [a for a in self.http.get("/api/finding_annotations", headers=HEADERS).json()["annotations"]
                  if a["key"] == saved["key"]]
        self.assertEqual(listed, [saved])
        stored = self.db.finding_annotations.find_one({"_id": saved["key"]})
        self.assertEqual(stored["evidence_key"], evil_evidence)  # stored as text, never a query
        for bad_cursor in ('{"$gt": ""}', "$ne", "0" * 63, "g" * 64, "A" * 64):
            rejected = self.http.get("/api/finding_annotations", params={"cursor": bad_cursor},
                                     headers=HEADERS)
            self.assertEqual(rejected.status_code, 400, bad_cursor)
        # The listing is unaffected by the rejected cursors.
        self.assertIn(saved["key"],
                      [a["key"] for a in self.http.get("/api/finding_annotations", headers=HEADERS).json()["annotations"]])


if __name__ == "__main__":
    unittest.main()
