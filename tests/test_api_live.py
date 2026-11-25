"""Live-store tests for the series API.

They read the real store, so they run only with CONSTELLATION_TEST_MONGO=1. CI has no store and
skips them. Expected values are for past days, which are complete and stable.
"""
import collections
import datetime as dt
import json
import os
import sqlite3
import time
import unittest
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

import store
from api.app import create_app

LIVE = os.environ.get("CONSTELLATION_TEST_MONGO") == "1"
HOST = {"host": "127.0.0.1"}
ET = ZoneInfo("America/New_York")


@unittest.skipUnless(LIVE, "set CONSTELLATION_TEST_MONGO=1 to run against the live store")
class LiveSeriesTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.app = create_app(allowed_hosts=[])
        cls.http = TestClient(cls.app)
        cls.db = store.connect()[store.DB_NAME]

    def get(self, url):
        return self.http.get(url, headers=HOST)

    def test_health(self):
        r = self.get("/api/health")
        self.assertEqual((r.status_code, r.json()["store"]), (200, "ok"))

    def test_catalogue_has_heart_rate_and_no_position_fields(self):
        names = [m["metric"] for m in self.get("/api/metrics").json()["metrics"]]
        self.assertIn("heart_rate_bpm", names)
        self.assertFalse([n for n in names if any(k in n for k in ("lat", "long", "position"))])

    def test_raw_day_matches_the_store(self):
        p = self.get("/api/series/heart_rate_bpm?day=2026-11-03").json()
        direct = self.db.observations.count_documents({"metric": "heart_rate_bpm", "local_date": "2026-11-03"})
        self.assertEqual(len(p["points"]), direct)
        self.assertEqual(p["window"]["start"], "2026-11-03T00:00:00-05:00")

    def test_25_hour_day_returns_every_sample(self):
        p = self.get("/api/series/heart_rate_bpm?day=2026-11-01").json()
        direct = self.db.observations.count_documents({"metric": "heart_rate_bpm", "local_date": "2026-11-01"})
        self.assertEqual(len(p["points"]), direct)
        self.assertEqual(direct, 750)  # 25 hours at 2-minute cadence

    def test_hourly_buckets_keep_every_sample(self):
        p = self.get("/api/series/heart_rate_bpm?day=2026-11-03&bucket=3600").json()
        self.assertEqual(len(p["points"]), 24)
        self.assertEqual(sum(x["n"] for x in p["points"]), 720)
        self.assertTrue(all(x["t"].endswith(":00:00-05:00") for x in p["points"]))

    def test_stress_codes_fill_the_slots_that_have_no_level(self):
        """A 3-minute slot has a stress level or one of Garmin's codes, never both."""
        names = [m["metric"] for m in self.get("/api/metrics").json()["metrics"]]
        if "stress_unmeasured_code" not in names:
            self.skipTest("the store has no stress codes (the warehouse has no stress_unmeasured table)")
        codes = self.get("/api/series/stress_unmeasured_code?day=2026-11-19").json()
        levels = self.get("/api/series/stress?day=2026-11-19").json()
        self.assertEqual((codes["unit"], codes["resolution"]), ("code", "sample"))
        coded, measured = [p["t"] for p in codes["points"]], [p["t"] for p in levels["points"]]
        self.assertEqual(set(coded) & set(measured), set())
        self.assertEqual((len(coded), len(measured)), (29, 451))  # together the day's 480 slots
        self.assertEqual(collections.Counter(p["value"] for p in codes["points"]), {-1: 28, -2: 1})
        evening = self.get("/api/series/stress_unmeasured_code"
                           "?start=2026-11-19T17:45:00-05:00&end=2026-11-19T18:27:00-05:00").json()
        self.assertEqual([p["value"] for p in evening["points"]], [-1] * 14)
        hourly = self.get("/api/series/stress_unmeasured_code?day=2026-11-19&bucket=3600").json()
        self.assertEqual(sum(x["n"] for x in hourly["points"]), 29)

    def test_steps_sum_matches_the_store(self):
        p = self.get("/api/series/steps?day=2026-11-08&bucket=3600&agg=sum").json()
        total = list(self.db.observations.aggregate(
            [{"$match": {"metric": "steps", "local_date": "2026-11-08"}},
             {"$group": {"_id": None, "t": {"$sum": "$value"}}}]))[0]["t"]
        self.assertAlmostEqual(sum(x["value"] for x in p["points"]), total)

    def test_range_is_start_inclusive_and_end_exclusive(self):
        p = self.get("/api/series/heart_rate_bpm?start=2026-11-09T08:00:00-05:00&end=2026-11-09T09:00:00-05:00").json()
        s = dt.datetime(2026, 11, 9, 13, tzinfo=dt.timezone.utc)
        e = dt.datetime(2026, 11, 9, 14, tzinfo=dt.timezone.utc)
        direct = self.db.observations.count_documents({"metric": "heart_rate_bpm", "ts_utc": {"$gte": s, "$lt": e}})
        self.assertEqual(len(p["points"]), direct)

    def test_sleep_full_history_is_one_point_per_night(self):
        # Nightly series are sparse; a multi-year raw range is well inside the point cap.
        p = self.get("/api/series/sleep_total_s?start=2021-12-01T00:00:00Z&end=2027-01-01T00:00:00Z").json()
        direct = self.db.observations.count_documents({"metric": "sleep_total_s"})
        self.assertEqual(len(p["points"]), direct)
        self.assertGreater(direct, 1300)
        self.assertEqual(p["resolution"], "night")

    def test_unknown_metric_is_404(self):
        self.assertEqual(self.get("/api/series/no_such_metric?day=2026-11-03").status_code, 404)


@unittest.skipUnless(LIVE, "set CONSTELLATION_TEST_MONGO=1 to run against the live store")
class LivePageTests(unittest.TestCase):
    """Served pages against the store."""

    @classmethod
    def setUpClass(cls):
        cls.http = TestClient(create_app(allowed_hosts=[]))
        cls.db = store.connect()[store.DB_NAME]
        cls.export = Path(__file__).resolve().parents[1] / "prototype" / "constellation-chart-data.json"

    def get(self, url):
        return self.http.get(url, headers=HOST)

    def test_intraday_matches_the_export_bucket_for_bucket(self):
        if not self.export.exists():
            self.skipTest("no export built")
        exp = json.loads(self.export.read_text(encoding="utf-8"))
        first = dt.datetime.fromtimestamp(exp["intra"]["heart_rate"][0]["t"], dt.timezone.utc).astimezone(ET).date()
        day = first + dt.timedelta(days=1)  # the export window starts mid-day; take the first whole day
        lo, hi = (dt.datetime(day.year, day.month, day.day, tzinfo=ET) + dt.timedelta(days=i) for i in (0, 1))
        r = self.get(f"/api/intraday?start={day}&end={day + dt.timedelta(days=1)}").json()
        for key, s in r["series"].items():
            want = [[p["t"], p["v"]] for p in exp["intra"][key] if lo.timestamp() <= p["t"] < hi.timestamp()]
            self.assertEqual(len(s["points"]), len(want), key)
            for (t1, v1), (t2, v2) in zip(s["points"], want):
                self.assertEqual(t1, t2, key)
                self.assertAlmostEqual(v1, v2, delta=0.0051, msg=key)

    def test_one_day_of_six_series_is_under_200_ms(self):
        url = "/api/intraday?start=2026-11-05&end=2026-11-06"
        self.get(url)  # warm the connection
        t0 = time.perf_counter()
        r = self.get(url)
        elapsed = time.perf_counter() - t0
        self.assertEqual(r.status_code, 200)
        self.assertEqual(sorted(r.json()["series"]), sorted(["heart_rate", "stress", "body_battery", "respiration",
                                                             "hrv", "steps"]))
        self.assertLess(elapsed, 0.2)

    def test_a_day_twenty_back_has_intraday(self):
        last = dt.date.fromisoformat(self.get("/api/page/review").json()["data"]["intra_window"]["end"])
        day = last - dt.timedelta(days=21)
        r = self.get(f"/api/intraday?start={day}&end={day + dt.timedelta(days=1)}&keys=heart_rate,steps").json()
        self.assertGreater(len(r["series"]["heart_rate"]["points"]), 200)
        self.assertGreater(len(r["series"]["steps"]["points"]), 10)

    def test_a_day_bucket_is_the_et_day_also_on_the_25_hour_day(self):
        # bucket=86400 groups on the America/New_York calendar day. 2026-11-01 has 25 hours.
        for day in (dt.date(2026, 11, 1), dt.date(2026, 11, 9)):
            raw = self.get(f"/api/series/heart_rate_bpm?day={day}").json()["points"]
            steps = self.get(f"/api/series/steps?day={day}").json()["points"]
            r = self.get(f"/api/intraday?start={day}&end={day + dt.timedelta(days=1)}&keys=heart_rate,steps&bucket=86400").json()
            midnight = int(dt.datetime(day.year, day.month, day.day, tzinfo=ET).timestamp())
            (t, v), = r["series"]["heart_rate"]["points"]
            self.assertEqual(t, midnight, day)
            self.assertAlmostEqual(v, sum(p["value"] for p in raw) / len(raw), delta=0.011, msg=str(day))
            self.assertEqual(r["series"]["steps"]["points"], [[midnight, round(sum(p["value"] for p in steps))]], day)

    def test_the_whole_intraday_history_fits_one_request_at_two_hours(self):
        last = dt.date.fromisoformat(self.get("/api/page/review").json()["data"]["intra_window"]["end"])
        url = f"/api/intraday?start=2026-07-01&end={last}&keys=heart_rate"
        self.assertEqual(self.get(url + "&bucket=300").status_code, 413)
        pts = self.get(url + "&bucket=7200").json()["series"]["heart_rate"]["points"]
        self.assertGreater(len(pts), 1000)
        self.assertTrue(all(t % 3600 == 0 for t, _ in pts))

    def test_page_data_is_the_snapshot_plus_eight_store_days(self):
        p = self.get("/api/page/review").json()
        w = p["data"]["intra_window"]
        self.assertEqual(w["source"], "store")
        self.assertEqual((dt.date.fromisoformat(w["end"]) - dt.date.fromisoformat(w["start"])).days, 8)
        snap = json.loads((self.export.parent / "constellation-data.json").read_text(encoding="utf-8"))
        self.assertEqual(len(p["data"]["nights"]), len(snap["nights"]))
        self.assertIn("adi_parts", p["derived"])

    def test_review_stages_equal_the_warehouse_sleep_id_join_for_every_night(self):
        warehouse = Path(os.environ.get("CONSTELLATION_GARMIN_DB", "data/garmin/garmin_data.db"))
        if not warehouse.exists():
            self.skipTest("no warehouse")
        data = self.get("/api/page/review").json()["data"]
        con = sqlite3.connect(f"file:{warehouse.as_posix()}?mode=ro", uri=True)
        want = {}
        for sid, label, s, e in con.execute("SELECT sleep_id, stage_label, start_ts, end_ts FROM sleep_level "
                                            "ORDER BY start_ts"):
            want.setdefault(str(sid), []).append({"stage": label, "start": s, "end": e})
        con.close()
        self.assertEqual(data["stages_source"], "store")
        for n in data["nights"]:
            k = str(n["sleep_id"])
            self.assertEqual(data["stages"].get(k, []), want.get(k, []), n["calendar_date"])
        self.assertGreater(len(data["stages"]), 14)  # more than the export's last 14 nights


if __name__ == "__main__":
    unittest.main()
