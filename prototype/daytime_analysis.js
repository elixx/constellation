/* Pure daytime inspection math; no DOM, storage, network, or health labels. */
(function (root) {
  'use strict';
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  const validDate = d => {
    if (typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
    const t = Date.parse(d + 'T00:00:00Z');
    return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === d;
  };
  const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 864e5).toISOString().slice(0, 10);
  const median = values => {
    const a = values.slice().sort((x, y) => x - y), i = Math.floor(a.length / 2);
    return a.length ? (a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2) : null;
  };
  // A difference of decimal readings carries float noise (2.1 on one day, 2.1000000000000014 on another),
  // and ranks() tests ties with ===. Rounding at 1e-9, far below any metric's resolution, keeps true ties tied.
  const settle = x => Math.round(x * 1e9) / 1e9;
  function baseline(values, asOf, days) {
    const a = [];
    for (let i = 1; i <= days; i++) {
      const v = values[shift(asOf, -i)];
      if (finite(v)) a.push(v);
    }
    const n = a.length, required = Math.max(14, Math.ceil(days / 2));
    const enough = n >= required;
    const m = enough ? median(a) : null;
    const rsd = enough ? 1.4826 * median(a.map(v => Math.abs(v - m))) : null;
    const current = values[asOf];
    const status = !enough ? 'insufficient' : !finite(current) ? 'missing' : rsd <= 1e-9 ? 'zero_mad' : 'ok';
    return { n, required, days, coverage: n / days, median: m, rsd,
      z: status === 'ok' ? (current - m) / rsd : null, status,
      from: shift(asOf, -days), to: shift(asOf, -1) };
  }
  function ranks(values) {
    const a = values.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]), out = [];
    for (let i = 0; i < a.length;) {
      let j = i;
      while (j + 1 < a.length && a[j + 1][0] === a[i][0]) j++;
      for (let k = i; k <= j; k++) out[a[k][1]] = (i + j) / 2 + 1;
      i = j + 1;
    }
    return out;
  }
  function pearson(a, b) {
    if (a.length < 3) return null;
    const mean = x => x.reduce((s, v) => s + v, 0) / x.length;
    const ma = mean(a), mb = mean(b);
    let aa = 0, bb = 0, ab = 0;
    a.forEach((v, i) => { const x = v - ma, y = b[i] - mb; aa += x * x; bb += y * y; ab += x * y; });
    return aa > 0 && bb > 0 ? Math.max(-1, Math.min(1, ab / Math.sqrt(aa * bb))) : null;
  }
  // Same Fisher-z / erfc approximation as the existing exploratory Correlate panel.
  function erfc(x) {
    const t = 1 / (1 + 0.5 * Math.abs(x));
    const r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
      t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return Math.max(0, Math.min(1, x >= 0 ? r : 2 - r));
  }
  function pairStats(pairs, minPairs, minEffective) {
    const n = pairs.length;
    const empty = { n, neff: null, rho: null, p: 1, status: 'insufficient' };
    if (n < minPairs) return empty;
    const rx = ranks(pairs.map(p => p.x)), ry = ranks(pairs.map(p => p.y));
    const rho = pearson(rx, ry);
    if (rho == null) return { ...empty, status: 'constant' };
    const ax = [], bx = [], ay = [], by = [];
    for (let i = 1; i < n; i++) {
      // Missing dates are not neighbors. Never compress a multi-day gap to lag 1.
      if (shift(pairs[i - 1].xDate, 1) !== pairs[i].xDate) continue;
      ax.push(rx[i - 1]); bx.push(rx[i]); ay.push(ry[i - 1]); by.push(ry[i]);
    }
    if (ax.length < 3) return { n, neff: null, rho, p: 1, status: 'autocorr_unavailable' };
    const r1x = pearson(ax, bx), r1y = pearson(ay, by);
    if (r1x == null || r1y == null) return { n, neff: null, rho, p: 1, status: 'autocorr_unavailable' };
    const k = r1x * r1y;
    const neff = Math.max(4, Math.min(n, n * (1 - k) / (1 + k)));
    if (neff < minEffective) return { n, neff, rho, p: 1, status: 'low_neff' };
    const z = Math.atanh(Math.max(-0.9999, Math.min(0.9999, rho))) * Math.sqrt((neff - 3) / 1.06);
    return { n, neff, rho, p: erfc(Math.abs(z) / Math.SQRT2), status: 'ok' };
  }
  function scan(series, outcome, asOf, options) {
    const { candidates, lags, mode, historyDays, mechanical, minPairs, minEffective, baselineDays = 28 } = options;
    const from = historyDays ? shift(asOf, 1 - historyDays) : '0000-01-01';
    const rows = [], excluded = [], cache = new Map();
    const value = (key, d) => {
      const values = series[key] || {}, v = values[d];
      if (!finite(v)) return null;
      if (mode === 'raw') return v;
      const ck = key + '|' + d;
      if (!cache.has(ck)) {
        const b = baseline(values, d, baselineDays);
        cache.set(ck, b.median == null ? null : settle(v - b.median));
      }
      return cache.get(ck);
    };
    for (const key of candidates) {
      if (key === outcome || mechanical(key, outcome)) { excluded.push(key); continue; }
      const dates = Object.keys(series[key] || {}).filter(d => validDate(d) && d >= from && d <= asOf).sort();
      for (const lag of lags) {
        const pairs = [];
        for (const xDate of dates) {
          const yDate = shift(xDate, lag);
          if (yDate < from || yDate > asOf) continue;
          const x = value(key, xDate), y = value(outcome, yDate);
          if (finite(x) && finite(y)) pairs.push({ xDate, yDate, x, y });
        }
        rows.push({ x: key, lag, pairs, ...pairStats(pairs, minPairs, minEffective) });
      }
    }
    // All predeclared nonmechanical pairings count, even untestable p=1 rows.
    const sorted = rows.slice().sort((a, b) => a.p - b.p || a.x.localeCompare(b.x) || a.lag - b.lag);
    let q = 1;
    for (let i = sorted.length - 1; i >= 0; i--) {
      q = Math.min(q, sorted[i].p * sorted.length / (i + 1));
      sorted[i].q = q;
    }
    return { asOf, outcome, rows: sorted, m: rows.length, excluded,
      skipped: rows.filter(r => r.status !== 'ok').length };
  }
  function suggestOutcomes(series, asOf, rules) {
    const from = rules.historyDays ? shift(asOf, 1 - rules.historyDays) : '0000-01-01';
    return rules.outcomes.map(rule => {
      const n = Object.entries(series[rule.key] || {}).filter(([d, v]) => validDate(d) && d >= from && d <= asOf && finite(v)).length;
      return { ...rule, n, required: rules.minPairs, eligible: n >= rules.minPairs };
    });
  }
  function associationPass(row, rules) {
    return row.status === 'ok' && finite(row.q) && finite(row.rho) &&
      row.q < rules.qThreshold && Math.abs(row.rho) >= rules.minEffect;
  }
  function hints(series, asOf, result, rules) {
    const out = [];
    for (const row of (result && result.rows) || []) {
      if (!associationPass(row, rules)) continue;
      out.push({ kind: 'association', key: row.x, lag: row.lag,
        reason: `Exploratory association: rho ${row.rho.toFixed(2)}, q ${row.q.toPrecision(2)}, n=${row.n}, n_eff=${row.neff.toFixed(1)}. Inspect timing and confounders; not prediction or cause.` });
    }
    for (const key of rules.candidates) {
      const days = rules.baselineWindows[0], b = baseline(series[key] || {}, asOf, days);
      if (b.z == null || Math.abs(b.z) < rules.unusualZ) continue;
      out.push({ kind: 'baseline', key,
        reason: `Unusual relative to own prior ${days}d reference: z=${b.z.toFixed(2)}, n=${b.n}/${days}. Compare longer windows and logged context; this is not a health-class label.` });
    }
    // Alternate evidence kinds so a full scan cannot hide all baseline hints.
    const associations = out.filter(h => h.kind === 'association');
    const baselines = out.filter(h => h.kind === 'baseline');
    const balanced = [];
    for (let i = 0; i < Math.max(associations.length, baselines.length); i++) {
      if (associations[i]) balanced.push(associations[i]);
      if (baselines[i]) balanced.push(baselines[i]);
    }
    return balanced.slice(0, rules.maxHints);
  }
  const api = { baseline, scan, suggestOutcomes, hints, associationPass };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.DaytimeAnalysis = api;
})(globalThis);
