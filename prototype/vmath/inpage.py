"""C. In-page math vs Python, from the headless dumps (steps_math_*.mjs)."""
import json
import math
import os
import statistics

from vmath.common import O, S, SCR, chk, note
from vmath.formulas import bh_ind, bh_js, p_spearman, pearson_ind, ranks_ind, settle


# ================================================================ C. in-page math vs Python
# Single source of truth shared with prototype/review/correlate.js via build.py's data-const inline.
with open(os.path.join(SCR, "correlate_families.json"), encoding="utf-8") as _f:
    _CORRELATE_FAMILIES = json.load(_f)
FAM_LIST = _CORRELATE_FAMILIES["families"]
LINKED = _CORRELATE_FAMILIES["linked"]
FAM = {}
for f, ids in FAM_LIST.items():
    for i in ids:
        FAM[i] = f
EVT_KEYS = (["caffeine_mg", "hydration_ml", "indoor_c", "indoor_rh", "gi.bristol"]
            + ["symptom." + k for k in ["energy", "numbness", "proprioception", "spasticity", "fog", "pain"]])


def fam_of(key):
    i = key[2:] if key.startswith("x_") else key
    return FAM.get(i) or ("symptom" if i.startswith("symptom.") else i)


def mechanical(a, b):
    fa, fb = fam_of(a), fam_of(b)
    return fa == fb or fb in LINKED.get(fa, []) or fa in LINKED.get(fb, [])


def section_c(dump_dir):
    print("\n=== C. in-page math vs Python (headless dumps) ===")
    def load(name):
        return json.load(open(os.path.join(dump_dir, name), encoding="utf-8"))

    D = json.load(open(os.path.join(SCR, "constellation-derived.json"), encoding="utf-8"))
    DJ = json.load(open(os.path.join(SCR, "constellation-data.json"), encoding="utf-8"))
    anchors = load("rm-anchors.json")
    first, last = anchors["first"], anchors["last"]
    all_dates = []
    d = O(first)
    while S(d) <= last:
        all_dates.append(S(d))
        d += 1
    chk("C ALL_DATES length matches page", len(all_dates) == anchors["days"],
        f"{len(all_dates)} vs {anchors['days']} ({first}..{last})")
    date_ix = {s: i for i, s in enumerate(all_dates)}

    nights_by_date = {r["calendar_date"]: r for r in DJ["nights"]}

    def sval(dstr, key):
        if key.startswith("x_"):
            v = D.get("daily", {}).get(key[2:], {}).get(dstr)
            return None if v is None else float(v)
        n = nights_by_date.get(dstr)
        h = DJ.get("agent", {}).get(dstr)
        if key in ("hrv_ms", "deep_min", "rem_min", "rhr", "sleep_h", "sleep_score"):
            return (n.get(key) if n and n.get(key) is not None else None)
        if key == "day_stress":
            st = DJ.get("daily", {}).get("stress", {}).get(dstr)
            return st["avg"] if st else None
        if key == "day_hr":
            st = DJ.get("daily", {}).get("hr", {}).get(dstr)
            return st["avg"] if st else None
        if key == "body_battery":
            st = DJ.get("daily", {}).get("body_battery", {}).get(dstr)
            return st["avg"] if st else None
        if key == "steps":
            return DJ.get("daily", {}).get("steps", {}).get(dstr)
        if key == "agent_tokens":
            return (h["input_tok"] + h["output_tok"]) if h else None
        if key == "agent_msgs":
            return (h.get("messages") or 0) if h else None
        if key == "agent_calls":
            return h["calls"] if h else None
        return None  # events: localStorage empty in headless

    vec_cache, anom_cache = {}, {}

    def vec(key):
        if key not in vec_cache:
            vec_cache[key] = [sval(s, key) for s in all_dates]
        return vec_cache[key]

    def anom(key):
        if key not in anom_cache:
            v = vec(key)
            out = [None] * len(v)
            for i in range(len(v)):
                if v[i] is None:
                    continue
                w = [v[j] for j in range(max(0, i - 14), min(len(v), i + 15)) if v[j] is not None]
                if len(w) >= 7:
                    out[i] = settle(v[i] - statistics.median(w))
            anom_cache[key] = out
        return anom_cache[key]

    # C3 vec/anom vs page
    va = load("rm-vecanom.json")
    v, a = vec("x_tst_h"), anom("x_tst_h")
    chk("C vec(x_tst_h) == page vec", v == va["vec"], f"{sum(x is not None for x in v)} non-null")
    chk("C anom(x_tst_h) == centered +/-14d median", a == va["anom"])

    # C1 spearman pairs
    for nm in ("pairA", "pairB", "pairC"):
        r = load(f"rm-{nm}.json")
        xs, ys = r["xs"], r["ys"]
        n = len(xs)
        rx, ry = ranks_ind(xs), ranks_ind(ys)
        rho = pearson_ind(rx, ry)
        idx = r.get("idx")
        if idx is None:
            chk(f"C {nm}: calendar-aware reference", False, "missing calendar idx in dump; sequential fallback prohibited")
            continue
        ax, bx, ay, by = [], [], [], []
        for k in range(1, n):
            if idx[k] == idx[k - 1] + 1:
                ax.append(rx[k - 1]); bx.append(rx[k])
                ay.append(ry[k - 1]); by.append(ry[k])
        if len(ax) < 3:
            neff, p = None, 1.0
        else:
            px = pearson_ind(ax, bx)
            py = pearson_ind(ay, by)
            if px is None or py is None:
                neff, p = None, 1.0
            else:
                k = px * py
                neff = max(4.0, min(float(n), n * (1 - k) / (1 + k))) if (1 + k) > 0 else float(n)
                p = p_spearman(rho, neff)
        ok = (n == r["n"] and ((rho is None and r["rho"] is None) or abs(rho - r["rho"]) < 1e-9)
              and ((neff is None and r["neff"] is None) or (neff is not None and r["neff"] is not None and abs(neff - r["neff"]) < 1e-9))
              and abs(p - r["p"]) < 2.5e-7)
        chk(f"C {nm}: rho/n_eff/p (independent ranks+pearson)", ok,
            f"rho {rho} vs {r['rho']} | neff {neff} vs {r['neff']} | p {p:.3e} vs {r['p']:.3e}")

    # C2 scan replay
    sc = load("rm-scan.json")
    series = [{"key": "x_" + d["id"], "grain": d["grain"]} for d in D["defs"]]
    series.append({"key": "custom.value", "grain": "day"})  # DEFAULT_FIELDS freeform numeric
    series += [{"key": k, "grain": g} for k, g in
               [("deep_min", "night"), ("rem_min", "night"), ("day_stress", "day"), ("body_battery", "day"),
                ("agent_tokens", "day"), ("agent_msgs", "day")]]
    series += [{"key": k, "grain": "day"} for k in EVT_KEYS]
    chk("C SERIES count matches page", len(series) == anchors["ns"], f"{len(series)} vs {anchors['ns']}")

    def win_start(win):
        return 0 if win == "all" else max(0, len(all_dates) - int(win))

    def series_of(key, mode):
        return anom(key) if mode == "anom" else vec(key)

    def spear_lag(xk, yk, lag, mode, win):
        X, Y = series_of(xk, mode), series_of(yk, mode)
        i0 = win_start(win)
        xs, ys, idx = [], [], []
        for i in range(i0, len(X)):
            j = i + lag
            if j < i0 or j >= len(Y):
                continue
            if X[i] is not None and Y[j] is not None:
                xs.append(X[i])
                ys.append(Y[j])
                idx.append(i)
        n = len(xs)
        if n < 8:
            return {"n": n, "rho": None, "p": 1.0, "neff": float(n), "status": "insufficient"}
        rx, ry = ranks_ind(xs), ranks_ind(ys)
        rho = pearson_ind(rx, ry)
        if rho is None:
            return {"n": n, "rho": None, "p": 1.0, "neff": None, "status": "constant"}
        ax, bx, ay, by = [], [], [], []
        for k in range(1, n):
            if idx[k] == idx[k - 1] + 1:
                ax.append(rx[k - 1]); bx.append(rx[k])
                ay.append(ry[k - 1]); by.append(ry[k])
        if len(ax) < 3:
            return {"n": n, "rho": rho, "p": 1.0, "neff": None, "status": "autocorr_unavailable"}
        px = pearson_ind(ax, bx)
        py = pearson_ind(ay, by)
        if px is None or py is None:
            return {"n": n, "rho": rho, "p": 1.0, "neff": None, "status": "autocorr_unavailable"}
        k = px * py
        neff = max(4.0, min(float(n), n * (1 - k) / (1 + k))) if (1 + k) > 0 else float(n)
        return {"n": n, "rho": rho, "p": p_spearman(rho, neff), "neff": neff, "status": "ok"}

    yk, mode, win = "x_tst_h", "anom", "all"
    rows, skipped, excluded = [], 0, 0
    for s in series:
        if s["key"] == yk:
            continue
        if mechanical(s["key"], yk):
            excluded += 1
            continue
        for lag in (0, 1, 2):
            r = spear_lag(s["key"], yk, lag, mode, win)
            if r["rho"] is None or r["n"] < 20:
                skipped += 1
                continue
            rows.append({"x": s["key"], "lag": lag, "rho": r["rho"], "n": r["n"], "neff": r["neff"], "p": r["p"]})
    qs = bh_js([r["p"] for r in rows])
    for r, q in zip(rows, qs):
        r["q"] = q
    prows = {(r["x"], r["lag"]): r for r in sc["rows"]}
    mrows = {(r["x"], r["lag"]): r for r in rows}
    ok = (sc["m"] == len(rows) and sc["skipped"] == skipped and sc["excluded"] == excluded
          and set(prows) == set(mrows))
    bad, ulp_rows, max_rel = [], [], 0.0
    if ok:
        for key, pr in prows.items():
            mr = mrows[key]
            # relative tolerance for p/q: the page's JS erfc is the A&S 7.1.26
            # rational approximation (<=1.5e-7 rel. error) vs Python's math.erfc;
            # BH q inherits p's relative error, so absolute tolerances are meaningless.
            def rel(a, b):
                d = abs(a - b)
                return d / max(abs(a), abs(b), 1e-300)

            neff_m = mr.get("neff")
            neff_p = pr.get("neff")
            neff_viol = (neff_m is None) != (neff_p is None) or (neff_m is not None and abs(neff_m - neff_p) > 1e-9)
            viol = (mr["n"] != pr["n"] or abs(mr["rho"] - pr["rho"]) > 1e-9
                    or neff_viol
                    or rel(mr["p"], pr["p"]) > 3e-6 or rel(mr["q"], pr["q"]) > 3e-6)
            if viol:
                bad.append((key, {f: (mr[f], pr[f]) for f in ("n", "rho", "neff", "p", "q")
                                  if mr[f] != pr[f]}))
            elif mr != pr:
                ulp_rows.append(key)
                max_rel = max(max_rel, rel(mr["p"], pr["p"]), rel(mr["q"], pr["q"]))
    if ulp_rows:
        note(f"scan: {len(ulp_rows)} of {len(prows)} rows differ only at float-precision level "
             f"(max rel dev p/q {max_rel:.1e}; page uses A&S 7.1.26 erfc approx vs math.erfc) - "
             f"e.g. {ulp_rows[0][0]}")
    # q monotone in p along page's sorted order
    ps = [r["p"] for r in sc["rows"]]
    qs_page = [r["q"] for r in sc["rows"]]
    mono = all(qs_page[i] <= qs_page[i + 1] + 1e-15 for i in range(len(qs_page) - 1))
    q_ind = bh_ind(ps)
    q_ok = all(abs(a - b) < 1e-12 for a, b in zip(qs_page, q_ind))
    chk("C scan replay (rows/rho/n_eff/p/q, m/skipped/excluded)", ok and not bad and mono,
        f"m={sc['m']} skipped={sc['skipped']} excluded={sc['excluded']} " + (str(bad[:2]) if bad else ""))
    chk("C page BH q == definition BH on page p's", q_ok)

    # C4 signals z
    for nm, f in (("sig", "rm-sig.json"), ("sig2", "rm-sig2.json")):
        sig = load(f)
        dstr = sig["date"]
        bad = []
        for mid_, rec in sig["out"].items():
            v = rec["v"]
            hist = []
            k = O(dstr)
            for back in range(1, 29):
                hv = D["daily"].get(mid_, {}).get(S(k - back))
                if hv is not None:
                    hist.append(float(hv))
            if v is None:
                # sigRow returns before priorStats when today's value is missing
                if rec["st"] is not None or rec["z"] is not None:
                    bad.append((mid_, "stats despite null v"))
                continue
            if rec["st"] is None:
                if len(hist) >= 7:
                    bad.append((mid_, "expected stats"))
                continue
            if len(hist) < 7:
                bad.append((mid_, "unexpected stats"))
                continue
            m = statistics.median(hist)
            s = 1.4826 * statistics.median([abs(x - m) for x in hist])
            z = (v - m) / s if s > 1e-9 else None
            if (abs(m - rec["st"]["m"]) > 1e-9 or abs(s - rec["st"]["s"]) > 1e-9
                    or (z is None) != (rec["z"] is None) or (z is not None and abs(z - rec["z"]) > 1e-9)):
                bad.append((mid_, m, rec["st"]["m"], z, rec["z"]))
        chk(f"C {nm}: Signals priorStats (28d median/MAD/z) @ {dstr}", not bad, str(bad[:2]) if bad else f"{len(sig['out'])} metrics")

    # C6 new daytime metrics present in page SERIES + FDR family exclusions
    serkeys = set(load("rm-serkeys.json"))
    new_x = [
        "x_sed_bouts_60", "x_sed_min_60", "x_sed_bouts_120", "x_sed_min_120", "x_sed_bouts_180", "x_sed_min_180",
        "x_hr_rec_n", "x_hr_rec_med", "x_hr_rec_p90", "x_hr_rec_max",
        "x_hr_wake", "x_hr_morn_pk_m", "x_hr_morn_rng", "x_hr_morn_sd",
    ]
    missing_x = [k for k in new_x if k not in serkeys]
    sed_excl = all(mechanical(k, "x_longest_sed_h") and mechanical(k, "x_steps") for k in new_x[:6])
    rec_excl = all(mechanical(k, "x_hr_rec_med") and mechanical(k, "x_hr_dip") and mechanical(k, "x_rhr") for k in new_x[6:10])
    morn_excl = all(mechanical(k, "x_hr_wake") and mechanical(k, "x_hr_dip") and mechanical(k, "x_rhr") for k in new_x[10:])
    cross_ok = not mechanical("x_sed_min_60", "x_hr_rec_med") and not mechanical("x_hr_wake", "x_hr_rec_med")
    chk("C new daytime series in page SERIES & FDR mechanical exclusions",
        not missing_x and sed_excl and rec_excl and morn_excl and cross_ok,
        f"present={len(new_x)-len(missing_x)}/14 sed_excl={sed_excl} rec_excl={rec_excl} morn_excl={morn_excl}")

    # C5 chart studies (live page semantics)
    # rolling: calendar-span windows (span = n * stepSec), min coverage need = max(2, ceil(0.6n));
    # gaps respected - a missing night does not stretch an N-day study.
    # sma = rolling(mean); bb = rolling(mean) +/- K*rolling(pstdev) index-aligned;
    # ema: gap-aware - effective alpha scales with elapsed steps between points.
    ch = load("cm-chart.json")
    pts = ch["pts"]
    par = ch["params"]
    step = ch["stepSec"]

    def times(arr):
        return [p["time"] for p in arr]

    def rolling(fn, n):
        out, i0 = [], 0
        span = n * step
        need = max(2, math.ceil(n * 0.6))
        for i in range(len(pts)):
            while pts[i0]["time"] <= pts[i]["time"] - span:
                i0 += 1
            if i - i0 + 1 >= need:
                out.append({"time": pts[i]["time"], "value": fn([p["value"] for p in pts[i0:i + 1]])})
        return out

    def cmp_study(name, mine, theirs):
        ok = (times(mine) == times(theirs)
              and all(abs(a["value"] - b["value"]) < 1e-9 for a, b in zip(mine, theirs)))
        chk(f"C chart {name}", ok, f"n={len(mine)} vs {len(theirs)}")

    cmp_study("SMA (rolling mean, span {}d, need {})".format(par["smaN"], max(2, math.ceil(par["smaN"] * 0.6))),
              rolling(statistics.fmean, par["smaN"]), ch["sma"])

    # EMA gap-aware: kk = 1-(1-k)^max(1, dt/step)
    k = 2 / (par["emaN"] + 1)
    prev, pt_prev = pts[0]["value"], pts[0]["time"]
    ema_out = []
    for p in pts:
        kk = 1 - (1 - k) ** max(1, (p["time"] - pt_prev) // step)
        prev += kk * (p["value"] - prev)
        pt_prev = p["time"]
        ema_out.append({"time": p["time"], "value": prev})
    cmp_study("EMA (k=2/(n+1), gap-aware alpha)", ema_out, ch["ema"])

    # Bollinger: mid = rolling mean, sd = rolling population sd, band = mid +/- K*sd (index-aligned)
    mid_ = rolling(statistics.fmean, par["bbN"])
    sd_ = rolling(statistics.pstdev, par["bbN"])
    up = [{"time": p["time"], "value": p["value"] + par["bbK"] * s["value"]} for p, s in zip(mid_, sd_)]
    lo = [{"time": p["time"], "value": p["value"] - par["bbK"] * s["value"]} for p, s in zip(mid_, sd_)]
    cmp_study("Bollinger mid", mid_, ch["bb"]["mid"])
    cmp_study("Bollinger sd (population)", sd_, ch["bb"]["sd"])
    cmp_study("Bollinger upper (mid+K*sd)", up, ch["bb"]["up"])
    cmp_study("Bollinger lower (mid-K*sd)", lo, ch["bb"]["lo"])

    # rolling median / highest / lowest
    for nm, fn, theirs in (("median", statistics.median, ch["rmed"]),
                           ("highest", max, ch["rhi"]),
                           ("lowest", min, ch["rlo"])):
        cmp_study("rolling {} (span {}d)".format(nm, par["winN"]), rolling(fn, par["winN"]), theirs)

    # rendered series are the study arrays clipped to the visible window (time >= from)
    clipped = [p for p in ch["sma"] if p["time"] >= ch["from"]]
    ok = times(clipped) == times(ch["clipSma"]) and all(
        abs(a["value"] - b["value"]) < 1e-9 for a, b in zip(clipped, ch["clipSma"]))
    chk("C chart render clip (study arrays filtered to visible window)", ok,
        f"{len(ch['sma'])} -> {len(clipped)} pts visible")
