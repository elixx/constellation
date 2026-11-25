"""Tests for explicit assistant entry preparation; no conversation mining or medical inference."""
import unittest

from api import log_entry
from api.windows import WindowError


class AssistantEntryTests(unittest.TestCase):
    def test_assistant_entry_is_a_stable_id_inferred_draft(self):
        body = {"id": "assistant_fixture", "kind": "note", "ts_local": "2026-07-10T12:00",
                "payload": {"notes": "synthetic fixture"}}
        prepared = log_entry.prepare(body)
        self.assertEqual(prepared["source"], "assistant")
        self.assertEqual(prepared["status"], "inferred")
        self.assertEqual(prepared["id"], body["id"])
        self.assertEqual(prepared["payload"], body["payload"])

    def test_refuses_missing_identity_or_claims_of_confirmation(self):
        base = {"id": "assistant_fixture", "kind": "note", "ts_local": "2026-07-10T12:00",
                "payload": {"notes": "synthetic fixture"}}
        for change in ({"id": ""}, {"source": "garmin"}, {"status": "confirmed"}, {"revision": 1}):
            with self.subTest(change=change), self.assertRaises(WindowError):
                log_entry.prepare(dict(base, **change))


    def test_origin_limits_health_payloads_to_loopback_and_private_lan(self):
        for base in ("http://127.0.0.1:8765", "http://192.168.1.50:8765", "http://constellation.local:8765"):
            self.assertEqual(log_entry.private_origin(base), base)
        for base in ("http://attacker.example", "http://8.8.8.8", "http://127.0.0.1@attacker.example",
                     "http://127.0.0.1:8765/redirect", "http://127.0.0.1:8765?secret=x"):
            with self.subTest(base=base), self.assertRaises(WindowError):
                log_entry.private_origin(base)


if __name__ == "__main__":
    unittest.main()
