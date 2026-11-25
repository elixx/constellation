"""Served pages without a database: shells, payloads, intraday validation, Refresh guards.

A fake store stands in where a request needs data; store-backed checks are in tests/test_api_live.py.
"""
import datetime as dt
import json
import os
import tempfile
import time
import unittest
from pathlib import Path

import pymongo
from fastapi.testclient import TestClient

from api import pages
from api.app import create_app

HOST = {"host": "127.0.0.1:8765"}
UTC = dt.timezone.utc


class FakeJob:
    def __init__(self):
        self.started = 0

    def status(self):
        return {"run": 0, "state": "idle"}

    def start(self):
        self.started += 1
        return self.started, True


class FakeObservations:
    """Answers the two calls page data makes: the newest heart-rate sample and bucket aggregations."""

    def __init__(self, last, rows_by_metric):
        self.last, self.rows = last, rows_by_metric

    def find_one(self, flt, proj=None, sort=None):
        return {"ts_utc": self.last}

    def aggregate(self, pipeline):
        self.pipelines = getattr(self, "pipelines", []) + [pipeline]
        return iter(self.rows.get(pipeline[0]["$match"]["metric"], []))


class FakeCursor:
    def __init__(self, docs):
        self.docs = list(docs)

    def sort(self, *a, **k):
        return self

    def __iter__(self):
        return iter(self.docs)


class FakeEvents:
    """Answers the sleep-stage query: events whose ts_utc is inside the filter's range."""

    def __init__(self, docs):
        self.docs = docs

    def find(self, flt, proj=None):
        lo, hi = flt["ts_utc"]["$gte"], flt["ts_utc"]["$lt"]
        return FakeCursor(d for d in self.docs if d["kind"] == flt["kind"] and lo <= d["ts_utc"] < hi)


class FakeClient:
    def __init__(self, observations, events=None):
        self.db = type("DB", (), {"observations": observations, "events": events or FakeEvents([])})()

    def __getitem__(self, name):
        return self.db


def unreachable():
    return pymongo.MongoClient("mongodb://127.0.0.1:9/?directConnection=true",
                               serverSelectionTimeoutMS=200, connectTimeoutMS=200)


def write_snapshot(d):
    d = Path(d)
    night = {"sleep_id": 7, "calendar_date": "2026-11-09", "start_ts": "2026-11-09 03:00:00.000000",
             "end_ts": "2026-11-09 07:00:00.000000"}
    (d / "constellation-data.json").write_text(json.dumps({"generated_at": "2026-11-09T21:00:00", "nights": [night],
                                                           "stages": {"7": []}}))
    (d / "constellation-chart-data.json").write_text(json.dumps({"generated_at": "2026-11-09T21:00:00", "nights": [1]}))
    (d / "constellation-derived.json").write_text(json.dumps({"generated_at": "x", "defs": [], "daily": {}, "adi_parts": {},
                                                              "flags": {}, "findings": [], "agent_sources": {}}))


class DeferScriptsTests(unittest.TestCase):
    def test_only_html_level_script_tags_change(self):
        html = '<p>x</p><script>// a "<script>" in a comment\nlet a = "<script>";</script><div></div><script>b()</script>'
        out, n = pages.defer_scripts(html)
        self.assertEqual(n, 2)
        self.assertEqual(out.count(pages.DEFERRED), 2)
        self.assertIn('// a "<script>" in a comment', out)
        self.assertIn('let a = "<script>";', out)

    def test_unterminated_script_is_an_error(self):
        with self.assertRaises(ValueError):
            pages.defer_scripts("<script>never closed")


class ShellTests(unittest.TestCase):
    def test_data_block_becomes_the_loader_and_later_scripts_are_deferred(self):
        tpl = ('<head></head><script>/*__LWC__*/</script><script>\n    const DATA = null; //__DATA__\n'
               '    const DERIVED = null; //__DERIVED__\n  </script><script>run()</script>')
        out = pages.served_shell(tpl, "chart")
        self.assertNotIn("__DATA__", out)
        self.assertNotIn("__LWC__", out)
        self.assertIn('<script src="/assets/lightweight-charts.js"></script>', out)
        self.assertIn('fetch("/api/page/chart"', out)
        self.assertIn(pages.DEFERRED + "run()</script>", out)
        self.assertLess(out.index("window.CONSTELLATION_SERVED"), out.index(pages.DEFERRED))

    def test_a_template_without_the_placeholder_is_an_error(self):
        with self.assertRaises(ValueError):
            pages.served_shell("<script>x()</script>", "review")

    def test_the_real_templates_render(self):
        for page in ("review", "chart"):
            html = pages.render_shell(page)
            self.assertNotIn("//__DATA__", html, page)
            self.assertIn("window.CONSTELLATION_SERVED = true", html, page)
            self.assertIn("window.CONSTELLATION_LOGBOOK_API = true", html, page)
            # The page scripts and refresh.js, deferred; only the loader runs on parse. The review page
            # also has the analyst's own blocks (the panel; the registry and two describer files; the insights
            # bundle), so an error in one can't stop the others.
            self.assertEqual(html.count(pages.DEFERRED), {"review": 7, "chart": 2}[page], page)
        self.assertIn("/assets/lightweight-charts.js", pages.render_shell("chart"))


class ShapingTests(unittest.TestCase):
    def test_means_round_to_two_decimals_and_sums_are_integers(self):
        rows = [{"_id": 1_762_689_600_000, "v": 63.456, "s": 126.9, "n": 2}]
        self.assertEqual(pages.shape_points(rows, "mean"), [[1_762_689_600, 63.46]])
        rows = [{"_id": 1_762_689_600_000, "v": 40.0, "s": 120.0, "n": 3}]
        self.assertEqual(pages.shape_points(rows, "sum"), [[1_762_689_600, 120]])
        self.assertIsInstance(pages.shape_points(rows, "sum")[0][1], int)

    def test_day_rows_become_et_midnights_across_the_dst_change(self):
        # 2026-11-01 is the 25-hour day: it starts at 04:00 UTC (EDT), the next day at 05:00 UTC (EST).
        rows = [{"_id": "2026-11-01", "v": 61.004, "s": 9000.0, "n": 300}, {"_id": "2026-11-02", "v": 58.0, "s": 8000.0, "n": 288}]
        start = lambda y, m, d, h: int(dt.datetime(y, m, d, h, tzinfo=UTC).timestamp())
        self.assertEqual(pages.shape_day_points(rows, "mean"), [[start(2026, 11, 1, 4), 61.0], [start(2026, 11, 2, 5), 58.0]])
        self.assertEqual(pages.shape_day_points(rows, "sum"), [[start(2026, 11, 1, 4), 9000], [start(2026, 11, 2, 5), 8000]])

    def test_bucket_ladder_and_bucket_count_cap(self):
        self.assertIsNone(pages.parse_bucket(None))
        for b in (300, 900, 1800, 3600, 7200, 86400):
            self.assertEqual(pages.parse_bucket(b), b)
        for bad in (0, 60, 600, 43200, -300):
            with self.assertRaises(pages.WindowError) as cm:
                pages.parse_bucket(bad)
            self.assertEqual(cm.exception.status, 400, bad)
        # Without a bucket the 62-day rule stands. With one, the limit is the number of buckets.
        day = dt.date(2026, 7, 1)
        self.assertEqual(pages.resolve_days("2026-07-01", "2026-11-21", 1800), (day, dt.date(2026, 11, 21)))
        self.assertEqual(pages.resolve_days("2021-01-01", "2026-11-21", 86400)[0], dt.date(2021, 1, 1))
        for start, end, bucket in (("2026-07-01", "2026-11-21", None), ("2026-07-01", "2026-11-21", 300),
                                   ("2021-01-01", "2026-11-21", 7200)):
            with self.assertRaises(pages.WindowError) as cm:
                pages.resolve_days(start, end, bucket)
            self.assertEqual(cm.exception.status, 413, (start, end, bucket))

    def test_a_requested_bucket_never_goes_below_a_series_own_width(self):
        obs = FakeObservations(None, {})
        db = type("DB", (), {"observations": obs})()
        day = dt.date(2026, 11, 3)
        widths = lambda bucket: {k: s["bucket_s"] for k, s in pages.intraday_window(
            db, day, day + dt.timedelta(days=1), ["heart_rate", "steps"], bucket)["series"].items()}
        self.assertEqual(widths(None), {"heart_rate": 300, "steps": 900})
        self.assertEqual(widths(300), {"heart_rate": 300, "steps": 900})
        self.assertEqual(widths(1800), {"heart_rate": 1800, "steps": 1800})
        self.assertEqual(widths(86400), {"heart_rate": 86400, "steps": 86400})

    def test_day_buckets_are_grouped_by_the_et_calendar_day_in_the_store(self):
        rows = {"heart_rate_bpm": [{"_id": "2026-11-03", "v": 60.126, "s": 17316.0, "n": 288}],
                "steps": [{"_id": "2026-11-03", "v": 44.0, "s": 4224.0, "n": 96}]}
        obs = FakeObservations(None, rows)
        db = type("DB", (), {"observations": obs})()
        day = dt.date(2026, 11, 3)
        out = pages.intraday_window(db, day, day + dt.timedelta(days=1), ["heart_rate", "steps"], 86400)
        midnight = int(dt.datetime(2026, 11, 3, 5, tzinfo=UTC).timestamp())
        self.assertEqual(out["series"]["heart_rate"]["points"], [[midnight, 60.13]])
        self.assertEqual(out["series"]["steps"]["points"], [[midnight, 4224]])
        for p in obs.pipelines:
            key = p[1]["$group"]["_id"]
            self.assertEqual(key, {"$dateToString": {"format": "%Y-%m-%d", "date": "$ts_utc", "timezone": "America/New_York"}})
            self.assertEqual(p[-1], {"$sort": {"_id": 1}})
        # Narrower buckets stay on the epoch grid.
        grid = FakeObservations(None, {})
        pages.intraday_window(type("DB", (), {"observations": grid})(), day, day + dt.timedelta(days=1), ["heart_rate"], 7200)
        self.assertEqual(grid.pipelines[0][1]["$group"]["_id"]["$multiply"][1], 7_200_000)

    def test_keys(self):
        self.assertEqual(pages.parse_keys(None), list(pages.INTRADAY))
        self.assertEqual(pages.parse_keys("steps, heart_rate"), ["steps", "heart_rate"])
        with self.assertRaises(pages.WindowError):
            pages.parse_keys("heart_rate,gps")

    def test_days(self):
        self.assertEqual(pages.resolve_days("2026-11-01", "2026-11-03"), (dt.date(2026, 11, 1), dt.date(2026, 11, 3)))
        for start, end, status in ((None, "2026-11-03", 400), ("2026-11-03", "2026-11-03", 400),
                                   ("2026-11-3", "2026-11-04", 400), ("2026-08-01", "2026-11-01", 413)):
            with self.assertRaises(pages.WindowError) as cm:
                pages.resolve_days(start, end)
            self.assertEqual(cm.exception.status, status, (start, end))

    def test_payload_replaces_intraday_and_keeps_the_page_derived_keys(self):
        window = {"start": "2026-11-02", "end": "2026-11-10",
                  "series": {"heart_rate": {"points": [[100, 61.5], [400, 62]]}}}
        derived = {"generated_at": "x", "daily": {}, "adi_parts": {"a": 1}, "agent_sources": {}}
        p = pages.build_payload("review", {"nights": [], "intra": {"old": []}}, derived, window)
        self.assertEqual(p["data"]["intra"], {"heart_rate": [{"t": 100, "v": 61.5}, {"t": 400, "v": 62}]})
        self.assertEqual(p["data"]["intra_window"], {"start": "2026-11-02", "end": "2026-11-10", "source": "store"})
        self.assertIn("adi_parts", p["derived"])
        self.assertNotIn("agent_sources", p["derived"])
        self.assertNotIn("adi_parts", pages.build_payload("chart", {}, derived, window)["derived"])

    def test_the_review_page_gets_the_null_reasons_and_the_chart_page_does_not(self):
        # Why a Day↔Night metric has no value. A snapshot from before the export wrote them has no such key.
        window = {"start": "2026-11-02", "end": "2026-11-10", "series": {}}
        why = {"2026-11-20": {"presleep_stress_3h": {"text": "gap", "parts": [{"window": "pre-sleep", "guard": "gap"}]}}}
        derived = {"generated_at": "x", "daily": {}, "flags": {}, "null_reasons": why, "stress_codes": {"known": True}}
        review = pages.build_payload("review", {"nights": []}, derived, window)["derived"]
        self.assertEqual(review["null_reasons"], why)
        self.assertNotIn("stress_codes", review)
        self.assertNotIn("null_reasons", pages.build_payload("chart", {}, derived, window)["derived"])
        old = {"generated_at": "x", "daily": {}, "flags": {}}
        self.assertNotIn("null_reasons", pages.build_payload("review", {"nights": []}, old, window)["derived"])


class StageTests(unittest.TestCase):
    def stage(self, h, m, label, end):
        return {"kind": "sleep_stage", "ts_utc": dt.datetime(2026, 11, 9, h, m, tzinfo=UTC),
                "payload": {"stage_label": label, "end_ts": end}}

    def test_stages_join_to_nights_by_sleep_window_in_the_export_shape(self):
        nights = [{"sleep_id": 7, "start_ts": "2026-11-09 03:00:00.000000", "end_ts": "2026-11-09 07:00:00.000000"},
                  {"sleep_id": 8, "start_ts": "2026-11-10 03:00:00.000000", "end_ts": "2026-11-10 07:00:00.000000"},
                  {"sleep_id": 9}]  # no window: skipped
        events = FakeEvents([self.stage(3, 0, "LIGHT", "2026-11-09 03:30:00.000000"),
                             self.stage(3, 30, "DEEP", "2026-11-09 04:10:00.000000"),
                             self.stage(7, 0, "AWAKE", "2026-11-09 07:05:00.000000")])  # at the window end: out
        got = pages.night_stages(FakeClient(None, events).db, nights)
        self.assertEqual(got, {"7": [
            {"stage": "LIGHT", "start": "2026-11-09 03:00:00.000000", "end": "2026-11-09 03:30:00.000000"},
            {"stage": "DEEP", "start": "2026-11-09 03:30:00.000000", "end": "2026-11-09 04:10:00.000000"}]})

    def test_no_nights_no_query(self):
        self.assertEqual(pages.night_stages(None, []), {})


class PageDataTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        write_snapshot(self.tmp.name)
        last = dt.datetime(2026, 11, 9, 21, 18, tzinfo=UTC)  # 16:18 ET
        rows = {"heart_rate_bpm": [{"_id": 1_762_689_600_000, "v": 60.0, "s": 60.0, "n": 1}]}
        events = FakeEvents([{"kind": "sleep_stage", "ts_utc": dt.datetime(2026, 11, 9, 3, 0, tzinfo=UTC),
                              "payload": {"stage_label": "REM", "end_ts": "2026-11-09 03:20:00.000000"}}])
        self.client = FakeClient(FakeObservations(last, rows), events)
        self.http = TestClient(create_app(client=self.client, allowed_hosts=[], proto_dir=self.tmp.name, job=FakeJob()))

    def tearDown(self):
        self.tmp.cleanup()

    def test_page_data_has_the_snapshot_and_an_eight_day_store_window(self):
        r = self.http.get("/api/page/review", headers=HOST)
        self.assertEqual(r.status_code, 200)
        p = r.json()
        self.assertEqual([n["sleep_id"] for n in p["data"]["nights"]], [7])
        self.assertEqual(p["data"]["intra_window"], {"start": "2026-11-02", "end": "2026-11-10", "source": "store"})
        self.assertEqual(p["data"]["intra"]["heart_rate"], [{"t": 1_762_689_600, "v": 60.0}])
        self.assertEqual(r.headers["cache-control"], "no-cache")

    def test_review_stages_come_from_the_store_and_the_chart_has_none(self):
        p = self.http.get("/api/page/review", headers=HOST).json()["data"]
        self.assertEqual(p["stages_source"], "store")
        self.assertEqual(p["stages"], {"7": [{"stage": "REM", "start": "2026-11-09 03:00:00.000000",
                                              "end": "2026-11-09 03:20:00.000000"}]})
        self.assertNotIn("stages_source", self.http.get("/api/page/chart", headers=HOST).json()["data"])

    def test_etag_revalidation_and_change_on_rebuild(self):
        r1 = self.http.get("/api/page/review", headers=HOST)
        etag = r1.headers["etag"]
        r2 = self.http.get("/api/page/review", headers=dict(HOST, **{"if-none-match": etag}))
        self.assertEqual((r2.status_code, r2.content), (304, b""))
        f = Path(self.tmp.name) / "constellation-data.json"
        f.write_text(json.dumps({"generated_at": "2026-11-10T09:30:00", "nights": []}))
        os.utime(f, (time.time() + 5, time.time() + 5))
        r3 = self.http.get("/api/page/review", headers=dict(HOST, **{"if-none-match": etag}))
        self.assertEqual(r3.status_code, 200)
        self.assertNotEqual(r3.headers["etag"], etag)
        self.assertEqual(r3.json()["data"]["generated_at"], "2026-11-10T09:30:00")

    def test_unknown_page_is_404(self):
        self.assertEqual(self.http.get("/api/page/nope", headers=HOST).status_code, 404)


class RouteTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()  # empty: no snapshot built
        self.job = FakeJob()
        self.http = TestClient(create_app(client=unreachable(), allowed_hosts=[], proto_dir=self.tmp.name, job=self.job),
                               follow_redirects=False)

    def tearDown(self):
        self.tmp.cleanup()

    def get(self, url, **headers):
        return self.http.get(url, headers=dict(HOST, **headers))

    def test_root_redirects_to_the_review_page(self):
        r = self.get("/")
        self.assertEqual((r.status_code, r.headers["location"]), (302, "/constellation-review.html"))

    def test_pages_are_html_and_not_cached(self):
        for path in ("/constellation-review.html", "/constellation-chart.html"):
            r = self.get(path)
            self.assertEqual(r.status_code, 200, path)
            self.assertTrue(r.headers["content-type"].startswith("text/html"), path)
            self.assertEqual(r.headers["cache-control"], "no-store")
            self.assertEqual(r.headers["x-content-type-options"], "nosniff")

    def test_localhost_pages_redirect_to_one_origin(self):
        r = self.http.get("/constellation-chart.html?x=1", headers={"host": "localhost:8765"})
        self.assertEqual(r.status_code, 308)
        self.assertEqual(r.headers["location"], "http://constellation.local:8765/constellation-chart.html?x=1")
        # The JSON API is not redirected.
        self.assertNotEqual(self.http.get("/api/status", headers={"host": "localhost:8765"}).status_code, 308)

    def test_missing_snapshot_is_503(self):
        r = self.get("/api/page/review")
        self.assertEqual(r.status_code, 503)
        self.assertIn("not built", r.json()["detail"])
        self.assertEqual(self.get("/assets/lightweight-charts.js").status_code, 503)

    def test_intraday_validation_happens_before_the_store(self):
        self.assertEqual(self.get("/api/intraday").status_code, 400)
        self.assertEqual(self.get("/api/intraday?start=2026-11-03&end=2026-11-03").status_code, 400)
        self.assertEqual(self.get("/api/intraday?start=2026-11-03&end=2026-11-04&keys=gps").status_code, 400)
        self.assertEqual(self.get("/api/intraday?start=2026-08-01&end=2026-11-01").status_code, 413)
        r = self.get("/api/intraday?start=2026-11-03&end=2026-11-04")
        self.assertEqual((r.status_code, r.json()), (503, {"detail": "store unavailable"}))

    def test_intraday_bucket_validation_happens_before_the_store(self):
        day = "/api/intraday?start=2026-11-03&end=2026-11-04"
        self.assertEqual(self.get(day + "&bucket=600").status_code, 400)
        self.assertIn("bucket must be one of", self.get(day + "&bucket=600").json()["detail"])
        self.assertEqual(self.get(day + "&bucket=x").status_code, 422)
        # 143 days: too many 5-minute buckets, fine at 30 minutes (the store is then asked, and is down).
        span = "/api/intraday?start=2026-07-01&end=2026-11-21&keys=heart_rate"
        self.assertEqual(self.get(span + "&bucket=300").status_code, 413)
        self.assertEqual(self.get(span + "&bucket=1800").status_code, 503)
        self.assertEqual(self.get(span + "&bucket=86400").status_code, 503)

    def test_large_responses_are_compressed_when_the_client_accepts_it(self):
        r = self.get("/constellation-chart.html", **{"accept-encoding": "gzip"})
        self.assertEqual(r.headers.get("content-encoding"), "gzip")
        self.assertIn("<html", r.text)
        self.assertIn("accept-encoding", r.headers.get("vary", "").lower())
        plain = self.get("/constellation-chart.html", **{"accept-encoding": "identity"})
        self.assertIsNone(plain.headers.get("content-encoding"))
        # Small bodies are left alone.
        self.assertIsNone(self.get("/api/status", **{"accept-encoding": "gzip"}).headers.get("content-encoding"))

    def test_refresh_needs_the_header_and_same_origin(self):
        self.assertEqual(self.http.post("/api/refresh", headers=HOST).status_code, 403)
        r = self.http.post("/api/refresh", headers=dict(HOST, **{"x-constellation": "refresh",
                                                                  "origin": "http://attacker.example"}))
        self.assertEqual(r.status_code, 403)
        self.assertEqual(self.job.started, 0)
        r = self.http.post("/api/refresh", headers=dict(HOST, **{"x-constellation": "refresh",
                                                                  "origin": "http://127.0.0.1:8765"}))
        self.assertEqual((r.status_code, r.json()), (202, {"run": 1, "started": True}))
        self.assertEqual(self.get("/api/status").json()["state"], "idle")

    def test_foreign_host_is_rejected_on_pages_too(self):
        r = self.http.get("/constellation-review.html", headers={"host": "attacker.example"})
        self.assertEqual(r.status_code, 403)


class RefreshPlanTests(unittest.TestCase):
    def test_plan_loads_the_store_then_rebuilds_the_snapshot_and_can_be_built_twice(self):
        from api.jobs import RefreshJob
        job = RefreshJob()
        for _ in range(2):  # every run re-reads refresh.py
            refresh, steps = job.plan()
            names = [n for n, _ in steps]
            self.assertEqual(names[0], "store load")
            self.assertIn("lightweight-charts", names)
            self.assertEqual(names[-1], "build")
            self.assertTrue(hasattr(refresh, "RefreshError"))
        self.assertEqual(job.status()["state"], "idle")


if __name__ == "__main__":
    unittest.main()
