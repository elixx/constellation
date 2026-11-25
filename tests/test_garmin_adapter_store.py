"""Store round trip of the Garmin adapter, against a disposable database.

These run only with CONSTELLATION_TEST_MONGO=1 (CI has no store). The load is pointed at a
constellation_test_adapter_<uuid> database that is dropped afterwards; the real store is not read
or written. The warehouse is a temp file built from the registry.
"""
import contextlib
import io
import os
import sqlite3
import tempfile
import unittest
import uuid
from pathlib import Path

from adapters.garmin import load as L
from tests.test_garmin_adapter import registry_warehouse

LIVE = os.environ.get("CONSTELLATION_TEST_MONGO") == "1"
CODE = "stress_unmeasured_code"


@unittest.skipUnless(LIVE, "set CONSTELLATION_TEST_MONGO=1 to run against a disposable database on the store server")
class MirroredStressCodesTests(unittest.TestCase):
    """The store's stress codes follow the warehouse table, also when a row goes away."""

    @classmethod
    def setUpClass(cls):
        import store

        cls.db_name = "constellation_test_adapter_" + uuid.uuid4().hex
        cls.mongo = store.connect()
        cls.real_db_name, L.MONGO_DB = L.MONGO_DB, cls.db_name

    @classmethod
    def tearDownClass(cls):
        L.MONGO_DB = cls.real_db_name
        cls.mongo.drop_database(cls.db_name)
        cls.mongo.close()

    def setUp(self):
        self.assertNotEqual(L.MONGO_DB, "constellation")
        self.db = self.mongo[self.db_name]
        for name in ("observations", "events", "dimensions", "ingest_runs"):
            self.db[name].delete_many({})
        self.tmp = tempfile.TemporaryDirectory()
        self.path = (Path(self.tmp.name) / "warehouse.db").as_posix()
        con = registry_warehouse(self.path)
        con.execute("INSERT INTO stress (timestamp, value) VALUES ('2026-11-19 22:42:00.000000', 55)")
        con.executemany("INSERT INTO stress_unmeasured (timestamp, code) VALUES (?, ?)",
                        [("2026-11-19 22:45:00.000000", -1), ("2026-11-19 22:48:00.000000", -2)])
        con.commit()
        con.close()

    def tearDown(self):
        self.tmp.cleanup()

    def sql(self, *statements):
        con = sqlite3.connect(self.path)
        for s in statements:
            con.execute(s)
        con.commit()
        con.close()

    def load(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = L.main(["--db", self.path, *args])
        return code, out.getvalue()

    def slots(self, metric):
        docs = self.db.observations.find({"metric": metric}).sort("ts_utc", 1)
        return [(d["ts_utc"].strftime("%H:%M"), d["value"]) for d in docs]

    def test_the_codes_are_written_next_to_the_levels(self):
        code, out = self.load()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.slots(CODE), [("22:45", -1.0), ("22:48", -2.0)])
        self.assertEqual(self.slots("stress"), [("22:42", 55.0)])
        self.assertIn(f"{CODE}: 0 store observations removed", out)
        doc = self.db.observations.find_one({"metric": CODE})
        self.assertEqual((doc["unit"], doc["resolution"], doc["source"], doc["provenance"]["table"]),
                         ("code", "sample", "garmin", "stress_unmeasured"))

    def test_a_slot_that_gets_a_level_loses_its_code(self):
        self.assertEqual(self.load()[0], 0)
        # The next pull of the day: the 22:45 slot now has a level. The warehouse loader drops the code row.
        self.sql("DELETE FROM stress_unmeasured WHERE timestamp = '2026-11-19 22:45:00.000000'",
                 "INSERT INTO stress (timestamp, value) VALUES ('2026-11-19 22:45:00.000000', 40)")
        code, out = self.load()
        self.assertEqual(code, 0, out)
        self.assertIn(f"{CODE}: 1 store observations removed (no longer in the warehouse)", out)
        self.assertEqual(self.slots(CODE), [("22:48", -2.0)])
        self.assertEqual(self.slots("stress"), [("22:42", 55.0), ("22:45", 40.0)])
        self.assertEqual({t for t, _ in self.slots(CODE)} & {t for t, _ in self.slots("stress")}, set())

    def test_a_load_that_did_not_read_the_whole_table_removes_nothing(self):
        self.assertEqual(self.load()[0], 0)
        self.sql("DELETE FROM stress_unmeasured WHERE timestamp = '2026-11-19 22:45:00.000000'")
        for args in (("--tables", "stress"), ("--limit", "1"), ("--tables", "stress_unmeasured", "--limit", "1")):
            code, out = self.load(*args)
            self.assertEqual(code, 0, out)
            self.assertNotIn("store observations removed", out, args)
            self.assertEqual(len(self.slots(CODE)), 2, args)
        code, out = self.load("--tables", "stress_unmeasured")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.slots(CODE), [("22:48", -2.0)])

    def test_a_warehouse_without_the_table_leaves_the_stored_codes_alone(self):
        self.assertEqual(self.load()[0], 0)
        self.sql("DROP TABLE stress_unmeasured")
        code, out = self.load()
        self.assertEqual(code, 0, out)
        self.assertIn("optional table stress_unmeasured is not in this warehouse; skipped", out)
        self.assertEqual(len(self.slots(CODE)), 2)

    def test_an_emptied_table_empties_the_store(self):
        self.assertEqual(self.load()[0], 0)
        self.sql("DELETE FROM stress_unmeasured")
        code, out = self.load()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.slots(CODE), [])
        self.assertEqual(self.slots("stress"), [("22:42", 55.0)])


if __name__ == "__main__":
    unittest.main()
