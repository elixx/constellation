// Synthetic regression tests for Correlate lag-1 autocorrelation and inference math.
// Tests calendar gaps, consecutive days, missing and constant series with independent numerical reference.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const CORRELATE_FAMILIES = JSON.parse(fs.readFileSync(path.join(__dirname, 'correlate_families.json'), 'utf8'));

function createCorrelateContext(dates, seriesData = {}) {
  const c = vm.createContext({
    CORRELATE_FAMILIES,
    DEFS: [],
    DATA: { nights: [{ calendar_date: dates[0] }] },
    lastNight: dates[dates.length - 1],
    extraFields: [],
    addDays: (d, n) => {
      const x = new Date(d + 'T12:00:00Z');
      x.setUTCDate(x.getUTCDate() + n);
      return x.toISOString().slice(0, 10);
    },
    esc: s => String(s ?? ''),
    fmt: (v, d) => (v == null || Number.isNaN(v) ? '—' : Number(v).toFixed(d)),
    sgn: (v, d) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d)),
    fmtP: p => (p == null ? '—' : p < 0.001 ? p.toExponential(1) : p.toFixed(3)),
    state: { cx: { x: 'x_test_x', y: 'x_test_y', lag: 0, mode: 'raw', win: 'all', dir: 'y' } },
    seriesValue: (date, key) => (seriesData[key] ? seriesData[key][date] : null),
  });

  vm.runInContext(fs.readFileSync(path.join(__dirname, 'review/correlate.js'), 'utf8'), c);
  return c;
}

// Independent calendar-aware reference implementation
function refSpearmanLag(xDates, xVals, yDates, yVals, lag = 0) {
  const xMap = new Map(), yMap = new Map();
  xDates.forEach((d, i) => { if (xVals[i] != null && Number.isFinite(xVals[i])) xMap.set(d, xVals[i]); });
  yDates.forEach((d, i) => { if (yVals[i] != null && Number.isFinite(yVals[i])) yMap.set(d, yVals[i]); });

  const shiftDay = (ymd, n) => {
    const dt = new Date(ymd + 'T12:00:00Z');
    dt.setUTCDate(dt.getUTCDate() + n);
    return dt.toISOString().slice(0, 10);
  };

  const pairs = [];
  for (const [xd, xv] of xMap.entries()) {
    const yd = shiftDay(xd, lag);
    if (yMap.has(yd)) {
      pairs.push({ xDate: xd, x: xv, y: yMap.get(yd) });
    }
  }
  pairs.sort((a, b) => a.xDate.localeCompare(b.xDate));
  const n = pairs.length;
  if (n < 8) return { n, rho: null, p: 1, neff: n, status: 'insufficient' };

  // Midranks
  const midranks = vals => {
    const sorted = vals.map((v, i) => ({ v, i })).sort((a, b) => a.v - b.v);
    const r = new Array(vals.length);
    let i = 0;
    while (i < sorted.length) {
      let j = i;
      while (j + 1 < sorted.length && sorted[j + 1].v === sorted[i].v) j++;
      const avg = (i + j) / 2 + 1;
      for (let k = i; k <= j; k++) r[sorted[k].i] = avg;
      i = j + 1;
    }
    return r;
  };

  const rx = midranks(pairs.map(p => p.x));
  const ry = midranks(pairs.map(p => p.y));

  const pearson = (a, b) => {
    if (a.length < 3) return null;
    const ma = a.reduce((s, v) => s + v, 0) / a.length;
    const mb = b.reduce((s, v) => s + v, 0) / b.length;
    let sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < a.length; i++) {
      const dx = a[i] - ma, dy = b[i] - mb;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    return sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : null;
  };

  const rho = pearson(rx, ry);
  if (rho == null) return { n, rho: null, p: 1, neff: null, status: 'constant' };

  // Calendar-adjacent pairs ONLY (shift(date, 1) === nextDate)
  const ax = [], bx = [], ay = [], by = [];
  for (let i = 1; i < n; i++) {
    if (shiftDay(pairs[i - 1].xDate, 1) === pairs[i].xDate) {
      ax.push(rx[i - 1]); bx.push(rx[i]);
      ay.push(ry[i - 1]); by.push(ry[i]);
    }
  }

  if (ax.length < 3) {
    return { n, rho, p: 1, neff: null, status: 'autocorr_unavailable' };
  }

  const r1x = pearson(ax, bx);
  const r1y = pearson(ay, by);
  if (r1x == null || r1y == null) {
    return { n, rho, p: 1, neff: null, status: 'autocorr_unavailable' };
  }

  const k = r1x * r1y;
  const neff = (1 + k) <= 0 ? n : Math.max(4, Math.min(n, n * (1 - k) / (1 + k)));

  // Erfc approximation
  const erfc = x => {
    const t = 1 / (1 + 0.5 * Math.abs(x));
    const r = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
      t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
    return x >= 0 ? r : 2 - r;
  };

  const z = Math.atanh(Math.max(-0.9999, Math.min(0.9999, rho))) * Math.sqrt((neff - 3) / 1.06);
  const p = erfc(Math.abs(z) / Math.SQRT2);
  return { n, rho, p, neff, status: 'ok', r1x, r1y };
}

test('calendar gaps: non-consecutive days must not be compressed into lag-1 autocorrelation', () => {
  // Generate 20 days with 2-day gaps: 2026-08-01, 2026-08-03, 2026-08-05...
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 40; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const xData = {}, yData = {};
  // Only every 2nd day has data -> ZERO consecutive days
  for (let i = 0; i < 40; i += 2) {
    const d = dates[i];
    xData[d] = i + 1;
    yData[d] = (i + 1) * 2;
  }

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);
  const ref = refSpearmanLag(Object.keys(xData), Object.values(xData), Object.keys(yData), Object.values(yData), 0);

  assert.equal(ref.status, 'autocorr_unavailable');
  assert.equal(ref.neff, null);
  assert.equal(ref.p, 1);

  // The engine should match the calendar-aware reference:
  assert.equal(res.status, 'autocorr_unavailable');
  assert.equal(res.neff, null);
  assert.equal(res.p, 1);
});

test('consecutive days: autocorrelation computed correctly and matches reference', () => {
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 25; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const xData = {}, yData = {};
  for (let i = 0; i < 25; i++) {
    const d = dates[i];
    xData[d] = 10 + Math.sin(i * 0.5) * 5;
    yData[d] = 20 + Math.cos(i * 0.5) * 5;
  }

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);
  const ref = refSpearmanLag(Object.keys(xData), Object.values(xData), Object.keys(yData), Object.values(yData), 0);

  assert.equal(res.status, 'ok');
  assert.equal(res.n, 25);
  assert.ok(Math.abs(res.rho - ref.rho) < 1e-9);
  assert.ok(Math.abs(res.neff - ref.neff) < 1e-9);
  assert.ok(Math.abs(res.p - ref.p) < 1e-7);
});

test('sparse consecutive pairs (< 3 adjacent days) withholds inference', () => {
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 60; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const xData = {}, yData = {};
  // 10 scattered points with only 1 consecutive pair (indices 0 and 1)
  const idxs = [0, 1, 5, 10, 15, 20, 25, 30, 35, 40];
  idxs.forEach((idx, k) => {
    const d = dates[idx];
    xData[d] = k + 1;
    yData[d] = (k + 1) * 3;
  });

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);

  assert.equal(res.status, 'autocorr_unavailable');
  assert.equal(res.neff, null);
  assert.equal(res.p, 1);
});

test('constant series produces status constant and withholds inference', () => {
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 20; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const xData = {}, yData = {};
  for (let i = 0; i < 20; i++) {
    const d = dates[i];
    xData[d] = 42; // constant!
    yData[d] = i + 1;
  }

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);

  assert.equal(res.status, 'constant');
  assert.equal(res.rho, null);
  assert.equal(res.neff, null);
  assert.equal(res.p, 1);
});

test('constant adjacent subsets yields autocorr_unavailable instead of claiming k=0', () => {
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 30; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const xData = {}, yData = {};
  // Series varies, but all consecutive pairs happen to have identical values in x
  // e.g. [0,1] both 10, [5,6] both 20, [10,11] both 30...
  // ax is [10, 20, 30], bx is [10, 20, 30]
  // Wait, if ax has constant values, e.g. ax is [10, 10, 10, 10], bx is [10, 10, 10, 10]
  const idxs = [0, 1, 3, 4, 6, 7, 9, 10];
  idxs.forEach(idx => {
    const d = dates[idx];
    xData[d] = 10; // all adjacent values are 10
    yData[d] = idx * 2;
  });
  // add scattered points with different values so x is not constant overall
  xData[dates[15]] = 20; yData[dates[15]] = 30;
  xData[dates[20]] = 30; yData[dates[20]] = 40;

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);

  assert.equal(res.status, 'autocorr_unavailable');
  assert.equal(res.neff, null);
  assert.equal(res.p, 1);
});

test('nonzero lags (lag 1, lag 2, lag -1) correctly pair dates across gaps', () => {
  const dates = [];
  const start = new Date('2026-08-01T12:00:00Z');
  for (let i = 0; i < 40; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  // Linear ramp
  const xData = {}, yData = {};
  for (let i = 0; i < 40; i++) {
    const d = dates[i];
    xData[d] = 10 + i * 2;
    yData[d] = 50 - i * 1.5;
  }

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });

  // lag +1: x on D paired with y on D+1
  const rLag1 = vm.runInContext('spearLag("x_test_x", "x_test_y", 1, "raw", "all")', c);
  assert.equal(rLag1.n, 39);
  assert.equal(rLag1.status, 'ok');
  assert.ok(rLag1.rho < -0.99);

  // lag +2: x on D paired with y on D+2
  const rLag2 = vm.runInContext('spearLag("x_test_x", "x_test_y", 2, "raw", "all")', c);
  assert.equal(rLag2.n, 38);
  assert.equal(rLag2.status, 'ok');
  assert.ok(rLag2.rho < -0.99);

  // lag -1: x on D paired with y on D-1
  const rLagNeg = vm.runInContext('spearLag("x_test_x", "x_test_y", -1, "raw", "all")', c);
  assert.equal(rLagNeg.n, 39);
  assert.equal(rLagNeg.status, 'ok');
  assert.ok(rLagNeg.rho < -0.99);
});

test('insufficient paired days (n < 8) withholds inference', () => {
  const dates = ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04'];
  const xData = { '2026-08-01': 1, '2026-08-02': 2, '2026-08-03': 3, '2026-08-04': 4 };
  const yData = { '2026-08-01': 2, '2026-08-02': 4, '2026-08-03': 6, '2026-08-04': 8 };

  const c = createCorrelateContext(dates, { 'x_test_x': xData, 'x_test_y': yData });
  const res = vm.runInContext('spearLag("x_test_x", "x_test_y", 0, "raw", "all")', c);
  assert.equal(res.n, 4);
  assert.equal(res.status, 'insufficient');
  assert.equal(res.rho, null);
  assert.equal(res.p, 1);
});

test('Benjamini-Hochberg adjustment respects ties, monotonicity and discovery bar', () => {
  const c = createCorrelateContext(['2026-08-01']);
  const rows = [
    { p: 0.001 },
    { p: 0.04 },
    { p: 0.04 },
    { p: 0.20 },
    { p: 1.0 },
    { p: 1.0 }
  ];
  const adjusted = vm.runInContext(`
    const bhFn = ${c.bh.toString()};
    bhFn(${JSON.stringify(rows)});
  `, c);

  assert.equal(adjusted.length, 6);
  // Monotonicity check
  for (let i = 1; i < adjusted.length; i++) {
    assert.ok(adjusted[i].q >= adjusted[i - 1].q, `q should be monotonic: ${adjusted[i - 1].q} <= ${adjusted[i].q}`);
  }
  // Discovery bar
  assert.ok(adjusted[0].q < 0.10, 'Top p=0.001 should pass discovery bar');
  assert.ok(adjusted[adjusted.length - 1].q <= 1.0);
});

test('anomaly mode: days with the same anomaly are tied even when the float subtraction differs', () => {
  // 20.1 - 18 and 2.4 - 0.3 are both 2.1, but not the same double. Without rounding the two days get
  // consecutive ranks instead of sharing one.
  assert.notEqual(20.1 - 18, 2.4 - 0.3, 'precondition: the raw differences are different floats');
  const dates = [];
  const start = new Date('2026-03-01T12:00:00Z');
  for (let i = 0; i < 80; i++) { const d = new Date(start); d.setUTCDate(d.getUTCDate() + i); dates.push(d.toISOString().slice(0, 10)); }
  const xData = {};
  dates.forEach((d, i) => { xData[d] = i < 40 ? 18 : 0.3; });
  xData[dates[10]] = 20.1;
  xData[dates[60]] = 2.4;
  const c = createCorrelateContext(dates, { 'x_test_x': xData });
  // The page takes median() from review/derived.js; the harness loads correlate.js alone.
  c.median = q => { const s = q.slice().sort((x, y) => x - y), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const a = c.anom('x_test_x');
  assert.equal(a.length, 80);
  assert.equal(a[10], 2.1);
  assert.equal(a[60], 2.1);
  assert.equal(a[10], a[60], 'equal anomalies are equal numbers');
  assert.equal(a.filter(v => v !== 0 && v !== 2.1).length, 0, 'every other day sits on its window median');
  const r = c.ranks(Array.from(a));
  assert.equal(r[10], r[60], 'tied days share a rank');
  assert.equal(r[10], 79.5, 'the two largest of 80 values share rank (79 + 80) / 2');
  assert.equal(new Set(Array.from(a)).size, 2, 'two distinct anomaly values, not three');
});
