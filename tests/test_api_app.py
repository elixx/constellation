"""API surface tests that need no database: host guard, validation, and store-down handling.

Live-store tests are in tests/test_api_live.py and run only when CONSTELLATION_TEST_MONGO=1.
"""
import unittest

import pymongo
from fastapi.testclient import TestClient

from api.app import create_app

# A client that can never connect, with a short timeout. Requests that reach the store fail fast with 503.
UNREACHABLE = pymongo.MongoClient("mongodb://127.0.0.1:9/?directConnection=true",
                                  serverSelectionTimeoutMS=200, tz_aware=True)


def client():
    return TestClient(create_app(client=UNREACHABLE, allowed_hosts=["lan-box.example"]))


class HostGuardTests(unittest.TestCase):
    def test_loopback_is_allowed(self):
        r = client().get("/api/health", headers={"host": "127.0.0.1:8766"})
        self.assertNotEqual(r.status_code, 403)

    def test_configured_extra_host_is_allowed(self):
        r = client().get("/api/health", headers={"host": "lan-box.example:8766"})
        self.assertNotEqual(r.status_code, 403)

    def test_rebinding_host_is_refused(self):
        r = client().get("/api/metrics", headers={"host": "attacker.example:8766"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json(), {"detail": "host not allowed"})

    def test_guard_applies_to_validation_errors_too(self):
        r = client().get("/api/series/heart_rate_bpm?day=bad", headers={"host": "attacker.example"})
        self.assertEqual(r.status_code, 403)


class ValidationTests(unittest.TestCase):
    """These reject before any store call, so they pass with the store down."""

    def get(self, url):
        return client().get(url, headers={"host": "127.0.0.1"})

    def test_bad_metric_name_is_400(self):
        self.assertEqual(self.get("/api/series/Heart-Rate?day=2026-11-09").status_code, 400)

    def test_bad_day_is_400(self):
        r = self.get("/api/series/heart_rate_bpm?day=2026-02-30")
        self.assertEqual(r.status_code, 400)
        self.assertIn("YYYY-MM-DD", r.json()["detail"])

    def test_no_window_is_400(self):
        self.assertEqual(self.get("/api/series/heart_rate_bpm").status_code, 400)

    def test_window_beyond_the_sanity_bound_is_413(self):
        r = self.get("/api/series/heart_rate_bpm?start=2000-01-01T00:00:00Z&end=2026-06-01T00:00:00Z")
        self.assertEqual(r.status_code, 413)

    def test_unsupported_bucket_is_400(self):
        self.assertEqual(self.get("/api/series/heart_rate_bpm?day=2026-11-09&bucket=7").status_code, 400)

    def test_non_integer_bucket_is_422_from_the_framework(self):
        self.assertEqual(self.get("/api/series/heart_rate_bpm?day=2026-11-09&bucket=five").status_code, 422)

    def test_openapi_and_docs_are_off(self):
        self.assertEqual(self.get("/api/docs").status_code, 404)
        self.assertEqual(self.get("/api/openapi.json").status_code, 404)


class StoreDownTests(unittest.TestCase):
    def test_health_reports_unreachable_store(self):
        r = client().get("/api/health", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json(), {"status": "degraded", "store": "unreachable"})

    def test_metrics_return_503_not_a_traceback(self):
        r = client().get("/api/metrics", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json(), {"detail": "store unavailable"})

    def test_series_return_503_when_the_store_is_down(self):
        r = client().get("/api/series/heart_rate_bpm?day=2026-11-03", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 503)


if __name__ == "__main__":
    unittest.main()
