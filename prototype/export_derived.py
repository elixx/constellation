#!/usr/bin/env python3
"""Derived physiology metrics for Constellation.

Read-only inputs: Garmin warehouse (SQLite), Agent state.db, Open-Meteo archive.
Output: constellation-derived.json  {defs, daily{metric:{date:value}}, flags, findings, ...}

Conventions
- Night metrics are keyed by Garmin calendar_date = the WAKE date.
- Day metrics are keyed by the America/New_York local date (DST-correct).
- So "day D exposure -> the following night" is lag +1 in the correlate panel.
"""
import json
import math
import os
import sqlite3
import statistics
import urllib.parse
import urllib.request
from bisect import bisect_left, bisect_right
from collections import defaultdict
from datetime import date, datetime, time, timedelta, timezone

from sources import GARMIN_DB, AGENT_DB, WX_PLACE, ro

SCR = os.path.dirname(os.path.abspath(__file__))
GARMIN = ro(GARMIN_DB)
AGENT = ro(AGENT_DB)
OUT = SCR + "/constellation-derived.json"
WX_CACHE = SCR + "/openmeteo-daily.json"
AUTOMATED_SOURCES = {"cron", "subagent", "webhook", "oneshot", "batch", "delegate"}

# ---------------------------------------------------------------- time
def nth_sunday(y, m, n):
    d = date(y, m, 1)
    d += timedelta(days=(6 - d.weekday()) % 7)
    return d + timedelta(days=7 * (n - 1))

_DST = {}
def et_offset(utc):
    """US Eastern offset (hours) for a naive-UTC datetime. Rules valid 2007+."""
    y = utc.year
    if y not in _DST:
        _DST[y] = (datetime.combine(nth_sunday(y, 3, 2), time(7)),
                   datetime.combine(nth_sunday(y, 11, 1), time(6)))
    a, b = _DST[y]
    return -4 if a <= utc < b else -5

def P(ts):
    return datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S")

def to_local(utc):
    return utc + timedelta(hours=et_offset(utc))

def local_to_utc(loc):
    guess = loc + timedelta(hours=5)
    return loc - timedelta(hours=et_offset(guess))

def O(s):
    return date.fromisoformat(s).toordinal()

def S(o):
    return date.fromordinal(o).isoformat()


def pressure_days(times, values, now=None, min_hours=20):
    """Hourly MSL pressure (Open-Meteo, UTC 'YYYY-MM-DDTHH:MM' stamps) -> per America/New_York day: max, min,
    and the fastest 3-hour change (signed; the largest |p(t) - p(t-3h)| ending in that day). Hours after
    `now` (forecast, not observed) are dropped; days with fewer than `min_hours` hours are left out."""
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    pts = {}
    for ts, v in zip(times, values):
        if v is None:
            continue
        t = datetime.strptime(ts[:16], "%Y-%m-%dT%H:%M")
        if t <= now:
            pts[t] = v
    days = {}
    for t, v in sorted(pts.items()):
        d = to_local(t).date().isoformat()
        x = days.setdefault(d, {"n": 0, "max": v, "min": v, "tend3h": None})
        x["n"] += 1
        x["max"], x["min"] = max(x["max"], v), min(x["min"], v)
        q = pts.get(t - timedelta(hours=3))
        if q is not None and (x["tend3h"] is None or abs(v - q) > abs(x["tend3h"])):
            x["tend3h"] = v - q
    return {d: x for d, x in days.items() if x["n"] >= min_hours}

# ---------------------------------------------------------------- stats
def med(xs):
    return statistics.median(xs)

def mad(xs, m=None):
    m = med(xs) if m is None else m
    return med([abs(x - m) for x in xs])

def quant(xs, q):
    s = sorted(xs)
    i = (len(s) - 1) * q
    lo, hi = int(i), math.ceil(i)
    return s[lo] + (s[hi] - s[lo]) * (i - lo)

def prior_vals(series, o, days):
    return [series[k] for k in range(o - days, o) if series.get(k) is not None]

def window_vals(series, o, days):
    return [series[k] for k in range(o - days + 1, o + 1) if series.get(k) is not None]

def robust_z(x, hist, floor, min_n=14):
    if x is None or len(hist) < min_n:
        return None
    m = med(hist)
    s = max(1.4826 * mad(hist, m), floor)
    return (x - m) / s

def binseg(xs, min_seg=28, max_cp=5, min_effect=0.5):
    """Binary segmentation for mean shifts. Returns sorted split indices."""
    n = len(xs)
    if n < 2 * min_seg:
        return []
    s1, s2 = [0.0], [0.0]
    for x in xs:
        s1.append(s1[-1] + x)
        s2.append(s2[-1] + x * x)

    def cost(a, b):
        L = b - a
        s = s1[b] - s1[a]
        return (s2[b] - s2[a]) - s * s / L

    total_var = cost(0, n) / n
    pen = 3.0 * total_var * math.log(n)
    segs, cps = [(0, n)], []
    while len(cps) < max_cp:
        best = None
        for a, b in segs:
            if b - a < 2 * min_seg:
                continue
            base = cost(a, b)
            for k in range(a + min_seg, b - min_seg + 1):
                gain = base - cost(a, k) - cost(k, b)
                if best is None or gain > best[0]:
                    best = (gain, a, b, k)
        if not best or best[0] <= pen:
            break
        gain, a, b, k = best
        m1 = (s1[k] - s1[a]) / (k - a)
        m2 = (s1[b] - s1[k]) / (b - k)
        within = math.sqrt((cost(a, k) + cost(k, b)) / (b - a)) or 1e-9
        if abs(m2 - m1) < min_effect * within:
            break
        segs.remove((a, b))
        segs += [(a, k), (k, b)]
        cps.append(k)
    return sorted(cps)

def cosinor(ts_hours, ys):
    """Single-component 24h cosinor by least squares -> mesor, amplitude, acrophase(h), PR%."""
    w = 2 * math.pi / 24.0
    n = len(ys)
    c = [math.cos(w * t) for t in ts_hours]
    s = [math.sin(w * t) for t in ts_hours]
    A = [[n, sum(c), sum(s)],
         [sum(c), sum(x * x for x in c), sum(x * y for x, y in zip(c, s))],
         [sum(s), sum(x * y for x, y in zip(c, s)), sum(x * x for x in s)]]
    bvec = [sum(ys), sum(y * x for y, x in zip(ys, c)), sum(y * x for y, x in zip(ys, s))]
    M = [row[:] + [bv] for row, bv in zip(A, bvec)]
    for i in range(3):
        piv = max(range(i, 3), key=lambda r: abs(M[r][i]))
        M[i], M[piv] = M[piv], M[i]
        if abs(M[i][i]) < 1e-12:
            return None
        for r in range(3):
            if r != i:
                f = M[r][i] / M[i][i]
                for k in range(i, 4):
                    M[r][k] -= f * M[i][k]
    mesor, beta, gamma = (M[i][3] / M[i][i] for i in range(3))
    amp = math.hypot(beta, gamma)
    acro = (math.atan2(gamma, beta) / w) % 24
    mean = sum(ys) / n
    sst = sum((y - mean) ** 2 for y in ys) or 1e-9
    sse = sum((y - (mesor + beta * ci + gamma * si)) ** 2 for y, ci, si in zip(ys, c, s))
    return mesor, amp, acro, 100 * (1 - sse / sst)

# ---------------------------------------------------------------- naps
# Garmin reports each detected nap as a window inside the SLEEP payload. The Garmin workspace's
# nap_load.py copies those windows into the warehouse table `nap`. A nap is sleep: awake-state
# metrics leave nap windows out, exactly as they leave the night's sleep window out.
def load_naps(g):
    """Nap windows from the warehouse: [(start, end, local-day ordinal, source)], or None when the
    warehouse has no `nap` table (nothing is known about naps, so nothing is excluded)."""
    if not g.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nap'").fetchone():
        return None
    return [(P(r[0]), P(r[1]), O(r[2]), r[3]) for r in g.execute(
        "SELECT start_ts, end_ts, calendar_date, source FROM nap "
        "WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL AND calendar_date IS NOT NULL ORDER BY start_ts")]


def load_stress_codes(g):
    """Garmin's codes for the 3-minute slots it gives no stress level for, as [(time, code)], or None when
    the warehouse has no `stress_unmeasured` table: a gap in the stress samples then has no known
    reason. The Garmin workspace's stress_unmeasured_load.py writes the table."""
    if not g.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stress_unmeasured'").fetchone():
        return None
    return [(P(r[0]), r[1]) for r in g.execute(
        "SELECT timestamp, code FROM stress_unmeasured WHERE code IS NOT NULL ORDER BY timestamp")]


def nap_segments(naps, sleep_windows):
    """The parts of the nap windows that lie outside every primary sleep window, as sorted,
    non-overlapping (start, end, day) segments. A minute Garmin reports both as a nap and inside
    the night's sleep window is counted once, as night sleep. Overlapping naps merge into one."""
    nights = sorted((w[0], w[1]) for w in sleep_windows)
    pieces = []
    for s, e, day, *_ in naps:
        cut = [(s, e)]
        for a, b in nights:
            if b <= s:
                continue
            if a >= e:
                break
            cut = [p for x, y in cut for p in ((x, min(y, a)), (max(x, b), y)) if p[1] > p[0]]
        pieces += [(x, y, day) for x, y in cut]
    out = []
    for s, e, day in sorted(pieces):
        if out and s <= out[-1][1]:
            out[-1] = (out[-1][0], max(out[-1][1], e), out[-1][2])
        else:
            out.append((s, e, day))
    return out


class NapIndex:
    """Lookups over sorted, non-overlapping nap segments. A segment covers [start, end)."""

    def __init__(self, segments=()):
        self.segs = list(segments)
        self.starts = [s[0] for s in self.segs]

    def hit(self, a, b=None):
        """A segment overlaps the closed span [a, b]. hit(t) is the point test: start <= t < end."""
        b = a if b is None else b
        i = bisect_right(self.starts, b) - 1
        return i >= 0 and self.segs[i][1] > a

    def awake_until(self, a, b):
        """End of the nap-free stretch that starts at a, at most b (a itself when a nap covers a)."""
        if self.hit(a):
            return a
        i = bisect_right(self.starts, a)
        return min(b, self.starts[i]) if i < len(self.starts) else b

    def awake_since(self, a, b):
        """Start of the nap-free stretch [x, b) that ends at b, at least a (b itself when a nap reaches b)."""
        i = bisect_left(self.starts, b) - 1
        if i < 0:
            return a
        end = self.segs[i][1]
        return b if end >= b else max(a, end)

    def within(self, a, b):
        """Segments that start in [a, b)."""
        return self.segs[bisect_left(self.starts, a):bisect_left(self.starts, b)]


def still_bouts(bins):
    """Still-bout lengths for one local day. bins: (time, awake, steps) per 15-minute bin in time order.
    A bout is a run of consecutive awake zero-step bins. A step, a sleep or nap bin, or a missing bin
    ends it, so stillness on either side of a sleep is two bouts, never one.
    Returns (bout lengths in bins, number of awake bins with steps)."""
    bouts, run, active, prev = [], 0, 0, None
    for t, awake, v in bins:
        if run and (not awake or v != 0 or (prev is not None and (t - prev).total_seconds() > 900)):
            bouts.append(run)
            run = 0
        if awake:
            if v == 0:
                run += 1
            elif v > 0:
                active += 1
        prev = t
    if run:
        bouts.append(run)
    return bouts, active


def recovery_minutes(samples, base, thr, slept_between=None):
    """Post-spike recovery times (minutes) over one day's awake HR samples [(time, bpm)] in time order.
    An episode opens at bpm >= thr, tracks its peak, and completes at the first bpm <= base. It is
    dropped, not guessed, when samples are more than 15 minutes apart or a sleep (night or nap)
    falls between two samples: slept_between(prev_time, time) reports that."""
    recs, in_ep, pk_t, pk_v, prev_t = [], False, None, None, None
    for t, v in samples:
        if in_ep and prev_t is not None and ((t - prev_t).total_seconds() > 900
                                             or (slept_between is not None and slept_between(prev_t, t))):
            in_ep = False
        if not in_ep:
            if v >= thr:
                in_ep, pk_t, pk_v = True, t, v
        else:
            if v > pk_v:
                pk_t, pk_v = t, v
            elif v <= base:
                recs.append((t - pk_t).total_seconds() / 60.0)
                in_ep = False
        prev_t = t
    return recs


def last_at_or_before(series, keys, t, max_age_sec):
    """Value of the last (time, value) sample at or before t, or None when it is older than max_age_sec."""
    i = bisect_right(keys, t) - 1
    if i < 0 or (t - keys[i]).total_seconds() > max_age_sec:
        return None
    return series[i][1]

# ---------------------------------------------------------------- Day↔Night windows
# The coverage guard of the boundary metrics: at least GUARD_MIN_N samples, no gap longer than
# GUARD_GAP_SEC, and samples spanning at least GUARD_SPAN of the whole window. A gap is the time
# between two consecutive samples, or between an edge of the window's awake stretch and the nearest
# sample: values missing at the start or the end of a window count like values missing inside it.
GUARD_MIN_N, GUARD_GAP_SEC, GUARD_SPAN = 3, 900, 0.5
# Garmin's codes for a 3-minute slot it gives no stress level for (Health API documentation).
STRESS_CODE_TEXT = {-1: "not enough data", -2: "too much motion"}
STRESS_SLOT_MIN, HR_SLOT_MIN = 3, 2


def long_gaps(times, lo, hi, limit_sec=GUARD_GAP_SEC):
    """Every stretch of [lo, hi] longer than the limit without a sample, in time order, as
    (where, from, to): 'start' runs from lo to the first sample, 'middle' between two samples, 'end'
    from the last sample to hi, and 'whole' is all of it when there is no sample."""
    if not times:
        return [("whole", lo, hi)] if (hi - lo).total_seconds() > limit_sec else []
    steps = [("start", lo, times[0])] + [("middle", a, b) for a, b in zip(times, times[1:])] + [("end", times[-1], hi)]
    return [(where, a, b) for where, a, b in steps if (b - a).total_seconds() > limit_sec]


def window_fault(times, win_start, win_end, lo=None, hi=None, min_n=GUARD_MIN_N, limit_sec=GUARD_GAP_SEC,
                 min_span_ratio=GUARD_SPAN):
    """Why the samples cannot stand for the window, or None when they can. [lo, hi] is the awake
    stretch of the window the samples were taken from (a nap clips it); the span is still judged
    against the whole window, so a window a nap leaves less than half of has no value."""
    lo = win_start if lo is None else lo
    hi = win_end if hi is None else hi
    if len(times) < min_n:
        return {"guard": "samples", "n": len(times), "need": min_n}
    gaps = long_gaps(times, lo, hi, limit_sec)
    if gaps:
        where, a, b = max(gaps, key=lambda g: g[2] - g[1])
        return {"guard": "gap", "where": where, "from": a, "to": b, "min": round((b - a).total_seconds() / 60),
                "limit_min": round(limit_sec / 60)}
    win = (win_end - win_start).total_seconds()
    span = (times[-1] - times[0]).total_seconds()
    if win <= 0 or span < win * min_span_ratio:
        return {"guard": "span", "span_min": round(span / 60), "window_min": round(win / 60),
                "clipped": lo > win_start or hi < win_end}
    return None


def _hm(utc):
    return to_local(utc).strftime("%H:%M")


def fault_json(fault):
    """The fault as stored: its times as local clock times."""
    return {k: (_hm(v) if isinstance(v, datetime) else v) for k, v in fault.items()}


def fault_text(fault, what):
    """One line for the page: which guard failed, with its numbers. `what` names the samples."""
    if fault["guard"] == "samples":
        n = fault["n"]
        return f"{n} {what} sample{'' if n == 1 else 's'} in the window, {fault['need']} needed"
    if fault["guard"] == "nap":
        return "a nap covers the whole window"
    if fault["guard"] == "window":
        return "sleep began before 18:00, so there is no evening window"
    if fault["guard"] == "stale":
        if "age_min" not in fault:
            return f"no {what} sample at or before the cutoff at bedtime minus 5 min"
        return (f"last {what} sample {fault['age_min']} min before the cutoff at bedtime minus 5 min "
                f"(limit {fault['limit_min']})")
    if fault["guard"] == "gap":
        a, b, m, lim = _hm(fault["from"]), _hm(fault["to"]), fault["min"], fault["limit_min"]
        if fault["where"] == "start":
            return f"no {what} sample from the window's start at {a} until {b} ({m} min, limit {lim})"
        if fault["where"] == "end":
            return f"no {what} sample from {a} to the window's end at {b} ({m} min, limit {lim})"
        return f"gap of {m} min between {what} samples, {a} to {b} (limit {lim})"
    return (f"{what} samples span {fault['span_min']} of {fault['window_min']} min, half needed"
            + ("; a nap shortens the window" if fault.get("clipped") else ""))


def gap_detail(where, a, b, codes, code_keys, hr_keys):
    """What the watch reported inside one gap in the stress samples: Garmin's code slots by kind, and the
    share of the gap's heart-rate slots that hold a sample. A gap between two samples covers the time
    strictly between them; one that starts at the window's edge includes the edge."""
    left = bisect_left if where in ("start", "whole") else bisect_right
    counts = defaultdict(int)
    for _, c in codes[left(code_keys, a):bisect_left(code_keys, b)]:
        counts[int(c)] += 1
    minutes = (b - a).total_seconds() / 60
    n_hr = bisect_left(hr_keys, b) - left(hr_keys, a)
    return {"where": where, "from": _hm(a), "to": _hm(b), "min": round(minutes),
            "codes": {str(c): counts[c] for c in sorted(counts, reverse=True)},
            "hr": round(min(1.0, n_hr / max(1.0, minutes / HR_SLOT_MIN)), 2)}


def no_stress_reason(details):
    """Why the gaps have no stress value, in Garmin's words: its codes, or that no heart rate was
    recorded either. Empty when the warehouse holds no code for these slots."""
    slots, with_hr, minutes = defaultdict(int), 0.0, 0.0
    for d in details:
        for c, n in d["codes"].items():
            slots[int(c)] += n
        with_hr += d["hr"] * d["min"]
        minutes += d["min"]
    if minutes and with_hr / minutes < 0.5:
        return "no heart rate recorded"
    parts = sorted(slots.items(), key=lambda kv: (-kv[1], -kv[0]))
    if not parts:
        return ""
    if len(parts) == 1:
        return STRESS_CODE_TEXT.get(parts[0][0], f"code {parts[0][0]}")
    return ", ".join(f"{STRESS_CODE_TEXT.get(c, f'code {c}')} {n * STRESS_SLOT_MIN} min" for c, n in parts)


def no_stress_text(details):
    """The flag text for a pre-sleep window with one or more long gaps in the stress samples."""
    if len(details) == 1:
        d = details[0]
        text = f"No stress value {d['from']} to {d['to']} before sleep (gap {d['min']} min)"
    else:
        text = (f"No stress value before sleep in {len(details)} gaps, {sum(d['min'] for d in details)} min "
                f"({details[0]['from']} to {details[-1]['to']})")
    reason = no_stress_reason(details)
    return text + (f": {reason}" if reason else "")


# ---------------------------------------------------------------- registry
DEFS, DAILY, FLAGS = [], {}, defaultdict(list)

# One-line plain-language purpose per metric: what it tells you and how to read it.
# Rendered as the GUI tooltip (concise); METRICS.md carries the full reference.
TIPS = {
    "tst_h": "How much you actually slept. Judge against your own baseline, not a generic 8h.",
    "sleep_eff": "Share of time in bed spent asleep. Repeated nights under 85% hint at fragmented sleep.",
    "waso_min": "Minutes awake after first falling asleep. Rising WASO = fragmenting nights.",
    "deep_pct": "Share of sleep in deep stage (physical restoration). Trends beat single nights - wrist estimate.",
    "rem_pct": "Share of sleep in REM (memory/emotional processing). Drops when sleep is cut short.",
    "frag_idx": "Awakenings + restless moments per hour of sleep: sleep continuity.",
    "sleep_debt7": "Hours owed vs Garmin's sleep need over the last 7 nights. Positive = running a deficit. Garmin already lowers the need after a nap.",
    "unrestored": "Slept 60+ min longer than usual AND autonomic recovery still off - the long-but-unrefreshing pattern.",
    "onset_h": "Clock time you fell asleep (negative = before midnight; -1.5 = 22:30). Consistency beats the value.",
    "midpoint_h": "Clock hour at the middle of the sleep window - a stable chronotype marker.",
    "midpoint_sd7": "Night-to-night jitter of the sleep midpoint. High = irregular schedule, jet-lag without travel.",
    "sri7": "Sleep Regularity Index: chance your sleep/wake state matches 24h earlier. High = very regular rhythm. Main sleep only.",
    "sri7_nap": "The same regularity index with naps counted as sleep. Lower than the main-sleep index = naps are making your 24h pattern less regular.",
    "ln_rmssd": "Overnight HRV on a log scale - nightly vagal (recovery) tone. Single nights are noisy; read 7-day views.",
    "hrv7": "Geometric-mean HRV over 7 nights - the number to compare week over week.",
    "hrv_band_lo": "Lower edge of your personal HRV normal range (60-night baseline). Below it = genuinely low, not noise.",
    "hrv_band_hi": "Upper edge of your personal HRV normal range (60-night baseline).",
    "hrv_cv7": "HRV instability across 7 nights. Rising CV = wavering autonomic regulation even if the mean holds.",
    "hrv_weekly": "Garmin's own 7-day HRV mean - bridges the era before nightly HRV existed (nightly starts 2026-07).",
    "rhr": "Resting heart rate for the night. Your cheapest long-term autonomic thermometer.",
    "rhr_dev": "RHR vs your prior-30-night median. A few bpm up for days often precedes illness or overreach.",
    "hr_dip": "How much HR drops from awake to asleep. Under 10% = blunted autonomic swing (non-dipping). Naps are kept out of the awake side.",
    "adi": "Composite early warning: RHR up + respiration up + HRV down + sleep stress up vs your own baselines. >=1.5 watch, >=2.5 strong.",
    "resp_rate": "Average breathing rate while asleep.",
    "resp_dev": "Respiration vs your prior-30-night median. Quietly rising 3+ nights is a classic pre-illness tell.",
    "spo2_avg": "Average overnight blood oxygen (wrist sensor - screening grade).",
    "spo2_nadir": "Lowest overnight oxygen dip (wrist sensor - screening grade).",
    "t90": "Share of the night under 90% O2. Screening hint for disordered breathing, not a diagnosis.",
    "odi3": "Oxygen dips per hour of sleep (ODI proxy). Screens disordered breathing; sedatives can depress drive.",
    "breath_var": "Count of Garmin breathing-disruption segments. Vendor semantics unverified - a weak hint only.",
    "stress_awake": "Average daytime Garmin stress (HRV-derived). Overall daytime load.",
    "stress_hi_min": "Minutes of medium-or-higher stress while awake: volume of high-load time.",
    "stress_rest_pct": "Share of measured awake time in genuine rest (stress 0-25): daytime recovery capacity. Naps are not awake time.",
    "bb_charge": "Body-battery points gained overnight.",
    "bb_charge_rate": "Body battery gained per hour of sleep - how efficiently sleep restores you.",
    "bb_peak": "Morning body-battery high (within 4h of wake): where the day starts.",
    "bb_drain": "Points burned from morning peak to the day's low: energy-envelope spending.",
    "steps": "Daily steps on days the device was actually worn (zero-filled placeholder days dropped).",
    "longest_sed_h": "Longest zero-step awake stretch. Prolonged stillness is both an symptom and a driver. A nap is sleep, not stillness.",
    "active_bins": "How many distinct quarter-hours had any movement - spread of activity, not just volume.",
    "sed_bouts_60": "Count of awake zero-step stretches lasting 60+ min. Frequent 1h+ still bouts signal prolonged inactivity.",
    "sed_min_60": "Total awake minutes spent in zero-step stretches of 60+ min: cumulative prolonged stillness. Nap time is not counted here.",
    "sed_bouts_120": "Count of awake zero-step stretches lasting 120+ min (2h+ uninterrupted stillness).",
    "sed_min_120": "Total awake minutes spent in 120+ min zero-step stretches.",
    "sed_bouts_180": "Count of awake zero-step stretches lasting 180+ min (3h+ deep stillness bouts).",
    "sed_min_180": "Total awake minutes spent in 180+ min zero-step stretches.",
    "hr_rec_n": "Completed awake HR elevation episodes (logged activity + spontaneous spikes above personal threshold) that recovered to baseline.",
    "hr_rec_med": "Median minutes from HR spike peak back to your rolling awake baseline. Slower recovery hints at autonomic lag or heat/fatigue strain.",
    "hr_rec_p90": "90th-percentile post-spike HR recovery time: captures slow-recovering tail episodes across the day.",
    "hr_rec_max": "Longest post-spike HR recovery time of the day (minutes from episode peak to baseline return).",
    "hr_wake": "Mean heart rate in the first 15 min after waking: immediate post-sleep autonomic starting point.",
    "hr_morn_pk_m": "Minutes from wake to the morning HR peak (within 2h): gauges how abruptly orthostatic/morning load ramps up.",
    "hr_morn_rng": "Heart-rate span (max minus min) across the first 2h after waking: magnitude of the morning orthostatic/activity surge.",
    "hr_morn_sd": "Heart-rate variability (SD in bpm) across the first 2h after waking: morning heart-rate lability.",
    "is7": "Interdaily stability (0-1): how alike your days are. Read together with the HR rhythm metrics.",
    "iv7": "Intradaily variability (0-2): rest-activity fragmentation within the day. High = choppy day pattern.",
    "hr_mesor": "Fitted 24h average of heart rate (72h cosinor).",
    "hr_amp": "Strength of the daily HR rise-and-fall. Dampened amplitude = weaker day/night rhythm.",
    "hr_acro_h": "Clock hour your HR rhythm peaks - internal body-clock time.",
    "hr_pr": "How well a 24h rhythm explains your HR data (R^2). Robust circadian marker even on low-step days.",
    "train_load": "Garmin training-load points from recorded activities that day.",
    "activity_min": "Minutes of recorded activity that day.",
    "intensity_min": "Garmin intensity minutes that day (moderate + vigorous).",
    "weight_kg": "Scale weight (last reading of the day).",
    "tmax_c": "Outdoor daily high temperature (ERA5 at your location).",
    "app_tmax_c": "Feels-like high (heat + humidity). Heat can transiently worsen symptoms - match symptom logs against this.",
    "rh_mean": "Outdoor relative humidity.",
    "dew_c": "Dew point - absolute moisture in the air.",
    "pressure_hpa": "Mean sea-level pressure.",
    "pressure_d24": "24h pressure change - front passage. Some people report pain/spasticity swings with fronts.",
    "tmin_c": "Outdoor daily low temperature (ERA5 at your location), usually the pre-dawn minimum.",
    "t_range_c": "Daily high minus low: how much the temperature swung that day.",
    "tmax_d24": "Change in the daily high from the day before: warm-ups and cold snaps.",
    "pressure_range": "How far pressure moved within the day (hourly max minus min): a broad move.",
    "pressure_tend3h": "Fastest 3-hour pressure change that day, signed (negative = falling): rapid changes, e.g. a front arriving.",
    "daylight_h": "Daylight length - season marker.",
    "sunshine_h": "Sunshine hours - light-exposure / vitamin-D season proxy.",
    "h_user_msgs": "Your interactive Agent messages per day - time-on-task proxy.",
    "h_active_h": "Distinct clock hours with Agent activity - how spread out cognitive/screen time is.",
    "h_late_msgs": "Messages 22:00-04:00, attributed to the next wake date: late-night cognitive engagement.",
    "h_presleep_msgs": "Messages in the 2h before sleep onset: bedtime cognitive arousal.",
    "nap_min": "Minutes in Garmin-detected naps that day. Naps are sleep: they are kept out of the awake stress, stillness and HR metrics and counted here.",
    "nap_n": "How many naps Garmin detected that day. Several short naps and one long nap are different patterns.",
    "nap_end_h": "Clock time your last nap ended. Late naps cut into the sleep pressure you need at bedtime - compare with the following night.",
    "sleep_24h_h": "Night sleep plus that day's naps: all the sleep in the cycle. Naps are mostly light sleep, so this is not the same as a longer night.",
    "nap_stress": "Average Garmin stress during naps. Under 25 = the nap was genuinely restful; higher = you were down but not recovering.",
    "nap_bb": "Body Battery points gained (or lost) across the day's naps. Garmin's model - a relative signal of whether naps recharged you.",
    "presleep_stress_3h": "Average Garmin stress in the 3h before sleep onset: tracks bedtime autonomic wind-down. High values hint at evening arousal; wrist HRV estimate.",
    "presleep_hr_3h": "Mean heart rate over the 3h before sleep onset: pre-sleep autonomic settling. Late meals, alcohol, or prolonged activity keep this elevated.",
    "presleep_bb": "Body Battery score right before sleep (at or before onset−5m): bedtime energy budget. Garmin composite model — relative reserve, not clinical energy.",
    "morn_eve_stress_gap": "Evening stress (18:00 to onset) minus morning stress (wake to +2h). Negative/lower is calmer evenings vs mornings; positive flags evening strain.",
    "morn_eve_hr_gap": "Evening HR (18:00 to onset) minus morning HR (wake to +2h). Negative/lower reflects normal circadian evening HR drop; elevated flags incomplete wind-down.",
    "wake_stress_slope": "OLS slope (per hour) of Garmin stress across first 2h post-wake. Negative/down = decaying after wake (recovering); positive = stress still climbing.",
}

def define(id_, label, unit, group, grain, method, cite="", better=None, digits=1, *, source):
    # source (required, keyword-only): specific, traced description of the data this
    # metric is derived from. Every define() call must declare it explicitly.
    DEFS.append({"id": id_, "label": label, "unit": unit, "group": group, "grain": grain,
                 "method": method, "source": source, "cite": cite, "better": better, "digits": digits,
                 "tip": TIPS.get(id_, "")})
    DAILY.setdefault(id_, {})

def put(id_, o, v, digits=None):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return
    d = next((x["digits"] for x in DEFS if x["id"] == id_), 1) if digits is None else digits
    DAILY[id_][o] = round(float(v), d)

def flag(o, fid, level, text):
    FLAGS[o].append({"id": fid, "level": level, "text": text})

# ---------------------------------------------------------------- load
def load_series(g, table, cols="timestamp, value", where=""):
    out = []
    for row in g.execute(f"SELECT {cols} FROM {table} {where} ORDER BY timestamp"):
        if row[1] is None:
            continue
        out.append((P(row[0]),) + tuple(row[1:]))
    return out

def in_range(series, keys, a, b):
    i, j = bisect_left(keys, a), bisect_left(keys, b)
    return series[i:j]

def main():
    g = sqlite3.connect(GARMIN, uri=True)
    g.row_factory = sqlite3.Row

    nights = {}
    for r in g.execute("""
        SELECT sleep_id, calendar_date, start_ts, end_ts, timezone_offset_hours, sleep_time_seconds,
               deep_sleep_seconds, light_sleep_seconds, rem_sleep_seconds, awake_sleep_seconds,
               awake_count, restless_moments_count, avg_overnight_hrv, resting_heart_rate,
               average_respiration, avg_sleep_stress, body_battery_change, sleep_need_actual,
               average_spo2, lowest_spo2, update_ts
        FROM sleep WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL ORDER BY calendar_date"""):
        n = dict(r)
        n["s"], n["e"] = P(n["start_ts"]), P(n["end_ts"])
        stages = sum((n[k] or 0) for k in ("deep_sleep_seconds", "light_sleep_seconds", "rem_sleep_seconds"))
        n["tst"] = (n["sleep_time_seconds"] or stages) / 60.0
        n["tib"] = (n["e"] - n["s"]).total_seconds() / 60.0
        n["off"] = n["timezone_offset_hours"] if n["timezone_offset_hours"] is not None else et_offset(n["s"])
        nights[O(n["calendar_date"])] = n
    night_list = sorted(nights.items())
    sleep_windows = [(n["s"], n["e"], o) for o, n in night_list]
    sw_starts = [w[0] for w in sleep_windows]
    by_sleep_id = {n["sleep_id"]: o for o, n in night_list}

    def asleep(utc):
        i = bisect_left(sw_starts, utc) - 1
        return i >= 0 and sleep_windows[i][0] <= utc <= sleep_windows[i][1]

    # Naps. A nap is sleep, so "awake" means outside the night's sleep window and outside every nap.
    naps = load_naps(g)
    nap_ix = NapIndex(nap_segments(naps or [], sleep_windows))
    nap_era = min((s[2] for s in nap_ix.segs), default=None)  # first local day with a detected nap
    naps_by_day = defaultdict(list)
    for seg in nap_ix.segs:
        naps_by_day[seg[2]].append(seg)

    def awake(utc):
        return not asleep(utc) and not nap_ix.hit(utc)

    def slept_between(a, b):
        """A sleep window or a nap lies between two awake instants a < b."""
        return nap_ix.hit(a, b) or bisect_left(sw_starts, a) < bisect_left(sw_starts, b)

    print("nights", len(nights))
    print("naps", "no nap table in the warehouse" if naps is None else len(naps), "segments", len(nap_ix.segs))
    hr = load_series(g, "heart_rate")
    stress = load_series(g, "stress", where="WHERE value >= 0")
    bb = load_series(g, "body_battery", where="WHERE value >= 0")
    resp = load_series(g, "respiration", where="WHERE value > 0")
    steps = load_series(g, "steps", "timestamp, value, activity_level")
    spo2 = load_series(g, "spo2", "timestamp, value, sleep_id")
    breath = load_series(g, "breathing_disruption", "timestamp, value, sleep_id")
    hr_k = [x[0] for x in hr]
    hr_pos_k = [x[0] for x in hr if x[1] > 0]
    stress_k = [x[0] for x in stress]
    bb_k = [x[0] for x in bb]
    codes = load_stress_codes(g)
    code_k = [c[0] for c in codes or []]
    print("intraday hr", len(hr), "stress", len(stress), "bb", len(bb), "steps", len(steps), "spo2", len(spo2))

    # ------------------------------------------------ sleep architecture
    define("tst_h", "Total sleep", "h", "Sleep architecture", "night",
           "Deep+light+REM (sleep_time_seconds). Keyed by wake date.", source="Derived by Constellation from Garmin sleep-stage summaries", better="up", digits=2)
    define("sleep_eff", "Sleep efficiency", "%", "Sleep architecture", "night",
           "TST / time in bed (sleep window start->end) x100. <85% is the usual insomnia threshold.",
           "AASM; Reed & Sacco 2016", source="Derived by Constellation from Garmin sleep summaries (duration and time in bed)", better="up")
    define("waso_min", "WASO", "min", "Sleep architecture", "night",
           "Wake after sleep onset: Garmin awake seconds inside the window.", source="Derived by Constellation from Garmin sleep summaries (wake-after-sleep-onset seconds)", better="down", digits=0)
    define("deep_pct", "Deep %", "%", "Sleep architecture", "night", "Deep / TST x100.", source="Derived by Constellation from Garmin sleep stages", better="up")
    define("rem_pct", "REM %", "%", "Sleep architecture", "night", "REM / TST x100.", source="Derived by Constellation from Garmin sleep stages", better="up")
    define("frag_idx", "Fragmentation", "/h", "Sleep architecture", "night",
           "(awake_count + restless_moments) per hour of TST.", source="Derived by Constellation from Garmin sleep summaries (awakenings and restless moments)", better="down", digits=2)
    define("sleep_debt7", "Sleep debt 7n", "h", "Sleep architecture", "night",
           "Sum over the last 7 nights of (Garmin sleep need - TST), >=5 nights. Positive = owed. "
           "Garmin's need already carries its nap credit (a nap the day before lowers it, never raises it), "
           "so nap time is not added to TST: that would count the nap twice.",
           "Garmin Sleep Coach", source="Derived by Constellation from Garmin sleep summaries and sleep-need estimates (7 nights)", better="down", digits=2)
    define("unrestored", "Long-but-unrestored", "0/1", "Sleep architecture", "night",
           "TST >= 30-night median + 60 min AND autonomic deviation index >= 0.75 the same night "
           "(long sleep that did not restore). Sedation-trap screen.", source="Derived by Constellation from other derived metrics (total sleep and autonomic deviation index)", digits=0)
    for o, n in night_list:
        tst, tib = n["tst"], n["tib"]
        if tst < 30:
            continue
        put("tst_h", o, tst / 60)
        if tib > 0:
            put("sleep_eff", o, min(100.0, 100 * tst / tib))
        if n["awake_sleep_seconds"] is not None:
            put("waso_min", o, n["awake_sleep_seconds"] / 60)
        if n["deep_sleep_seconds"] is not None:
            put("deep_pct", o, 100 * n["deep_sleep_seconds"] / 60 / tst)
        if n["rem_sleep_seconds"] is not None:
            put("rem_pct", o, 100 * n["rem_sleep_seconds"] / 60 / tst)
        if n["awake_count"] is not None and n["restless_moments_count"] is not None:
            put("frag_idx", o, (n["awake_count"] + n["restless_moments_count"]) / (tst / 60))
        debt = [(nights[k]["sleep_need_actual"] - nights[k]["tst"]) for k in range(o - 6, o + 1)
                if k in nights and nights[k]["sleep_need_actual"] and nights[k]["tst"] >= 30]
        if len(debt) >= 5:
            put("sleep_debt7", o, sum(debt) / 60)

    # ------------------------------------------------ circadian timing
    define("onset_h", "Sleep onset", "h", "Circadian", "night",
           "Local clock hour of sleep start; negative = before midnight (-1.5 = 22:30).", source="Derived by Constellation from Garmin sleep-window start times", digits=2)
    define("midpoint_h", "Sleep midpoint", "h", "Circadian", "night",
           "Local clock hour halfway through the window (chronotype marker).", "Roenneberg 2003 (MSF)", source="Derived by Constellation from Garmin sleep windows", digits=2)
    define("midpoint_sd7", "Midpoint SD 7n", "min", "Circadian", "night",
           "SD of sleep midpoint over the last 7 nights (>=5). Timing irregularity.", source="Derived by Constellation from other derived metrics (sleep midpoints, 7 nights)", better="down", digits=0)
    define("sri7", "Sleep Regularity Index", "", "Circadian", "night",
           "Phillips SRI over the last 7 noon-to-noon blocks: P(same sleep/wake state 24h apart) "
           "scaled -100..100, from sleep windows (in-window wake not removed). >=4 day-pairs. "
           "Main sleep only: naps are not counted, so the series is comparable back to 2021 (see sri7_nap).",
           "Phillips 2017; Windred 2024", source="Derived by Constellation from Garmin sleep windows (7 noon-to-noon blocks)", better="up", digits=0)
    define("sri7_nap", "Sleep Regularity Index (with naps)", "", "Circadian", "night",
           "The same index with Garmin-detected naps counted as sleep, as the SRI is defined on the whole "
           "sleep/wake series. Only where all 7 blocks fall in the nap-detection era. Nap parts inside a "
           "sleep window count once. The gap to sri7 is what napping does to regularity.",
           "Phillips 2017; Fischer 2021", source="Derived by Constellation from Garmin sleep windows and nap windows (7 noon-to-noon blocks)", better="up", digits=0)

    def rel_hours(utc, off):
        loc = utc + timedelta(hours=off)
        h = loc.hour + loc.minute / 60
        return h - 24 if h >= 12 else h

    mid = {}
    blocks, blocks_nap = {}, {}
    for o, n in night_list:
        if n["tst"] < 30:
            continue
        put("onset_h", o, rel_hours(n["s"], n["off"]))
        m = rel_hours(n["s"] + (n["e"] - n["s"]) / 2, n["off"])
        mid[o] = m
        put("midpoint_h", o, m)
        # noon-to-noon block for wake date W: local [W-1 12:00, W 12:00)
        block_start = datetime.combine(date.fromordinal(o - 1), time(12))
        a = int(((n["s"] + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
        b = int(((n["e"] + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
        arr = bytearray(1440)
        for i in range(max(0, a), min(1440, b)):
            arr[i] = 1
        blocks[o] = arr
        # the same block with the naps inside it marked asleep too (naps are under 3 h long)
        arr_n = bytearray(arr)
        block_utc = block_start - timedelta(hours=n["off"])
        for ns, ne, _ in nap_ix.within(block_utc - timedelta(hours=3), block_utc + timedelta(hours=24)):
            a = int(((ns + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
            b = int(((ne + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
            for i in range(max(0, a), min(1440, b)):
                arr_n[i] = 1
        blocks_nap[o] = arr_n

    def sri(blk, o):
        pairs = []
        for k in range(o - 6, o + 1):
            if k in blk and k - 1 in blk and k - 1 >= o - 6:
                x, y = blk[k - 1], blk[k]
                pairs.append(sum(1 for i in range(1440) if x[i] == y[i]) / 1440)
        return 200 * (sum(pairs) / len(pairs)) - 100 if len(pairs) >= 4 else None

    for o in mid:
        w = window_vals(mid, o, 7)
        if len(w) >= 5:
            put("midpoint_sd7", o, statistics.pstdev(w) * 60)
        put("sri7", o, sri(blocks, o))
        if nap_era is not None and o - 7 >= nap_era:  # every block lies inside the nap-detection era
            put("sri7_nap", o, sri(blocks_nap, o))

    # ------------------------------------------------ autonomic
    define("ln_rmssd", "lnRMSSD", "ln ms", "Autonomic", "night",
           "Natural log of Garmin overnight HRV (RMSSD). HRV is log-normal; average in ln space.",
           "Plews 2012; Buchheit 2014", source="Derived by Constellation from Garmin overnight HRV averages", better="up", digits=3)
    define("hrv7", "HRV 7-night (ln mean)", "ms", "Autonomic", "night",
           "exp(mean lnRMSSD over 7 nights), >=5 nights.", "Plews 2013", source="Derived by Constellation from other derived metrics (nightly lnRMSSD)", better="up")
    define("hrv_band_lo", "HRV normal range low", "ms", "Autonomic", "night",
           "exp(mean - 0.5 SD) of lnRMSSD over the prior 60 nights (>=21): smallest worthwhile change band.",
           "Plews 2013; Kiviniemi 2007", source="Derived by Constellation from other derived metrics (lnRMSSD, prior 60 nights)")
    define("hrv_band_hi", "HRV normal range high", "ms", "Autonomic", "night",
           "exp(mean + 0.5 SD) of lnRMSSD over the prior 60 nights (>=21).", "Plews 2013", source="Derived by Constellation from other derived metrics (lnRMSSD, prior 60 nights)")
    define("hrv_cv7", "HRV CV 7-night", "%", "Autonomic", "night",
           "SD/mean of lnRMSSD over 7 nights x100. Rising CV = unstable autonomic regulation.",
           "Plews 2012; Flatt 2016", source="Derived by Constellation from other derived metrics (nightly lnRMSSD)", better="down", digits=2)
    define("hrv_weekly", "HRV weekly (Garmin)", "ms", "Autonomic", "day",
           "training_readiness.hrv_weekly_average: Garmin's 7-day HRV mean. The only HRV series "
           "reaching back to 2024-01 (nightly HRV starts 2026-07).", source="Derived by Constellation from Garmin training-readiness reports", better="up")
    define("rhr", "Resting HR", "bpm", "Autonomic", "night", "Garmin resting HR for the night.", source="Derived by Constellation from Garmin sleep summaries (resting heart rate)", better="down", digits=0)
    define("rhr_dev", "RHR vs 30n median", "bpm", "Autonomic", "night",
           "RHR minus median of the prior 30 nights (>=14). Sustained + deviation precedes infection/strain.",
           "Mishra 2020; Quer 2021", source="Derived by Constellation from other derived metrics (resting heart rate, prior 30 nights)", better="down")
    define("hr_dip", "Nocturnal HR dip", "%", "Autonomic", "night",
           "(mean awake HR in the 16h before sleep - mean sleeping HR) / awake HR x100. "
           "<10% = non-dipping pattern (autonomic). Needs >=6h awake + >=2h sleep samples. "
           "Nap samples are left out of the awake mean: counting a nap as awake understates the dip.",
           "Ben-Dov 2007 (BP dipping analogue); Sherwood 2002; Stergiou 1997 (siesta)", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="up")
    define("adi", "Autonomic deviation index", "z", "Composite", "night",
           "Mean robust z (median/MAD, prior 28 nights) of +RHR, +respiration, -lnRMSSD, +sleep stress; "
           ">=2 parts. >=1.5 watch, >=2.5 strong. Screening signal, not a diagnosis.",
           "Mishra 2020; Natarajan 2020; Miller 2020", source="Derived by Constellation from other derived metrics (resting HR, respiration, HRV, sleep stress)", better="down", digits=2)

    ln = {o: math.log(n["avg_overnight_hrv"]) for o, n in night_list if n["avg_overnight_hrv"]}
    for o, v in ln.items():
        put("ln_rmssd", o, v)
        w = window_vals(ln, o, 7)
        if len(w) >= 5:
            m = sum(w) / len(w)
            put("hrv7", o, math.exp(m))
            put("hrv_cv7", o, 100 * statistics.pstdev(w) / m)
        base = prior_vals(ln, o, 60)
        if len(base) >= 21:
            m, sd = sum(base) / len(base), statistics.pstdev(base)
            put("hrv_band_lo", o, math.exp(m - 0.5 * sd))
            put("hrv_band_hi", o, math.exp(m + 0.5 * sd))
            h7 = DAILY["hrv7"].get(o)
            if h7 is not None and h7 < math.exp(m - 0.5 * sd):
                flag(o, "hrv_below", "warn", f"HRV 7n {h7:.0f} ms below normal range")
    for r in g.execute("SELECT timestamp, timezone_offset_hours, hrv_weekly_average FROM training_readiness "
                       "WHERE hrv_weekly_average IS NOT NULL ORDER BY timestamp"):
        t = P(r[0])
        loc = t + timedelta(hours=r[1] if r[1] is not None else et_offset(t))
        put("hrv_weekly", loc.date().toordinal(), r[2])

    rhr = {o: n["resting_heart_rate"] for o, n in night_list if n["resting_heart_rate"]}
    rsp = {o: n["average_respiration"] for o, n in night_list if n["average_respiration"]}
    sst = {o: n["avg_sleep_stress"] for o, n in night_list if n["avg_sleep_stress"] is not None}
    tst = {o: n["tst"] for o, n in night_list if n["tst"] >= 30}
    for o, v in rhr.items():
        put("rhr", o, v)
        base = prior_vals(rhr, o, 30)
        if len(base) >= 14:
            put("rhr_dev", o, v - med(base))

    parts_out = {}
    for o, n in night_list:
        parts = {}
        z = robust_z(rhr.get(o), prior_vals(rhr, o, 28), 1.0)
        if z is not None: parts["rhr"] = z
        z = robust_z(rsp.get(o), prior_vals(rsp, o, 28), 0.75)  # Garmin stores whole br/min
        if z is not None: parts["resp"] = z
        z = robust_z(ln.get(o), prior_vals(ln, o, 28), 0.05)
        if z is not None: parts["hrv"] = -z
        z = robust_z(sst.get(o), prior_vals(sst, o, 28), 2.0)
        if z is not None: parts["sleep_stress"] = z
        if len(parts) >= 2:
            adi = sum(parts.values()) / len(parts)
            put("adi", o, adi)
            parts_out[S(o)] = {k: round(v, 2) for k, v in parts.items()}
            prev = DAILY["adi"].get(o - 1)
            if adi >= 2.5:
                flag(o, "adi", "bad", f"Autonomic deviation {adi:.1f} (strong)")
            elif adi >= 1.5 and prev is not None and prev >= 1.5:
                flag(o, "adi", "warn", f"Autonomic deviation {adi:.1f}, 2nd night >=1.5")
        t = tst.get(o)
        tb = prior_vals(tst, o, 30)
        if t is not None and len(tb) >= 14 and t >= med(tb) + 60:
            worse = len(parts) >= 2 and sum(parts.values()) / len(parts) >= 0.75
            put("unrestored", o, 1 if worse else 0)
            if worse:
                flag(o, "unrestored", "warn", "Long sleep, autonomic markers worse (sedation-trap screen)")
        elif t is not None and len(tb) >= 14:
            put("unrestored", o, 0)

    # nocturnal dip (needs intraday HR)
    for idx, (s0, e0, o) in enumerate(sleep_windows):
        if s0 < hr_k[0] if hr_k else True:
            continue
        prev_end = sleep_windows[idx - 1][1] if idx else s0 - timedelta(hours=16)
        a = max(prev_end, s0 - timedelta(hours=16))
        # Awake means awake: a nap in the 16 h pulls the mean toward sleeping HR and understates the dip.
        day = [x[1] for x in in_range(hr, hr_k, a, s0) if not nap_ix.hit(x[0])]
        night = [x[1] for x in in_range(hr, hr_k, s0, e0)]
        if len(day) >= 180 and len(night) >= 60:
            dm, nm = sum(day) / len(day), sum(night) / len(night)
            put("hr_dip", o, 100 * (dm - nm) / dm)
            if (dm - nm) / dm < 0.10:
                flag(o, "nondip", "warn", f"Non-dipping HR ({100 * (dm - nm) / dm:.0f}%)")

    # ------------------------------------------------ respiratory / oxygen
    define("resp_rate", "Sleep respiration", "br/min", "Respiratory", "night",
           "Garmin average sleeping respiration.", source="Derived by Constellation from Garmin sleep summaries (average respiration)", better="down", digits=2)
    define("resp_dev", "Respiration vs 30n median", "br/min", "Respiratory", "night",
           "Sleeping respiration minus prior-30-night median (>=14). Garmin stores whole br/min, so "
           "flag needs +1 on 3 nights running or +2 once. Early infection signal.",
           "Miller 2020; Natarajan 2020", source="Derived by Constellation from other derived metrics (sleep respiration, prior 30 nights)", better="down", digits=2)
    define("spo2_avg", "SpO2 avg", "%", "Respiratory", "night", "Garmin nightly average SpO2.", source="Derived by Constellation from Garmin sleep summaries (average SpO2)", better="up")
    define("spo2_nadir", "SpO2 nadir", "%", "Respiratory", "night", "Lowest nightly SpO2.", source="Derived by Constellation from Garmin sleep summaries (lowest SpO2)", better="up", digits=0)
    define("t90", "T90", "%", "Respiratory", "night",
           "% of overnight SpO2 samples < 90%. Wrist oximetry: screening only.", "Kulkas 2013", source="Derived by Constellation from Garmin overnight SpO2 samples", better="down")
    define("odi3", "ODI3 proxy", "/h", "Respiratory", "night",
           "Desaturations >=3 pts below the median of the prior 5 samples, per hour of TST; an event "
           "ends on recovery to within 1 pt. Wrist SpO2 ~1/min: screening proxy, not a sleep study. "
           "Note sedatives/GABAergics can depress respiratory drive.", "AASM ODI; Lee 2016", source="Derived by Constellation from Garmin overnight SpO2 samples and sleep duration", better="down", digits=2)
    define("breath_var", "Breathing variation segs", "n", "Respiratory", "night",
           "Count of Garmin breathing_disruption segments with level 1-3 (255 = sentinel, dropped). "
           "Garmin semantics unverified.", source="Derived by Constellation from Garmin breathing-disruption segments", better="down", digits=0)
    for o, v in rsp.items():
        put("resp_rate", o, v)
        base = prior_vals(rsp, o, 30)
        if len(base) >= 14:
            put("resp_dev", o, v - med(base))
            dv = v - med(base)
            pv = DAILY["resp_dev"].get(o - 1)
            if dv >= 2 or (dv >= 1 and pv is not None and pv >= 1 and DAILY["resp_dev"].get(o - 2, 0) >= 1):
                flag(o, "resp_up", "warn", f"Respiration +{dv:.0f} br/min vs baseline (sustained)")
    for o, n in night_list:
        if n["average_spo2"]:
            put("spo2_avg", o, n["average_spo2"])
        if n["lowest_spo2"]:
            put("spo2_nadir", o, n["lowest_spo2"])
    per_night = defaultdict(list)
    for t, v, sid in spo2:
        if sid in by_sleep_id and 50 <= v <= 100:
            per_night[by_sleep_id[sid]].append(v)
    for o, vals in per_night.items():
        if len(vals) < 120 or nights[o]["tst"] < 60:
            continue
        put("t90", o, 100 * sum(1 for v in vals if v < 90) / len(vals))
        events, in_ev, base_at = 0, False, None
        for i in range(5, len(vals)):
            base = med(vals[i - 5:i])
            if not in_ev and vals[i] <= base - 3:
                events, in_ev, base_at = events + 1, True, base
            elif in_ev and vals[i] >= base_at - 1:
                in_ev = False
        rate = events / (nights[o]["tst"] / 60)
        put("odi3", o, rate)
        if rate >= 5:
            flag(o, "odi", "warn", f"ODI3 proxy {rate:.1f}/h (screen)")
    bcount = defaultdict(int)
    bseen = set()
    for t, v, sid in breath:
        if sid in by_sleep_id:
            bseen.add(by_sleep_id[sid])
            if v in (1, 2, 3):
                bcount[by_sleep_id[sid]] += 1
    for o in bseen:
        put("breath_var", o, bcount[o])

    # ------------------------------------------------ day: stress, body battery, movement
    define("stress_awake", "Awake stress mean", "", "Day load", "day",
           "Mean Garmin stress (HRV-derived) over awake samples only; sleep windows and naps excluded.", source="Derived by Constellation from Garmin intraday stress, sleep windows and nap windows", better="down")
    define("stress_hi_min", "High-stress minutes", "min", "Day load", "day",
           "Awake minutes with stress >= 51 (Garmin medium+high); naps are not awake time. Needs >=6h awake coverage.",
           source="Derived by Constellation from Garmin intraday stress, sleep windows and nap windows", better="down", digits=0)
    define("stress_rest_pct", "Awake rest share", "%", "Day load", "day",
           "% of awake measured minutes with stress 0-25 (parasympathetic rest). Rest while awake only: a nap is "
           "sleep and is left out (see nap_stress).", source="Derived by Constellation from Garmin intraday stress, sleep windows and nap windows", better="up")
    define("bb_charge", "BB overnight charge", "", "Day load", "night",
           "Garmin body_battery_change across the night.", source="Derived by Constellation from Garmin sleep summaries (overnight body-battery change)", better="up", digits=0)
    define("bb_charge_rate", "BB charge per sleep h", "/h", "Day load", "night",
           "Overnight body-battery change / TST hours: recovery efficiency.", source="Derived by Constellation from Garmin body-battery change and sleep duration", better="up", digits=2)
    define("bb_peak", "BB morning peak", "", "Day load", "day",
           "Max body battery within 4h after waking. Body Battery is Garmin's proprietary composite energy model (not a direct measurement) — a relative budget signal.", source="Derived by Constellation from Garmin intraday body battery and sleep windows", better="up", digits=0)
    define("bb_drain", "BB daily drain", "", "Day load", "day",
           "Morning peak minus the lowest awake value after it (same local day; nap samples are not awake). "
           "Net of anything a nap recharged (see nap_bb). Energy-envelope use of Garmin's composite Body Battery score.",
           source="Derived by Constellation from Garmin intraday body battery, sleep windows and nap windows", digits=0)
    define("steps", "Steps (worn days)", "steps", "Movement", "day",
           "Daily steps only on worn days (a day counts if any 15-min bin is not 'none'). "
           "Pre-2026-07 rows are zero-filled placeholders and are dropped.", source="Derived by Constellation from Garmin step counts (15-minute buckets)", better="up", digits=0)
    define("longest_sed_h", "Longest still bout", "h", "Movement", "day",
           "Longest run of consecutive awake 15-min bins with zero steps. Sleep and naps are not awake, and either one "
           "ends a run: stillness before and after a nap is two bouts.", "Tremblay 2017 (SBRN: sedentary = waking behaviour)",
           source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=2)
    define("active_bins", "Active quarter-hours", "n", "Movement", "day",
           "Awake 15-min bins with any steps: how spread-out movement is. Bins touching sleep or a nap are not awake.",
           source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="up", digits=0)
    define("sed_bouts_60", "Still bouts >=60m", "n", "Movement", "day",
           "Count of maximal consecutive zero-step awake 15-min step runs lasting >=60 min (>=4 bins) on worn days. "
           "Sleep or a nap ends a run and is not counted in it.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("sed_min_60", "Still time >=60m", "min", "Movement", "day",
           "Total duration (min) of awake zero-step bouts lasting >=60 min (>=4 bins) on worn days. "
           "Nap time is not still time: it is in nap_min.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("sed_bouts_120", "Still bouts >=120m", "n", "Movement", "day",
           "Count of maximal consecutive zero-step awake 15-min step runs lasting >=120 min (>=8 bins) on worn days. "
           "Sleep or a nap ends a run and is not counted in it.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("sed_min_120", "Still time >=120m", "min", "Movement", "day",
           "Total duration (min) of awake zero-step bouts lasting >=120 min (>=8 bins) on worn days. "
           "Nap time is not still time: it is in nap_min.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("sed_bouts_180", "Still bouts >=180m", "n", "Movement", "day",
           "Count of maximal consecutive zero-step awake 15-min step runs lasting >=180 min (>=12 bins) on worn days. "
           "Sleep or a nap ends a run and is not counted in it.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("sed_min_180", "Still time >=180m", "min", "Movement", "day",
           "Total duration (min) of awake zero-step bouts lasting >=180 min (>=12 bins) on worn days. "
           "Nap time is not still time: it is in nap_min.",
           "Diaz 2017; Chastin & Granat 2010; Tremblay 2017", source="Derived by Constellation from Garmin steps, sleep windows and nap windows", better="down", digits=0)
    define("hr_rec_n", "HR spike episodes", "n", "Autonomic", "day",
           "Count of completed awake HR elevation episodes above personal threshold (rolling 28d awake median + 2*robust SD) "
           "that return to <= rolling awake baseline without >15 min sample gaps; includes logged activity and spontaneous spikes. "
           "Awake excludes naps: nap HR is not in the baseline, and an episode still open when a nap starts is dropped. "
           "Needs >=6h awake HR (>=180 samples).", "Cole 1999; Pecanha 2014", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=0)
    define("hr_rec_med", "HR recovery median", "min", "Autonomic", "day",
           "Median minutes from episode peak HR back to personal rolling awake baseline across completed daily elevation episodes.",
           "Cole 1999; Pecanha 2014", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=1)
    define("hr_rec_p90", "HR recovery p90", "min", "Autonomic", "day",
           "90th-percentile (linear interpolation) minutes from episode peak HR to personal rolling awake baseline.",
           "Cole 1999; Pecanha 2014", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=1)
    define("hr_rec_max", "HR recovery longest", "min", "Autonomic", "day",
           "Longest post-spike recovery time (minutes from episode peak HR to baseline return) on that local day.",
           "Cole 1999; Pecanha 2014", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=1)
    define("hr_wake", "Waking HR (15m)", "bpm", "Autonomic", "day",
           "Mean HR over the first 15 min after sleep window end (needs >=3 samples in [wake, wake+15m] and >=30 samples in [wake, wake+2h]). "
           "The 2h window ends early when a nap starts inside it. "
           "Pairs with overnight hr_dip to separate blunted night dipping from morning orthostatic surge.",
           "Sherwood 2002; Freeman 2011", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=1)
    define("hr_morn_pk_m", "Morning HR time to peak", "min", "Autonomic", "day",
           "Minutes from wake (sleep end) to the first sample reaching maximum HR within the 120-min post-wake window (>=30 samples). "
           "The window ends early when a nap starts inside it.",
           "Sherwood 2002; Freeman 2011", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="up", digits=1)
    define("hr_morn_rng", "Morning HR range (2h)", "bpm", "Autonomic", "day",
           "Max minus min HR over the first 120 min after wake (>=30 samples): magnitude of the post-wake HR excursion. "
           "The window ends early when a nap starts inside it.",
           "Sherwood 2002; Freeman 2011", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=0)
    define("hr_morn_sd", "Morning HR SD (2h)", "bpm", "Autonomic", "day",
           "Population SD of HR samples over the first 120 min after wake (>=30 samples): post-wake autonomic variability. "
           "The window ends early when a nap starts inside it.",
           "Sherwood 2002; Freeman 2011", source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=2)
    define("is7", "Interdaily stability", "", "Circadian", "day",
           "NPCRA IS on hourly steps over the last 7 worn days (>=5): 0..1, how alike days are. "
           "Low-ambulation caveat: steps are a sparse actigraphy substrate; read with HR cosinor.",
           "Van Someren 1999; Witting 1990", source="Derived by Constellation from Garmin hourly step counts (7 worn days)", better="up", digits=3)
    define("iv7", "Intradaily variability", "", "Circadian", "day",
           "NPCRA IV on hourly steps (7 worn days): 0..2, rest-activity fragmentation.",
           "Van Someren 1999", source="Derived by Constellation from Garmin hourly step counts (7 worn days)", better="down", digits=3)
    define("hr_mesor", "HR MESOR 72h", "bpm", "Circadian", "day",
           "Cosinor (24h) on intraday HR over the 72h ending this local day; >=50% coverage.",
           "Cornelissen 2014", source="Derived by Constellation from Garmin intraday heart rate (72-hour cosinor fit)", digits=1)
    define("hr_amp", "HR circadian amplitude", "bpm", "Circadian", "day",
           "Cosinor amplitude of HR (72h). Dampened amplitude = weaker day/night rhythm.",
           "Cornelissen 2014", source="Derived by Constellation from Garmin intraday heart rate (72-hour cosinor fit)", better="up", digits=1)
    define("hr_acro_h", "HR acrophase", "h", "Circadian", "day",
           "Local clock hour of the fitted HR peak (72h cosinor).", "Cornelissen 2014", source="Derived by Constellation from Garmin intraday heart rate (72-hour cosinor fit)", digits=2)
    define("hr_pr", "HR rhythm strength", "%", "Circadian", "day",
           "Percent rhythm (R^2) of the 72h HR cosinor.", "Cornelissen 2014", source="Derived by Constellation from Garmin intraday heart rate (72-hour cosinor fit)", better="up", digits=0)

    wake_of = {o: n["e"] for o, n in night_list}
    start_of = {o: n["s"] for o, n in night_list}
    for o, n in night_list:
        if n["body_battery_change"] is not None:
            put("bb_charge", o, n["body_battery_change"])
            if n["tst"] >= 120:
                put("bb_charge_rate", o, n["body_battery_change"] / (n["tst"] / 60))

    def by_local_day(series):
        d = defaultdict(list)
        for row in series:
            d[to_local(row[0]).date().toordinal()].append(row)
        return d

    sday = by_local_day(stress)
    for o, rows in sday.items():
        aw = [v for t, v in rows if awake(t)]
        if len(aw) * 3 < 360:
            continue
        put("stress_awake", o, sum(aw) / len(aw))
        put("stress_hi_min", o, 3 * sum(1 for v in aw if v >= 51))
        put("stress_rest_pct", o, 100 * sum(1 for v in aw if v <= 25) / len(aw))

    bday = by_local_day(bb)
    for o, rows in bday.items():
        w = wake_of.get(o)
        if not w:
            continue
        morning = [(t, v) for t, v in rows if w <= t <= w + timedelta(hours=4)]
        if not morning:
            continue
        pt, pv = max(morning, key=lambda x: x[1])
        put("bb_peak", o, pv)
        after = [v for t, v in rows if t >= pt and awake(t)]
        if len(after) >= 60:
            put("bb_drain", o, pv - min(after))

    stday = by_local_day(steps)
    hourly = {}
    for o, rows in stday.items():
        if not any(lv != "none" for _, _, lv in rows):
            continue
        put("steps", o, sum(v for _, v, _ in rows))
        h = [0.0] * 24
        for t, v, _ in rows:
            h[to_local(t).hour] += v
        if len(rows) >= 88:
            hourly[o] = h
        # A bin is awake when neither end is asleep and no nap falls inside it.
        m14 = timedelta(minutes=14)
        bouts, active = still_bouts([(t, not asleep(t) and not asleep(t + m14) and not nap_ix.hit(t, t + m14), v)
                                     for t, v, _ in rows])
        put("longest_sed_h", o, max(bouts, default=0) * 0.25)
        put("active_bins", o, active)
        for thr_bins, thr_m in ((4, 60), (8, 120), (12, 180)):
            hit = [b for b in bouts if b >= thr_bins]
            put(f"sed_bouts_{thr_m}", o, len(hit))
            put(f"sed_min_{thr_m}", o, 15 * sum(hit))
    for o in hourly:
        days = [k for k in range(o - 6, o + 1) if k in hourly]
        if len(days) < 5:
            continue
        xs = [v for k in days for v in hourly[k]]
        N = len(xs)
        mean = sum(xs) / N
        ss = sum((x - mean) ** 2 for x in xs)
        if ss <= 0:
            continue
        prof = [sum(hourly[k][hh] for k in days) / len(days) for hh in range(24)]
        is_ = (N * sum((p - mean) ** 2 for p in prof)) / (24 * ss)
        diffs, cnt = 0.0, 0
        for i, k in enumerate(days):
            seq = hourly[k] + (hourly[k + 1][:1] if k + 1 in hourly and k + 1 in days else [])
            for j in range(1, len(seq)):
                diffs += (seq[j] - seq[j - 1]) ** 2
                cnt += 1
        iv = (N * diffs) / (cnt * ss) if cnt else None
        put("is7", o, is_)
        put("iv7", o, iv)

    # Post-spike HR recovery & Morning HR (intraday awake / post-wake HR)
    hday = by_local_day(hr)
    aw_hr_day, aw_med, aw_rsd = {}, {}, {}
    for o, rows in sorted(hday.items()):
        aw = [(t, v) for t, v in rows if v > 0 and awake(t)]
        if len(aw) >= 180:
            aw_hr_day[o] = aw
            vs = [v for _, v in aw]
            m = med(vs)
            aw_med[o] = m
            aw_rsd[o] = max(1.4826 * mad(vs, m), 1.0)
    for o, aw in sorted(aw_hr_day.items()):
        pm = prior_vals(aw_med, o, 28)
        ps = prior_vals(aw_rsd, o, 28)
        base = med(pm) if len(pm) >= 7 else aw_med[o]
        rsd = med(ps) if len(ps) >= 7 else aw_rsd[o]
        thr = base + 2.0 * rsd
        recs = recovery_minutes(aw, base, thr, slept_between)
        put("hr_rec_n", o, len(recs))
        if recs:
            put("hr_rec_med", o, med(recs))
            put("hr_rec_p90", o, quant(recs, 0.9))
            put("hr_rec_max", o, max(recs))
    for o, rows in sorted(hday.items()):
        w = wake_of.get(o)
        if not w or nights[o]["tst"] < 30:
            continue
        # The post-wake window is awake time: it ends early when a nap starts inside it.
        w_end = nap_ix.awake_until(w, w + timedelta(hours=2))
        morn = [(t, v) for t, v in rows if w <= t <= w_end and v > 0]
        w15 = [v for t, v in morn if t <= w + timedelta(minutes=15)]
        if len(morn) < 30 or len(w15) < 3:
            continue
        put("hr_wake", o, sum(w15) / len(w15))
        pt, _ = max(morn, key=lambda x: x[1])
        put("hr_morn_pk_m", o, (pt - w).total_seconds() / 60.0)
        vs = [v for _, v in morn]
        put("hr_morn_rng", o, max(vs) - min(vs))
        put("hr_morn_sd", o, statistics.pstdev(vs))

    # HR cosinor, 72h windows
    if hr:
        first_day = to_local(hr[0][0]).date().toordinal() + 2
        last_day = to_local(hr[-1][0]).date().toordinal()
        for o in range(first_day, last_day + 1):
            loc0 = datetime.combine(date.fromordinal(o - 2), time(0))
            a, b = local_to_utc(loc0), local_to_utc(loc0 + timedelta(hours=72))
            rows = in_range(hr, hr_k, a, b)
            if len(rows) < 0.5 * 72 * 30:
                continue
            ts = [((t + timedelta(hours=et_offset(t))) - loc0).total_seconds() / 3600 for t, *_ in rows]
            res = cosinor(ts, [r[1] for r in rows])
            if res:
                put("hr_mesor", o, res[0]); put("hr_amp", o, res[1])
                put("hr_acro_h", o, res[2]); put("hr_pr", o, res[3])

    # ------------------------------------------------ naps
    NAP_CITE = "Garmin Nap Detection"
    define("nap_min", "Nap time", "min", "Naps", "day",
           "Minutes inside Garmin-detected nap windows, on the local day the nap started (Garmin's nap date). "
           "Garmin does not stage naps, so this is window length, awake moments included. Nap parts inside a sleep "
           "window are not counted; overlapping naps merge. 0 only when Garmin's sleep record for the day lists no nap "
           "and was pulled after the day ended; a day pulled earlier stays empty, not 0.",
           NAP_CITE, source="Derived by Constellation from Garmin nap windows and sleep windows", digits=0)
    define("nap_n", "Naps", "n", "Naps", "day",
           "Number of naps that day (same rules and same 0 rule as nap_min).",
           NAP_CITE, source="Derived by Constellation from Garmin nap windows and sleep windows", digits=0)
    define("nap_end_h", "Last nap end", "h", "Naps", "day",
           "Local clock hour the day's last nap ended. Only on days with a nap. Garmin's guidance: a nap should end "
           "at least 1 h before the normal bedtime.",
           NAP_CITE, source="Derived by Constellation from Garmin nap windows", digits=2)
    define("sleep_24h_h", "Sleep incl. naps", "h", "Naps", "day",
           "Total sleep of the night that ended this morning plus nap time later this day: the grouping Garmin's own "
           "daily sleep record uses. Nap time is window length, so this is an upper bound. Needs the night (>=30 min) "
           "and a known nap_min.",
           NAP_CITE, source="Derived by Constellation from Garmin sleep summaries and nap windows", digits=2)
    define("nap_stress", "Nap stress", "", "Naps", "day",
           "Mean Garmin stress over the samples inside the day's nap windows (>=5 samples, about 15 min). "
           "Garmin: 0-25 is the rest range in which Body Battery charges.",
           "Garmin Stress Tracking; Garmin Body Battery", source="Derived by Constellation from Garmin intraday stress and nap windows", better="down", digits=1)
    define("nap_bb", "Nap Body Battery change", "", "Naps", "day",
           "Body Battery at each nap's end minus at its start (last sample at or before each, within 10 min), summed "
           "over the day's naps. Every nap needs both readings. Garmin's model, not a measurement.",
           "Garmin Body Battery", source="Derived by Constellation from Garmin intraday body battery and nap windows", better="up", digits=0)

    def record_final(n, o):
        """Garmin's sleep record for local day o was pulled after that day ended. Naps arrive in that
        record, so only then does 'no nap listed' mean no nap."""
        try:
            pulled = P(n["update_ts"])
        except (TypeError, ValueError):
            return False
        return pulled >= local_to_utc(datetime.combine(date.fromordinal(o + 1), time(0)))

    if nap_era is not None:
        for o in range(nap_era, max(max(nights, default=nap_era), max(naps_by_day)) + 1):
            segs, n = naps_by_day.get(o, []), nights.get(o)
            if segs:
                mins = sum((e - s).total_seconds() for s, e, _ in segs) / 60.0
            elif n is not None and record_final(n, o):
                mins = 0.0
            else:
                continue  # no record, or one pulled before the day ended: unknown, never zero
            put("nap_min", o, mins)
            put("nap_n", o, len(segs))
            if n is not None and n["tst"] >= 30:
                put("sleep_24h_h", o, (n["tst"] + mins) / 60)
            if not segs:
                continue
            day0 = datetime.combine(date.fromordinal(o), time(0))
            put("nap_end_h", o, (to_local(max(e for _, e, _ in segs)) - day0).total_seconds() / 3600)
            sv = [v for s, e, _ in segs for _, v in in_range(stress, stress_k, s, e)]
            if len(sv) >= 5:
                put("nap_stress", o, sum(sv) / len(sv))
            gains = [(last_at_or_before(bb, bb_k, s, 600), last_at_or_before(bb, bb_k, e, 600)) for s, e, _ in segs]
            if all(a is not None and b is not None for a, b in gains):
                put("nap_bb", o, sum(b - a for a, b in gains))

    # ------------------------------------------------ training / body
    define("train_load", "Training load", "", "Movement", "day",
           "Sum of activity_training_load on the local day (0 on worn days without activities).", source="Derived by Constellation from Garmin recorded activities", digits=0)
    define("activity_min", "Activity minutes", "min", "Movement", "day",
           "Sum of recorded activity durations (0 on worn days without activities).", source="Derived by Constellation from Garmin recorded activities", better="up", digits=0)
    define("intensity_min", "Intensity minutes", "min", "Movement", "day",
           "Garmin-computed intensity minutes — earned from HR (moderate/vigorous zones, per Garmin's 10-minute rule), not raw logged activity; summed per local day (0 on worn days).", source="Derived by Constellation from Garmin intensity-minutes reports", better="up", digits=0)
    define("weight_kg", "Weight", "kg", "Body", "day", "body_composition.weight / 1000 (last reading of the day).", source="Derived by Constellation from Garmin body-composition measurements", digits=1)
    worn = set(DAILY["steps"].keys())
    load, amin = defaultdict(float), defaultdict(float)
    for r in g.execute("SELECT start_ts, duration, activity_training_load FROM activity WHERE start_ts IS NOT NULL"):
        t = P(r[0])
        o = to_local(t).date().toordinal()
        load[o] += r[2] or 0
        amin[o] += (r[1] or 0) / 60
    for o in worn | set(load):
        put("train_load", o, load.get(o, 0.0))
        put("activity_min", o, amin.get(o, 0.0))
    im = defaultdict(float)
    for r in g.execute("SELECT timestamp, value FROM intensity_minutes"):
        im[to_local(P(r[0])).date().toordinal()] += r[1] or 0
    for o in worn:
        put("intensity_min", o, im.get(o, 0.0))
    for r in g.execute("SELECT timestamp, weight FROM body_composition WHERE weight > 0 ORDER BY timestamp"):
        put("weight_kg", to_local(P(r[0])).date().toordinal(), r[1] / 1000.0)

    # ------------------------------------------------ environment (Open-Meteo)
    # No place anchor (CONSTELLATION_WX_PLACE unset): no weather location is inferred.
    lat, lon, r = None, None, None
    if WX_PLACE:
        r = g.execute("SELECT AVG(start_latitude), AVG(start_longitude), COUNT(*) FROM activity "
                      "WHERE start_latitude IS NOT NULL AND location_name LIKE ?", (WX_PLACE + "%",)).fetchone()
    if r and r[2]:
        lat, lon = round(r[0], 1), round(r[1], 1)
    location = {"lat": lat, "lon": lon,
                "label": f"{WX_PLACE} (inferred from Garmin activity starts)" if WX_PLACE else "no place anchor set",
                "basis": (f"mean start of {r[2] if r else 0} {WX_PLACE} activities, rounded to 0.1 deg" if WX_PLACE
                          else "set CONSTELLATION_WX_PLACE to a Garmin location-name prefix")}
    define("tmax_c", "Outdoor max temp", "°C", "Environment", "day", "Open-Meteo ERA5 daily max 2 m temperature.", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("app_tmax_c", "Apparent max temp", "°C", "Environment", "day",
           "Open-Meteo apparent (feels-like) max: heat + humidity. Heat sensitivity is a common symptom trigger.",
           "Davis 2010", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("rh_mean", "Outdoor humidity", "%", "Environment", "day", "Open-Meteo mean relative humidity.", source="Derived by Constellation from Open-Meteo ERA5 daily weather", digits=0)
    define("dew_c", "Dew point", "°C", "Environment", "day", "Open-Meteo mean dew point (absolute moisture).", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("pressure_hpa", "Pressure (MSL)", "hPa", "Environment", "day", "Open-Meteo mean sea-level pressure.", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("pressure_d24", "Pressure change 24h", "hPa", "Environment", "day",
           "Day-over-day change in mean MSL pressure (front passage; anecdotal pain/spasticity link).", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("tmin_c", "Outdoor min temp", "°C", "Environment", "day", "Open-Meteo ERA5 daily min 2 m temperature.", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("t_range_c", "Temperature swing (day)", "°C", "Environment", "day",
           "Daily max minus min 2 m temperature (diurnal range).", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("tmax_d24", "High temp change 24h", "°C", "Environment", "day",
           "Day-over-day change in the daily max temperature (warm-ups and cold snaps).", source="Derived by Constellation from Open-Meteo ERA5 daily weather")
    define("pressure_range", "Pressure range (day)", "hPa", "Environment", "day",
           "Max minus min of hourly MSL pressure within the ET day (Open-Meteo hourly; >=20 observed hours).", source="Derived by Constellation from Open-Meteo ERA5 hourly pressure")
    define("pressure_tend3h", "Fastest 3h pressure change", "hPa", "Environment", "day",
           "Largest 3-hour change in hourly MSL pressure ending in the ET day, signed (negative = falling). "
           "Meteorological pressure tendency; >=20 observed hours.", source="Derived by Constellation from Open-Meteo ERA5 hourly pressure")
    # Open-Meteo aggregates its daily values over fixed UTC-5 days for the whole response (no DST shift), so in
    # summer its "day" runs 01:00-01:00 EDT. The hourly-derived pressure range and 3-h change use true ET days.
    for d_ in DEFS:
        if d_["id"] in ("tmax_c", "tmin_c", "t_range_c", "tmax_d24", "app_tmax_c", "rh_mean", "dew_c",
                        "pressure_hpa", "pressure_d24"):
            d_["method"] += " Open-Meteo daily aggregate over fixed UTC-5 days (01:00-01:00 EDT in summer)."
    define("daylight_h", "Daylight", "h", "Environment", "day", "Open-Meteo daylight duration (photoperiod).", source="Derived by Constellation from Open-Meteo ERA5 daily weather", digits=2)
    define("sunshine_h", "Sunshine", "h", "Environment", "day",
           "Open-Meteo sunshine duration: light exposure / vitamin-D season proxy.", source="Derived by Constellation from Open-Meteo ERA5 daily weather", digits=2)
    wx = {}
    if lat is not None:
        start = S(min(nights) - 2) if nights else "2021-12-01"
        end_arch = (date.today() - timedelta(days=2)).isoformat()
        vars_ = "temperature_2m_max,temperature_2m_min,apparent_temperature_max,relative_humidity_2m_mean," \
                "dew_point_2m_mean,pressure_msl_mean,daylight_duration,sunshine_duration"
        # The key names the variables, so adding one refetches once. hourly=pressure_msl feeds the in-day
        # pressure range and the fastest 3-h change.
        key = f"{lat},{lon},{start}|daily={vars_}|hourly=pressure_msl"
        cached, stale = None, None
        if os.path.exists(WX_CACHE):
            cached = json.load(open(WX_CACHE, encoding="utf-8"))
            if cached.get("key") != key or cached.get("end", "") < end_arch:
                stale, cached = (cached if cached.get("key") == key else None), None
        if cached:
            wx = cached["days"]
            print("weather cache", len(wx))
        else:
            def fetch(base, extra):
                q = {"latitude": lat, "longitude": lon, "daily": vars_, "timezone": "America/New_York", **extra}
                with urllib.request.urlopen(base + "?" + urllib.parse.urlencode(q), timeout=60) as resp_:
                    return json.loads(resp_.read())["daily"]

            def fetch_hourly(base, extra):
                q = {"latitude": lat, "longitude": lon, "hourly": "pressure_msl", "timezone": "GMT", **extra}
                with urllib.request.urlopen(base + "?" + urllib.parse.urlencode(q), timeout=120) as resp_:
                    h = json.loads(resp_.read())["hourly"]
                return h["time"], h["pressure_msl"]
            try:
                archive = {"start_date": start, "end_date": end_arch}
                recent = {"past_days": 10, "forecast_days": 1}
                parts = [fetch("https://archive-api.open-meteo.com/v1/archive", archive)]
                times, values = fetch_hourly("https://archive-api.open-meteo.com/v1/archive", archive)
                try:
                    parts.append(fetch("https://api.open-meteo.com/v1/forecast", recent))
                    t2, v2 = fetch_hourly("https://api.open-meteo.com/v1/forecast", recent)
                    seen = set(times)
                    times = times + [t for t in t2 if t not in seen]
                    values = values + [v for t, v in zip(t2, v2) if t not in seen]
                except Exception as e:  # recent days optional
                    print("forecast fetch failed", type(e).__name__, e)
                for d in parts:
                    for i, day in enumerate(d["time"]):
                        row = {k: d[k][i] for k in d if k != "time"}
                        if all(v is None for v in row.values()):
                            continue
                        if day in wx and parts.index(d) > 0:
                            continue
                        wx[day] = row
                for day, x in pressure_days(times, values).items():
                    if day in wx:
                        wx[day].update(p_max=x["max"], p_min=x["min"], p_tend3h=x["tend3h"], p_hours=x["n"])
                json.dump({"key": key, "end": end_arch, "days": wx}, open(WX_CACHE, "w", encoding="utf-8"))
                print("weather fetched", len(wx))
            except Exception as e:
                print("weather FAIL", type(e).__name__, e)
                if stale:  # keep the last good weather rather than dropping every environment series
                    wx = stale["days"]
                    print("weather: using the previous cache through", stale.get("end"), len(wx))
    prev_p, prev_t = None, None
    for day in sorted(wx):
        row, o = wx[day], O(day)
        put("tmax_c", o, row.get("temperature_2m_max"))
        tmax, tmin = row.get("temperature_2m_max"), row.get("temperature_2m_min")
        put("tmin_c", o, tmin)
        if tmax is not None and tmin is not None:
            put("t_range_c", o, tmax - tmin)
        if tmax is not None and prev_t is not None and prev_t[0] == o - 1:
            put("tmax_d24", o, tmax - prev_t[1])
        prev_t = (o, tmax) if tmax is not None else prev_t
        if row.get("p_max") is not None and row.get("p_min") is not None:
            put("pressure_range", o, row["p_max"] - row["p_min"])
        put("pressure_tend3h", o, row.get("p_tend3h"))
        put("app_tmax_c", o, row.get("apparent_temperature_max"))
        put("rh_mean", o, row.get("relative_humidity_2m_mean"))
        put("dew_c", o, row.get("dew_point_2m_mean"))
        p = row.get("pressure_msl_mean")
        put("pressure_hpa", o, p)
        if p is not None and prev_p is not None and prev_p[0] == o - 1:
            put("pressure_d24", o, p - prev_p[1])
            if abs(p - prev_p[1]) >= 12:
                flag(o, "pressure", "ctx", f"Pressure swing {p - prev_p[1]:+.0f} hPa")
        prev_p = (o, p) if p is not None else prev_p
        if row.get("daylight_duration") is not None:
            put("daylight_h", o, row["daylight_duration"] / 3600)
        if row.get("sunshine_duration") is not None:
            put("sunshine_h", o, row["sunshine_duration"] / 3600)
        at = row.get("apparent_temperature_max")
        if at is not None and at >= 32:
            flag(o, "heat", "ctx", f"Heat: feels-like {at * 9 / 5 + 32:.0f}°F outdoors")

    # ------------------------------------------------ Agent cognitive load
    define("h_user_msgs", "Agent user messages", "n", "Agent", "day",
           "Interactive user messages per local day (automated sources excluded).", source="Derived by Constellation from Agent state.db messages", digits=0)
    define("h_active_h", "Agent active hours", "h", "Agent", "day",
           "Distinct local clock hours with >=1 user message: time-on-task proxy.", source="Derived by Constellation from Agent state.db messages", digits=0)
    define("h_late_msgs", "Agent late-night msgs", "n", "Agent", "night",
           "User messages 22:00-04:00 local, keyed to the following wake date (aligns with that night).",
           source="Derived by Constellation from Agent state.db messages", better="down", digits=0)
    define("h_presleep_msgs", "Agent pre-sleep msgs", "n", "Agent", "night",
           "User messages in the 2h before that night's sleep onset (cognitive arousal at bedtime).",
           source="Derived by Constellation from Agent state.db messages and Garmin sleep onset", better="down", digits=0)
    agent_sources = {}
    if os.path.exists(AGENT_DB):
        h = sqlite3.connect(AGENT, uri=True)
        for src, cnt in h.execute("SELECT s.source, COUNT(*) FROM messages m JOIN sessions s ON s.id = m.session_id "
                                  "WHERE m.role = 'user' GROUP BY 1"):
            agent_sources[src or "?"] = cnt
        ts = [datetime.fromtimestamp(r[0], timezone.utc).replace(tzinfo=None) for r in h.execute(
            "SELECT m.timestamp FROM messages m JOIN sessions s ON s.id = m.session_id "
            "WHERE m.role = 'user' AND m.timestamp IS NOT NULL AND COALESCE(s.source,'') NOT IN (%s)"
            % ",".join("?" * len(AUTOMATED_SOURCES)), tuple(AUTOMATED_SOURCES))]
        ts.sort()
        if ts:
            per_day, hours, late = defaultdict(int), defaultdict(set), defaultdict(int)
            for t in ts:
                loc = to_local(t)
                o = loc.date().toordinal()
                per_day[o] += 1
                hours[o].add(loc.hour)
                if loc.hour >= 22:
                    late[o + 1] += 1
                elif loc.hour < 4:
                    late[o] += 1
            first, last = to_local(ts[0]).date().toordinal(), to_local(ts[-1]).date().toordinal()
            for o in range(first, last + 1):
                put("h_user_msgs", o, per_day.get(o, 0))
                put("h_active_h", o, len(hours.get(o, ())))
            for o, n in night_list:
                if first < o <= last + 1:
                    put("h_late_msgs", o, late.get(o, 0))
                    s0 = n["s"]
                    i, j = bisect_left(ts, s0 - timedelta(hours=2)), bisect_left(ts, s0)
                    put("h_presleep_msgs", o, j - i)
        h.close()
    print("agent user msgs by source", agent_sources)

    # ------------------------------------------------ Day↔Night boundary
    define("presleep_stress_3h", "Pre-sleep stress (3h)", "", "Day↔Night boundary", "night",
           "Mean Garmin stress over [onset−3h, onset); requires >=3 samples, span >= 50% of window, and no gap >15m, the window's edges included. "
           "A nap inside the window clips it to the awake stretch after the nap.",
           source="Derived by Constellation from Garmin intraday stress, sleep onset and nap windows", better="down", digits=1)
    define("presleep_hr_3h", "Pre-sleep HR (3h)", "bpm", "Day↔Night boundary", "night",
           "Mean HR over [onset−3h, onset); requires >=3 samples, span >= 50% of window, and no gap >15m, the window's edges included. "
           "A nap inside the window clips it to the awake stretch after the nap.",
           source="Derived by Constellation from Garmin intraday heart rate, sleep onset and nap windows", better="down", digits=1)
    define("presleep_bb", "Pre-sleep Body Battery", "", "Day↔Night boundary", "night",
           "Last body-battery sample at or before onset−5m (bedtime budget); requires sample within 15m of cutoff.",
           source="Derived by Constellation from Garmin body battery and sleep onset", better=None, digits=0)
    define("morn_eve_stress_gap", "Evening−morning stress gap", "", "Day↔Night boundary", "night",
           "Evening mean stress (18:00→onset) minus morning mean stress (wake→wake+2h); requires >=3 samples, span >= 50%, and no gap >15m, the window's edges included. "
           "Naps clip either window to its awake stretch next to onset or wake.",
           source="Derived by Constellation from Garmin intraday stress, sleep windows and nap windows", better="down", digits=1)
    define("morn_eve_hr_gap", "Evening−morning HR gap", "bpm", "Day↔Night boundary", "night",
           "Evening mean HR (18:00→onset) minus morning mean HR (wake→wake+2h); requires >=3 samples, span >= 50%, and no gap >15m, the window's edges included. "
           "Naps clip either window to its awake stretch next to onset or wake.",
           source="Derived by Constellation from Garmin intraday heart rate, sleep windows and nap windows", better="down", digits=1)
    define("wake_stress_slope", "Wake stress slope (2h)", "/h", "Day↔Night boundary", "night",
           "OLS slope (per hour) of Garmin stress over the first 2h post-wake [wake, wake+2h]; requires >=3 samples, span >= 50%, and no gap >15m, the window's edges included. "
           "The window ends early when a nap starts inside it.",
           source="Derived by Constellation from Garmin intraday stress, sleep windows and nap windows", better="down", digits=2)

    # A boundary metric without a value gets its reason here: which guard failed, with its numbers.
    null_reasons = defaultdict(dict)

    def judge(rows, win_start, win_end, lo, hi):
        """The fault of one window's samples, or None. With no awake stretch left, the window is nap time."""
        if hi <= lo:
            return {"guard": "nap"}
        return window_fault([r[0] for r in rows], win_start, win_end, lo, hi)

    def why(o, metric, parts, named=False):
        """parts: [(window name, what its samples are, fault)]. `named` puts the window's name before each part."""
        null_reasons[S(o)][metric] = {
            "text": "; ".join((f"{w}: " if named else "") + fault_text(f, what) for w, what, f in parts),
            "parts": [dict({"window": w}, **fault_json(f)) for w, what, f in parts]}

    for s0, e0, o in sleep_windows:
        loc_s0 = to_local(s0)
        if loc_s0.hour >= 12:
            eve_start_loc = datetime.combine(loc_s0.date(), time(18, 0))
        else:
            eve_start_loc = datetime.combine(loc_s0.date() - timedelta(days=1), time(18, 0))
        eve_start_utc = local_to_utc(eve_start_loc)

        morn_start = e0
        morn_end = e0 + timedelta(hours=2)
        # These windows describe the waking evening and morning. A nap inside one clips it to the
        # awake stretch next to its anchor (after the last nap before onset, before the first nap
        # after wake). The coverage rule still measures against the full window, so a window a nap
        # leaves less than half of gives no value rather than a value from a sliver. Gaps are
        # measured inside the awake stretch, its two ends included.
        win_s = s0 - timedelta(hours=3)
        pre_from = nap_ix.awake_since(win_s, s0)
        eve_from = nap_ix.awake_since(eve_start_utc, s0) if eve_start_utc < s0 else s0
        morn_to = nap_ix.awake_until(morn_start, morn_end)

        # 1. presleep_stress_3h: mean stress over [onset-3h, onset)
        if stress_k and s0 >= stress_k[0]:
            st_3h = in_range(stress, stress_k, pre_from, s0)
            fault = judge(st_3h, win_s, s0, pre_from, s0)
            if fault is None:
                put("presleep_stress_3h", o, sum(r[1] for r in st_3h) / len(st_3h))
            else:
                why(o, "presleep_stress_3h", [("pre-sleep", "stress", fault)])
            # Every long gap in the window's stress samples is flagged, with what the watch reported
            # inside it: Garmin's code per slot, and whether heart rate was recorded.
            gaps = long_gaps([r[0] for r in st_3h], pre_from, s0)
            if gaps:
                details = [gap_detail(w, a, b, codes or [], code_k, hr_pos_k) for w, a, b in gaps]
                FLAGS[o].append({"id": "no_stress", "level": "diag", "text": no_stress_text(details), "gaps": details})

        # 2. presleep_hr_3h: mean HR over [onset-3h, onset)
        if hr_k and s0 >= hr_k[0]:
            hr_3h = [r for r in in_range(hr, hr_k, pre_from, s0) if r[1] > 0]
            fault = judge(hr_3h, win_s, s0, pre_from, s0)
            if fault is None:
                put("presleep_hr_3h", o, sum(r[1] for r in hr_3h) / len(hr_3h))
            else:
                why(o, "presleep_hr_3h", [("pre-sleep", "heart rate", fault)])

        # 3. presleep_bb: last body-battery sample at or before onset-5m
        if bb_k and s0 >= bb_k[0]:
            cutoff = s0 - timedelta(minutes=5)
            idx = bisect_right(bb_k, cutoff) - 1
            if idx >= 0:
                age = (cutoff - bb[idx][0]).total_seconds()
                if age <= GUARD_GAP_SEC:
                    put("presleep_bb", o, bb[idx][1])
                else:
                    why(o, "presleep_bb", [("pre-sleep", "Body Battery", {
                        "guard": "stale", "age_min": round(age / 60), "limit_min": round(GUARD_GAP_SEC / 60)})])
            else:
                # Body Battery's era began, but no sample sits at or before the cutoff (first-night hairline).
                why(o, "presleep_bb", [("pre-sleep", "Body Battery", {
                    "guard": "stale", "limit_min": round(GUARD_GAP_SEC / 60)})])

        # Morning stress for gap and slope
        morn_st, morn_fault = [], None
        morn_era = bool(stress_k) and morn_start >= stress_k[0]
        if morn_era:
            morn_st = [r for r in in_range(stress, stress_k, morn_start, morn_to + timedelta(seconds=1)) if r[0] <= morn_to]
            morn_fault = judge(morn_st, morn_start, morn_end, morn_start, morn_to)

        # 4. morn_eve_stress_gap
        if morn_era and s0 >= stress_k[0] and eve_start_utc >= stress_k[0]:
            eve_st = in_range(stress, stress_k, eve_from, s0) if eve_start_utc < s0 else []
            eve_fault = judge(eve_st, eve_start_utc, s0, eve_from, s0) if eve_start_utc < s0 else {"guard": "window"}
            parts = [(w, "stress", f) for w, f in (("evening", eve_fault), ("morning", morn_fault)) if f]
            if parts:
                why(o, "morn_eve_stress_gap", parts, named=True)
            else:
                eve_mean = sum(r[1] for r in eve_st) / len(eve_st)
                morn_mean = sum(r[1] for r in morn_st) / len(morn_st)
                put("morn_eve_stress_gap", o, eve_mean - morn_mean)

        # 5. morn_eve_hr_gap
        if hr_k and s0 >= hr_k[0] and eve_start_utc >= hr_k[0] and morn_start >= hr_k[0]:
            morn_hr = [r for r in in_range(hr, hr_k, morn_start, morn_to + timedelta(seconds=1)) if r[0] <= morn_to and r[1] > 0]
            morn_hr_fault = judge(morn_hr, morn_start, morn_end, morn_start, morn_to)
            eve_hr = [r for r in in_range(hr, hr_k, eve_from, s0) if r[1] > 0] if eve_start_utc < s0 else []
            eve_fault = judge(eve_hr, eve_start_utc, s0, eve_from, s0) if eve_start_utc < s0 else {"guard": "window"}
            parts = [(w, "heart rate", f) for w, f in (("evening", eve_fault), ("morning", morn_hr_fault)) if f]
            if parts:
                why(o, "morn_eve_hr_gap", parts, named=True)
            else:
                eve_mean = sum(r[1] for r in eve_hr) / len(eve_hr)
                morn_mean = sum(r[1] for r in morn_hr) / len(morn_hr)
                put("morn_eve_hr_gap", o, eve_mean - morn_mean)

        # 6. wake_stress_slope
        if morn_era and morn_fault:
            why(o, "wake_stress_slope", [("morning", "stress", morn_fault)])
        elif morn_era:
            xs = [(r[0] - morn_start).total_seconds() / 3600.0 for r in morn_st]
            ys = [r[1] for r in morn_st]
            n_pts = len(xs)
            mx, my = sum(xs) / n_pts, sum(ys) / n_pts
            var_x = sum((x - mx) ** 2 for x in xs)
            cov_xy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
            if var_x > 1e-12:
                put("wake_stress_slope", o, cov_xy / var_x)

    # ------------------------------------------------ findings (change points)
    findings = []
    for mid_ in ("hrv_weekly", "rhr", "resp_rate", "tst_h", "sleep_eff", "midpoint_h", "sri7", "adi"):
        ser = sorted(DAILY.get(mid_, {}).items())
        if len(ser) < 60:
            continue
        xs = [v for _, v in ser]
        cps = binseg(xs, min_seg=28)
        bounds = [0] + cps + [len(xs)]
        segs = []
        for a, b in zip(bounds, bounds[1:]):
            segs.append({"from": S(ser[a][0]), "to": S(ser[b - 1][0]), "n": b - a,
                         "mean": round(sum(xs[a:b]) / (b - a), 2)})
        findings.append({"metric": mid_, "segments": segs})

    # ------------------------------------------------ coverage + write
    g.close()
    cov = {}
    for d in DEFS:
        ser = DAILY[d["id"]]
        if ser:
            vals = list(ser.values())
            d["coverage"] = {"n": len(ser), "min": S(min(ser)), "max": S(max(ser)),
                             "median": round(med(vals), d["digits"])}
        else:
            d["coverage"] = {"n": 0}
        cov[d["id"]] = d["coverage"]
    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "conventions": {
            "night_key": "Garmin calendar_date = wake date",
            "day_key": "America/New_York local date, DST-correct",
            "lag_hint": "day D exposure vs the following night = lag +1",
            "eras": {
                "night_only": "2021-12 .. 2026-06: nightly summaries only (RHR, sleep stages, SpO2; respiration & sleep stress from 2024)",
                "watch": "2026-07 ..: intraday HR/stress/BB/respiration/SpO2, nightly HRV, real steps",
                "steps_placeholder": "steps rows before 2026-07 are zero-filled with activity_level='none' and are excluded",
                "naps": ("no nap table in the warehouse: naps are not known and nothing is excluded" if naps is None
                         else "no naps recorded" if nap_era is None
                         else f"{S(nap_era)} ..: Garmin nap windows; nap metrics start here, and before it a nap could not be told from awake time"),
            },
            "nap_rule": "A nap is sleep: awake-state metrics leave nap windows out; nap parts inside a sleep window count once, as night sleep",
        },
        "location": location,
        "defs": DEFS,
        "daily": {k: {S(o): v for o, v in sorted(ser.items())} for k, ser in DAILY.items()},
        "adi_parts": parts_out,
        "naps": {"known": naps is not None, "windows": len(naps or []), "segments": len(nap_ix.segs),
                 "first": S(nap_era) if nap_era is not None else None},
        "flags": {S(o): v for o, v in sorted(FLAGS.items())},
        "null_reasons": dict(sorted(null_reasons.items())),
        "stress_codes": {"known": codes is not None, "slots": len(codes or [])},
        "findings": findings,
        "agent_sources": agent_sources,
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote", OUT, os.path.getsize(OUT))
    for d in DEFS:
        c = d["coverage"]
        print(f'{d["id"]:<16} n={c.get("n", 0):<5} {c.get("min", "")}..{c.get("max", "")} median={c.get("median", "")}')
    for fd in findings:
        print("CP", fd["metric"], [(s["from"], s["mean"]) for s in fd["segments"]])
    print("flags", sum(len(v) for v in FLAGS.values()), "on", len(FLAGS), "dates")
    print("boundary metrics without a value, with a reason:", sum(len(v) for v in null_reasons.values()),
          "on", len(null_reasons), "nights; stress codes", "not in the warehouse" if codes is None else len(codes))


if __name__ == "__main__":
    main()
