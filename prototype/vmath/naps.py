"""N. Naps: the nap rule and the nap metrics, recomputed from the warehouse without the exporter's code.

The exporter looks naps up with bisect over one sorted list. This module buckets the segments by UTC
day and tests membership by scanning the day's few segments, so a mistake in either search shows up as
a difference. It also rebuilds the segments its own way (boundary sweep), and checks the totals against
Garmin's own daily nap total, which the exporter never reads.
"""
import bisect
import sqlite3
import statistics
from collections import defaultdict
from datetime import date, datetime, time, timedelta

from sources import GARMIN_DB, ro

from vmath.common import O, S, chk, et_offset, local_to_utc, note

DAY = timedelta(days=1)


def _p(text):
    return datetime.strptime(text[:19], "%Y-%m-%d %H:%M:%S")


def _local(u):
    return u + timedelta(hours=et_offset(u))


def sweep_segments(naps, nights):
    """Nap time outside every night window, by a boundary sweep: +1/-1 events for naps and nights, and a
    stretch counts while a nap is open and no night is. Touching or overlapping stretches are one segment.
    naps: [(start, end, day ordinal)], nights: [(start, end)]. Returns [(start, end, day ordinal)]."""
    events = []
    for s, e, _ in naps:
        events += [(s, 1, "nap"), (e, -1, "nap")]
    for s, e in nights:
        events += [(s, 1, "night"), (e, -1, "night")]
    events.sort(key=lambda x: (x[0], x[1]))     # at one instant, closings come before openings
    open_ = {"nap": 0, "night": 0}
    out, since = [], None
    for t, delta, kind in events:
        was = open_["nap"] > 0 and open_["night"] == 0
        open_[kind] += delta
        now = open_["nap"] > 0 and open_["night"] == 0
        if now and not was:
            since = t
        elif was and not now and since is not None:
            if t > since:
                if out and since <= out[-1][1]:
                    out[-1] = (out[-1][0], t)
                else:
                    out.append((since, t))
            since = None
    # a segment belongs to the day of the first nap that reaches into it
    starts = sorted(naps)
    dated = []
    for s, e in out:
        day = next((d for ns, ne, d in starts if ns < e and ne > s), None)
        dated.append((s, e, day))
    return dated


class NapBook:
    """Nap segments bucketed by UTC day; every question is answered by scanning the day's segments."""

    def __init__(self, segs):
        self.segs = list(segs)
        self.by_day = defaultdict(list)
        for s, e, _ in self.segs:
            d = s.date()
            while d <= e.date():
                self.by_day[d].append((s, e))
                d += DAY

    def _near(self, a, b):
        out, d = [], a.date() - DAY
        while d <= b.date():
            out += self.by_day.get(d, [])
            d += DAY
        return out

    def covers(self, t):
        return any(s <= t < e for s, e in self.by_day.get(t.date(), ()))

    def overlaps(self, a, b):
        """Some nap time inside the closed span [a, b]."""
        return any(s <= b and e > a for s, e in self._near(a, b))

    def awake_until(self, a, b):
        if self.covers(a):
            return a
        return min([s for s, _ in self._near(a, b) if a < s < b], default=b)

    def awake_since(self, a, b):
        near = [(s, e) for s, e in self._near(a, b) if s < b]
        if any(e >= b for _, e in near):
            return b
        return max([e for _, e in near if e > a], default=a)


def load(gcon):
    """(nights by ordinal, sorted sleep windows, NapBook or None, raw nap count)."""
    nights = {}
    for cd, sts, ets, sec, deep, light, rem, upd in gcon.execute(
            "SELECT calendar_date, start_ts, end_ts, sleep_time_seconds, deep_sleep_seconds, light_sleep_seconds, "
            "rem_sleep_seconds, update_ts FROM sleep WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL "
            "ORDER BY calendar_date"):
        stages = (deep or 0) + (light or 0) + (rem or 0)
        nights[O(cd)] = {"s": _p(sts), "e": _p(ets), "tst": (sec or stages) / 60.0, "upd": upd}
    windows = sorted((n["s"], n["e"]) for n in nights.values())
    if not gcon.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nap'").fetchone():
        return nights, windows, None, 0
    raw = [(_p(s), _p(e), O(d)) for s, e, d in gcon.execute(
        "SELECT start_ts, end_ts, calendar_date FROM nap WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL "
        "AND calendar_date IS NOT NULL ORDER BY start_ts")]
    return nights, windows, NapBook(sweep_segments(raw, windows)), len(raw)


def section_n(D):
    print("\n=== N. naps: the nap rule and the nap metrics (warehouse recompute) ===")
    daily = D["daily"]

    def stored(mid):
        return {O(k): v for k, v in daily.get(mid, {}).items()}

    def cmp(name, mine, theirs, tol=0.0):
        bad = []
        for o in set(mine) | set(theirs):
            a, b = mine.get(o), theirs.get(o)
            if a is None or b is None or abs(a - b) > tol:
                bad.append((S(o), a, b))
        chk(f"N {name} ({len(theirs)} pts)", not bad, "; ".join(str(x) for x in bad[:3]) + (" ..." if len(bad) > 3 else ""))

    gcon = sqlite3.connect(ro(GARMIN_DB), uri=True)
    nights, windows, book, n_raw = load(gcon)
    info = D.get("naps") or {}
    if book is None:
        chk("N no nap table: the export records that naps are not known", info.get("known") is False
            and not stored("nap_min") and not stored("sri7_nap"), str(info))
        gcon.close()
        return
    segs = book.segs
    chk("N nap windows and segments match the export's count",
        info.get("known") is True and info.get("windows") == n_raw and info.get("segments") == len(segs),
        f"export {info.get('windows')}/{info.get('segments')} vs warehouse {n_raw}/{len(segs)}")
    if not segs:
        chk("N no naps: no nap metrics", not stored("nap_min") and not stored("sri7_nap"))
        gcon.close()
        return
    era = min(d for _, _, d in segs)
    chk("N nap era starts at the first nap day", info.get("first") == S(era), f"{info.get('first')} vs {S(era)}")

    w_starts = [w[0] for w in windows]

    def asleep(u):          # the exporter's night rule: the window that started before u, end inclusive
        i = bisect.bisect_left(w_starts, u) - 1
        return i >= 0 and windows[i][0] <= u <= windows[i][1]

    def awake(u):
        return not asleep(u) and not book.covers(u)

    def local_ord(u):
        return _local(u).date().toordinal()

    # ---- N1 segments never overlap night sleep or each other
    clash = [(s, e) for s, e, _ in segs if any(a < e and b > s for a, b in windows[max(0, bisect.bisect_left(w_starts, s) - 2):bisect.bisect_left(w_starts, e) + 1])]
    order = all(segs[i][1] < segs[i + 1][0] for i in range(len(segs) - 1))
    chk("N segments are disjoint from night sleep and from each other", not clash and order, f"{len(segs)} segments")

    # ---- N2 nap_min, nap_n, nap_end_h, sleep_24h_h
    by_day = defaultdict(list)
    for s, e, d in segs:
        by_day[d].append((s, e))

    def final(o):           # Garmin's record for local day o was pulled after that day ended
        n = nights.get(o)
        try:
            return n is not None and _p(n["upd"]) >= local_to_utc(datetime.combine(date.fromordinal(o + 1), time(0)))
        except (TypeError, ValueError):
            return False

    m_min, m_n, m_end, m_24 = {}, {}, {}, {}
    for o in range(era, max(max(nights), max(by_day)) + 1):
        if o in by_day:
            mins = sum((e - s).total_seconds() for s, e in by_day[o]) / 60.0
        elif final(o):
            mins = 0.0
        else:
            continue
        m_min[o], m_n[o] = round(mins, 0), len(by_day.get(o, ()))
        if o in nights and nights[o]["tst"] >= 30:
            m_24[o] = round((nights[o]["tst"] + mins) / 60, 2)
        if o in by_day:
            last = max(e for _, e in by_day[o])
            m_end[o] = round((_local(last) - datetime.combine(date.fromordinal(o), time(0))).total_seconds() / 3600, 2)
    cmp("nap_min = minutes in the day's nap segments; 0 only on a completed record", m_min, stored("nap_min"))
    cmp("nap_n = segments that day", m_n, stored("nap_n"))
    cmp("nap_end_h = local clock hour the last nap ended", m_end, stored("nap_end_h"), 0.006)
    cmp("sleep_24h_h = (night TST + nap minutes) / 60", m_24, stored("sleep_24h_h"), 0.006)
    early = [S(o) for o in stored("nap_min") if stored("nap_min")[o] == 0 and not final(o)]
    chk("N no zero on a record pulled before its day ended", not early, str(early[:4]))
    chk("N nothing before the nap era", not [o for m in ("nap_min", "nap_n", "sleep_24h_h", "sri7_nap")
                                              for o in stored(m) if o < era])

    # ---- N3 against Garmin's own daily nap total, which the exporter never reads
    garmin = {O(cd): (sec or 0) / 60.0 for cd, sec in gcon.execute("SELECT calendar_date, nap_time_seconds FROM sleep")}
    both = [o for o in m_min if o in garmin]
    over = [S(o) for o in both if m_min[o] > garmin[o] + 1.0]
    same = sum(1 for o in both if abs(m_min[o] - garmin[o]) <= 1.0)
    chk("N nap_min never exceeds Garmin's daily nap total", not over, str(over[:4]))
    note(f"nap_min equals Garmin's daily total on {same} of {len(both)} days; the other {len(both) - same} are days "
         f"where a nap overlaps the night's sleep window or another nap (counted once)")

    # ---- N4 nap_stress and nap_bb
    stress = [(_p(t), v) for t, v in gcon.execute("SELECT timestamp, value FROM stress WHERE value >= 0 ORDER BY timestamp") if v is not None]
    bb = [(_p(t), v) for t, v in gcon.execute("SELECT timestamp, value FROM body_battery WHERE value >= 0 ORDER BY timestamp") if v is not None]
    st_k, bb_k = [x[0] for x in stress], [x[0] for x in bb]

    def bb_at(t):           # the last reading at or before t, at most 10 minutes old
        i = bisect.bisect_right(bb_k, t) - 1
        return bb[i][1] if i >= 0 and (t - bb_k[i]).total_seconds() <= 600 else None

    m_ns, m_nb = {}, {}
    for o, lst in by_day.items():
        vals = [v for s, e in lst for t, v in stress[bisect.bisect_left(st_k, s):bisect.bisect_left(st_k, e)]]
        if len(vals) >= 5:
            m_ns[o] = round(sum(vals) / len(vals), 1)
        pairs = [(bb_at(s), bb_at(e)) for s, e in lst]
        if all(a is not None and b is not None for a, b in pairs):
            m_nb[o] = round(float(sum(b - a for a, b in pairs)), 0)
    cmp("nap_stress = mean stress inside the day's naps (>=5 samples)", m_ns, stored("nap_stress"))
    cmp("nap_bb = sum of (Body Battery at nap end - at nap start)", m_nb, stored("nap_bb"))

    # ---- N5 awake stress: nap samples are not awake
    m_sa, m_hi, m_rest = {}, {}, {}
    per_day = defaultdict(list)
    for t, v in stress:
        if awake(t):
            per_day[local_ord(t)].append(v)
    for o, vals in per_day.items():
        if len(vals) * 3 < 360:
            continue
        m_sa[o] = round(sum(vals) / len(vals), 1)
        m_hi[o] = float(3 * sum(1 for v in vals if v >= 51))
        m_rest[o] = round(100 * sum(1 for v in vals if v <= 25) / len(vals), 1)
    cmp("stress_awake = mean over samples outside sleep and naps", m_sa, stored("stress_awake"))
    cmp("stress_hi_min", m_hi, stored("stress_hi_min"))
    cmp("stress_rest_pct", m_rest, stored("stress_rest_pct"))

    # ---- N6 nocturnal HR dip: the awake side leaves nap samples out
    hr = [(_p(t), v) for t, v in gcon.execute("SELECT timestamp, value FROM heart_rate ORDER BY timestamp") if v is not None]
    hr_k = [x[0] for x in hr]
    ordered = sorted(nights.items())            # calendar order, as the exporter walks the nights
    m_dip = {}
    for i, (o, n) in enumerate(ordered):
        s0, e0 = n["s"], n["e"]
        if not hr_k or s0 < hr_k[0]:
            continue
        prev_end = ordered[i - 1][1]["e"] if i else s0 - timedelta(hours=16)
        a = max(prev_end, s0 - timedelta(hours=16))
        day = [v for t, v in hr[bisect.bisect_left(hr_k, a):bisect.bisect_left(hr_k, s0)] if not book.covers(t)]
        night = [v for _, v in hr[bisect.bisect_left(hr_k, s0):bisect.bisect_left(hr_k, e0)]]
        if len(day) >= 180 and len(night) >= 60:
            dm, nm = sum(day) / len(day), sum(night) / len(night)
            m_dip[o] = round(100 * (dm - nm) / dm, 1)
    cmp("hr_dip = (awake mean without naps - sleeping mean) / awake mean", m_dip, stored("hr_dip"))

    # ---- N7 Body Battery drain: the low after the morning peak is an awake low
    m_drain = {}
    bb_day = defaultdict(list)
    for t, v in bb:
        bb_day[local_ord(t)].append((t, v))
    for o, rows in bb_day.items():
        if o not in nights:
            continue
        w = nights[o]["e"]
        morning = [(t, v) for t, v in rows if w <= t <= w + timedelta(hours=4)]
        if not morning:
            continue
        top = max(v for _, v in morning)
        pt = next(t for t, v in morning if v == top)
        after = [v for t, v in rows if t >= pt and awake(t)]
        if len(after) >= 60:
            m_drain[o] = round(float(top - min(after)), 0)
    cmp("bb_drain = morning peak - lowest awake value after it", m_drain, stored("bb_drain"))

    # ---- N8 regularity index with naps (bit masks per noon-to-noon block)
    offs = {O(cd): off for cd, off in gcon.execute("SELECT calendar_date, timezone_offset_hours FROM sleep")}
    gated = {o: n for o, n in nights.items() if n["tst"] >= 30}
    masks = {}
    for o, n in gated.items():
        off = offs.get(o)
        off = et_offset(n["s"]) if off is None else off
        start = datetime.combine(date.fromordinal(o - 1), time(12))
        bits = 0
        spans = [(n["s"], n["e"])] + [(s, e) for s, e in book._near(start - timedelta(hours=off + 3), start - timedelta(hours=off) + DAY)]
        for s, e in spans:
            a = int(((s + timedelta(hours=off)) - start).total_seconds() // 60)
            b = int(((e + timedelta(hours=off)) - start).total_seconds() // 60)
            for i in range(max(0, a), min(1440, b)):
                bits |= 1 << i
        masks[o] = bits
    m_sri = {}
    for o in gated:
        if o - 7 < era:
            continue
        pairs = [(1440 - (masks[k] ^ masks[k - 1]).bit_count()) / 1440
                 for k in range(o - 6, o + 1) if k in masks and k - 1 in masks and k - 1 >= o - 6]
        if len(pairs) >= 4:
            m_sri[o] = round(200 * (sum(pairs) / len(pairs)) - 100, 0)
    cmp("sri7_nap = SRI with nap minutes marked asleep (bitcount)", m_sri, stored("sri7_nap"))
    main = stored("sri7")
    gap = [m_sri[o] - main[o] for o in m_sri if o in main]
    if gap:
        note(f"sri7_nap - sri7 over {len(gap)} nights: median {statistics.median(gap):+.0f}, "
             f"range {min(gap):+.0f} to {max(gap):+.0f}")

    # ---- N9 registry
    defs = {d["id"]: d for d in D["defs"]}
    want = {"nap_min": ("Naps", "day"), "nap_n": ("Naps", "day"), "nap_end_h": ("Naps", "day"),
            "sleep_24h_h": ("Naps", "day"), "nap_stress": ("Naps", "day"), "nap_bb": ("Naps", "day"),
            "sri7_nap": ("Circadian", "night")}
    bad = [m for m, (grp, grain) in want.items()
           if m not in defs or (defs[m].get("group"), defs[m].get("grain")) != (grp, grain)
           or len(defs[m].get("tip", "")) <= 15 or len(defs[m].get("method", "")) <= 15 or not defs[m].get("cite")
           or not str(defs[m].get("source", "")).startswith("Derived by Constellation from")]
    chk("N nap metric registry (group, grain, tip, method, cite, source)", not bad, str(bad))
    gcon.close()
