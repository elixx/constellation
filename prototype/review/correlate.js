    // Series the correlate/scan can use: every derived metric (full history), a few raw extract fields, logged events.
    const SERIES = [];
    DEFS.forEach(d => SERIES.push({ key: "x_" + d.id, label: d.label, unit: d.unit, group: d.group, grain: d.grain, tip: d.tip || "", method: d.method }));
    const RAW_GROUP = "Raw review extract (" + DATA.nights.length + " nights)";
    const RAW_TIPS = {
      deep_min: "Deep-stage minutes. Wrist estimate (motion + HR, not EEG) - trends beat single nights.",
      rem_min: "REM-stage minutes. Wrist estimate (motion + HR, not EEG) - trends beat single nights.",
      day_stress: "Mean Garmin stress over the day (HRV-derived, 0-100). Overall daytime load.",
      body_battery: "Mean body battery over the day. The derived charge/drain/peak metrics are more interpretable.",
      agent_tokens: "Agent model tokens per day - compute cost and throughput proxy.",
      agent_msgs: "Agent messages per day, all sources."
    };
    [["deep_min", "Deep min", "min", "night"], ["rem_min", "REM min", "min", "night"],
     ["day_stress", "Day stress avg", "", "day"], ["body_battery", "Body battery avg", "", "day"],
     ["agent_tokens", "Agent tokens", "tok", "day"], ["agent_msgs", "Agent messages", "n", "day"]]
      .forEach(([key, label, unit, grain]) => SERIES.push({ key, label, unit, group: RAW_GROUP, grain, tip: RAW_TIPS[key] || "" }));
    [["caffeine_mg", "Caffeine", "mg"], ["hydration_ml", "Hydration", "ml"], ["indoor_c", "Indoor temp", "°C"],
     ["indoor_rh", "Indoor humidity", "%"], ["gi.bristol", "Bristol type", ""],
     ...["energy", "numbness", "proprioception", "spasticity", "fog", "pain"].map(k => ["symptom." + k, "Symptom " + k, "0–10"]),
     ...extraFields.filter(f => f.type === "number" || f.type === "scale10").map(f => [f.key, f.label, f.unit])]
      .forEach(([key, label, unit]) => SERIES.push({ key, label, unit, group: "Logged events", grain: "day" }));
    const SER = Object.fromEntries(SERIES.map(s => [s.key, s]));

    function syncLoggedFieldSeries() {
      for (const f of extraFields) {
        if ((f.type !== "number" && f.type !== "scale10") || SER[f.key]) continue;
        const series = { key: f.key, label: f.label, unit: f.unit || "", group: "Logged events", grain: "day" };
        SERIES.push(series);
        SER[f.key] = series;
      }
    }

    // Same-family pairs share samples or definitions; correlating them is arithmetic, not discovery.
    // Source of truth: prototype/correlate_families.json (inlined as CORRELATE_FAMILIES by build.py
    // and loaded directly by prototype/vmath/inpage.py). No fallback on purpose: without the lists
    // every same-family pair would be scanned as a discovery, so a missing constant must stop the page.
    // Naps: nap time against night sleep or sleep timing is a real question, so the nap family
    // stays unlinked from arch and circ. The two sums that contain the naps are linked to their parts:
    // sleep24 (night + naps) and sri_nap (sleep windows + naps).
    // bb_night: Garmin's Body Battery charge is computed from the same overnight HRV/stress samples,
    // so it is not an independent exposure.
    const FAM_LIST = CORRELATE_FAMILIES.families;
    const LINKED = CORRELATE_FAMILIES.linked;
    const FAM = {};
    Object.entries(FAM_LIST).forEach(([f, ids]) => ids.forEach(id => { FAM[id] = f; }));
    function famOf(key) {
      const id = key.startsWith("x_") ? key.slice(2) : key;
      return FAM[id] || (id.startsWith("symptom.") ? "symptom" : id);
    }
    function mechanical(a, b) {
      const fa = famOf(a), fb = famOf(b);
      return fa === fb || (LINKED[fa] || []).includes(fb) || (LINKED[fb] || []).includes(fa);
    }

    const FIRST = DEFS.reduce((m, d) => (d.coverage.min < m ? d.coverage.min : m), DATA.nights.length ? DATA.nights[0].calendar_date : lastNight);
    const ALL_DATES = [];
    for (let d = FIRST; d <= lastNight; d = addDays(d, 1)) ALL_DATES.push(d);
    const DATE_IX = Object.fromEntries(ALL_DATES.map((d, i) => [d, i]));

    let VEC = {}, ANOM = {}, SCAN = {};
    function invalidate() { VEC = {}; ANOM = {}; SCAN = {}; }
    function vec(key) {
      if (!VEC[key]) VEC[key] = ALL_DATES.map(d => {
        const v = seriesValue(d, key);
        return v == null || !Number.isFinite(Number(v)) ? null : Number(v);
      });
      return VEC[key];
    }
    // A difference of decimal readings carries float noise: the same anomaly comes out as 2.1 on one day and
    // 2.1000000000000014 on another, and ranks() tests ties with ===. Rounding at 1e-9, far below any metric's
    // resolution, makes equal anomalies equal, so tied days share their average rank.
    function settle(x) { return Math.round(x * 1e9) / 1e9; }
    // Deseasonalise: value minus the centred ±14-day median (>=7 points), so shared season/trend does not pass as coupling.
    function anom(key) {
      if (ANOM[key]) return ANOM[key];
      const v = vec(key), out = new Array(v.length).fill(null), H = 14;
      for (let i = 0; i < v.length; i++) {
        if (v[i] == null) continue;
        const w = [];
        for (let j = Math.max(0, i - H); j <= Math.min(v.length - 1, i + H); j++) if (v[j] != null) w.push(v[j]);
        if (w.length >= 7) out[i] = settle(v[i] - median(w));
      }
      return (ANOM[key] = out);
    }
    function ranks(a) {
      const o = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]);
      const r = new Array(a.length);
      for (let i = 0; i < o.length;) {
        let j = i;
        while (j + 1 < o.length && o[j + 1][0] === o[i][0]) j++;
        for (let k = i; k <= j; k++) r[o[k][1]] = (i + j) / 2 + 1;
        i = j + 1;
      }
      return r;
    }
    function pearson(a, b) {
      const n = a.length;
      if (n < 3) return null;
      let ma = 0, mb = 0;
      for (let i = 0; i < n; i++) { ma += a[i]; mb += b[i]; }
      ma /= n; mb /= n;
      let sab = 0, saa = 0, sbb = 0;
      for (let i = 0; i < n; i++) { const da = a[i] - ma, db = b[i] - mb; sab += da * db; saa += da * da; sbb += db * db; }
      return saa > 0 && sbb > 0 ? sab / Math.sqrt(saa * sbb) : null;
    }
    function erfc(x) { // Numerical Recipes erfcc, fractional error < 1.2e-7
      const z = Math.abs(x), t = 1 / (1 + 0.5 * z);
      const r = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 +
        t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
      return x >= 0 ? r : 2 - r;
    }
    function series(key, mode) { return mode === "anom" ? anom(key) : vec(key); }
    function winStart(win) { return win === "all" ? 0 : Math.max(0, ALL_DATES.length - Number(win)); }
    // Spearman rho of x[D] vs y[D+lag]. p: Fisher z with SE sqrt(1.06/(n_eff-3)); n_eff = n(1-r1x·r1y)/(1+r1x·r1y) from lag-1 rank autocorrelations.
    function spearLag(xk, yk, lag, mode, win) {
      const X = series(xk, mode), Y = series(yk, mode), i0 = winStart(win);
      const xs = [], ys = [], idx = [];
      for (let i = i0; i < X.length; i++) {
        const j = i + lag;
        if (j < i0 || j >= Y.length) continue;
        if (X[i] != null && Y[j] != null) { xs.push(X[i]); ys.push(Y[j]); idx.push(i); }
      }
      const n = xs.length;
      if (n < 8) return { n, rho: null, p: 1, neff: n, idx, xs, ys, status: "insufficient" };
      const rx = ranks(xs), ry = ranks(ys);
      const rho = pearson(rx, ry);
      if (rho == null) return { n, rho: null, p: 1, neff: null, idx, xs, ys, status: "constant" };

      // Calendar-adjacent pairs ONLY. Missing dates are not neighbors: never compress multi-day gaps to lag 1.
      const ax = [], bx = [], ay = [], by = [];
      for (let k = 1; k < n; k++) {
        if (idx[k] === idx[k - 1] + 1) {
          ax.push(rx[k - 1]); bx.push(rx[k]);
          ay.push(ry[k - 1]); by.push(ry[k]);
        }
      }
      if (ax.length < 3) {
        return { n, rho, p: 1, neff: null, idx, xs, ys, status: "autocorr_unavailable" };
      }
      const r1x = pearson(ax, bx), r1y = pearson(ay, by);
      if (r1x == null || r1y == null) {
        return { n, rho, p: 1, neff: null, idx, xs, ys, status: "autocorr_unavailable" };
      }
      const k = r1x * r1y;
      const neff = (1 + k) <= 0 ? n : Math.max(4, Math.min(n, n * (1 - k) / (1 + k)));
      const z = Math.atanh(Math.max(-0.9999, Math.min(0.9999, rho))) * Math.sqrt((neff - 3) / 1.06);
      return { n, rho, p: erfc(Math.abs(z) / Math.SQRT2), neff, idx, xs, ys, status: "ok", r1x, r1y };
    }
    function bh(rows) {
      const m = rows.length, o = rows.slice().sort((a, b) => a.p - b.p);
      let run = 1;
      for (let i = m - 1; i >= 0; i--) { run = Math.min(run, o[i].p * m / (i + 1)); o[i].q = run; }
      return o;
    }
    const SCAN_LAGS = [0, 1, 2];
    const SCAN_MIN_N = 20;
    function scan(yk, mode, win) {
      const ck = yk + "|" + mode + "|" + win;
      if (SCAN[ck]) return SCAN[ck];
      const rows = [];
      let skipped = 0, excluded = 0;
      SERIES.forEach(s => {
        if (s.key === yk) return;
        if (mechanical(s.key, yk)) { excluded++; return; }
        SCAN_LAGS.forEach(lag => {
          const r = spearLag(s.key, yk, lag, mode, win);
          if (r.rho == null || r.n < SCAN_MIN_N) { skipped++; return; }
          rows.push({ x: s.key, y: yk, lag, rho: r.rho, n: r.n, neff: r.neff, p: r.p, status: r.status });
        });
      });
      return (SCAN[ck] = { rows: bh(rows), m: rows.length, skipped, excluded });
    }
    // The other direction: a fixed exposure x against every series as the outcome y (y on D+lag), so a
    // weather measure can be scanned against all the health metrics at once. Same tests, same BH.
    function scanOutcomes(xk, mode, win) {
      const ck = "x:" + xk + "|" + mode + "|" + win;
      if (SCAN[ck]) return SCAN[ck];
      const rows = [];
      let skipped = 0, excluded = 0;
      SERIES.forEach(s => {
        if (s.key === xk) return;
        if (mechanical(xk, s.key)) { excluded++; return; }
        SCAN_LAGS.forEach(lag => {
          const r = spearLag(xk, s.key, lag, mode, win);
          if (r.rho == null || r.n < SCAN_MIN_N) { skipped++; return; }
          rows.push({ x: xk, y: s.key, lag, rho: r.rho, n: r.n, neff: r.neff, p: r.p, status: r.status });
        });
      });
      return (SCAN[ck] = { rows: bh(rows), m: rows.length, skipped, excluded });
    }
    // Temporal order of a pairing: a night keyed D sits around 01:00–03:00 of D, a day D around its afternoon.
    function order(sx, sy, lag) {
      const tx = sx.grain === "night" ? 0.1 : 0.6, ty = lag + (sy.grain === "night" ? 0.1 : 0.6);
      return Math.sign(Math.round((ty - tx) * 10));
    }
    function dLab(l) { return l === 0 ? "D" : "D" + (l > 0 ? "+" : "−") + Math.abs(l); }
    function pairShort(sx, sy, lag) {
      return (sx.grain === "night" ? "night→D" : "day D") + " · " + (sy.grain === "night" ? "night→" : "day ") + dLab(lag);
    }
    function orderText(o) { return o > 0 ? "x precedes y" : o < 0 ? "y precedes x (reverse direction)" : "concurrent"; }
    function groupedOptions(sel) {
      const groups = {};
      SERIES.forEach(s => (groups[s.group] = groups[s.group] || []).push(s));
      const unitOf = s => (typeof displayUnit === "function" ? displayUnit(s) : (s.unit || ""));
      return Object.entries(groups).map(([g, list]) => `<optgroup label="${esc(g)}">${list.map(s => {
        const u = unitOf(s);
        return `<option value="${esc(s.key)}" ${s.key === sel ? "selected" : ""}>${esc(s.label)}${u ? " (" + esc(u) + ")" : ""}</option>`;
      }).join("")}</optgroup>`).join("");
    }
    function scatterPts(r, sx, sy, mode) {
      if (!r || r.n < 3) return `<p class="empty">Need at least three paired days (have ${r ? r.n : 0}).</p>`;
      const xmin = Math.min(...r.xs), xmax = Math.max(...r.xs), ymin = Math.min(...r.ys), ymax = Math.max(...r.ys);
      const xspan = xmax - xmin || 1, yspan = ymax - ymin || 1, selIx = DATE_IX[state.selected];
      let dots = "", hi = "";
      r.idx.forEach((i, k) => {
        const x = (8 + ((r.xs[k] - xmin) / xspan) * 84).toFixed(2), y = (8 + (1 - (r.ys[k] - ymin) / yspan) * 84).toFixed(2);
        if (i === selIx) hi = `<circle cx="${x}" cy="${y}" r="2.6" fill="#d08a3a" />`;
        else dots += `<circle cx="${x}" cy="${y}" r="1.3" fill="#8b9bb8" fill-opacity="0.7" />`;
      });
      const pre = mode === "anom" ? "Δ " : "";
      const disp = (s, v) => mode === "anom"
        ? (typeof displaySpread === "function" ? displaySpread(s, v) : v)
        : (typeof displayValue === "function" ? displayValue(s, v) : v);
      return `<svg class="chart" viewBox="0 0 100 100" role="img" aria-label="scatter ${esc(sx.label)} vs ${esc(sy.label)}">
        <line x1="8" y1="92" x2="92" y2="92" stroke="#322f27" /><line x1="8" y1="8" x2="8" y2="92" stroke="#322f27" />
        ${dots}${hi}</svg>
        <div class="legend"><span>x ${pre}${esc(sx.label)} ${fmt(disp(sx, xmin), 1)}…${fmt(disp(sx, xmax), 1)}</span><span>y ${pre}${esc(sy.label)} ${fmt(disp(sy, ymin), 1)}…${fmt(disp(sy, ymax), 1)}</span><span>orange = selected day as x</span></div>`;
    }
    function lagStrip(sx, sy) {
      const c = state.cx;
      return `<div class="lagstrip">${[-3, -2, -1, 0, 1, 2, 3].map(L => {
        const r = spearLag(sx.key, sy.key, L, c.mode, c.win);
        const h = r.rho == null ? 0 : Math.abs(r.rho) * 52;
        return `<button type="button" data-lag="${L}" class="${L === c.lag ? "on" : ""}" title="${esc(pairShort(sx, sy, L))} · ${orderText(order(sx, sy, L))} · n=${r.n} n_eff=${fmt(r.neff, 0)} p=${fmtP(r.p)}">
          <span class="lv">${r.rho == null ? "—" : sgn(r.rho, 2)}</span>
          <i class="${r.rho < 0 ? "neg" : ""}" style="height:${Math.max(1, h).toFixed(1)}px"></i>
          <span>lag ${L > 0 ? "+" : ""}${L}</span></button>`;
      }).join("")}</div>`;
    }
    function scanTable(sc, sy) {
      if (!sc.rows.length) return `<p class="empty">No candidate has ≥${SCAN_MIN_N} paired days with this outcome in the window.</p>`;
      return `<div class="scanwrap"><table class="scan"><thead><tr><th title="Candidate exposure series; click a row to load it into the pair view.">Exposure x</th><th title="How x is paired with y: lag 0 = same date; lag +1 = x one day before y. Reverse = negative ρ with order swapped so positive always means more-x → more-y.">Pairing</th><th class="num" title="Spearman rank correlation of the paired values. Robust to outliers and any monotonic nonlinearity.">ρ</th><th class="num" title="Paired days in the window.">n</th><th class="num" title="Effective sample size after autocorrelation adjustment; adjacent days are similar, so they count for less.">n_eff</th><th class="num" title="Benjamini-Hochberg adjusted p across all scanned candidates. q &lt; 0.1 is a reasonable discovery bar.">q (BH)</th><th class="act">Inspect</th></tr></thead><tbody>
        ${sc.rows.slice(0, 15).map((row, i) => {
          const s = SER[row.x], o = order(s, sy, row.lag), on = row.x === state.cx.x && row.lag === state.cx.lag;
          return `<tr class="${row.q < 0.1 ? "pass" : ""} ${on ? "on" : ""}" data-x="${esc(row.x)}" data-lag="${row.lag}">
            <td title="${esc(s.tip || s.method || "")}">${esc(s.label)}<small>${esc(s.group)}</small></td>
            <td>${pairShort(s, sy, row.lag)}${o < 0 ? '<em class="rev">reverse</em>' : ""}</td>
            <td class="num ${row.rho < 0 ? "neg" : "pos"}">${row.rho == null ? "—" : (row.rho === 0 ? "0.00" : sgn(row.rho, 2))}</td><td class="num">${row.n}</td>
            <td class="num">${row.neff == null ? "—" : row.neff.toFixed(0)}</td><td class="num">${row.q == null ? "—" : (row.q === 0 ? "0.000" : fmtP(row.q))}</td>
            <td class="act"><button type="button" class="btn-inspect-scan" data-scan-x="${esc(row.x)}" data-scan-y="${esc(sy.key)}" data-scan-lag="${row.lag}" data-scan-idx="${i}" aria-label="Inspect finding for ${esc(s.label)}">Inspect</button></td></tr>`;
        }).join("")}</tbody></table></div>`;
    }
    function scanTableOutcomes(sc, sx) {
      if (!sc.rows.length) return `<p class="empty">No outcome has ≥${SCAN_MIN_N} paired days with this exposure in the window.</p>`;
      return `<div class="scanwrap"><table class="scan" id="scanOutcomes"><thead><tr><th title="Candidate outcome series; click a row to load it into the pair view.">Outcome y</th><th title="How x is paired with y: lag 0 = same date; lag +1 = x one day before y.">Pairing</th><th class="num" title="Spearman rank correlation of the paired values.">ρ</th><th class="num" title="Paired days in the window.">n</th><th class="num" title="Effective sample size after autocorrelation adjustment.">n_eff</th><th class="num" title="Benjamini-Hochberg adjusted p across all scanned outcomes. q &lt; 0.1 is a reasonable discovery bar.">q (BH)</th><th class="act">Inspect</th></tr></thead><tbody>
        ${sc.rows.slice(0, 15).map((row, i) => {
          const s = SER[row.y], o = order(sx, s, row.lag), on = row.y === state.cx.y && row.lag === state.cx.lag;
          return `<tr class="${row.q < 0.1 ? "pass" : ""} ${on ? "on" : ""}" data-y="${esc(row.y)}" data-lag="${row.lag}">
            <td title="${esc(s.tip || s.method || "")}">${esc(s.label)}<small>${esc(s.group)}</small></td>
            <td>${pairShort(sx, s, row.lag)}${o < 0 ? '<em class="rev">reverse</em>' : ""}</td>
            <td class="num ${row.rho < 0 ? "neg" : "pos"}">${row.rho == null ? "—" : (row.rho === 0 ? "0.00" : sgn(row.rho, 2))}</td><td class="num">${row.n}</td>
            <td class="num">${row.neff == null ? "—" : row.neff.toFixed(0)}</td><td class="num">${row.q == null ? "—" : (row.q === 0 ? "0.000" : fmtP(row.q))}</td>
            <td class="act"><button type="button" class="btn-inspect-scan" data-scan-x="${esc(sx.key)}" data-scan-y="${esc(row.y)}" data-scan-lag="${row.lag}" data-scan-idx="${i}" aria-label="Inspect finding for ${esc(s.label)}">Inspect</button></td></tr>`;
        }).join("")}</tbody></table></div>`;
    }
    function correlatePanel() {
      syncLoggedFieldSeries();
      const c = state.cx;
      if (!SER[c.x]) c.x = SERIES[0].key;
      if (!SER[c.y]) c.y = SERIES[0].key;
      const sx = SER[c.x], sy = SER[c.y];
      const r = spearLag(c.x, c.y, c.lag, c.mode, c.win);
      const byX = c.dir === "x";
      const sc = byX ? scanOutcomes(c.x, c.mode, c.win) : scan(c.y, c.mode, c.win);
      const pass = sc.rows.filter(x => x.q < 0.1).length;
      if (typeof window !== "undefined") {
        window.__lastCorrelateScan = { sc, sx, sy, mode: c.mode, win: c.win, dir: c.dir };
      }
      const winOpt = [["90", "90 days"], ["365", "365 days"], ["all", "All history"]];
      return `<div class="panel" id="correlate">
        <h2>Correlate · lag-aware Spearman</h2>
        <div class="ctl">
          <label title="The outcome: what you are trying to explain.">Outcome y <select id="cy" title="${esc((SER[c.y] || {}).tip || "")}">${groupedOptions(c.y)}</select></label>
          <label title="The suspected driver of y. The lag view reads x as happening before y.">Exposure x <select id="cxk" title="${esc((SER[c.x] || {}).tip || "")}">${groupedOptions(c.x)}</select></label>
          <label title="Anomaly mode correlates day-to-day deviations from each series' own ±14-day median, which removes slow drifts and seasonality; raw mode correlates the plain values.">Values <select id="cmode"><option value="anom" ${c.mode === "anom" ? "selected" : ""}>Anomaly vs ±14d median</option><option value="raw" ${c.mode === "raw" ? "selected" : ""}>Raw</option></select></label>
          <label title="How many back-to-back days each data point averages over, to trade responsiveness for noise.">Window <select id="cwin">${winOpt.map(([v, l]) => `<option value="${v}" ${c.win === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
          <label title="Which way the FDR scan runs: every exposure against the chosen outcome y, or the chosen exposure x against every outcome (for example a weather measure against all the health metrics).">Scan <select id="cdir"><option value="y" ${byX ? "" : "selected"}>exposures for outcome y</option><option value="x" ${byX ? "selected" : ""}>outcomes for exposure x</option></select></label>
        </div>
        <p class="note" id="cxSummary">${esc(pairShort(sx, sy, c.lag))} · ${orderText(order(sx, sy, c.lag))} · ρ <b>${r.rho == null ? "—" : sgn(r.rho, 2)}</b> · n <b>${r.n}</b> · n_eff <b>${fmt(r.neff, 0)}</b> · p <b>${fmtP(r.p)}</b></p>
        ${lagStrip(sx, sy)}
        ${scatterPts(r, sx, sy, c.mode)}
        <h2 style="margin-top:14px">FDR scan · ${byX ? "outcomes that move with " + esc(sx.label) : "what moves with " + esc(sy.label)}</h2>
        <p class="note" id="scanSummary">${sc.m} tests (lags ${SCAN_LAGS.join(", ")} × ${byX ? "outcomes" : "candidates"}) · Benjamini–Hochberg q · <b>${pass}</b> at q &lt; 0.10 · ${sc.excluded} same-family series excluded · ${sc.skipped} pairings skipped for n &lt; ${SCAN_MIN_N}.${sc.rows.length ? " Click a row to inspect it." : ""}</p>
        ${byX ? scanTableOutcomes(sc, sx) : scanTable(sc, sy)}
        ${eventContextPanel(sy)}
        <p class="note">Association, not cause. Anomaly mode subtracts each series' own ±14-day median so season and slow drift do not count as coupling; n_eff discounts autocorrelated days. Raw mode across a device-era boundary (respiration series start, watch era start) can manufacture coupling.</p>
      </div>`;
    }
    function wireCorrelate() {
      const root = document.getElementById("correlate");
      if (!root) return;
      const on = (id, f) => { const n = root.querySelector("#" + id); if (n) n.addEventListener("change", e => { f(e.target.value); renderStage(); }); };
      on("cy", v => { state.cx.y = v; });
      on("cxk", v => { state.cx.x = v; });
      on("cmode", v => { state.cx.mode = v; });
      on("cwin", v => { state.cx.win = v; });
      on("cdir", v => { state.cx.dir = v; });
      on("cmarker", v => { state.cx.marker = v; });
      root.querySelectorAll("[data-lag]").forEach(b => b.addEventListener("click", () => {
        if (b.dataset.x) state.cx.x = b.dataset.x;
        if (b.dataset.y) state.cx.y = b.dataset.y;
        state.cx.lag = Number(b.dataset.lag);
        renderStage();
      }));
    }
