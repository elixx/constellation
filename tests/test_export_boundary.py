"""Day↔Night boundary windows: the coverage guard with its reason, gaps at the window's edges,
and the flag for a pre-sleep window with a long stretch without a stress value.

The pure helpers are tested directly; the last class runs the exporter end to end on a synthetic
warehouse. America/New_York in August is UTC-4, so 03:00 UTC is 23:00 local.
"""
import contextlib
import io
import json
import sqlite3
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import export_derived as ed  # noqa: E402


def T(hm, day=2):
    """Naive UTC datetime, 'HH:MM' on a 2026-08 day."""
    return datetime(2026, 8, day, int(hm[:2]), int(hm[3:]))


def every(start, end, minutes, skip=()):
    """Sample times from start (inclusive) to end (exclusive), leaving out [a, b) for each (a, b) in skip."""
    out, t = [], start
    while t < end:
        if not any(a <= t < b for a, b in skip):
            out.append(t)
        t += timedelta(minutes=minutes)
    return out


WIN = (T("20:00"), T("23:00"))          # a 3 h window


class TestLongGaps(unittest.TestCase):
    def test_a_fully_sampled_window_has_none(self):
        self.assertEqual(ed.long_gaps(every(*WIN, 3), *WIN), [])

    def test_a_gap_of_exactly_the_limit_is_not_long(self):
        times = every(*WIN, 3, skip=[(T("21:03"), T("21:15"))])        # samples at 21:00 and 21:15
        self.assertEqual(ed.long_gaps(times, *WIN), [])
        times = every(*WIN, 3, skip=[(T("21:03"), T("21:18"))])        # samples at 21:00 and 21:18
        self.assertEqual(ed.long_gaps(times, *WIN), [("middle", T("21:00"), T("21:18"))])

    def test_the_edges_of_the_window_count(self):
        times = every(T("20:30"), T("22:30"), 3)                         # 20:30 .. 22:27
        self.assertEqual(ed.long_gaps(times, *WIN), [("start", T("20:00"), T("20:30")), ("end", T("22:27"), T("23:00"))])
        times = every(T("20:15"), T("22:48"), 3)                         # 20:15 .. 22:45: both edges at the limit
        self.assertEqual(ed.long_gaps(times, *WIN), [])

    def test_gaps_come_in_time_order(self):
        times = every(*WIN, 3, skip=[(T("20:00"), T("20:21")), (T("21:03"), T("21:45")), (T("22:03"), T("22:24"))])
        self.assertEqual([g[0] for g in ed.long_gaps(times, *WIN)], ["start", "middle", "middle"])

    def test_no_sample_at_all_is_one_gap_over_the_whole_stretch(self):
        self.assertEqual(ed.long_gaps([], *WIN), [("whole", *WIN)])
        self.assertEqual(ed.long_gaps([], T("22:50"), T("23:00")), [])   # shorter than the limit


class TestWindowFault(unittest.TestCase):
    def test_a_covered_window_has_no_fault(self):
        self.assertIsNone(ed.window_fault(every(*WIN, 3), *WIN))

    def test_too_few_samples(self):
        self.assertEqual(ed.window_fault([T("22:54"), T("22:57")], *WIN), {"guard": "samples", "n": 2, "need": 3})
        self.assertEqual(ed.window_fault([], *WIN), {"guard": "samples", "n": 0, "need": 3})

    def test_a_gap_in_the_middle(self):
        times = every(*WIN, 3, skip=[(T("21:45"), T("22:27"))])        # the samples at 21:42 and 22:27 remain
        self.assertEqual(ed.window_fault(times, *WIN),
                         {"guard": "gap", "where": "middle", "from": T("21:42"), "to": T("22:27"), "min": 45, "limit_min": 15})

    def test_a_gap_at_the_start_or_the_end_of_the_window_is_a_gap_too(self):
        self.assertEqual(ed.window_fault(every(T("21:07"), T("23:00"), 3), *WIN),
                         {"guard": "gap", "where": "start", "from": T("20:00"), "to": T("21:07"), "min": 67, "limit_min": 15})
        self.assertEqual(ed.window_fault(every(T("20:00"), T("22:40"), 3), *WIN),
                         {"guard": "gap", "where": "end", "from": T("22:39"), "to": T("23:00"), "min": 21, "limit_min": 15})

    def test_the_longest_gap_is_the_one_reported(self):
        times = every(*WIN, 3, skip=[(T("20:30"), T("20:51")), (T("21:45"), T("22:27"))])
        self.assertEqual(ed.window_fault(times, *WIN)["from"], T("21:42"))

    def test_a_window_a_nap_clips_is_measured_from_the_end_of_the_nap(self):
        lo = T("21:40")                                                   # a nap ended here
        times = every(T("21:42"), T("23:00"), 3)                         # 75 min of the 180
        self.assertEqual(ed.window_fault(times, *WIN, lo=lo),
                         {"guard": "span", "span_min": 75, "window_min": 180, "clipped": True})
        self.assertIsNone(ed.window_fault(every(T("21:12"), T("23:00"), 3), *WIN, lo=T("21:10")))   # 105 min

    def test_a_window_cut_at_its_end_is_measured_to_the_cut(self):
        hi = T("22:00")                                                   # a nap starts here
        self.assertIsNone(ed.window_fault(every(T("20:00"), T("22:00"), 3), *WIN, hi=hi))
        self.assertEqual(ed.window_fault(every(T("20:00"), T("21:40"), 3), *WIN, hi=hi)["where"], "end")

    def test_an_empty_window_is_a_span_fault(self):
        t = [T("20:00"), T("20:00"), T("20:00")]
        self.assertEqual(ed.window_fault(t, T("20:00"), T("20:00"))["guard"], "span")


class TestTexts(unittest.TestCase):
    def test_fault_texts_name_the_guard_and_its_numbers(self):
        f = ed.fault_text
        self.assertEqual(f({"guard": "samples", "n": 2, "need": 3}, "stress"), "2 stress samples in the window, 3 needed")
        self.assertEqual(f({"guard": "samples", "n": 1, "need": 3}, "heart rate"), "1 heart rate sample in the window, 3 needed")
        self.assertEqual(f({"guard": "gap", "where": "middle", "from": T("21:42"), "to": T("22:27"), "min": 45, "limit_min": 15},
                           "stress"), "gap of 45 min between stress samples, 17:42 to 18:27 (limit 15)")
        self.assertEqual(f({"guard": "gap", "where": "start", "from": T("20:00"), "to": T("21:07"), "min": 67, "limit_min": 15},
                           "stress"), "no stress sample from the window's start at 16:00 until 17:07 (67 min, limit 15)")
        self.assertEqual(f({"guard": "gap", "where": "end", "from": T("22:39"), "to": T("23:00"), "min": 21, "limit_min": 15},
                           "heart rate"), "no heart rate sample from 18:39 to the window's end at 19:00 (21 min, limit 15)")
        self.assertEqual(f({"guard": "span", "span_min": 75, "window_min": 180, "clipped": True}, "stress"),
                         "stress samples span 75 of 180 min, half needed; a nap shortens the window")
        self.assertEqual(f({"guard": "span", "span_min": 60, "window_min": 180, "clipped": False}, "stress"),
                         "stress samples span 60 of 180 min, half needed")
        self.assertEqual(f({"guard": "nap"}, "stress"), "a nap covers the whole window")
        self.assertEqual(f({"guard": "window"}, "heart rate"), "sleep began before 18:00, so there is no evening window")
        self.assertEqual(f({"guard": "stale", "age_min": 37, "limit_min": 15}, "Body Battery"),
                         "last Body Battery sample 37 min before the cutoff at bedtime minus 5 min (limit 15)")
        self.assertEqual(f({"guard": "stale", "limit_min": 15}, "Body Battery"),
                         "no Body Battery sample at or before the cutoff at bedtime minus 5 min")

    def test_a_fault_is_stored_with_local_clock_times(self):
        self.assertEqual(ed.fault_json({"guard": "gap", "where": "middle", "from": T("21:42"), "to": T("22:27"), "min": 45,
                                        "limit_min": 15}),
                         {"guard": "gap", "where": "middle", "from": "17:42", "to": "18:27", "min": 45, "limit_min": 15})
        self.assertEqual(ed.fault_json({"guard": "samples", "n": 2, "need": 3}), {"guard": "samples", "n": 2, "need": 3})


class TestGapDetail(unittest.TestCase):
    """What the watch reported inside a gap: Garmin's codes per 3-minute slot, and whether heart rate was recorded."""

    def setUp(self):
        self.codes = [(t, -1) for t in every(T("21:45"), T("22:27"), 3)]         # 14 slots after the 21:42 sample
        self.hr = every(T("20:00"), T("23:00"), 2)

    def detail(self, where, a, b, codes=None, hr=None):
        codes = self.codes if codes is None else codes
        hr = self.hr if hr is None else hr
        return ed.gap_detail(where, a, b, codes, [c[0] for c in codes], hr)

    def test_a_gap_between_two_samples_counts_the_slots_strictly_between(self):
        d = self.detail("middle", T("21:42"), T("22:27"))
        self.assertEqual(d, {"where": "middle", "from": "17:42", "to": "18:27", "min": 45, "codes": {"-1": 14}, "hr": 0.98})

    def test_a_gap_from_the_window_start_includes_the_slot_at_the_start(self):
        codes = [(t, -2) for t in every(T("20:00"), T("20:30"), 3)]
        d = self.detail("start", T("20:00"), T("20:30"), codes=codes)
        self.assertEqual((d["codes"], d["min"]), ({"-2": 10}, 30))

    def test_codes_are_counted_by_kind(self):
        codes = [(T("21:45"), -2), (T("21:48"), -2), (T("21:51"), -1), (T("21:54"), -7)]
        self.assertEqual(self.detail("middle", T("21:42"), T("22:27"), codes=codes)["codes"], {"-1": 1, "-2": 2, "-7": 1})

    def test_without_heart_rate_the_share_is_zero_and_without_codes_the_count_is_empty(self):
        hr = every(T("20:00"), T("21:42"), 2) + every(T("22:28"), T("23:00"), 2)
        d = self.detail("middle", T("21:42"), T("22:27"), codes=[], hr=hr)
        self.assertEqual((d["codes"], d["hr"]), ({}, 0.0))


class TestNoStressFlagText(unittest.TestCase):
    @staticmethod
    def gap(a, b, m, codes, hr=1.0, where="middle"):
        return {"where": where, "from": a, "to": b, "min": m, "codes": codes, "hr": hr}

    def test_one_gap_with_one_reason(self):
        self.assertEqual(ed.no_stress_text([self.gap("17:42", "18:27", 45, {"-1": 14})]),
                         "No stress value 17:42 to 18:27 before sleep (gap 45 min): not enough data")
        self.assertEqual(ed.no_stress_text([self.gap("18:46", "19:53", 67, {"-2": 22}, where="start")]),
                         "No stress value 18:46 to 19:53 before sleep (gap 67 min): too much motion")

    def test_two_reasons_are_given_with_their_minutes_the_larger_first(self):
        self.assertEqual(ed.no_stress_text([self.gap("18:46", "19:53", 67, {"-1": 6, "-2": 16})]),
                         "No stress value 18:46 to 19:53 before sleep (gap 67 min): too much motion 48 min, not enough data 18 min")

    def test_several_gaps_are_one_flag(self):
        gaps = [self.gap("19:00", "19:24", 24, {"-1": 7}), self.gap("19:24", "19:51", 27, {"-1": 8}),
                self.gap("20:57", "21:18", 21, {"-1": 5, "-2": 1})]
        self.assertEqual(ed.no_stress_text(gaps),
                         "No stress value before sleep in 3 gaps, 72 min (19:00 to 21:18): not enough data 60 min, too much motion 3 min")

    def test_no_heart_rate_is_said_instead_of_a_code(self):
        self.assertEqual(ed.no_stress_text([self.gap("18:43", "19:30", 47, {"-1": 15}, hr=0.0, where="start")]),
                         "No stress value 18:43 to 19:30 before sleep (gap 47 min): no heart rate recorded")
        # heart rate missing in the shorter of two gaps only: the codes speak
        gaps = [self.gap("18:00", "18:20", 20, {"-1": 6}, hr=0.0), self.gap("19:00", "20:00", 60, {"-1": 19}, hr=1.0)]
        self.assertTrue(ed.no_stress_text(gaps).endswith("(18:00 to 20:00): not enough data"))

    def test_without_codes_no_reason_is_given(self):
        self.assertEqual(ed.no_stress_text([self.gap("17:42", "18:27", 45, {})]),
                         "No stress value 17:42 to 18:27 before sleep (gap 45 min)")

    def test_a_code_garmin_does_not_document_is_shown_as_delivered(self):
        self.assertTrue(ed.no_stress_text([self.gap("17:42", "18:27", 45, {"-7": 14})]).endswith(": code -7"))


FMT = "%Y-%m-%d %H:%M:%S.000000"
SCHEMA = """
    CREATE TABLE sleep (sleep_id INTEGER PRIMARY KEY, calendar_date TEXT, start_ts TEXT, end_ts TEXT,
      timezone_offset_hours REAL, sleep_time_seconds INTEGER, deep_sleep_seconds INTEGER,
      light_sleep_seconds INTEGER, rem_sleep_seconds INTEGER, awake_sleep_seconds INTEGER,
      awake_count INTEGER, restless_moments_count INTEGER, avg_overnight_hrv REAL,
      resting_heart_rate INTEGER, average_respiration REAL, avg_sleep_stress REAL,
      body_battery_change INTEGER, sleep_need_actual INTEGER, average_spo2 REAL, lowest_spo2 INTEGER,
      update_ts TEXT);
    CREATE TABLE heart_rate (timestamp TEXT, value REAL);
    CREATE TABLE stress (timestamp TEXT, value REAL);
    CREATE TABLE body_battery (timestamp TEXT, value REAL);
    CREATE TABLE respiration (timestamp TEXT, value REAL);
    CREATE TABLE steps (timestamp TEXT, value REAL, activity_level TEXT);
    CREATE TABLE spo2 (timestamp TEXT, value REAL, sleep_id INTEGER);
    CREATE TABLE breathing_disruption (timestamp TEXT, value REAL, sleep_id INTEGER);
    CREATE TABLE training_readiness (timestamp TEXT, timezone_offset_hours REAL, hrv_weekly_average REAL);
    CREATE TABLE activity (start_ts TEXT, duration REAL, activity_training_load REAL,
      start_latitude REAL, start_longitude REAL, location_name TEXT);
    CREATE TABLE intensity_minutes (timestamp TEXT, value REAL);
    CREATE TABLE body_composition (timestamp TEXT, weight REAL);
    CREATE TABLE nap (user_id INTEGER, calendar_date TEXT, start_ts TEXT, end_ts TEXT, source TEXT);
"""


class TestSyntheticBoundaryNights(unittest.TestCase):
    """End to end on a synthetic warehouse. Seven nights, asleep 23:00 to 07:00 local (03:00 to 11:00 UTC), wake
    dates 2026-08-01 to 08-07 (plus 07-31 for the Body Battery start). Heart rate and stress start at 11:00 UTC on
    08-01 (every 2 and 3 minutes); Body Battery starts at 02:57 UTC on 07-31 (every 3). The pre-sleep window of
    night D is 00:00 to 03:00 UTC on D (20:00 to 23:00 local).

      07-31  Body Battery's first sample is at 02:57, after the cutoff: no value, and the reason says so
      08-01  its evening is before the first sample: the intraday period has not begun
      08-02  everything sampled
      08-03  no stress 00:45 to 01:24 UTC, coded "not enough data"; heart rate recorded
      08-04  no stress from the window's start to 01:03 UTC, coded "too much motion"
      08-05  no stress and no heart rate from the window's start to 00:45 UTC (the watch gave nothing)
      08-06  a nap 00:30 to 02:00 UTC inside the window, everything sampled
      08-07  no stress 00:48 to 00:57 UTC (a 15-minute gap, at the limit); no Body Battery after 02:18 UTC
    """

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(cls.tmp.name)
        no_stress = [(T("00:45", 3), T("01:27", 3), -1), (T("00:00", 4), T("01:06", 4), -2),
                     (T("00:00", 5), T("00:48", 5), -1), (T("00:48", 7), T("01:00", 7), -1)]
        no_hr = [(T("00:00", 5), T("00:48", 5))]
        no_bb = [(T("02:20", 7), T("03:00", 7))]

        def build(path, with_codes):
            con = sqlite3.connect(path)
            con.executescript(SCHEMA)
            for i in range(1, 8):
                s, e = datetime(2026, 8, i, 3), datetime(2026, 8, i, 11)
                con.execute("INSERT INTO sleep VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (i, f"2026-08-{i:02d}", s.strftime(FMT), e.strftime(FMT), -4.0, 7 * 3600, 3600, 4 * 3600,
                             2 * 3600, 3600, 2, 10, 50.0, 55, 14.0, 15.0, 40, 480, 95.0, 90,
                             datetime(2026, 8, i + 1, 13, 15).strftime("%Y-%m-%d %H:%M:%S")))
            con.execute("INSERT INTO sleep VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                        (0, "2026-07-31", "2026-07-31 03:00:00", "2026-07-31 11:00:00", -4.0, 7 * 3600, 3600, 4 * 3600,
                         2 * 3600, 3600, 2, 10, 50.0, 55, 14.0, 15.0, 40, 480, 95.0, 90,
                         "2026-08-01 13:15:00"))
            start, end = datetime(2026, 8, 1, 11), datetime(2026, 8, 7, 14)
            con.executemany("INSERT INTO heart_rate VALUES (?,?)",
                            [(t.strftime(FMT), 70) for t in every(start, end, 2, skip=no_hr)])
            con.executemany("INSERT INTO stress VALUES (?,?)",
                            [(t.strftime(FMT), 30) for t in every(start, end, 3, skip=[(a, b) for a, b, _ in no_stress])])
            con.executemany("INSERT INTO body_battery VALUES (?,?)",
                            [(t.strftime(FMT), 50) for t in every(datetime(2026, 7, 31, 2, 57), end, 3, skip=no_bb)])
            con.execute("INSERT INTO nap VALUES (1, '2026-08-05', ?, ?, 'automatic')",
                        (T("00:30", 6).strftime(FMT), T("02:00", 6).strftime(FMT)))
            if with_codes:
                con.execute("CREATE TABLE stress_unmeasured (user_id INTEGER, timestamp TEXT, code INTEGER, reason TEXT, "
                            "calendar_date TEXT)")
                con.executemany("INSERT INTO stress_unmeasured VALUES (1, ?, ?, '', '')",
                                [(t.strftime(FMT), c) for a, b, c in no_stress for t in every(a, b, 3)])
            con.commit()
            con.close()

        def export(path):
            ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()
            saved = ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB
            ed.GARMIN = "file:" + Path(path).as_posix() + "?mode=ro"
            ed.OUT, ed.WX_CACHE, ed.AGENT_DB = str(path) + ".json", str(path) + ".wx.json", str(root / "none.db")
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    ed.main()
                return json.loads(Path(ed.OUT).read_text(encoding="utf-8"))
            finally:
                ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB = saved
                ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()

        build(root / "codes.db", True)
        build(root / "nocodes.db", False)
        cls.P = export(root / "codes.db")
        cls.Q = export(root / "nocodes.db")

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def value(self, metric, day, payload=None):
        return (payload or self.P)["daily"][metric].get(day)

    def reason(self, metric, day, payload=None):
        return ((payload or self.P)["null_reasons"].get(day) or {}).get(metric)

    def flags(self, day, payload=None):
        return [f for f in (payload or self.P)["flags"].get(day, []) if f["id"] == "no_stress"]

    def test_a_fully_sampled_night_has_values_and_nothing_new(self):
        day = "2026-08-02"
        for m in ("presleep_stress_3h", "presleep_hr_3h", "presleep_bb", "morn_eve_stress_gap", "morn_eve_hr_gap",
                  "wake_stress_slope"):
            self.assertIsNotNone(self.value(m, day), m)
        self.assertNotIn(day, self.P["null_reasons"])
        self.assertEqual(self.flags(day), [])

    def test_before_the_intraday_period_there_is_no_value_and_no_reason(self):
        self.assertIsNone(self.value("presleep_stress_3h", "2026-08-01"))
        self.assertNotIn("2026-08-01", self.P["null_reasons"])
        self.assertEqual(self.flags("2026-08-01"), [])

    def test_body_battery_beginning_after_the_cutoff_says_why(self):
        day = "2026-07-31"  # its first sample (02:57) sits after the cutoff (02:55), two minutes before bedtime
        self.assertIsNone(self.value("presleep_bb", day))
        self.assertEqual(self.reason("presleep_bb", day), {
            "text": "no Body Battery sample at or before the cutoff at bedtime minus 5 min",
            "parts": [{"window": "pre-sleep", "guard": "stale", "limit_min": 15}]})
        self.assertIsNone(self.value("presleep_stress_3h", day))  # stress begins the next day: no reason either
        self.assertEqual(list((self.P["null_reasons"].get(day) or {}).keys()), ["presleep_bb"])
        self.assertEqual(self.flags(day), [])

    def test_a_gap_in_the_middle_takes_the_value_and_says_why(self):
        day = "2026-08-03"
        self.assertIsNone(self.value("presleep_stress_3h", day))
        self.assertEqual(self.reason("presleep_stress_3h", day), {
            "text": "gap of 45 min between stress samples, 20:42 to 21:27 (limit 15)",
            "parts": [{"window": "pre-sleep", "guard": "gap", "where": "middle", "from": "20:42", "to": "21:27", "min": 45,
                       "limit_min": 15}]})
        self.assertEqual(self.value("presleep_hr_3h", day), 70.0)          # heart rate was recorded
        self.assertIsNone(self.reason("presleep_hr_3h", day))
        # the evening window of the gap metric holds the same gap; the morning is sampled
        self.assertEqual(self.reason("morn_eve_stress_gap", day)["text"],
                         "evening: gap of 45 min between stress samples, 20:42 to 21:27 (limit 15)")
        self.assertIsNotNone(self.value("morn_eve_hr_gap", day))
        self.assertIsNotNone(self.value("wake_stress_slope", day))

    def test_the_gap_is_flagged_with_garmins_reason(self):
        self.assertEqual(self.flags("2026-08-03"), [{
            "id": "no_stress", "level": "diag",
            "text": "No stress value 20:42 to 21:27 before sleep (gap 45 min): not enough data",
            "gaps": [{"where": "middle", "from": "20:42", "to": "21:27", "min": 45, "codes": {"-1": 14}, "hr": 0.98}]}])

    def test_a_gap_at_the_start_of_the_window_takes_the_value_too(self):
        day = "2026-08-04"
        self.assertIsNone(self.value("presleep_stress_3h", day))            # 114 of 180 minutes are sampled
        self.assertEqual(self.reason("presleep_stress_3h", day)["text"],
                         "no stress sample from the window's start at 20:00 until 21:06 (66 min, limit 15)")
        self.assertEqual(self.flags(day)[0]["text"],
                         "No stress value 20:00 to 21:06 before sleep (gap 66 min): too much motion")
        self.assertEqual(self.flags(day)[0]["gaps"][0]["codes"], {"-2": 22})

    def test_no_heart_rate_is_the_reason_when_the_watch_gave_nothing(self):
        day = "2026-08-05"
        self.assertEqual(self.flags(day)[0]["text"],
                         "No stress value 20:00 to 20:48 before sleep (gap 48 min): no heart rate recorded")
        self.assertIsNone(self.value("presleep_hr_3h", day))
        self.assertEqual(self.reason("presleep_hr_3h", day)["text"],
                         "no heart rate sample from the window's start at 20:00 until 20:48 (48 min, limit 15)")

    def test_a_nap_in_the_window_is_not_a_gap(self):
        day = "2026-08-06"
        self.assertEqual(self.flags(day), [])
        self.assertIsNone(self.value("presleep_stress_3h", day))
        self.assertEqual(self.reason("presleep_stress_3h", day), {
            "text": "stress samples span 57 of 180 min, half needed; a nap shortens the window",
            "parts": [{"window": "pre-sleep", "guard": "span", "span_min": 57, "window_min": 180, "clipped": True}]})

    def test_a_gap_at_the_limit_keeps_the_value_and_is_not_flagged(self):
        day = "2026-08-07"
        self.assertEqual(self.value("presleep_stress_3h", day), 30.0)
        self.assertIsNone(self.reason("presleep_stress_3h", day))
        self.assertEqual(self.flags(day), [])

    def test_a_stale_body_battery_sample_says_how_stale(self):
        day = "2026-08-07"
        self.assertIsNone(self.value("presleep_bb", day))
        self.assertEqual(self.reason("presleep_bb", day), {
            "text": "last Body Battery sample 37 min before the cutoff at bedtime minus 5 min (limit 15)",
            "parts": [{"window": "pre-sleep", "guard": "stale", "age_min": 37, "limit_min": 15}]})
        self.assertEqual(self.value("presleep_bb", "2026-08-06"), 50)

    def test_without_the_codes_table_the_gap_is_flagged_without_a_reason(self):
        self.assertEqual(self.P["stress_codes"], {"known": True, "slots": 56})
        self.assertEqual(self.Q["stress_codes"], {"known": False, "slots": 0})
        f = self.flags("2026-08-03", self.Q)[0]
        self.assertEqual(f["text"], "No stress value 20:42 to 21:27 before sleep (gap 45 min)")
        self.assertEqual(f["gaps"][0]["codes"], {})
        self.assertEqual(self.Q["null_reasons"], self.P["null_reasons"])
        self.assertEqual(self.Q["daily"], self.P["daily"])
        # without heart rate the reason does not depend on the codes
        self.assertTrue(self.flags("2026-08-05", self.Q)[0]["text"].endswith(": no heart rate recorded"))

    def test_the_flag_has_its_own_level(self):
        levels = {f["level"] for fl in self.P["flags"].values() for f in fl if f["id"] == "no_stress"}
        self.assertEqual(levels, {"diag"})
        self.assertEqual(sorted(d for d in self.P["flags"] if self.flags(d)), ["2026-08-03", "2026-08-04", "2026-08-05"])


class TestPageBuildKeys(unittest.TestCase):
    """The file build of the review page takes the null reasons along, and still builds from an older snapshot."""

    def derived(self, snapshot, keys):
        import build
        from unittest import mock
        with mock.patch.object(build, "_load", return_value=snapshot):
            return json.loads(build._derived(keys))

    def test_null_reasons_are_optional_and_other_keys_are_not(self):
        keys = ("generated_at", "flags", "null_reasons")
        new = {"generated_at": "x", "flags": {}, "null_reasons": {"2026-11-20": {}}, "agent_sources": {}}
        self.assertEqual(self.derived(new, keys), {"generated_at": "x", "flags": {}, "null_reasons": {"2026-11-20": {}}})
        self.assertEqual(self.derived({"generated_at": "x", "flags": {}}, keys), {"generated_at": "x", "flags": {}})
        with self.assertRaises(KeyError):
            self.derived({"generated_at": "x"}, keys)

    def test_the_review_page_asks_for_them_and_the_chart_page_does_not(self):
        src = (Path(__file__).resolve().parents[1] / "prototype" / "build.py").read_text(encoding="utf-8")
        with_reasons = [ln for ln in src.splitlines() if ln.strip().startswith("keys = (") and '"null_reasons"' in ln]
        self.assertEqual(len(with_reasons), 1)
        self.assertIn('"adi_parts"', with_reasons[0])          # the review page's key list


if __name__ == "__main__":
    unittest.main()
