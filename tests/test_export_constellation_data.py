"""Tests for export_constellation_data pure helpers (in-memory SQLite)."""
import importlib
import os
import sqlite3
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import ettime  # noqa: E402
import export_constellation_data as ecx  # noqa: E402


class TestBaseline21(unittest.TestCase):
    def test_mean_of_prior_21_days_exclusive(self):
        series = [
            ("2026-04-01", 99.0),    # the day itself: excluded
            ("2026-03-31", 40.0),    # in window
            ("2026-03-11", 60.0),    # exactly 21 days before: included
            ("2026-03-10", 1000.0),  # 22 days before: excluded
            ("2026-04-02", 999.0),   # after the day: excluded
            ("2026-03-20", None),    # None: dropped
        ]
        self.assertEqual(ecx.baseline_21("2026-04-01", series), 50.0)

    def test_empty_window_returns_none(self):
        self.assertIsNone(ecx.baseline_21("2026-04-01", [("2026-01-01", 5.0)]))

    def test_all_none_returns_none(self):
        self.assertIsNone(ecx.baseline_21("2026-04-01", [("2026-03-25", None)]))


class TestDailyMetric(unittest.TestCase):
    def test_window_anchored_to_latest_sample(self):
        conn = ettime.install(sqlite3.connect(":memory:"))
        conn.execute("CREATE TABLE hr (timestamp TEXT, value REAL)")
        conn.executemany("INSERT INTO hr VALUES (?, ?)", [
            ("2025-01-01 00:00:00", 1.0),    # 14 months old: outside the 90-day window
            ("2026-03-01 10:00:00", 10.0),   # ET Mar 1
            ("2026-03-01 22:00:00", 30.0),
            ("2026-03-02 08:00:00", 50.0),   # ET Mar 2, also the MAX(timestamp) anchor
        ])
        out = ecx.daily_metric(conn.cursor(), "hr", "value")
        self.assertEqual(out, {
            "2026-03-01": {"avg": 20.0, "min": 10.0, "max": 30.0, "n": 2},
            "2026-03-02": {"avg": 50.0, "min": 50.0, "max": 50.0, "n": 1},
        })


class TestOptionalAgentSource(unittest.TestCase):
    """The agent-usage store is optional: unset or absent, the export reads nothing from it."""

    def test_unset_or_absent_store_gives_no_days(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertEqual(ecx.agent_days_from(""), {})
            self.assertEqual(ecx.agent_days_from(None), {})
            self.assertEqual(ecx.agent_days_from(os.path.join(d, "missing.db")), {})

    def test_reads_sessions_and_usage_when_present(self):
        with tempfile.TemporaryDirectory() as d:
            path = os.path.join(d, "state.db")
            con = sqlite3.connect(path)
            con.executescript(
                """
                CREATE TABLE sessions (id TEXT, started_at REAL, message_count INTEGER, tool_call_count INTEGER);
                CREATE TABLE session_model_usage (session_id TEXT, first_seen REAL, api_call_count INTEGER,
                    input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER,
                    billing_base_url TEXT, billing_provider TEXT, estimated_cost_usd REAL);
                """
            )
            now = time.time()
            con.execute("INSERT INTO sessions VALUES ('s1', ?, 4, 1)", (now,))
            con.execute(
                "INSERT INTO session_model_usage VALUES ('s1', ?, 2, 100, 50, 0, 'https://example.com', 'openai', 0.25)",
                (now,),
            )
            con.commit()
            con.close()
            (day,) = ecx.agent_days_from(path).values()
            self.assertEqual((day["sessions_started"], day["messages"], day["tools"]), (1, 4, 1))
            self.assertEqual((day["calls"], day["input_tok"], day["output_tok"]), (2, 100, 50))


class TestOptionalSourceDefaults(unittest.TestCase):
    def test_agent_store_and_weather_place_are_unset_by_default(self):
        import sources

        env = {k: v for k, v in os.environ.items() if k not in ("CONSTELLATION_AGENT_DB", "CONSTELLATION_WX_PLACE")}
        try:
            with mock.patch.dict(os.environ, env, clear=True):
                importlib.reload(sources)
                self.assertEqual((sources.AGENT_DB, sources.WX_PLACE), ("", ""))
        finally:
            importlib.reload(sources)


if __name__ == "__main__":
    unittest.main()
