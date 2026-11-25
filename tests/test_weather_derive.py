"""Weather derivation: ET-day pressure range and fastest 3-hour change from hourly UTC pressure."""
import datetime as dt
import importlib.util
import sys
import unittest
from pathlib import Path

PROTO = Path(__file__).resolve().parents[1] / "prototype"


def load():
    if str(PROTO) not in sys.path:
        sys.path.insert(0, str(PROTO))  # export_derived imports its siblings (sources)
    spec = importlib.util.spec_from_file_location("constellation_export_derived", PROTO / "export_derived.py")
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


X = load()
FAR = dt.datetime(2100, 1, 1)


def hours(start, values):
    t0 = dt.datetime.fromisoformat(start)
    return [(t0 + dt.timedelta(hours=i)).strftime("%Y-%m-%dT%H:%M") for i in range(len(values))], values


class PressureDaysTests(unittest.TestCase):
    def test_et_day_range_and_signed_fastest_3h_change(self):
        # 2026-01-15 ET is 05:00Z..05:00Z next day (EST). A 9 hPa fall over 3 h ending 12:00Z.
        vals = [1015.0] * 30
        for i, v in enumerate([1014.0, 1011.0, 1006.0]):
            vals[10 + i] = v  # 10:00Z..12:00Z; 09:00Z is 1015.0
        times, values = hours("2026-01-15T00:00", vals)
        d = X.pressure_days(times, values, now=FAR)
        day = d["2026-01-15"]
        self.assertEqual(day["n"], 24)
        self.assertEqual((day["max"], day["min"]), (1015.0, 1006.0))
        self.assertAlmostEqual(day["tend3h"], -9.0)  # 1006 (12:00Z) - 1015 (09:00Z)

    def test_the_3h_change_can_reach_back_across_midnight(self):
        # The day's first hours compare with hours of the previous ET day.
        vals = [1010.0] * 60
        vals[29] = 1016.0  # 2026-01-16 05:00Z = 00:00 ET, the first hour of the 16th; 3 h before is the 15th
        times, values = hours("2026-01-15T00:00", vals)
        d = X.pressure_days(times, values, now=FAR)
        self.assertAlmostEqual(d["2026-01-16"]["tend3h"], 6.0)

    def test_dst_days_have_23_and_25_hours_and_still_count(self):
        times, values = hours("2026-03-07T00:00", [1012.0] * 96)  # spring-forward is 2026-03-08
        self.assertEqual(X.pressure_days(times, values, now=FAR)["2026-03-08"]["n"], 23)
        times, values = hours("2026-10-31T00:00", [1012.0] * 96)  # fall-back is 2026-11-01
        self.assertEqual(X.pressure_days(times, values, now=FAR)["2026-11-01"]["n"], 25)

    def test_forecast_hours_and_thin_days_are_left_out(self):
        times, values = hours("2026-01-15T05:00", [1012.0] * 48)  # two whole ET days
        now = dt.datetime(2026, 1, 16, 15, 0)  # 10:00 ET on the 16th: the 16th has 11 observed hours
        d = X.pressure_days(times, values, now=now)
        self.assertIn("2026-01-15", d)
        self.assertNotIn("2026-01-16", d)
        self.assertNotIn("2026-01-14", X.pressure_days(*hours("2026-01-15T00:00", [1012.0] * 5), now=FAR))

    def test_missing_values_are_skipped(self):
        vals: list = [1012.0] * 30
        vals[12] = None
        d = X.pressure_days(*hours("2026-01-15T00:00", vals), now=FAR)
        self.assertEqual(d["2026-01-15"]["n"], 23)


if __name__ == "__main__":
    unittest.main()
