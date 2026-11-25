"""Tests for the pure helpers in export_derived (module imports without any DB).

Covers the numerical core every derived metric is built on: robust statistics,
quantiles, ordinal-day date keys and DST-correct local<->UTC conversion.
"""
import sys
import unittest
from datetime import date, datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import ettime  # noqa: E402
import export_derived as ed  # noqa: E402


class TestStats(unittest.TestCase):
    def test_med(self):
        self.assertEqual(ed.med([1, 2, 3]), 2)
        self.assertEqual(ed.med([1, 2, 3, 4]), 2.5)

    def test_mad(self):
        # med=3; |x-3| = 2,1,0,1,2 -> median 1
        self.assertEqual(ed.mad([1, 2, 3, 4, 5]), 1)
        # explicit center is honored
        self.assertEqual(ed.mad([1, 2, 3], m=2), 1)

    def test_quant(self):
        xs = [1, 2, 3, 4]
        self.assertEqual(ed.quant(xs, 0.0), 1)
        self.assertEqual(ed.quant(xs, 1.0), 4)
        self.assertEqual(ed.quant(xs, 0.5), 2.5)
        self.assertAlmostEqual(ed.quant(xs, 0.25), 1.75)

    def test_robust_z(self):
        hist = list(range(20))  # med 9.5, mad 5.0 -> sigma 7.413
        sigma = max(1.4826 * 5.0, 1)
        z = ed.robust_z(9.5 + sigma, hist, floor=1)
        self.assertAlmostEqual(z, 1.0)
        # floor kicks in for a degenerate (zero-mad) history
        self.assertAlmostEqual(ed.robust_z(15, [7] * 20, floor=1), 8.0)

    def test_robust_z_guards(self):
        self.assertIsNone(ed.robust_z(None, [1, 2, 3], floor=1))
        # fewer than min_n (14) history points -> None
        self.assertIsNone(ed.robust_z(5.0, list(range(10)), floor=1))

    def test_prior_and_window_vals(self):
        o = date(2026, 1, 10).toordinal()
        series = {o - 1: 1.0, o - 2: None, o: 3.0, o + 1: 4.0, o - 3: 5.0}
        # prior: (o-days, o) exclusive of today; None dropped
        self.assertEqual(ed.prior_vals(series, o, 3), [5.0, 1.0])
        # window: exactly `days` elements ending today ((o-days+1)..o); None dropped
        self.assertEqual(ed.window_vals(series, o, 3), [1.0, 3.0])
        self.assertEqual(ed.window_vals(series, o, 2), [1.0, 3.0])
        self.assertEqual(ed.window_vals(series, o, 1), [3.0])


class TestTimeKeys(unittest.TestCase):
    def test_ordinal_roundtrip(self):
        for s in ("2026-01-01", "2026-07-04", "2024-02-29"):
            self.assertEqual(ed.S(ed.O(s)), s)
        self.assertEqual(ed.O("2026-07-04"), date(2026, 7, 4).toordinal())

    def test_p_parses_truncates(self):
        self.assertEqual(ed.P("2026-07-04 12:34:56.789"), datetime(2026, 7, 4, 12, 34, 56))

    def test_to_local_and_back(self):
        for utc in (datetime(2026, 7, 4, 12),
                    datetime(2026, 1, 4, 12),
                    datetime(2026, 3, 8, 6, 59),   # last EST minute
                    datetime(2026, 3, 8, 7, 1),    # first EDT minute
                    datetime(2026, 11, 1, 6, 1)):  # first EST minute
            self.assertEqual(ed.local_to_utc(ed.to_local(utc)), utc, utc.isoformat())

    def test_to_local_known_values(self):
        self.assertEqual(ed.to_local(datetime(2026, 7, 4, 12)), datetime(2026, 7, 4, 8))
        self.assertEqual(ed.to_local(datetime(2026, 1, 4, 12)), datetime(2026, 1, 4, 7))

    def test_nth_sunday_matches_ettime(self):
        for args in ((2026, 3, 2), (2026, 11, 1), (2025, 3, 2), (2024, 11, 1)):
            self.assertEqual(ed.nth_sunday(*args), ettime._nth_sunday(*args), args)
        self.assertEqual(ed.et_offset(datetime(2026, 3, 8, 7)), ettime.et_offset(datetime(2026, 3, 8, 7)))


class TestBinseg(unittest.TestCase):
    def test_detects_clear_mean_shift(self):
        xs = [0.0] * 60 + [10.0] * 60
        cps = ed.binseg(xs)
        self.assertTrue(cps, "a 10-unit shift must produce a changepoint")
        self.assertTrue(55 <= cps[0] <= 65, cps)

    def test_too_short_series(self):
        self.assertEqual(ed.binseg([1.0] * 10), [])


class TestDefineSourceDescriptions(unittest.TestCase):
    """Every derived metric declares a specific, traced data-source description.

    Parses prototype/export_derived.py statically with ``ast`` (no DB, no run)
    so the guarantee holds for every ``define()`` call, present and future.
    """

    PREFIX = "Derived by Constellation from"
    VAGUE = ("various sources", "multiple sources", "unknown source", "some data", "tbd", "todo")

    @classmethod
    def setUpClass(cls):
        import ast

        assert ed.__file__, "export_derived module has no __file__"
        src = Path(ed.__file__).read_text(encoding="utf-8")
        tree = ast.parse(src)
        cls.calls = [n for n in ast.walk(tree)
                     if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == "define"]
        cls.sources = {}
        for n in cls.calls:
            kw = {k.arg: k.value for k in n.keywords}
            first = n.args[0] if n.args else kw.get("id_")
            assert first is not None, "define() call without an id"
            mid = ast.literal_eval(first)
            cls.sources[mid] = ast.literal_eval(kw["source"]) if "source" in kw else None

    def test_every_define_call_declares_a_specific_source(self):
        self.assertGreaterEqual(len(self.calls), 86, "the known derived-metric set must stay covered")
        for mid, source in sorted(self.sources.items()):
            self.assertTrue(source, f"{mid} defines no source")
            self.assertTrue(source.startswith(self.PREFIX), f"{mid}: {source!r} does not start with {self.PREFIX!r}")
            self.assertLessEqual(len(source), 120, f"{mid}: source longer than 120 chars")
            for vague in self.VAGUE:
                self.assertNotIn(vague, source.lower(), f"{mid}: vague source {source!r}")

    def test_sources_name_the_code_that_actually_computes_the_metric(self):
        # Spot checks tying groups of ids to the inputs the exporter really reads.
        checks = {
            # sleep architecture from the Garmin sleep table / stages
            "tst_h": "Garmin sleep", "deep_pct": "Garmin sleep stages", "rem_pct": "Garmin sleep stages",
            "sleep_eff": "Garmin sleep", "waso_min": "Garmin sleep", "frag_idx": "Garmin sleep",
            "sleep_debt7": "Garmin", "unrestored": "derived metrics",
            # circadian timing from Garmin sleep windows
            "onset_h": "Garmin sleep", "midpoint_h": "Garmin sleep", "sri7": "Garmin sleep",
            "midpoint_sd7": "derived metrics",
            # autonomic from Garmin overnight HRV / training readiness / intraday HR
            "ln_rmssd": "Garmin", "hrv_weekly": "Garmin", "hr_dip": "heart rate",
            "hrv7": "derived metrics", "hrv_band_lo": "derived metrics", "hrv_band_hi": "derived metrics",
            "hrv_cv7": "derived metrics", "rhr_dev": "derived metrics", "adi": "derived metrics",
            # respiratory from Garmin sleep summaries and overnight SpO2 samples
            "resp_rate": "Garmin", "resp_dev": "derived metrics", "spo2_avg": "Garmin", "spo2_nadir": "Garmin",
            "t90": "Garmin", "odi3": "Garmin", "breath_var": "Garmin",
            # day load from intraday stress / body battery + sleep windows
            "stress_awake": "Garmin", "stress_hi_min": "Garmin", "stress_rest_pct": "Garmin",
            "bb_charge": "Garmin", "bb_charge_rate": "Garmin", "bb_peak": "Garmin", "bb_drain": "Garmin",
            # movement from Garmin steps + sleep windows
            "steps": "Garmin", "longest_sed_h": "Garmin", "active_bins": "Garmin",
            "sed_bouts_60": "Garmin", "sed_min_60": "Garmin", "sed_bouts_120": "Garmin",
            "sed_min_120": "Garmin", "sed_bouts_180": "Garmin", "sed_min_180": "Garmin",
            # autonomic day from Garmin intraday heart rate + sleep windows
            "hr_rec_n": "heart rate", "hr_wake": "heart rate", "hr_morn_pk_m": "heart rate",
            # circadian day from Garmin hourly steps / intraday HR cosinor
            "is7": "Garmin", "iv7": "Garmin", "hr_mesor": "heart rate",
            # training / body from Garmin activities, intensity minutes and the scale
            "train_load": "Garmin", "activity_min": "Garmin", "intensity_min": "Garmin", "weight_kg": "Garmin",
            # environment from Open-Meteo ERA5 (daily aggregates vs hourly pressure)
            "tmax_c": "Open-Meteo", "app_tmax_c": "Open-Meteo", "daylight_h": "Open-Meteo", "sunshine_h": "Open-Meteo",
            "pressure_range": "Open-Meteo", "pressure_tend3h": "Open-Meteo",
            # Agent from state.db messages (+ Garmin sleep onset for the presleep window)
            "h_user_msgs": "Agent state.db", "h_active_h": "Agent state.db",
            "h_late_msgs": "Agent state.db", "h_presleep_msgs": "Agent state.db",
            # day<->night boundary from intraday stress/HR/BB keyed to sleep onset
            "presleep_stress_3h": "Garmin", "presleep_hr_3h": "Garmin", "presleep_bb": "Garmin",
            "morn_eve_stress_gap": "Garmin", "morn_eve_hr_gap": "Garmin", "wake_stress_slope": "Garmin",
            # naps: the nap metrics, and the awake-state metrics that now read the nap windows
            "nap_min": "nap windows", "nap_n": "nap windows", "nap_end_h": "nap windows",
            "sleep_24h_h": "nap windows", "nap_stress": "nap windows", "nap_bb": "nap windows",
            "sri7_nap": "nap windows", "longest_sed_h": "nap windows", "hr_rec_med": "nap windows",
            "hr_morn_sd": "nap windows", "presleep_hr_3h": "nap windows",
        }
        for mid, needle in checks.items():
            self.assertIn(mid, self.sources, f"{mid} no longer defined?")
            self.assertIn(needle, self.sources[mid], f"{mid}: {self.sources[mid]!r} lacks {needle!r}")

    def test_define_signature_stores_source_on_each_def(self):
        before = len(ed.DEFS)
        ed.define("src_probe", "Probe", "u", "Probe group", "night", "probe method",
                  source="Derived by Constellation from a unit-test fixture")
        self.assertEqual(len(ed.DEFS), before + 1)
        d = ed.DEFS[-1]
        self.assertEqual(d["source"], "Derived by Constellation from a unit-test fixture")
        self.assertEqual(d["tip"], ed.TIPS.get("src_probe", ""))
        ed.DEFS.pop()
        ed.DAILY.pop("src_probe", None)


# ---------------------------------------------------------------- naps
def T(day, hm):
    """Naive UTC datetime, 'HH:MM' on a 2026-08 day."""
    return datetime(2026, 8, day, int(hm[:2]), int(hm[3:]))


class TestNapSegments(unittest.TestCase):
    NIGHT = [(T(2, "03:00"), T(2, "11:00"), 1), (T(3, "03:00"), T(3, "11:00"), 2)]

    def test_a_nap_outside_sleep_is_kept_whole(self):
        naps = [(T(2, "18:00"), T(2, "19:00"), 10, "automatic")]
        self.assertEqual(ed.nap_segments(naps, self.NIGHT), [(T(2, "18:00"), T(2, "19:00"), 10)])

    def test_the_part_inside_a_sleep_window_is_not_counted_twice(self):
        # ends 30 min into the night's window; starts 20 min before another night ends
        naps = [(T(2, "02:20"), T(2, "03:30"), 9, "automatic"), (T(3, "10:40"), T(3, "11:45"), 11, "manual_connect")]
        self.assertEqual(ed.nap_segments(naps, self.NIGHT),
                         [(T(2, "02:20"), T(2, "03:00"), 9), (T(3, "11:00"), T(3, "11:45"), 11)])

    def test_a_nap_wholly_inside_a_sleep_window_disappears(self):
        self.assertEqual(ed.nap_segments([(T(2, "05:00"), T(2, "05:40"), 9, "automatic")], self.NIGHT), [])

    def test_overlapping_naps_merge_into_one(self):
        naps = [(T(2, "18:00"), T(2, "19:00"), 10, "automatic"), (T(2, "18:30"), T(2, "19:20"), 10, "manual_connect"),
                (T(2, "21:00"), T(2, "21:10"), 10, "automatic")]
        self.assertEqual(ed.nap_segments(naps, self.NIGHT),
                         [(T(2, "18:00"), T(2, "19:20"), 10), (T(2, "21:00"), T(2, "21:10"), 10)])

    def test_no_naps(self):
        self.assertEqual(ed.nap_segments([], self.NIGHT), [])


class TestNapIndex(unittest.TestCase):
    def setUp(self):
        self.ix = ed.NapIndex([(T(2, "18:00"), T(2, "19:00"), 10), (T(2, "21:00"), T(2, "21:10"), 10)])

    def test_point_test_covers_start_inclusive_end_exclusive(self):
        self.assertFalse(self.ix.hit(T(2, "17:59")))
        self.assertTrue(self.ix.hit(T(2, "18:00")))
        self.assertTrue(self.ix.hit(T(2, "18:59")))
        self.assertFalse(self.ix.hit(T(2, "19:00")))
        self.assertFalse(ed.NapIndex().hit(T(2, "18:30")))

    def test_range_test_sees_a_nap_shorter_than_the_range(self):
        # the 10-minute nap sits wholly inside a 14-minute step-bin check
        self.assertTrue(self.ix.hit(T(2, "20:58"), T(2, "21:12")))
        self.assertTrue(self.ix.hit(T(2, "17:50"), T(2, "18:04")))   # range end falls in the nap
        self.assertTrue(self.ix.hit(T(2, "18:55"), T(2, "19:09")))   # range start falls in the nap
        self.assertTrue(self.ix.hit(T(2, "17:46"), T(2, "18:00")))   # the nap starts in the bin's last minute
        self.assertFalse(self.ix.hit(T(2, "19:00"), T(2, "19:14")))  # a bin that starts as the nap ends is awake
        self.assertFalse(self.ix.hit(T(2, "17:45"), T(2, "17:59")))

    def test_awake_until_stops_at_the_next_nap(self):
        self.assertEqual(self.ix.awake_until(T(2, "17:00"), T(2, "19:00")), T(2, "18:00"))
        self.assertEqual(self.ix.awake_until(T(2, "15:00"), T(2, "17:00")), T(2, "17:00"))   # no nap in reach
        self.assertEqual(self.ix.awake_until(T(2, "18:30"), T(2, "20:00")), T(2, "18:30"))   # starts in a nap
        self.assertEqual(self.ix.awake_until(T(2, "18:00"), T(2, "20:00")), T(2, "18:00"))   # nap starts at once
        self.assertEqual(self.ix.awake_until(T(2, "22:00"), T(2, "23:00")), T(2, "23:00"))   # after the last nap

    def test_awake_since_starts_after_the_last_nap(self):
        self.assertEqual(self.ix.awake_since(T(2, "20:00"), T(2, "23:00")), T(2, "21:10"))
        self.assertEqual(self.ix.awake_since(T(2, "21:30"), T(2, "23:00")), T(2, "21:30"))   # nap ended earlier
        self.assertEqual(self.ix.awake_since(T(2, "17:00"), T(2, "18:30")), T(2, "18:30"))   # ends in a nap
        self.assertEqual(self.ix.awake_since(T(2, "17:00"), T(2, "19:00")), T(2, "19:00"))   # nap reaches the end
        self.assertEqual(self.ix.awake_since(T(2, "15:00"), T(2, "17:30")), T(2, "15:00"))   # before any nap

    def test_within(self):
        self.assertEqual(len(self.ix.within(T(2, "12:00"), T(3, "12:00"))), 2)
        self.assertEqual(self.ix.within(T(2, "18:00"), T(2, "21:00")), [(T(2, "18:00"), T(2, "19:00"), 10)])


class TestStillBouts(unittest.TestCase):
    @staticmethod
    def bins(spec, start=None):
        """spec: one char per 15-min bin. '.' awake still, 'x' awake with steps, 'z' asleep (night or nap)."""
        t0 = start or T(2, "11:00")
        return [(t0 + ed.timedelta(minutes=15 * i), c != "z", 0 if c in ".z" else 50) for i, c in enumerate(spec)]

    def test_runs_of_awake_zero_step_bins(self):
        self.assertEqual(ed.still_bouts(self.bins("xx....x..xx")), ([4, 2], 5))

    def test_a_nap_ends_a_bout_and_is_not_part_of_it(self):
        # 1 h still, 1 h nap, 1 h still: two 1 h bouts. Counted as awake it was one 3 h bout.
        self.assertEqual(ed.still_bouts(self.bins("x....zzzz....x")), ([4, 4], 2))
        asleep_as_awake = [(t, True, v) for t, _, v in self.bins("x....zzzz....x")]
        self.assertEqual(ed.still_bouts(asleep_as_awake), ([12], 2))

    def test_stillness_on_either_side_of_the_night_is_two_bouts(self):
        self.assertEqual(ed.still_bouts(self.bins("..zzzzzzzz...x")), ([2, 3], 1))

    def test_a_missing_bin_ends_a_bout(self):
        b = self.bins("....")
        gap = b[:2] + [(t + ed.timedelta(minutes=30), a, v) for t, a, v in b[2:]]
        self.assertEqual(ed.still_bouts(gap), ([2, 2], 0))

    def test_steps_in_a_sleep_bin_are_not_awake_activity(self):
        b = self.bins("x.z.")
        b[2] = (b[2][0], False, 30)
        self.assertEqual(ed.still_bouts(b), ([1, 1], 1))

    def test_excluding_time_never_adds_stillness(self):
        # the property the nap fix restores: taking bins out of the awake set cannot create a longer bout
        import random
        rnd = random.Random(46)
        for _ in range(300):
            spec = "".join(rnd.choice("...x") for _ in range(40))
            lo = rnd.randrange(0, 36)
            napped = spec[:lo] + "z" * 4 + spec[lo + 4:]
            before, _ = ed.still_bouts(self.bins(spec))
            after, _ = ed.still_bouts(self.bins(napped))
            for thr in (1, 4, 8, 12):
                self.assertLessEqual(sum(x for x in after if x >= thr), sum(x for x in before if x >= thr), (spec, lo))
            self.assertLessEqual(max(after, default=0), max(before, default=0))


class TestRecoveryMinutes(unittest.TestCase):
    @staticmethod
    def samples(values, start=None, step=2):
        t0 = start or T(2, "15:00")
        return [(t0 + ed.timedelta(minutes=step * i), v) for i, v in enumerate(values)]

    def test_peak_to_baseline(self):
        s = self.samples([70, 100, 110, 95, 80, 69, 70])
        self.assertEqual(ed.recovery_minutes(s, base=70, thr=100), [6.0])   # peak at +4 min, back at +10 min

    def test_gap_over_15_minutes_drops_the_episode(self):
        s = self.samples([70, 100, 110]) + self.samples([69, 70], start=T(2, "15:30"))
        self.assertEqual(ed.recovery_minutes(s, base=70, thr=100), [])

    def test_a_sleep_between_two_samples_drops_the_episode(self):
        s = self.samples([70, 100, 110, 69, 70])
        nap = (T(2, "15:04"), T(2, "15:06"))   # a short nap between the peak and the next sample
        between = lambda a, b: a <= nap[0] and nap[1] <= b
        self.assertEqual(ed.recovery_minutes(s, base=70, thr=100), [2.0])
        self.assertEqual(ed.recovery_minutes(s, base=70, thr=100, slept_between=between), [])

    def test_an_episode_after_the_sleep_still_counts(self):
        s = self.samples([70, 100, 110, 69, 100, 105, 60])
        between = lambda a, b: a <= T(2, "15:04") and T(2, "15:06") <= b
        self.assertEqual(ed.recovery_minutes(s, base=70, thr=100, slept_between=between), [2.0])


class TestLastAtOrBefore(unittest.TestCase):
    def test_value_and_age_limit(self):
        ser = [(T(2, "18:00"), 40), (T(2, "18:03"), 41)]
        keys = [x[0] for x in ser]
        self.assertEqual(ed.last_at_or_before(ser, keys, T(2, "18:03"), 600), 41)
        self.assertEqual(ed.last_at_or_before(ser, keys, T(2, "18:02"), 600), 40)
        self.assertIsNone(ed.last_at_or_before(ser, keys, T(2, "17:59"), 600))
        self.assertIsNone(ed.last_at_or_before(ser, keys, T(2, "18:20"), 600))


class TestSyntheticNapDay(unittest.TestCase):
    """End to end on a synthetic warehouse (a synthetic nap inside an awake day).

    America/New_York in August is UTC-4. Ten identical nights, 23:00-07:00 local (03:00-11:00 UTC), 7 h asleep,
    Garmin need 8 h. 2026-08-02 is fully instrumented: awake 07:00-23:00 with one nap 14:00-15:00 local
    (18:00-19:00 UTC). Awake HR 80, nap HR 55, night HR 50. Awake stress 40, nap stress 10, night stress 15.
    Steps: moving all day except 13:00-16:00 local, which is one hour still, the nap, one hour still.
    """

    DAY = "2026-08-02"

    @classmethod
    def setUpClass(cls):
        import contextlib
        import io
        import json
        import sqlite3
        import tempfile

        cls.tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        root = Path(cls.tmp.name)

        def build(path, with_nap_table, nap_rows=(), final=True):
            con = sqlite3.connect(path)
            con.executescript("""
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
            """)
            fmt = "%Y-%m-%d %H:%M:%S.000000"
            for i in range(1, 11):   # nights with wake dates 2026-08-01 .. 2026-08-10
                s, e = datetime(2026, 8, i, 3), datetime(2026, 8, i, 11)
                pulled = datetime(2026, 8, i + 1, 13, 15) if final else datetime(2026, 8, i, 13, 15)
                con.execute("INSERT INTO sleep VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                            (i, f"2026-08-{i:02d}", s.strftime(fmt), e.strftime(fmt), -4.0, 7 * 3600, 3600, 4 * 3600,
                             2 * 3600, 3600, 2, 10, 50.0, 55, 14.0, 15.0, 40, 480, 95.0, 90,
                             pulled.strftime("%Y-%m-%d %H:%M:%S")))
            nap_s, nap_e = T(2, "18:00"), T(2, "19:00")

            def state(t):
                if nap_s <= t < nap_e:
                    return "nap"
                return "night" if 3 <= t.hour < 11 or (t.hour == 11 and t.minute == 0 and t.second == 0) else "awake"

            t, end = datetime(2026, 8, 1, 11, 1), datetime(2026, 8, 4, 12)
            while t < end:   # heart rate every 2 minutes
                con.execute("INSERT INTO heart_rate VALUES (?,?)",
                            (t.strftime(fmt), {"nap": 55, "night": 50, "awake": 80}[state(t)]))
                t += ed.timedelta(minutes=2)
            t = datetime(2026, 8, 1, 11, 0, 30)
            bb = 60.0
            while t < end:   # stress and body battery every 3 minutes
                st = state(t)
                con.execute("INSERT INTO stress VALUES (?,?)", (t.strftime(fmt), {"nap": 10, "night": 15, "awake": 40}[st]))
                bb = min(100.0, bb + 0.5) if st == "night" else bb + 0.25 if st == "nap" else max(5.0, bb - 0.2)
                con.execute("INSERT INTO body_battery VALUES (?,?)", (t.strftime(fmt), round(bb)))
                t += ed.timedelta(minutes=3)
            day0 = datetime(2026, 8, 2, 4)   # local midnight of 2026-08-02 in UTC
            for i in range(96):   # the instrumented local day in 15-minute bins
                h = i / 4
                if h < 7 or h >= 23:
                    v, lv = 0, "sleeping"
                elif 13 <= h < 16:
                    v, lv = 0, "sedentary"
                else:
                    v, lv = 100, "active"
                con.execute("INSERT INTO steps VALUES (?,?,?)", ((day0 + ed.timedelta(minutes=15 * i)).strftime(fmt), v, lv))
            if with_nap_table:
                con.execute("CREATE TABLE nap (user_id INTEGER, calendar_date TEXT, start_ts TEXT, end_ts TEXT, source TEXT)")
                for s, e, day in nap_rows:
                    con.execute("INSERT INTO nap VALUES (1,?,?,?,'automatic')", (day, s.strftime(fmt), e.strftime(fmt)))
            con.commit()
            con.close()

        def export(path):
            ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()
            saved = ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB
            ed.GARMIN = "file:" + Path(path).as_posix() + "?mode=ro"
            ed.OUT = str(path) + ".derived.json"
            ed.WX_CACHE = str(path) + ".wx.json"
            ed.AGENT_DB = str(root / "no-agent.db")
            try:
                with contextlib.redirect_stdout(io.StringIO()):
                    ed.main()
                return json.loads(Path(ed.OUT).read_text(encoding="utf-8"))
            finally:
                ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB = saved
                ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()

        nap = [(T(2, "18:00"), T(2, "19:00"), cls.DAY)]
        build(root / "nap.db", True, nap)
        build(root / "empty.db", True, [])
        build(root / "notable.db", False)
        build(root / "early.db", True, [], final=False)
        cls.nap = export(root / "nap.db")["daily"]
        cls.empty = export(root / "empty.db")["daily"]
        cls.notable_payload = export(root / "notable.db")
        cls.notable = cls.notable_payload["daily"]
        cls.early = export(root / "early.db")["daily"]

    @classmethod
    def tearDownClass(cls):
        cls.tmp.cleanup()

    def v(self, run, metric, day=None):
        return run[metric].get(day or self.DAY)

    def test_nap_time_is_not_awake_stress(self):
        # 16 h out of the sleep window: 15 h awake at 40 and the nap hour at 10
        self.assertAlmostEqual(self.v(self.empty, "stress_awake"), (300 * 40 + 20 * 10) / 320, delta=0.06)
        self.assertEqual(self.v(self.nap, "stress_awake"), 40.0)
        self.assertAlmostEqual(self.v(self.empty, "stress_rest_pct"), 100 * 20 / 320, delta=0.06)
        self.assertEqual(self.v(self.nap, "stress_rest_pct"), 0.0)

    def test_the_nap_splits_the_still_bout_and_is_not_still_time(self):
        self.assertEqual((self.v(self.empty, "longest_sed_h"), self.v(self.empty, "sed_bouts_180"),
                          self.v(self.empty, "sed_min_180"), self.v(self.empty, "sed_bouts_60"),
                          self.v(self.empty, "sed_min_60")), (3.0, 1, 180, 1, 180))
        self.assertEqual((self.v(self.nap, "longest_sed_h"), self.v(self.nap, "sed_bouts_180"),
                          self.v(self.nap, "sed_min_180"), self.v(self.nap, "sed_bouts_60"),
                          self.v(self.nap, "sed_min_60")), (1.0, 0, 0, 2, 120))
        self.assertEqual(self.v(self.nap, "active_bins"), self.v(self.empty, "active_bins"))

    def test_nap_heart_rate_leaves_the_awake_side_of_the_dip(self):
        nxt = "2026-08-03"   # the night after the nap day
        counted_awake = (450 * 80 + 30 * 55) / 480   # the nap's 30 samples at 55 bpm dilute the awake mean
        self.assertAlmostEqual(self.v(self.empty, "hr_dip", nxt), 100 * (counted_awake - 50) / counted_awake, delta=0.06)
        self.assertEqual(self.v(self.nap, "hr_dip", nxt), 37.5)
        self.assertGreater(self.v(self.nap, "hr_dip", nxt), self.v(self.empty, "hr_dip", nxt))

    def test_nap_metrics(self):
        self.assertEqual((self.v(self.nap, "nap_min"), self.v(self.nap, "nap_n"), self.v(self.nap, "nap_end_h")),
                         (60, 1, 15.0))
        self.assertEqual(self.v(self.nap, "nap_stress"), 10.0)
        self.assertEqual(self.v(self.nap, "nap_bb"), 5)            # 20 samples x +0.25
        self.assertEqual(self.v(self.nap, "sleep_24h_h"), 8.0)     # 7 h night + 1 h nap
        self.assertEqual(self.v(self.nap, "tst_h"), 7.0)

    def test_no_nap_is_zero_only_on_a_record_pulled_after_the_day_ended(self):
        self.assertEqual((self.v(self.nap, "nap_min", "2026-08-03"), self.v(self.nap, "nap_n", "2026-08-03")), (0, 0))
        self.assertIsNone(self.v(self.nap, "nap_end_h", "2026-08-03"))
        self.assertIsNone(self.v(self.nap, "nap_stress", "2026-08-03"))
        self.assertIsNone(self.v(self.nap, "nap_min", "2026-08-01"))   # before the first nap: the era has not begun
        self.assertEqual(self.empty["nap_min"], {})                       # no nap ever: no era, no zeros
        self.assertEqual(self.early["nap_min"], {})

    def test_record_pulled_before_the_day_ended_is_unknown_not_zero(self):
        import sqlite3
        import contextlib
        import io
        import json
        root = Path(self.tmp.name)
        src = sqlite3.connect(root / "nap.db")
        dst = sqlite3.connect(root / "early_nap.db")
        src.backup(dst)
        src.close()
        # the 08-03 record was last pulled at 09:15 local on 08-03, before that day's naps could exist
        dst.execute("UPDATE sleep SET update_ts = '2026-08-03 13:15:00' WHERE calendar_date = '2026-08-03'")
        dst.commit()
        dst.close()
        ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()
        saved = ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB
        ed.GARMIN = "file:" + (root / "early_nap.db").as_posix() + "?mode=ro"
        ed.OUT, ed.WX_CACHE, ed.AGENT_DB = str(root / "e.json"), str(root / "e.wx.json"), str(root / "none.db")
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                ed.main()
            daily = json.loads(Path(ed.OUT).read_text(encoding="utf-8"))["daily"]
        finally:
            ed.GARMIN, ed.OUT, ed.WX_CACHE, ed.AGENT_DB = saved
            ed.DEFS.clear(); ed.DAILY.clear(); ed.FLAGS.clear()
        self.assertIsNone(daily["nap_min"].get("2026-08-03"))
        self.assertIsNone(daily["sleep_24h_h"].get("2026-08-03"))
        self.assertEqual(daily["nap_min"].get("2026-08-04"), 0)
        self.assertEqual(daily["nap_min"].get("2026-08-02"), 60)   # a recorded nap is a fact either way

    def test_sleep_debt_uses_garmins_need_and_does_not_add_nap_time(self):
        # five nights of (8 h need - 7 h asleep): the nap day changes nothing
        self.assertEqual(self.nap["sleep_debt7"]["2026-08-05"], 5.0)
        self.assertEqual(self.nap["sleep_debt7"], self.empty["sleep_debt7"])

    def test_regularity_index_with_naps_is_a_separate_series(self):
        self.assertEqual(self.nap["sri7"], self.empty["sri7"])
        self.assertEqual(self.nap["sri7"]["2026-08-09"], 100)
        # one of six day-pairs differs by the 60 nap minutes: 200 * (5 + 1380/1440) / 6 - 100
        # 08-10's seven blocks start after the nap day, so the two indices agree there
        self.assertEqual(self.nap["sri7_nap"], {"2026-08-09": 99.0, "2026-08-10": 100.0})
        self.assertEqual(self.empty["sri7_nap"], {})

    def test_night_metrics_do_not_move(self):
        for m in ("tst_h", "sleep_eff", "waso_min", "deep_pct", "rem_pct", "frag_idx", "onset_h", "midpoint_h",
                  "midpoint_sd7", "ln_rmssd", "rhr", "resp_rate", "spo2_avg", "bb_charge", "bb_charge_rate", "bb_peak"):
            self.assertEqual(self.nap[m], self.empty[m], m)

    def test_a_warehouse_without_the_nap_table_behaves_as_no_naps(self):
        for m in self.empty:
            self.assertEqual(self.notable[m], self.empty[m], m)
        self.assertEqual(self.notable_payload["naps"], {"known": False, "windows": 0, "segments": 0, "first": None})
        self.assertIn("no nap table", self.notable_payload["conventions"]["eras"]["naps"])


if __name__ == "__main__":
    unittest.main()
