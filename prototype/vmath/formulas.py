"""A. Formula audits on synthetic data (erfc, ranks/median, BH, Spearman p, cosinor, binseg, IS/IV)."""
import bisect
import itertools
import math
import statistics
from datetime import datetime, time, timedelta

from vmath.common import chk, et_offset, local_to_utc, note


# ================================================================ A. formula audits
def erfc_js(x):
    z = abs(x)
    t = 1 / (1 + 0.5 * z)
    r = t * math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
        t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))))
    return r if x >= 0 else 2 - r


def ranks_js(a):
    o = sorted(((v, i) for i, v in enumerate(a)), key=lambda p: p[0])
    r = [0.0] * len(a)
    i = 0
    while i < len(o):
        j = i
        while j + 1 < len(o) and o[j + 1][0] == o[i][0]:
            j += 1
        for k in range(i, j + 1):
            r[o[k][1]] = (i + j) / 2 + 1
        i = j + 1
    return r


def ranks_ind(a):
    s = sorted(a)
    return [bisect.bisect_left(s, v) + (bisect.bisect_right(s, v) - bisect.bisect_left(s, v) + 1) / 2 for v in a]


def settle(x):
    """The page's Math.round(x * 1e9) / 1e9: a difference is rounded before it is ranked, so true ties stay ties."""
    t = x * 1e9
    f = math.floor(t)
    return (f + 1 if t - f >= 0.5 else f) / 1e9


def median_js(q):
    s = sorted(q)
    m = len(s) // 2
    return s[m] if len(s) % 2 else (s[m - 1] + s[m]) / 2


def pearson_js(a, b):
    n = len(a)
    if n < 3:
        return None
    ma = sum(a) / n
    mb = sum(b) / n
    sab = saa = sbb = 0.0
    for x, y in zip(a, b):
        da, db = x - ma, y - mb
        sab += da * db
        saa += da * da
        sbb += db * db
    return sab / math.sqrt(saa * sbb) if saa > 0 and sbb > 0 else None


def pearson_ind(a, b):
    n = len(a)
    sa, sb = sum(a), sum(b)
    sab = sum(x * y for x, y in zip(a, b))
    saa = sum(x * x for x in a)
    sbb = sum(y * y for y in b)
    d1 = n * saa - sa * sa
    d2 = n * sbb - sb * sb
    return (n * sab - sa * sb) / math.sqrt(d1 * d2) if d1 > 0 and d2 > 0 else None


def bh_js(ps):
    """Transcribed from review/correlate.js bh() (backwards running min on p-sorted rows)."""
    m = len(ps)
    idx = sorted(range(m), key=lambda i: ps[i])
    q = [0.0] * m
    run = 1.0
    for rank in range(m, 0, -1):
        i = idx[rank - 1]
        run = min(run, ps[i] * m / rank)
        q[i] = run
    return q


def bh_ind(ps):
    """BH q from the step-up definition: q_i = min_{p_j >= p_i} min(1, p_j*m/rank_max(p_j))."""
    m = len(ps)
    q = []
    for p in ps:
        best = 1.0
        for x in ps:
            if x >= p:
                r = sum(1 for y in ps if y <= x)  # max rank among ties
                best = min(best, x * m / r)
        q.append(min(best, 1.0))
    return q


def p_spearman(rho, neff):
    z = math.atanh(max(-0.9999, min(0.9999, rho))) * math.sqrt((neff - 3) / 1.06)
    return math.erfc(abs(z) / math.sqrt(2))


def det3(m):
    return (m[0][0] * (m[1][1] * m[2][2] - m[1][2] * m[2][1])
            - m[0][1] * (m[1][0] * m[2][2] - m[1][2] * m[2][0])
            + m[0][2] * (m[1][0] * m[2][1] - m[1][1] * m[2][0]))


def cosinor_js(ts, ys):
    """Transcribed from export_derived.py (Gauss-Jordan with pivoting)."""
    w = 2 * math.pi / 24.0
    n = len(ys)
    c = [math.cos(w * t) for t in ts]
    s = [math.sin(w * t) for t in ts]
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


def cosinor_ind(ts, ys):
    """Cramer's rule 3x3 -- independent linear-algebra path."""
    w = 2 * math.pi / 24.0
    n = len(ys)
    c = [math.cos(w * t) for t in ts]
    s = [math.sin(w * t) for t in ts]
    A = [[n, sum(c), sum(s)],
         [sum(c), sum(x * x for x in c), sum(x * y for x, y in zip(c, s))],
         [sum(s), sum(x * y for x, y in zip(c, s)), sum(x * x for x in s)]]
    b = [sum(ys), sum(y * x for y, x in zip(ys, c)), sum(y * x for y, x in zip(ys, s))]
    D = det3(A)
    if abs(D) < 1e-12:
        return None

    def cramer(col):
        M = [row[:] for row in A]
        for i in range(3):
            M[i][col] = b[i]
        return det3(M) / D

    mesor, beta, gamma = cramer(0), cramer(1), cramer(2)
    amp = math.hypot(beta, gamma)
    acro = (math.atan2(gamma, beta) / w) % 24
    mean = sum(ys) / n
    sst = sum((y - mean) ** 2 for y in ys) or 1e-9
    sse = sum((y - (mesor + beta * ci + gamma * si)) ** 2 for y, ci, si in zip(ys, c, s))
    return mesor, amp, acro, 100 * (1 - sse / sst)


def binseg_js(xs, min_seg=28, max_cp=5, min_effect=0.5):
    """Transcribed from export_derived.py (prefix sums)."""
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


def binseg_replay(xs, min_seg=28, max_cp=5, min_effect=0.5):
    """Brute-force slice-sum replay of the same decision procedure."""
    n = len(xs)
    if n < 2 * min_seg:
        return []

    def sse(a, b):
        seg = xs[a:b]
        m = sum(seg) / (b - a)
        return sum((x - m) ** 2 for x in seg)

    total_var = sse(0, n) / n
    pen = 3.0 * total_var * math.log(n)
    segs, cps = [(0, n)], []
    while len(cps) < max_cp:
        best = None
        for a, b in segs:
            if b - a < 2 * min_seg:
                continue
            base = sse(a, b)
            for k in range(a + min_seg, b - min_seg + 1):
                gain = base - sse(a, k) - sse(k, b)
                if best is None or gain > best[0]:
                    best = (gain, a, b, k)
        if not best or best[0] <= pen:
            break
        gain, a, b, k = best
        m1 = sum(xs[a:k]) / (k - a)
        m2 = sum(xs[k:b]) / (b - k)
        within = math.sqrt((sse(a, k) + sse(k, b)) / (b - a)) or 1e-9
        if abs(m2 - m1) < min_effect * within:
            break
        segs.remove((a, b))
        segs += [(a, k), (k, b)]
        cps.append(k)
    return sorted(cps)


def is_iv(hourly, days):
    """Transcribed NPCRA IS/IV block from export_derived.py."""
    xs = [v for k in days for v in hourly[k]]
    N = len(xs)
    mean = sum(xs) / N
    ss = sum((x - mean) ** 2 for x in xs)
    if ss <= 0:
        return None, None
    prof = [sum(hourly[k][h] for k in days) / len(days) for h in range(24)]
    is_ = (N * sum((p - mean) ** 2 for p in prof)) / (24 * ss)
    diffs, cnt = 0.0, 0
    for i, k in enumerate(days):
        seq = hourly[k] + (hourly[k + 1][:1] if k + 1 in hourly and k + 1 in days else [])
        for j in range(1, len(seq)):
            diffs += (seq[j] - seq[j - 1]) ** 2
            cnt += 1
    iv = (N * diffs) / (cnt * ss) if cnt else None
    return is_, iv


def robust_z(x, hist, floor, min_n=14):
    if x is None or len(hist) < min_n:
        return None
    m = statistics.median(hist)
    s = max(1.4826 * statistics.median([abs(h - m) for h in hist]), floor)
    return (x - m) / s


def prior_vals(series, o, days):
    return [series[k] for k in range(o - days, o) if series.get(k) is not None]


def window_vals(series, o, days):
    return [series[k] for k in range(o - days + 1, o + 1) if series.get(k) is not None]


def section_a():
    print("\n=== A. formula audits (synthetic) ===")
    # A1 erfc
    worst = 0.0
    x = -8.0
    while x <= 8.0:
        worst = max(worst, abs(erfc_js(x) - math.erfc(x)))
        x += 0.001
    chk("A1 erfc_js vs math.erfc, max|d|<=1.2e-7", worst <= 1.2e-7, f"max|d|={worst:.2e}")

    # A2 median
    ok = True
    for trial in ([3], [1, 2], [2, 2, 5], [7, 1, 5, 3], [4, 4, 4, 4], [-2.5, 0, 2.5, 9]):
        ok &= median_js(trial) == statistics.median(trial)
    chk("A2 median_js vs statistics.median", ok)

    # A3 ranks
    import random
    rnd = random.Random(42)
    worst = 0.0
    for _ in range(300):
        a = [rnd.choice([0, 1, 1, 2, 2, 2, 5, 7.5]) for _ in range(rnd.randrange(1, 60))]
        for x, y in zip(ranks_js(a), ranks_ind(a)):
            worst = max(worst, abs(x - y))
    chk("A3 ranks_js vs count-based ranks (ties)", worst == 0, f"max|d|={worst}")

    # A4 BH
    ok = True
    worst = 0.0
    for _ in range(200):
        ps = [rnd.random() for _ in range(rnd.randrange(1, 60))]
        q1, q2 = bh_js(ps), bh_ind(ps)
        for a, b in zip(q1, q2):
            worst = max(worst, abs(a - b))
        ok &= all(q1[i] <= 1.0 + 1e-12 for i in range(len(ps)))
        ok &= all(q1[i] >= ps[i] - 1e-12 for i in range(len(ps)))
        s = sorted(range(len(ps)), key=lambda i: ps[i])
        ok &= all(q1[s[i]] <= q1[s[i + 1]] + 1e-12 for i in range(len(ps) - 1))
    chk("A4 BH transcribed vs definition (+monotone,<=1,>=p)", worst <= 1e-12 and ok, f"max|d|={worst:.2e}")

    # A5 Spearman p via NormalDist (independent erf path)
    nd = statistics.NormalDist()
    worst = 0.0
    for _ in range(500):
        rho = rnd.uniform(-0.999, 0.999)
        neff = rnd.uniform(8, 500)
        z = math.atanh(max(-0.9999, min(0.9999, rho))) * math.sqrt((neff - 3) / 1.06)
        worst = max(worst, abs(p_spearman(rho, neff) - 2 * (1 - nd.cdf(abs(z)))))
    chk("A5 spearman p = erfc(|z|/sqrt2) = 2(1-Phi(z))", worst < 1e-12, f"max|d|={worst:.2e}")

    # A6 cosinor synthetic
    w = 2 * math.pi / 24
    ts = [i * 0.5 for i in range(336)]  # 7 days, 30-min
    M, A, peak = 62.0, 8.0, 14.5
    ys = [M + A * math.cos(w * (t - peak)) for t in ts]
    r1, r2 = cosinor_js(ts, ys), cosinor_ind(ts, ys)
    assert r1 is not None and r2 is not None, "cosinor solvers failed on synthetic data"
    ok = (abs(r1[0] - M) < 1e-6 and abs(r1[1] - A) < 1e-6 and abs(r1[2] - peak) < 1e-6 and r1[3] > 99.999
          and all(abs(a - b) < 1e-8 for a, b in zip(r1, r2)))
    # with quasi-noise (deterministic perturbation)
    ys2 = [y + 1.7 * math.sin(w * 12 * t) * 0.05 for t, y in zip(ts, ys)]
    r1b, r2b = cosinor_js(ts, ys2), cosinor_ind(ts, ys2)
    assert r1b is not None and r2b is not None
    ok &= all(abs(a - b) < 1e-8 for a, b in zip(r1b, r2b)) and abs(r1b[0] - M) < 0.01 and abs(r1b[1] - A) < 0.1
    chk("A6 cosinor: JS==Cramer, recovers mesor/amp/acro on synthetic", ok,
        f"exact-fit mesor={r1[0]:.6f} amp={r1[1]:.6f} acro={r1[2]:.6f} PR={r1[3]:.4f}")

    # A7 binseg synthetic: mean shift of 2 sigma
    xs = [rnd.gauss(10, 1) for _ in range(200)] + [rnd.gauss(13, 1) for _ in range(200)]
    cps_js, cps_rep = binseg_js(xs), binseg_replay(xs)
    ok = cps_js == cps_rep and len(cps_js) == 1 and 180 <= cps_js[0] <= 220
    # flat series: no CP
    xs0 = [5.0] * 400
    ok &= binseg_js(xs0) == binseg_replay(xs0) == []
    chk("A7 binseg prefix-sum == brute-force replay; finds synthetic shift", ok, f"cp={cps_js}")

    # A9 IS/IV synthetic (hand-computed)
    prof = [100 if 8 <= h < 20 else 0 for h in range(24)]  # square wave
    days = list(range(7))
    hourly = {k: prof[:] for k in days}
    is_, iv = is_iv(hourly, days)
    ok = abs(is_ - 1.0) < 1e-12  # identical days -> IS = 1 exactly
    # alternating 0/1 hourly -> IV = 4 by the van Someren formula (see note)
    prof2 = [h % 2 for h in range(24)]
    hourly2 = {k: prof2[:] for k in days}
    is2, iv2 = is_iv(hourly2, days)
    ok &= abs(iv2 - 4.0) < 1e-9
    chk("A9 NPCRA IS=1 for identical days; IV=4 for alternating (hand-computed)", ok,
        f"IS={is_:.6f} IV(sqwave)={iv:.4f} IV(alt)={iv2:.6f}")
    note("IV def-text says 0..2 but the van Someren formula yields ~4 on perfectly alternating "
         "binary series; annotation should be corrected or qualified (real series rarely exceed 2).")

    # A10 Sedentary-bout profile synthetic (groupby zero-step runs vs hand answers)
    syn_bins = [0] * 4 + [12] + [0] * 8 + [5] + [0] * 12 + [3] + [0] * 3  # bouts of 60m, 120m, 180m, 45m
    runs = [len(list(g)) for k, g in itertools.groupby(syn_bins, key=lambda v: v == 0) if k]
    c60, m60 = sum(1 for r in runs if r >= 4), 15 * sum(r for r in runs if r >= 4)
    c120, m120 = sum(1 for r in runs if r >= 8), 15 * sum(r for r in runs if r >= 8)
    c180, m180 = sum(1 for r in runs if r >= 12), 15 * sum(r for r in runs if r >= 12)
    ok = (c60, m60, c120, m120, c180, m180) == (3, 360, 2, 300, 1, 180)
    chk("A10 sedentary-bout profile on synthetic bin sequence (60/120/180m)", ok,
        f"60m=({c60},{m60}) 120m=({c120},{m120}) 180m=({c180},{m180})")

    # A11 Post-spike HR recovery synthetic (multi-peak, gap abort >15m, unrecovered tail)
    t0 = datetime(2026, 8, 1, 9, 0, 0)
    # base=65, rsd=5 -> thr=75
    # Ep1: enters at +0m (78), peaks at +4m (92), recovers at +10m (64) -> 6.0m
    # Ep2: enters at +20m (80), gap of 20m to +40m (60) -> aborted by >15m gap
    # Ep3: enters at +50m (76), peaks at +52m (85), tie at +54m (85), recovers at +64m (65) -> 12.0m (from first peak)
    # Ep4: enters at +70m (82), stays at 79 at +72m -> unrecovered tail, excluded
    syn_hr = [
        (t0 + timedelta(minutes=0), 78),
        (t0 + timedelta(minutes=2), 84),
        (t0 + timedelta(minutes=4), 92),
        (t0 + timedelta(minutes=6), 74),
        (t0 + timedelta(minutes=10), 64),
        (t0 + timedelta(minutes=20), 80),
        (t0 + timedelta(minutes=40), 60),
        (t0 + timedelta(minutes=50), 76),
        (t0 + timedelta(minutes=52), 85),
        (t0 + timedelta(minutes=54), 85),
        (t0 + timedelta(minutes=58), 70),
        (t0 + timedelta(minutes=64), 65),
        (t0 + timedelta(minutes=70), 82),
        (t0 + timedelta(minutes=72), 79),
    ]
    recs_syn = []
    in_ep, pk_t, pk_v, prev_t = False, None, None, None
    for t, v in syn_hr:
        if in_ep and prev_t is not None and (t - prev_t).total_seconds() > 900:
            in_ep = False
        if not in_ep:
            if v >= 75.0:
                in_ep, pk_t, pk_v = True, t, v
        else:
            if v > pk_v:
                pk_t, pk_v = t, v
            elif v <= 65.0:
                recs_syn.append((t - pk_t).total_seconds() / 60.0)
                in_ep = False
        prev_t = t
    s_syn = sorted(recs_syn)
    q90_syn = s_syn[0] + (s_syn[1] - s_syn[0]) * (0.9 * (len(s_syn) - 1))
    ok = (recs_syn == [6.0, 12.0] and statistics.median(s_syn) == 9.0
          and abs(q90_syn - 11.4) < 1e-9 and max(s_syn) == 12.0)
    chk("A11 post-spike HR recovery state machine (multi-peak, gap abort, p90)", ok,
        f"recs={recs_syn} med={statistics.median(s_syn)} p90={q90_syn:.1f} max={max(s_syn)}")

    # A12 Morning HR synthetic (wake 15m mean, time to first peak on tie, range, pstdev, Popoviciu)
    w0 = datetime(2026, 8, 1, 7, 0, 0)
    syn_morn = [
        (w0 + timedelta(minutes=2), 58),
        (w0 + timedelta(minutes=8), 62),
        (w0 + timedelta(minutes=14), 66),
        (w0 + timedelta(minutes=30), 80),
        (w0 + timedelta(minutes=45), 72),
        (w0 + timedelta(minutes=60), 80),  # tie with +30m; first peak must pick +30m
    ]
    w15_syn = [v for t, v in syn_morn if t <= w0 + timedelta(minutes=15)]
    vs_syn = [v for _, v in syn_morn]
    pk_val = max(vs_syn)
    pk_time = next(t for t, v in syn_morn if v == pk_val)
    wake_hr = sum(w15_syn) / len(w15_syn)
    t_pk = (pk_time - w0).total_seconds() / 60.0
    rng_syn = max(vs_syn) - min(vs_syn)
    mu_syn = sum(vs_syn) / len(vs_syn)
    sd_syn = math.sqrt(sum((x - mu_syn) ** 2 for x in vs_syn) / len(vs_syn))
    ok = (abs(wake_hr - 62.0) < 1e-9 and abs(t_pk - 30.0) < 1e-9 and rng_syn == 22
          and abs(sd_syn - statistics.pstdev(vs_syn)) < 1e-12 and sd_syn <= 0.5 * rng_syn)
    chk("A12 morning HR synthetic (wake 15m, first peak on tie, range, pstdev)", ok,
        f"wake={wake_hr:.1f} t_pk={t_pk:.1f}m rng={rng_syn} sd={sd_syn:.4f}")

    # A13 Day<->Night boundary window arithmetic (before/after midnight, DST)
    s_bm_loc = datetime(2026, 8, 1, 22, 30, 0)
    w_bm_loc = datetime(2026, 8, 2, 7, 0, 0)
    s_bm_utc = local_to_utc(s_bm_loc)
    w_bm_utc = local_to_utc(w_bm_loc)
    eve_bm_loc = datetime.combine(s_bm_loc.date(), time(18, 0))
    eve_bm_utc = local_to_utc(eve_bm_loc)
    ps_bm_start = s_bm_utc - timedelta(hours=3)
    bb_bm_cutoff = s_bm_utc - timedelta(minutes=5)
    morn_bm_end = w_bm_utc + timedelta(hours=2)
    bm_ok = (
        (s_bm_utc - eve_bm_utc).total_seconds() == 4.5 * 3600
        and (s_bm_utc - ps_bm_start).total_seconds() == 3.0 * 3600
        and (s_bm_utc - bb_bm_cutoff).total_seconds() == 300
        and (morn_bm_end - w_bm_utc).total_seconds() == 2.0 * 3600
    )

    s_am_loc = datetime(2026, 8, 2, 1, 0, 0)
    w_am_loc = datetime(2026, 8, 2, 8, 30, 0)
    s_am_utc = local_to_utc(s_am_loc)
    w_am_utc = local_to_utc(w_am_loc)
    eve_am_loc = datetime.combine(s_am_loc.date() - timedelta(days=1), time(18, 0))
    eve_am_utc = local_to_utc(eve_am_loc)
    ps_am_start = s_am_utc - timedelta(hours=3)
    bb_am_cutoff = s_am_utc - timedelta(minutes=5)
    am_crosses_midnight = (ps_am_start.date() != s_am_utc.date() or (s_am_loc - timedelta(hours=3)).date() != s_am_loc.date())
    am_ok = (
        (s_am_utc - eve_am_utc).total_seconds() == 7.0 * 3600
        and (s_am_utc - ps_am_start).total_seconds() == 3.0 * 3600
        and (s_am_utc - bb_am_cutoff).total_seconds() == 300
        and am_crosses_midnight
    )

    eve_dst_loc = datetime(2026, 10, 31, 18, 0, 0)
    eve_dst_utc = local_to_utc(eve_dst_loc)
    s_dst_utc = datetime(2026, 11, 1, 3, 30, 0)
    w_dst_utc = datetime(2026, 11, 1, 12, 30, 0)
    morn_dst_end = w_dst_utc + timedelta(hours=2)
    dst_ok = (
        et_offset(eve_dst_utc) == -4
        and et_offset(s_dst_utc) == -4
        and et_offset(w_dst_utc) == -5
        and (w_dst_utc - s_dst_utc).total_seconds() == 9.0 * 3600
        and (morn_dst_end - w_dst_utc).total_seconds() == 2.0 * 3600
        and (s_dst_utc - eve_dst_utc).total_seconds() == 5.5 * 3600
    )
    chk("A13 Day<->Night boundary window arithmetic (before/after midnight, DST)",
        bm_ok and am_ok and dst_ok,
        f"bm_dur={s_bm_utc-eve_bm_utc} am_dur={s_am_utc-eve_am_utc} dst_sleep={(w_dst_utc-s_dst_utc).total_seconds()/3600:.1f}h")

    # A14 Day<->Night boundary sample guards & gap abort (internal gap >15m, missing evening -> null)
    def syn_check_window(rows, win_start, win_end, min_n=3, max_gap_sec=900, min_span_ratio=0.5):
        if len(rows) < min_n:
            return False
        ts = [r[0] for r in rows]
        for i in range(1, len(ts)):
            if (ts[i] - ts[i - 1]).total_seconds() > max_gap_sec:
                return False
        win_dur = (win_end - win_start).total_seconds()
        if win_dur <= 0:
            return False
        span = (ts[-1] - ts[0]).total_seconds()
        return span >= win_dur * min_span_ratio

    t_start = datetime(2026, 8, 1, 19, 30, 0)
    t_end = datetime(2026, 8, 1, 22, 30, 0)
    syn_clean = [(t_start + timedelta(minutes=5 + 11 * i), 40 + i) for i in range(15)]
    syn_gap = [(t_start + timedelta(minutes=10 * i if i < 5 else 10 * i + 8), 40) for i in range(15)]
    syn_sparse = [(t_start + timedelta(minutes=30), 40), (t_start + timedelta(minutes=60), 45)]
    bb_cutoff = t_end - timedelta(minutes=5)
    bb_recent = (bb_cutoff - timedelta(minutes=3), 25)
    bb_stale = (bb_cutoff - timedelta(minutes=22), 25)

    pass_clean = syn_check_window(syn_clean, t_start, t_end)
    abort_gap = not syn_check_window(syn_gap, t_start, t_end)
    abort_sparse = not syn_check_window(syn_sparse, t_start, t_end)
    bb_ok = (bb_cutoff - bb_recent[0]).total_seconds() <= 900 and (bb_cutoff - bb_stale[0]).total_seconds() > 900

    eve_missing = []
    morn_valid = [(datetime(2026, 8, 2, 7, 0) + timedelta(minutes=10 * i), 30) for i in range(12)]
    gap_val = None
    if syn_check_window(eve_missing, t_start, t_end) and syn_check_window(morn_valid, datetime(2026, 8, 2, 7, 0), datetime(2026, 8, 2, 9, 0)):
        gap_val = 0.0
    chk("A14 Day<->Night boundary sample guards (gap abort >15m, missing evening -> null, BB recency)",
        pass_clean and abort_gap and abort_sparse and bb_ok and gap_val is None,
        f"clean={pass_clean} gap_abort={abort_gap} sparse_abort={abort_sparse} bb_recency={bb_ok} gap_null={gap_val is None}")

    # A15 Wake stress slope (OLS on known positive ramp and decaying recovery)
    w_sl = datetime(2026, 8, 2, 7, 0, 0)
    def calc_slope(rows, w0):
        xs = [(r[0] - w0).total_seconds() / 3600.0 for r in rows]
        ys = [r[1] for r in rows]
        n_pts = len(xs)
        mx, my = sum(xs) / n_pts, sum(ys) / n_pts
        var_x = sum((x - mx) ** 2 for x in xs)
        cov_xy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
        return cov_xy / var_x if var_x > 1e-12 else None

    syn_ramp_up = [(w_sl + timedelta(minutes=30 * i), 20.0 + 10.0 * i) for i in range(5)]
    slope_up = calc_slope(syn_ramp_up, w_sl)
    syn_ramp_dn = [(w_sl + timedelta(minutes=30 * i), 55.0 - 7.5 * i) for i in range(5)]
    slope_dn = calc_slope(syn_ramp_dn, w_sl)
    chk("A15 wake stress slope OLS on known ramps (+20 climbing, -15 decaying)",
        abs(slope_up - 20.0) < 1e-12 and abs(slope_dn - (-15.0)) < 1e-12,
        f"slope_up={slope_up:.2f}/h slope_dn={slope_dn:.2f}/h")

    # A16 Morn/eve stress and HR gaps (hand-computed values: eve - morn)
    syn_eve_st = [(datetime(2026, 8, 1, 18, 0) + timedelta(minutes=20 * i), v) for i, v in enumerate([22, 26, 30])]
    syn_morn_st = [(datetime(2026, 8, 2, 7, 0) + timedelta(minutes=20 * i), v) for i, v in enumerate([36, 42, 48])]
    st_gap = (sum(r[1] for r in syn_eve_st) / len(syn_eve_st)) - (sum(r[1] for r in syn_morn_st) / len(syn_morn_st))
    syn_eve_hr = [(datetime(2026, 8, 1, 18, 0) + timedelta(minutes=20 * i), v) for i, v in enumerate([62, 65, 68])]
    syn_morn_hr = [(datetime(2026, 8, 2, 7, 0) + timedelta(minutes=20 * i), v) for i, v in enumerate([75, 80, 85])]
    hr_gap = (sum(r[1] for r in syn_eve_hr) / len(syn_eve_hr)) - (sum(r[1] for r in syn_morn_hr) / len(syn_morn_hr))
    chk("A16 morn/eve stress and HR gaps (hand-computed: eve - morn)",
        abs(st_gap - (-16.0)) < 1e-12 and abs(hr_gap - (-15.0)) < 1e-12,
        f"stress_gap={st_gap:.1f} hr_gap={hr_gap:.1f} bpm")

    # A17 Correlate lag-1 autocorrelation on calendar gaps vs consecutive days
    def syn_spear_lag_calendar(xs_dict, ys_dict, lag=0):
        # xs_dict, ys_dict: {int_day_index: val}
        common_days = sorted(set(xs_dict.keys()) & {d - lag for d in ys_dict.keys()})
        n = len(common_days)
        if n < 8:
            return {"n": n, "rho": None, "p": 1.0, "neff": float(n), "status": "insufficient"}
        xv = [xs_dict[d] for d in common_days]
        yv = [ys_dict[d + lag] for d in common_days]
        rx = ranks_ind(xv)
        ry = ranks_ind(yv)
        rho = pearson_ind(rx, ry)
        if rho is None:
            return {"n": n, "rho": None, "p": 1.0, "neff": None, "status": "constant"}
        ax, bx, ay, by = [], [], [], []
        for k in range(1, n):
            if common_days[k] == common_days[k - 1] + 1:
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

    # Case 1: 20 consecutive days
    syn_c_x = {i: 10.0 + math.sin(i * 0.4) * 4.0 for i in range(20)}
    syn_c_y = {i: 20.0 + math.cos(i * 0.4) * 3.0 for i in range(20)}
    r_consec = syn_spear_lag_calendar(syn_c_x, syn_c_y, 0)
    # Case 2: 20 days with 2-day gaps (even day indices only -> 0 consecutive pairs)
    syn_g_x = {i * 2: 10.0 + math.sin(i * 0.4) * 4.0 for i in range(20)}
    syn_g_y = {i * 2: 20.0 + math.cos(i * 0.4) * 3.0 for i in range(20)}
    r_gaps = syn_spear_lag_calendar(syn_g_x, syn_g_y, 0)

    ok_a17 = (r_consec["status"] == "ok" and r_consec["neff"] is not None and r_consec["p"] < 1.0
              and r_gaps["status"] == "autocorr_unavailable" and r_gaps["neff"] is None and r_gaps["p"] == 1.0)
    chk("A17 Correlate lag-1 autocorrelation calendar-gap awareness", ok_a17,
        f"consec_status={r_consec['status']} gaps_status={r_gaps['status']}")

    # A18 Constant series and constant adjacent subsets
    syn_const_x = {i: 42.0 for i in range(20)}
    r_const = syn_spear_lag_calendar(syn_const_x, syn_c_y, 0)
    # Series varies overall, but all adjacent day pairs are flat 5.0
    syn_flat_adj_x = {}
    for i in range(20):
        syn_flat_adj_x[i] = 5.0 if i < 15 else float(i)
    # on adjacent pairs, rx will have 0 variance if all are identical or near-flat
    syn_flat_adj_y = {i: float(i) for i in range(20)}
    # Let x on adjacent days be exactly constant: pairs (0,1), (3,4), (6,7), (9,10)
    adj_days = [0, 1, 3, 4, 6, 7, 9, 10, 15, 20]
    syn_adj_c_x = {d: (10.0 if d <= 10 else float(d)) for d in adj_days}
    syn_adj_c_y = {d: float(d) for d in adj_days}
    r_adj_const = syn_spear_lag_calendar(syn_adj_c_x, syn_adj_c_y, 0)

    ok_a18 = (r_const["status"] == "constant" and r_const["rho"] is None and r_const["p"] == 1.0
              and r_adj_const["status"] == "autocorr_unavailable" and r_adj_const["neff"] is None and r_adj_const["p"] == 1.0)
    chk("A18 Correlate constant series and constant adjacent subsets withhold inference", ok_a18,
        f"const_status={r_const['status']} adj_const_status={r_adj_const['status']}")

    # A19 Synthetic regression: nonzero lags, gaps, insufficient, multiple testing & null neff safety
    # Test nonzero lags: lag 1, lag 2, lag -1 on consecutive days vs calendar gaps
    r_lag1_consec = syn_spear_lag_calendar(syn_c_x, syn_c_y, 1)
    r_lag2_consec = syn_spear_lag_calendar(syn_c_x, syn_c_y, 2)
    r_lag_neg_consec = syn_spear_lag_calendar(syn_c_x, syn_c_y, -1)
    r_lag1_gaps = syn_spear_lag_calendar(syn_g_x, syn_g_y, 1)
    # lag 1 on even-day indices: xs has even days (0, 2, 4, ...), ys has even days (0, 2, 4, ...)
    # common days where d in xs and (d+1) in ys: none! n == 0 -> insufficient
    # lag 2 on even-day indices: d in xs (0, 2, 4) and (d+2) in ys (2, 4, 6) -> pairs have 2-day gaps
    r_lag2_gaps = syn_spear_lag_calendar(syn_g_x, syn_g_y, 2)

    # Insufficient n < 8
    syn_tiny_x = {i: float(i) for i in range(5)}
    syn_tiny_y = {i: float(i) for i in range(5)}
    r_tiny = syn_spear_lag_calendar(syn_tiny_x, syn_tiny_y, 0)

    # Multiple testing (BH adjustment with ties, p=1 entries, monotonicity)
    test_ps = [0.001, 0.004, 0.004, 0.05, 0.20, 1.0, 1.0]
    bh_qs = bh_js(test_ps)
    bh_mono = all(bh_qs[i] <= bh_qs[i + 1] + 1e-15 for i in range(len(bh_qs) - 1))
    bh_bounded = all(p <= q <= 1.0 for p, q in zip(test_ps, bh_qs))

    # Null neff comparison regression (ensure safe comparison when neff is None)
    def safe_neff_match(n1, n2):
        if (n1 is None) != (n2 is None):
            return False
        return n1 is None or abs(n1 - n2) < 1e-9

    null_neff_safe = safe_neff_match(None, None) and not safe_neff_match(None, 10.0) and not safe_neff_match(10.0, None) and safe_neff_match(12.5, 12.5)

    ok_a19 = (r_lag1_consec["status"] == "ok" and r_lag1_consec["neff"] is not None
              and r_lag2_consec["status"] == "ok" and r_lag_neg_consec["status"] == "ok"
              and r_lag2_gaps["status"] == "autocorr_unavailable" and r_lag2_gaps["neff"] is None
              and r_tiny["status"] == "insufficient" and r_tiny["p"] == 1.0
              and bh_mono and bh_bounded and null_neff_safe)
    chk("A19 Synthetic regression: nonzero lags, gaps, insufficient, multiple testing & null neff safety", ok_a19,
        f"lag1={r_lag1_consec['status']} lag2_gaps={r_lag2_gaps['status']} tiny={r_tiny['status']} bh_mono={bh_mono}")
