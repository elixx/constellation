"""B. Payload consistency: derived metrics recomputed from the raw payloads, flag and change-point replay."""
import bisect
import json
import math
import os
import re
import sqlite3
import statistics
from datetime import date, datetime, time, timedelta

from sources import GARMIN_DB, ro

from vmath import naps as napmod
from vmath.common import O, S, SCR, chk, et_offset, local_to_utc, note
from vmath.formulas import binseg_js, binseg_replay, prior_vals, robust_z, window_vals


# ================================================================ B. payload consistency
def load_nights_chart():
    dc = json.load(open(os.path.join(SCR, "constellation-chart-data.json"), encoding="utf-8"))
    N = {}
    for r in dc["nights"]:
        o = O(r["calendar_date"])
        d = dict(r)
        d["s"] = datetime.strptime(r["start_ts"][:19], "%Y-%m-%d %H:%M:%S") if r.get("start_ts") else None
        d["e"] = datetime.strptime(r["end_ts"][:19], "%Y-%m-%d %H:%M:%S") if r.get("end_ts") else None
        stages = (r.get("deep_min") or 0) + (r.get("light_min") or 0) + (r.get("rem_min") or 0)
        tst_sec = r["sleep_h"] * 3600 if r.get("sleep_h") else 0
        d["tst"] = (tst_sec if tst_sec else stages) / 60.0  # minutes
        d["off"] = r["timezone_offset_hours"] if r.get("timezone_offset_hours") is not None else et_offset(d["s"])
        N[o] = d
    return N


def rel_hours(utc, off):
    loc = utc + timedelta(hours=off)
    h = loc.hour + loc.minute / 60
    return h - 24 if h >= 12 else h


def section_b():
    print("\n=== B. payload consistency (export_derived math, recomputed) ===")
    D = json.load(open(os.path.join(SCR, "constellation-derived.json"), encoding="utf-8"))
    DJ = json.load(open(os.path.join(SCR, "constellation-data.json"), encoding="utf-8"))
    N = load_nights_chart()
    daily = D["daily"]

    def stored(mid):
        return {O(k): v for k, v in daily.get(mid, {}).items()}

    st_tst = stored("tst_h")  # present iff the exporter's tst>=30min gate passed

    # tst reconstruction: chart sleep_h is the STAGE SUM, while export_derived uses
    # sleep_time_seconds (stages only as fallback). For nights where the stored tst_h
    # agrees with the stage sum, sleep_time==stages and we can verify exactly; the
    # rest (sleep_time != stages) are deferred to the DB pass.
    approx = []
    for o, n in N.items():
        stages = (n.get("deep_min") or 0) + (n.get("light_min") or 0) + (n.get("rem_min") or 0)
        n["stages"] = stages
        t = st_tst.get(o)
        if t is None:
            n["tst"] = None
            n["exact"] = False
        elif round(stages / 60, 2) == t:
            n["tst"] = stages
            n["exact"] = True
        else:
            n["tst"] = t * 60
            n["exact"] = False
            approx.append(o)
    note(f"tst basis: {sum(1 for n in N.values() if n['exact'])} nights verifiable exactly from payloads; "
         f"{len(approx)} nights have sleep_time_seconds != stage sum (Garmin columns disagree; "
         f"exporter correctly uses sleep_time_seconds) - exact values deferred to the DB pass")

    exact_nights = {o: n for o, n in N.items() if n.get("exact") and n["tst"] is not None}

    def cmp_series(name, mine, theirs, tol, border=0.0):
        bad, border_n = [], 0
        keys = set(mine) | set(theirs)
        for o in keys:
            a, b = mine.get(o), theirs.get(o)
            if a is None or b is None:
                bad.append((S(o), a, b))
            elif abs(a - b) > tol:
                if border and abs(a - b) <= border:
                    border_n += 1
                else:
                    bad.append((S(o), round(a, 4), round(b, 4)))
        chk(f"B {name} ({len(theirs)} pts)", not bad,
            ("; ".join(str(x) for x in bad[:4]) + (" ..." if len(bad) > 4 else "")) if bad else "")
        if border_n:
            note(f"{name}: {border_n} borderline within {border} (payload rounding)")
        return bad

    def restrict(d, keys):
        return {o: v for o, v in d.items() if o in keys}

    # B1 ln_rmssd
    mine = {o: round(math.log(n["hrv_ms"]), 3) for o, n in N.items() if n.get("hrv_ms")}
    cmp_series("ln_rmssd == round(ln(hrv_ms),3)", mine, stored("ln_rmssd"), 0.0)

    # B2 architecture (exact nights only)
    mine_tst, mine_eff, mine_deep, mine_rem = {}, {}, {}, {}
    for o, n in exact_nights.items():
        if not (n["s"] and n["e"]):
            continue
        tib = (n["e"] - n["s"]).total_seconds() / 60
        mine_tst[o] = round(n["tst"] / 60, 2)
        if tib > 0:
            mine_eff[o] = min(100.0, 100 * n["tst"] / tib)
        if n.get("deep_min") is not None:
            mine_deep[o] = 100 * n["deep_min"] / n["tst"]
        if n.get("rem_min") is not None:
            mine_rem[o] = 100 * n["rem_min"] / n["tst"]
    ex = set(exact_nights)
    cmp_series("tst_h (nights where sleep_time==stages)", mine_tst, restrict(stored("tst_h"), ex), 0.0)
    # sleep_eff / bb_charge_rate: tst is only known to round to stored tst_h (2dp),
    # so accept stored values consistent with tst in [tst_h*60-0.3, tst_h*60+0.3]
    # UNION [stages-0, stages+0] (sub-minute sleep_time!=stages is common in Garmin)
    eff_bad = []
    for o, n in exact_nights.items():
        if not (n["s"] and n["e"]) or o not in mine_eff:
            continue
        got = stored("sleep_eff").get(o)
        if got is None:
            eff_bad.append((S(o), "missing", None)); continue
        tib = (n["e"] - n["s"]).total_seconds() / 60
        t = st_tst[o] * 60
        lo, hi = min(n["stages"], t - 0.3), max(n["stages"], t + 0.3)
        if not (100 * lo / tib - 0.055 <= got <= min(100.0, 100 * hi / tib) + 0.055):
            eff_bad.append((S(o), round(mine_eff[o], 3), got))
    chk("B sleep_eff = 100*TST/TIB (cap 100; tst interval)", not eff_bad,
        f"{len(mine_eff)} pts" + (("; " + str(eff_bad[:3])) if eff_bad else ""))
    cmp_series("deep_pct", mine_deep, restrict(stored("deep_pct"), ex), 0.11)
    cmp_series("rem_pct", mine_rem, restrict(stored("rem_pct"), ex), 0.11)

    # B3 circadian timing (blocks need only start/end/offset; gate from stored tst_h)
    gated = {o: n for o, n in N.items() if n["tst"] is not None and n["s"] and n["e"]}
    mid = {}
    mine_on, mine_mid = {}, {}
    for o, n in gated.items():
        mine_on[o] = rel_hours(n["s"], n["off"])
        mid[o] = rel_hours(n["s"] + (n["e"] - n["s"]) / 2, n["off"])
        mine_mid[o] = mid[o]
    cmp_series("onset_h (local clock, -12..12)", mine_on, restrict(stored("onset_h"), set(gated)), 0.006)
    cmp_series("midpoint_h", mine_mid, restrict(stored("midpoint_h"), set(gated)), 0.006)
    mine_sd = {}
    for o in mid:
        w = window_vals(mid, o, 7)
        if len(w) >= 5:
            mine_sd[o] = statistics.pstdev(w) * 60
    cmp_series("midpoint_sd7 (pstdev x60)", mine_sd, restrict(stored("midpoint_sd7"), set(gated)), 0.6)

    # B4 SRI via bit-popcount (independent of the byte-loop comparison)
    blocks = {}
    for o, n in gated.items():
        block_start = datetime.combine(date.fromordinal(o - 1), time(12))
        a = int(((n["s"] + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
        b = int(((n["e"] + timedelta(hours=n["off"])) - block_start).total_seconds() // 60)
        arr = bytearray(1440)
        for i in range(max(0, a), min(1440, b)):
            arr[i] = 1
        blocks[o] = int.from_bytes(bytes(arr), "big")
    mine_sri = {}
    for o in mid:
        pairs = []
        for k in range(o - 6, o + 1):
            if k in blocks and k - 1 in blocks and k - 1 >= o - 6:
                mism = (blocks[k] ^ blocks[k - 1]).bit_count()
                pairs.append((1440 - mism) / 1440)
        if len(pairs) >= 4:
            mine_sri[o] = round(200 * (sum(pairs) / len(pairs)) - 100, 0)
    cmp_series("sri7 = 200*P(same 24h apart) - 100 (bitcount)", mine_sri,
               restrict(stored("sri7"), set(gated)), 0.0)

    # B5 HRV family
    ln = {o: math.log(n["hrv_ms"]) for o, n in N.items() if n.get("hrv_ms")}
    mine_h7, mine_cv, mine_lo, mine_hi = {}, {}, {}, {}
    for o in ln:
        w = window_vals(ln, o, 7)
        if len(w) >= 5:
            m = sum(w) / len(w)
            mine_h7[o] = math.exp(m)
            mine_cv[o] = 100 * statistics.pstdev(w) / m
        base = prior_vals(ln, o, 60)
        if len(base) >= 21:
            m, sd = sum(base) / len(base), statistics.pstdev(base)
            mine_lo[o] = math.exp(m - 0.5 * sd)
            mine_hi[o] = math.exp(m + 0.5 * sd)
    cmp_series("hrv7 = exp(mean ln, 7n >=5)", mine_h7, stored("hrv7"), 0.051)
    cmp_series("hrv_cv7 = 100 pstdev/mean ln", mine_cv, stored("hrv_cv7"), 0.011)
    cmp_series("hrv_band_lo = exp(m-0.5sd, prior60 >=21)", mine_lo, stored("hrv_band_lo"), 0.051)
    cmp_series("hrv_band_hi = exp(m+0.5sd)", mine_hi, stored("hrv_band_hi"), 0.051)

    # B6 rhr / resp deviations (integers -> exact)
    rhr = {o: n["rhr"] for o, n in N.items() if n.get("rhr")}
    rsp = {o: n["average_respiration"] for o, n in N.items() if n.get("average_respiration")}
    sst = {o: n["avg_sleep_stress"] for o, n in N.items() if n.get("avg_sleep_stress") is not None}
    tst = {o: n["tst"] for o, n in N.items() if n["tst"] is not None and n["tst"] >= 30}
    mine_rd, mine_pd = {}, {}
    for o, v in rhr.items():
        base = prior_vals(rhr, o, 30)
        if len(base) >= 14:
            mine_rd[o] = v - statistics.median(base)
    for o, v in rsp.items():
        base = prior_vals(rsp, o, 30)
        if len(base) >= 14:
            mine_pd[o] = v - statistics.median(base)
    cmp_series("rhr == Garmin rhr", {o: v for o, v in rhr.items()}, stored("rhr"), 0.0)
    cmp_series("rhr_dev = v - med(prior30 >=14)", mine_rd, stored("rhr_dev"), 0.051)
    cmp_series("resp_rate", {o: v for o, v in rsp.items()}, stored("resp_rate"), 0.0)
    cmp_series("resp_dev", mine_pd, stored("resp_dev"), 0.011)

    # B7 ADI parts + value
    mine_parts, mine_adi = {}, {}
    for o, n in N.items():
        parts = {}
        z = robust_z(rhr.get(o), prior_vals(rhr, o, 28), 1.0)
        if z is not None:
            parts["rhr"] = z
        z = robust_z(rsp.get(o), prior_vals(rsp, o, 28), 0.75)
        if z is not None:
            parts["resp"] = z
        z = robust_z(ln.get(o), prior_vals(ln, o, 28), 0.05)
        if z is not None:
            parts["hrv"] = -z
        z = robust_z(sst.get(o), prior_vals(sst, o, 28), 2.0)
        if z is not None:
            parts["sleep_stress"] = z
        if len(parts) >= 2:
            adi = sum(parts.values()) / len(parts)
            mine_adi[o] = adi
            mine_parts[o] = parts
    parts_out = D["adi_parts"]
    bad = []
    for o, parts in mine_parts.items():
        dstr = S(o)
        for k, v in parts.items():
            tv = parts_out.get(dstr, {}).get(k)
            if tv is None or abs(tv - round(v, 2)) > 0.005:
                bad.append((dstr, k, round(v, 3), tv))
    extra = set(parts_out) - {S(o) for o in mine_parts}
    chk("B adi_parts z (floors 1.0/0.75/0.05/2.0, prior28 >=14)", not bad and not extra,
        (str(bad[:2]) + f" extra_dates={len(extra)}") if (bad or extra) else f"{len(mine_parts)} nights")
    cmp_series("adi = mean(parts) (>=2 parts)", mine_adi, stored("adi"), 0.006)

    # B7b ADI flags: bad >= 2.5 raw; warn >= 1.5 with stored prev >= 1.5
    st_adi = stored("adi")
    mine_flag = {}
    for o, adi in mine_adi.items():
        prev = st_adi.get(o - 1)
        if adi >= 2.5:
            mine_flag[o] = "bad"
        elif adi >= 1.5 and prev is not None and prev >= 1.5:
            mine_flag[o] = "warn"
    their_flag = {o: next((f["level"] for f in v if f["id"] == "adi"), None)
                  for o, v in ((O(k), v) for k, v in D["flags"].items())}
    their_flag = {o: l for o, l in their_flag.items() if l}
    bad = [S(o) for o in set(mine_flag) | set(their_flag) if mine_flag.get(o) != their_flag.get(o)]
    chk("B adi flags (>=2.5 bad; >=1.5 x2 warn)", not bad, str(bad[:5]) if bad else f"{len(mine_flag)} flagged")

    # B8 unrestored
    tst_series = {o: n["tst"] for o, n in N.items() if n["tst"] is not None}
    mine_un, borderline_un = {}, []
    for o in tst_series:
        t = tst_series[o]
        tb = prior_vals(tst_series, o, 30)
        if len(tb) < 14:
            continue
        thr = statistics.median(tb) + 60
        if abs(t - thr) <= 5:
            borderline_un.append((S(o), round(t - thr, 1)))
        if t >= thr:
            parts = mine_parts.get(o)
            worse = parts is not None and len(parts) >= 2 and sum(parts.values()) / len(parts) >= 0.75
            mine_un[o] = 1 if worse else 0
        else:
            mine_un[o] = 0
    cmp_series("unrestored (TST>=med+60 AND adi>=0.75)", mine_un, restrict(stored("unrestored"), set(tst_series)), 0.0)
    if borderline_un:
        note(f"unrestored: {len(borderline_un)} night(s) within 5min of med+60 threshold: {borderline_un[:4]}")
    their_un = {O(k) for k, v in D["flags"].items() if any(f["id"] == "unrestored" for f in v)}
    mine_unf = {o for o, v in mine_un.items() if v == 1}
    chk("B unrestored flag == series==1", their_un == mine_unf,
        f"theirs={len(their_un)} mine={len(mine_unf)} diff={sorted(S(o) for o in their_un ^ mine_unf)[:4]}")

    # B9 90-day extract: waso / frag (data.json sleep_min = ROUND(sleep_time/60), the
    # exporter's own tst basis, so frag is verifiable within integer-minute rounding)
    dj_n = {r["calendar_date"]: r for r in DJ["nights"]}
    dj_set = {O(d) for d in dj_n}
    mine_was, mine_frag = {}, {}
    for dstr, r in dj_n.items():
        o = O(dstr)
        if r.get("awake_min") is not None:
            mine_was[o] = r["awake_min"]
        if r.get("awake_count") is not None and r.get("restless_moments_count") is not None and r.get("sleep_min"):
            mine_frag[o] = (r["awake_count"] + r["restless_moments_count"]) / (r["sleep_min"] / 60)
    cmp_series("waso_min == awake_min (90d extract)", mine_was, restrict(stored("waso_min"), dj_set), 0.51)
    cmp_series("frag_idx = (awake+restless)/TST_h", mine_frag, restrict(stored("frag_idx"), dj_set), 0.03)

    # B10 body battery (exact nights; adaptive tol for tst_h rounding on the rest)
    mine_bc = {}
    for o, n in N.items():
        if n.get("body_battery_change") is not None:
            mine_bc[o] = n["body_battery_change"]
    cmp_series("bb_charge == body_battery_change", mine_bc, stored("bb_charge"), 0.0)
    bcr_bad, n_bcr = [], 0
    for o, n in exact_nights.items():
        if n.get("body_battery_change") is None or n["tst"] < 120:
            continue
        chg, got = n["body_battery_change"], stored("bb_charge_rate").get(o)
        if got is None:
            bcr_bad.append((S(o), "missing", None)); continue
        n_bcr += 1
        t = st_tst[o] * 60
        lo, hi = min(n["stages"], t - 0.3), max(n["stages"], t + 0.3)
        if not (chg * 60 / hi - 0.005 <= got <= chg * 60 / lo + 0.005):
            bcr_bad.append((S(o), round(chg * 60 / n["stages"], 3), got))
    chk("B bb_charge_rate = change/TST_h (>=120min; tst interval)", not bcr_bad,
        f"{n_bcr} pts" + (("; " + str(bcr_bad[:3])) if bcr_bad else ""))

    # B11 flag replays: hrv_below, resp_up, pressure, heat
    st_h7, st_lo = stored("hrv7"), stored("hrv_band_lo")
    mine_hb = {o for o in st_h7 if o in st_lo and st_h7[o] < mine_lo.get(o, math.inf) and st_h7[o] < st_lo[o]}
    # exporter compares stored hrv7 (1dp) vs freshly computed exp(m-0.5sd)
    mine_hb = {o for o, v in st_h7.items() if o in mine_lo and v < mine_lo[o]}
    their_hb = {O(k) for k, v in D["flags"].items() if any(f["id"] == "hrv_below" for f in v)}
    chk("B hrv_below flag (h7 < band_lo)", mine_hb == their_hb,
        f"theirs={len(their_hb)} mine={len(mine_hb)} diff={sorted(S(o) for o in their_hb ^ mine_hb)[:4]}")

    st_pd = stored("resp_dev")
    mine_ru = {}
    for o, dv in st_pd.items():
        pv = st_pd.get(o - 1)
        if dv >= 2 or (dv >= 1 and pv is not None and pv >= 1 and st_pd.get(o - 2, 0) >= 1):
            mine_ru[o] = True
    their_ru = {O(k) for k, v in D["flags"].items() if any(f["id"] == "resp_up" for f in v)}
    chk("B resp_up flag (+2 once, or +1 x3 nights)", set(mine_ru) == their_ru,
        f"theirs={len(their_ru)} mine={len(mine_ru)} diff={sorted(S(o) for o in their_ru ^ set(mine_ru))[:4]}")

    st_p = stored("pressure_hpa")
    mine_pr = {o for o, v in st_p.items() if o - 1 in st_p and abs(v - st_p[o - 1]) >= 12}
    their_pr = {O(k) for k, v in D["flags"].items() if any(f["id"] == "pressure" for f in v)}
    chk("B pressure flag (|d24| >= 12 hPa)", mine_pr == their_pr,
        f"theirs={len(their_pr)} mine={len(mine_pr)} diff={sorted(S(o) for o in their_pr ^ mine_pr)[:4]}")
    st_ap = stored("app_tmax_c")
    mine_ht = {o for o, v in st_ap.items() if v >= 32}
    their_ht = {O(k) for k, v in D["flags"].items() if any(f["id"] == "heat" for f in v)}
    chk("B heat flag (apparent >= 32 C)", mine_ht == their_ht,
        f"theirs={len(their_ht)} mine={len(mine_ht)} diff={sorted(S(o) for o in their_ht ^ mine_ht)[:4]}")

    # B11b pressure_d24 internal consistency
    mine_d24 = {o: v - st_p[o - 1] for o, v in st_p.items() if o - 1 in st_p}
    cmp_series("pressure_d24 = p(o)-p(o-1)", mine_d24, stored("pressure_d24"), 0.02)

    # B12 findings / change points
    ok_all = True
    for fd in D["findings"]:
        mid_ = fd["metric"]
        ser = sorted((O(k), v) for k, v in daily.get(mid_, {}).items())
        xs = [v for _, v in ser]
        cj, cr = binseg_js(xs), binseg_replay(xs)
        bounds = [0] + cj + [len(xs)]
        segs = [{"from": S(ser[a][0]), "to": S(ser[b - 1][0]), "n": b - a,
                 "mean": round(sum(xs[a:b]) / (b - a), 2)} for a, b in zip(bounds, bounds[1:])]
        match = cj == cr and segs == fd["segments"]
        if not match:
            ok_all = False
            print(f"     {mid_}: cp_js={cj} cp_replay={cr} expected={fd['segments'][:3]}...")
    chk("B findings change-points (prefix-sum == brute replay == payload)", ok_all,
        f"{len(D['findings'])} metrics: " + ", ".join(f"{f['metric']}:{len(f['segments'])}seg" for f in D["findings"]))

    # B13 coverage medians
    bad = []
    for d in D["defs"]:
        cov = d.get("coverage", {})
        if not cov.get("n"):
            continue
        vals = list(daily.get(d["id"], {}).values())
        if round(statistics.median(vals), d.get("digits", 1)) != cov.get("median"):
            bad.append(d["id"])
    chk("B coverage.median == round(median(stored), digits)", not bad, str(bad[:5]))

    # B14 semantic invariant: stored onset_h equals the LOCAL clock start hour
    # (seconds TRUNCATED, mirroring rel_hours) mapped into (-12, 12]
    bad = []
    for o, n in gated.items():
        loc = n["s"] + timedelta(hours=n["off"])
        h = loc.hour + loc.minute / 60          # rel_hours drops seconds
        expect = h - 24 if h >= 12 else h
        got = stored("onset_h").get(o)
        if got is None or abs(round(expect, 2) - got) > 1e-9:
            bad.append((S(o), round(expect, 2), got))
    chk("B onset_h semantic == local clock hour (sec truncated) mapped (-12,12]",
        not bad, f"{len(gated)} nights" + (("; " + str(bad[:2])) if bad else ""))

    # B15-B18 Daytime derived metrics (independent DB recomputation + invariants)
    gcon = sqlite3.connect(ro(GARMIN_DB), uri=True)
    db_nights = {}
    for s_id, cdate, sts, ets, st_sec, d_sec, l_sec, r_sec in gcon.execute(
        "SELECT sleep_id, calendar_date, start_ts, end_ts, sleep_time_seconds, "
        "deep_sleep_seconds, light_sleep_seconds, rem_sleep_seconds "
        "FROM sleep WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL ORDER BY calendar_date"
    ):
        s_dt = datetime.strptime(sts[:19], "%Y-%m-%d %H:%M:%S")
        e_dt = datetime.strptime(ets[:19], "%Y-%m-%d %H:%M:%S")
        stg = (d_sec or 0) + (l_sec or 0) + (r_sec or 0)
        tst_m = ((st_sec or stg) / 60.0)
        db_nights[O(cdate)] = (s_dt, e_dt, tst_m)
    sw_list = sorted((s_dt, e_dt, o) for o, (s_dt, e_dt, _) in db_nights.items())
    sw_keys = [w[0] for w in sw_list]

    def db_asleep(u):
        ix = bisect.bisect_right(sw_keys, u) - 1
        return ix >= 0 and sw_list[ix][0] <= u <= sw_list[ix][1]

    def db_local_ord(u):
        return (u + timedelta(hours=et_offset(u))).date().toordinal()

    # Naps: a nap is sleep. The nap book answers by scanning each day's segments (vmath/naps.py),
    # not with the exporter's bisect index. A warehouse without a nap table has an empty book.
    book = napmod.load(gcon)[2] or napmod.NapBook([])

    def db_awake(u):
        return not db_asleep(u) and not book.covers(u)

    # B15 Sedentary-bout profile: one character per 15-min bin, bouts read off with a regular expression.
    # '0' awake and still, 'x' awake with steps, 'z' asleep (night or nap), '|' a missing bin.
    st_by_day = {}
    for ts_str, val, lv in gcon.execute(
        "SELECT timestamp, value, activity_level FROM steps WHERE value IS NOT NULL ORDER BY timestamp"
    ):
        u = datetime.strptime(ts_str[:19], "%Y-%m-%d %H:%M:%S")
        st_by_day.setdefault(db_local_ord(u), []).append((u, val, lv))

    mine_sb = {k: {} for k in ("sed_bouts_60", "sed_min_60", "sed_bouts_120", "sed_min_120", "sed_bouts_180", "sed_min_180")}
    inv_sb_bad = []
    st_lsed = stored("longest_sed_h")
    for o, rows in sorted(st_by_day.items()):
        if not any(lv != "none" for _, _, lv in rows):
            continue
        tape, prev_u = [], None
        for u, v, _ in rows:
            if prev_u is not None and (u - prev_u).total_seconds() > 900:
                tape.append("|")
            u14 = u + timedelta(minutes=14)
            slept = db_asleep(u) or db_asleep(u14) or book.overlaps(u, u14)
            tape.append("z" if slept else "0" if v == 0 else "x")
            prev_u = u
        runs = [len(m) for m in re.findall("0+", "".join(tape))]
        for b_thr, m_thr in ((4, 60), (8, 120), (12, 180)):
            c_val = sum(1 for r in runs if r >= b_thr)
            d_val = 15 * sum(r for r in runs if r >= b_thr)
            mine_sb[f"sed_bouts_{m_thr}"][o] = c_val
            mine_sb[f"sed_min_{m_thr}"][o] = d_val
            lsed_m = round((st_lsed.get(o) or 0.0) * 60)
            if (c_val > 0) != (lsed_m >= m_thr) or d_val < c_val * m_thr:
                inv_sb_bad.append((S(o), m_thr, c_val, d_val, lsed_m))
        if not (mine_sb["sed_bouts_60"][o] >= mine_sb["sed_bouts_120"][o] >= mine_sb["sed_bouts_180"][o] >= 0
                and mine_sb["sed_min_60"][o] >= mine_sb["sed_min_120"][o] >= mine_sb["sed_min_180"][o] >= 0):
            inv_sb_bad.append((S(o), "monotone"))
    for k in ("sed_bouts_60", "sed_min_60", "sed_bouts_120", "sed_min_120", "sed_bouts_180", "sed_min_180"):
        cmp_series(f"{k} (DB groupby recompute)", mine_sb[k], stored(k), 0.0)
    chk("B sedentary-bout invariants (monotone 60>=120>=180 & consistent with longest_sed_h)",
        not inv_sb_bad, str(inv_sb_bad[:3]) if inv_sb_bad else f"{len(mine_sb['sed_bouts_60'])} worn days")

    # B16 Post-spike HR recovery via index-scan over awake HR
    hr_by_day = {}
    for ts_str, val in gcon.execute(
        "SELECT timestamp, value FROM heart_rate WHERE value IS NOT NULL ORDER BY timestamp"
    ):
        u = datetime.strptime(ts_str[:19], "%Y-%m-%d %H:%M:%S")
        hr_by_day.setdefault(db_local_ord(u), []).append((u, val))

    aw_hr_map, day_m, day_s = {}, {}, {}
    for o, rows in sorted(hr_by_day.items()):
        aw = [(u, v) for u, v in rows if v > 0 and db_awake(u)]
        if len(aw) >= 180:
            aw_hr_map[o] = aw
            vs = [v for _, v in aw]
            m = statistics.median(vs)
            day_m[o] = m
            day_s[o] = max(1.4826 * statistics.median([abs(x - m) for x in vs]), 1.0)

    mine_rn, mine_rmed, mine_rp90, mine_rmax = {}, {}, {}, {}
    inv_rec_bad = []
    for o, aw in sorted(aw_hr_map.items()):
        hist_m = [day_m[k] for k in range(o - 28, o) if k in day_m]
        hist_s = [day_s[k] for k in range(o - 28, o) if k in day_s]
        base = statistics.median(hist_m) if len(hist_m) >= 7 else day_m[o]
        rsd = statistics.median(hist_s) if len(hist_s) >= 7 else day_s[o]
        thr = base + 2.0 * rsd
        # Independent index-pointer scan for episodes
        recs = []
        idx, n_aw = 0, len(aw)
        while idx < n_aw:
            if aw[idx][1] < thr:
                idx += 1
                continue
            pk_t, pk_v = aw[idx]
            j = idx + 1
            recovered = False
            while j < n_aw:
                if (aw[j][0] - aw[j - 1][0]).total_seconds() > 900:
                    break  # gap > 15 min aborts episode
                if book.overlaps(aw[j - 1][0], aw[j][0]):
                    break  # a nap between two awake samples aborts it too
                if aw[j][1] > pk_v:
                    pk_t, pk_v = aw[j]
                elif aw[j][1] <= base:
                    recs.append((aw[j][0] - pk_t).total_seconds() / 60.0)
                    recovered = True
                    break
                j += 1
            idx = j + 1 if recovered else j
        mine_rn[o] = len(recs)
        if recs:
            sr = sorted(recs)
            q_ix = 0.9 * (len(sr) - 1)
            lo, hi = int(q_ix), math.ceil(q_ix)
            q90 = sr[lo] + (sr[hi] - sr[lo]) * (q_ix - lo)
            mine_rmed[o] = round(statistics.median(sr), 1)
            mine_rp90[o] = round(q90, 1)
            mine_rmax[o] = round(sr[-1], 1)
            if not (0 < mine_rmed[o] <= mine_rp90[o] <= mine_rmax[o]):
                inv_rec_bad.append((S(o), mine_rmed[o], mine_rp90[o], mine_rmax[o]))
    cmp_series("hr_rec_n (DB index-scan recompute)", mine_rn, stored("hr_rec_n"), 0.0)
    cmp_series("hr_rec_med == round(median(recs),1)", mine_rmed, stored("hr_rec_med"), 0.0)
    cmp_series("hr_rec_p90 == round(quant90(recs),1)", mine_rp90, stored("hr_rec_p90"), 0.0)
    cmp_series("hr_rec_max == round(max(recs),1)", mine_rmax, stored("hr_rec_max"), 0.0)
    chk("B post-spike HR recovery ordering (0 < med <= p90 <= max)", not inv_rec_bad,
        str(inv_rec_bad[:3]) if inv_rec_bad else f"{len(mine_rmed)} days")

    # B17 Morning HR (first 120m after wake)
    mine_hw, mine_hpk, mine_hrng, mine_hsd = {}, {}, {}, {}
    inv_morn_bad = []
    for o, rows in sorted(hr_by_day.items()):
        if o not in db_nights or db_nights[o][2] < 30:
            continue
        w = db_nights[o][1]
        w_end = book.awake_until(w, w + timedelta(hours=2))  # the window ends when a nap starts
        morn = [(u, v) for u, v in rows if w <= u <= w_end and v > 0]
        w15 = [v for u, v in morn if u <= w + timedelta(minutes=15)]
        if len(morn) < 30 or len(w15) < 3:
            continue
        vs = [v for _, v in morn]
        pk_v = max(vs)
        pk_t = next(u for u, v in morn if v == pk_v)
        mu = sum(vs) / len(vs)
        sd = math.sqrt(sum((x - mu) ** 2 for x in vs) / len(vs))
        rng = pk_v - min(vs)
        mine_hw[o] = round(sum(w15) / len(w15), 1)
        mine_hpk[o] = round((pk_t - w).total_seconds() / 60.0, 1)
        mine_hrng[o] = rng
        mine_hsd[o] = round(sd, 2)
        if not (0.0 <= mine_hpk[o] <= 120.0 and sd <= 0.5 * rng + 1e-9 and min(vs) <= sum(w15) / len(w15) <= pk_v):
            inv_morn_bad.append((S(o), mine_hw[o], mine_hpk[o], rng, round(sd, 4)))
    cmp_series("hr_wake (15m post-wake mean)", mine_hw, stored("hr_wake"), 0.0)
    cmp_series("hr_morn_pk_m (minutes to first peak in 2h)", mine_hpk, stored("hr_morn_pk_m"), 0.0)
    cmp_series("hr_morn_rng (2h post-wake max-min)", mine_hrng, stored("hr_morn_rng"), 0.0)
    cmp_series("hr_morn_sd (2h post-wake population SD)", mine_hsd, stored("hr_morn_sd"), 0.0)
    chk("B morning HR invariants (0<=pk<=120m, Popoviciu sd<=rng/2, wake in [min,max])",
        not inv_morn_bad, str(inv_morn_bad[:3]) if inv_morn_bad else f"{len(mine_hw)} mornings")

    # B18 New metrics registry completeness (tip, method, cite, better, grain)
    new_ids = (
        "sed_bouts_60", "sed_min_60", "sed_bouts_120", "sed_min_120", "sed_bouts_180", "sed_min_180",
        "hr_rec_n", "hr_rec_med", "hr_rec_p90", "hr_rec_max",
        "hr_wake", "hr_morn_pk_m", "hr_morn_rng", "hr_morn_sd",
    )
    defs_by_id = {d["id"]: d for d in D["defs"]}
    meta_bad = []
    for mid_ in new_ids:
        df = defs_by_id.get(mid_)
        if not df:
            meta_bad.append((mid_, "missing"))
            continue
        if (df.get("grain") != "day" or df.get("better") not in ("up", "down")
                or len(df.get("tip", "")) <= 15 or len(df.get("method", "")) <= 15
                or not df.get("cite") or not df.get("coverage", {}).get("n")):
            meta_bad.append((mid_, df))
    chk("B new daytime metrics registry metadata (14 metrics: grain/better/tip/method/cite/coverage)",
        not meta_bad, str(meta_bad[:2]) if meta_bad else f"{len(new_ids)} metrics verified")

    # B19 Day<->Night boundary metrics recompute from Garmin DB
    db_stress = []
    for r in gcon.execute("SELECT timestamp, value FROM stress WHERE value >= 0 ORDER BY timestamp"):
        if r[1] is not None:
            db_stress.append((datetime.strptime(r[0][:19], "%Y-%m-%d %H:%M:%S"), r[1]))
    db_bb = []
    for r in gcon.execute("SELECT timestamp, value FROM body_battery WHERE value >= 0 ORDER BY timestamp"):
        if r[1] is not None:
            db_bb.append((datetime.strptime(r[0][:19], "%Y-%m-%d %H:%M:%S"), r[1]))
    db_hr = []
    for r in gcon.execute("SELECT timestamp, value FROM heart_rate WHERE value > 0 ORDER BY timestamp"):
        if r[1] is not None:
            db_hr.append((datetime.strptime(r[0][:19], "%Y-%m-%d %H:%M:%S"), r[1]))
    stress_k = [x[0] for x in db_stress]
    bb_k = [x[0] for x in db_bb]
    hr_k = [x[0] for x in db_hr]

    # The guard, stated once more and differently from the exporter: the two ends of the window's
    # awake stretch are put in front of and behind the sample times, and no step between neighbours of
    # that list may exceed the limit. Returns the name of the guard that fails, or None.
    def b_guard(rows, win_start, win_end, lo, hi, min_n=3, max_gap_sec=900, min_span_ratio=0.5):
        if hi <= lo:
            return "nap"
        if len(rows) < min_n:
            return "samples"
        marks = [lo] + [r[0] for r in rows] + [hi]
        if max((b - a).total_seconds() for a, b in zip(marks, marks[1:])) > max_gap_sec:
            return "gap"
        win_dur = (win_end - win_start).total_seconds()
        if win_dur <= 0 or (rows[-1][0] - rows[0][0]).total_seconds() < win_dur * min_span_ratio:
            return "span"
        return None

    def b_in_range(ser, keys, a, b):
        i = bisect.bisect_left(keys, a)
        j = bisect.bisect_left(keys, b)
        return ser[i:j]

    # Garmin's codes for slots without a stress level, when the warehouse has them.
    db_codes = []
    codes_table = bool(gcon.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stress_unmeasured'").fetchone())
    if codes_table:
        for r in gcon.execute("SELECT timestamp, code FROM stress_unmeasured WHERE code IS NOT NULL ORDER BY timestamp"):
            db_codes.append((datetime.strptime(r[0][:19], "%Y-%m-%d %H:%M:%S"), r[1]))

    mine_ps_stress, mine_ps_hr, mine_ps_bb = {}, {}, {}
    mine_gap_stress, mine_gap_hr, mine_slope = {}, {}, {}
    mine_why, mine_ns = {}, {}
    for o, (s0, w0, tst) in sorted(db_nights.items()):
        loc_s0 = s0 + timedelta(hours=et_offset(s0))
        if loc_s0.hour >= 12:
            eve_loc = datetime.combine(loc_s0.date(), time(18, 0))
        else:
            eve_loc = datetime.combine(loc_s0.date() - timedelta(days=1), time(18, 0))
        eve_utc = local_to_utc(eve_loc)
        morn_end = w0 + timedelta(hours=2)
        # A nap clips each window to the awake stretch next to its anchor; coverage is still judged
        # against the whole window.
        w_s = s0 - timedelta(hours=3)
        pre_from = book.awake_since(w_s, s0)
        eve_from = book.awake_since(eve_utc, s0) if eve_utc < s0 else s0
        morn_to = book.awake_until(w0, morn_end)

        # 1. presleep_stress_3h, and the gaps of its window
        if stress_k and s0 >= stress_k[0]:
            rows = b_in_range(db_stress, stress_k, pre_from, s0)
            g = b_guard(rows, w_s, s0, pre_from, s0)
            if g is None:
                mine_ps_stress[o] = round(sum(r[1] for r in rows) / len(rows), 1)
            else:
                mine_why[(S(o), "presleep_stress_3h")] = [g]
            marks = [pre_from] + [r[0] for r in rows] + [s0]
            found = []
            for i, (a, b) in enumerate(zip(marks, marks[1:])):
                if (b - a).total_seconds() <= 900:
                    continue
                edge = i == 0                       # the stretch starts at the window, not at a sample
                inside = [c for t, c in db_codes if (a <= t if edge else a < t) and t < b]
                found.append((round((b - a).total_seconds() / 60),
                              {str(c): inside.count(c) for c in sorted(set(inside), reverse=True)}))
            if found and pre_from < s0:
                mine_ns[o] = found

        # 2. presleep_hr_3h
        if hr_k and s0 >= hr_k[0]:
            rows = b_in_range(db_hr, hr_k, pre_from, s0)
            g = b_guard(rows, w_s, s0, pre_from, s0)
            if g is None:
                mine_ps_hr[o] = round(sum(r[1] for r in rows) / len(rows), 1)
            else:
                mine_why[(S(o), "presleep_hr_3h")] = [g]

        # 3. presleep_bb
        if bb_k and s0 >= bb_k[0]:
            cutoff = s0 - timedelta(minutes=5)
            idx = bisect.bisect_right(bb_k, cutoff) - 1
            if idx >= 0:
                t_bb, v_bb = db_bb[idx][0], db_bb[idx][1]
                if (cutoff - t_bb).total_seconds() <= 900:
                    mine_ps_bb[o] = round(float(v_bb), 0)
                else:
                    mine_why[(S(o), "presleep_bb")] = ["stale"]
            else:
                mine_why[(S(o), "presleep_bb")] = ["stale"]

        # Morning stress for gap and slope
        morn_st, morn_g = [], None
        morn_era = bool(stress_k) and w0 >= stress_k[0]
        if morn_era:
            morn_st = [r for r in b_in_range(db_stress, stress_k, w0, morn_to + timedelta(seconds=1)) if r[0] <= morn_to]
            morn_g = b_guard(morn_st, w0, morn_end, w0, morn_to)

        # 4. morn_eve_stress_gap
        if morn_era and s0 >= stress_k[0] and eve_utc >= stress_k[0]:
            eve_st = b_in_range(db_stress, stress_k, eve_from, s0) if eve_utc < s0 else []
            eve_g = b_guard(eve_st, eve_utc, s0, eve_from, s0) if eve_utc < s0 else "window"
            if eve_g or morn_g:
                mine_why[(S(o), "morn_eve_stress_gap")] = [x for x in (eve_g, morn_g) if x]
            else:
                em = sum(r[1] for r in eve_st) / len(eve_st)
                mm = sum(r[1] for r in morn_st) / len(morn_st)
                mine_gap_stress[o] = round(em - mm, 1)

        # 5. morn_eve_hr_gap
        if hr_k and s0 >= hr_k[0] and eve_utc >= hr_k[0] and w0 >= hr_k[0]:
            morn_hr = [r for r in b_in_range(db_hr, hr_k, w0, morn_to + timedelta(seconds=1)) if r[0] <= morn_to]
            morn_hr_g = b_guard(morn_hr, w0, morn_end, w0, morn_to)
            eve_hr = b_in_range(db_hr, hr_k, eve_from, s0) if eve_utc < s0 else []
            eve_g = b_guard(eve_hr, eve_utc, s0, eve_from, s0) if eve_utc < s0 else "window"
            if eve_g or morn_hr_g:
                mine_why[(S(o), "morn_eve_hr_gap")] = [x for x in (eve_g, morn_hr_g) if x]
            else:
                em = sum(r[1] for r in eve_hr) / len(eve_hr)
                mm = sum(r[1] for r in morn_hr) / len(morn_hr)
                mine_gap_hr[o] = round(em - mm, 1)

        # 6. wake_stress_slope
        if morn_era and morn_g:
            mine_why[(S(o), "wake_stress_slope")] = [morn_g]
        elif morn_era:
            xs = [(r[0] - w0).total_seconds() / 3600.0 for r in morn_st]
            ys = [r[1] for r in morn_st]
            n_pts = len(xs)
            mx, my = sum(xs) / n_pts, sum(ys) / n_pts
            var_x = sum((x - mx) ** 2 for x in xs)
            cov_xy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
            if var_x > 1e-12:
                mine_slope[o] = round(cov_xy / var_x, 2)

    cmp_series("presleep_stress_3h (DB window recompute)", mine_ps_stress, stored("presleep_stress_3h"), 0.0)
    cmp_series("presleep_hr_3h (DB window recompute)", mine_ps_hr, stored("presleep_hr_3h"), 0.0)
    cmp_series("presleep_bb (DB last sample recompute)", mine_ps_bb, stored("presleep_bb"), 0.0)
    cmp_series("morn_eve_stress_gap (DB eve-morn contrast)", mine_gap_stress, stored("morn_eve_stress_gap"), 0.0)
    cmp_series("morn_eve_hr_gap (DB eve-morn contrast)", mine_gap_hr, stored("morn_eve_hr_gap"), 0.0)
    cmp_series("wake_stress_slope (DB OLS 2h post-wake)", mine_slope, stored("wake_stress_slope"), 0.0)

    # B19b Null reasons and the diagnostic flag, against the same independent walk.
    their_why = {(d, m): [p["guard"] for p in r["parts"]]
                 for d, mm in (D.get("null_reasons") or {}).items() for m, r in mm.items()}
    wrong = sorted(k for k in set(mine_why) | set(their_why) if mine_why.get(k) != their_why.get(k))
    chk("B null reasons (every boundary metric without a value in its era names the guards that failed)", not wrong,
        str([(k, mine_why.get(k), their_why.get(k)) for k in wrong[:3]]) if wrong else f"{len(their_why)} reasons")
    both = sorted((d, m) for d, m in their_why if (D["daily"].get(m) or {}).get(d) is not None)
    chk("B null reasons (none on a metric that has a value)", not both, str(both[:3]) if both else "clean")
    their_ns = {O(k): [(g["min"], g["codes"]) for g in f["gaps"]]
                for k, v in D["flags"].items() for f in v if f["id"] == "no_stress"}
    wrong = sorted(o for o in set(mine_ns) | set(their_ns) if mine_ns.get(o) != their_ns.get(o))
    chk("B no_stress flags (every gap > 15 min in the pre-sleep stress window, with Garmin's codes per gap)", not wrong,
        str([(S(o), mine_ns.get(o), their_ns.get(o)) for o in wrong[:3]]) if wrong else f"{len(their_ns)} nights flagged")
    levels = {f["level"] for v in D["flags"].values() for f in v if f["id"] == "no_stress"}
    chk("B no_stress flags are diagnostic", levels <= {"diag"}, str(levels))
    chk("B stress codes (the export saw the table the warehouse has, with as many slots)",
        D.get("stress_codes") == {"known": codes_table, "slots": len(db_codes)}, str(D.get("stress_codes")))

    # Invariants & era gating checks
    era_start_o = O("2026-07-01")
    pre_era_bad = []
    contrast_keys = ("presleep_stress_3h", "presleep_hr_3h", "presleep_bb", "morn_eve_stress_gap", "morn_eve_hr_gap", "wake_stress_slope")
    for k in contrast_keys:
        s_vals = stored(k)
        for o_d in s_vals:
            if o_d < era_start_o:
                pre_era_bad.append((k, S(o_d)))
    chk("B Day<->Night boundary era-gating (0 values before 2026-07-01)", not pre_era_bad, str(pre_era_bad[:2]) if pre_era_bad else "clean")

    inv_contrast_bad = []
    for o, v in stored("presleep_stress_3h").items():
        if not (0.0 <= v <= 100.0): inv_contrast_bad.append(("presleep_stress_3h", S(o), v))
    for o, v in stored("presleep_hr_3h").items():
        if not (30.0 <= v <= 220.0): inv_contrast_bad.append(("presleep_hr_3h", S(o), v))
    for o, v in stored("presleep_bb").items():
        if not (0.0 <= v <= 100.0): inv_contrast_bad.append(("presleep_bb", S(o), v))
    chk("B Day<->Night boundary physiological ranges (stress in [0,100], HR in [30,220], BB in [0,100])",
        not inv_contrast_bad, str(inv_contrast_bad[:2]) if inv_contrast_bad else "all values in range")

    # B20 Registry metadata completeness for Day<->Night boundary family
    meta_contrast_bad = []
    for mid_ in contrast_keys:
        df = defs_by_id.get(mid_)
        if not df:
            meta_contrast_bad.append((mid_, "missing"))
            continue
        if (df.get("grain") != "night" or df.get("group") != "Day↔Night boundary"
                or len(df.get("tip", "")) <= 15 or len(df.get("method", "")) <= 15
                or not df.get("coverage", {}).get("n")):
            meta_contrast_bad.append((mid_, df))
    chk("B Day<->Night boundary registry metadata (grain=night, group, tip, method, coverage)",
        not meta_contrast_bad, str(meta_contrast_bad[:2]) if meta_contrast_bad else f"{len(contrast_keys)} metrics verified")
