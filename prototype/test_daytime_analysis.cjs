// Pure, deterministic tests. No personal data or third-party packages.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { existsSync } = require('node:fs');
const path = require('node:path');
const enginePath = path.join(__dirname, 'daytime_analysis.js');
const date = i => new Date(Date.UTC(2026, 7, 1 + i)).toISOString().slice(0, 10);

test('baseline excludes selected day and future observations', () => {
  assert.ok(existsSync(enginePath), 'daytime analysis engine must exist');
  const { baseline } = require(enginePath);
  const values = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [date(i), i + 1]));
  values[date(14)] = 100;
  values[date(15)] = 999;
  const b = baseline(values, date(14), 28);
  assert.equal(b.n, 14);
  assert.equal(b.median, 7.5);
  assert.equal(b.rsd, 1.4826 * 3.5);
  assert.equal(b.z, (100 - 7.5) / b.rsd);
  assert.equal(b.coverage, 0.5);
  assert.equal(b.status, 'ok');
});

test('lagged scan pairs x on D with outcome on D+lag through selected date only', () => {
  const engine = require(enginePath);
  assert.equal(typeof engine.scan, 'function', 'outcome scan must exist');
  const x = {}, y = {};
  for (let i = 0; i < 40; i++) {
    const v = (i * 17) % 41;
    x[date(i)] = v;
    y[date(i + 1)] = v;
  }
  y[date(41)] = -999;
  const sc = engine.scan({ x, y }, 'y', date(40), {
    candidates: ['x'], lags: [1], mode: 'raw', historyDays: 90,
    minPairs: 20, minEffective: 10, mechanical: () => false
  });
  assert.equal(sc.rows.length, 1);
  assert.equal(sc.rows[0].n, 40);
  assert.ok(Math.abs(sc.rows[0].rho - 1) < 1e-12);
  assert.equal(sc.rows[0].pairs.at(-1).yDate, date(40));
  assert.equal(sc.rows[0].pairs.at(-1).xDate, date(39));
  assert.equal(sc.m, 1);
  assert.equal(sc.rows[0].q, sc.rows[0].p);
});

test('outcome suggestions explain availability without choosing or inventing an outcome', () => {
  const engine = require(enginePath);
  assert.equal(typeof engine.suggestOutcomes, 'function', 'suggestion seam must exist');
  const values = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [date(i), i]));
  values[date(50)] = 999;
  const rules = { historyDays: 90, minPairs: 20, outcomes: [
    { key: 'energy', reason: 'Directly logged perceived energy' },
    { key: 'sleep', reason: 'Nightly sleep proxy, not subjective wellbeing' }
  ] };
  const result = engine.suggestOutcomes({ energy: values }, date(24), rules);
  assert.equal(result[0].key, 'energy');
  assert.equal(result[0].n, 25);
  assert.equal(result[0].eligible, true);
  assert.equal(result[0].reason, rules.outcomes[0].reason);
  assert.equal(result[1].n, 0);
  assert.equal(result[1].eligible, false);
  assert.equal(result[0].selected, undefined);
});

test('automatic hints expose statistical evidence but never make health-class labels', () => {
  const engine = require(enginePath);
  assert.equal(typeof engine.hints, 'function', 'explainable hint policy must exist');
  const x = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [date(i), i % 5]));
  x[date(30)] = 100;
  const rules = { candidates: ['x'], baselineWindows: [28, 60, 90], unusualZ: 2,
    minEffect: 0.3, qThreshold: 0.1, maxHints: 4 };
  const hints = engine.hints({ x }, date(30), { rows: [
    { x: 'x', lag: 1, status: 'ok', rho: 0.6, q: 0.05, n: 40, neff: 25 },
    { x: 'x', lag: 2, status: 'low_neff', rho: 0.9, q: 0.001, n: 40, neff: 4 }
  ] }, rules);
  assert.equal(hints.filter(h => h.kind === 'association').length, 1);
  assert.equal(hints.find(h => h.kind === 'association').lag, 1);
  assert.ok(hints.find(h => h.kind === 'association').reason.includes('q'));
  assert.ok(hints.find(h => h.kind === 'baseline').reason.includes('28'));
  assert.equal(hints.some(h => 'healthy' in h || 'goodDay' in h), false);
});

test('table highlights and automatic association hints share a strict threshold rule', () => {
  const { associationPass } = require(enginePath);
  assert.equal(typeof associationPass, 'function', 'one shared association policy must exist');
  const rules = { qThreshold: 0.1, minEffect: 0.3 };
  assert.equal(associationPass({ status: 'ok', q: 0.1, rho: 0.6 }, rules), false);
  assert.equal(associationPass({ status: 'ok', q: 0.099, rho: -0.3 }, rules), true);
  assert.equal(associationPass({ status: 'low_neff', q: 0.01, rho: 0.8 }, rules), false);
  assert.equal(associationPass({ status: 'ok', q: NaN, rho: 0.8 }, rules), false);
});

test('malformed observation date keys are skipped without normalization or a scan crash', () => {
  const { scan, suggestOutcomes } = require(enginePath);
  const x = seq(60), y = { ...x };
  const clean = scan({ x, y }, 'y', date(60), opts);
  x['2026-08-40'] = 99;
  x['2026-09-31'] = 99;
  const dirty = scan({ x, y }, 'y', date(60), opts);
  assert.deepEqual(dirty, clean);
  assert.equal(x['2026-08-40'], 99, 'source tokens must not be rewritten');
  const suggestions = suggestOutcomes({ x }, date(60), { historyDays:90,minPairs:20,outcomes:[{key:'x'}] });
  assert.equal(suggestions[0].n, 60);
});

test('hint limit reserves visibility for baseline and association evidence when both exist', () => {
  const { hints } = require(enginePath);
  const x = seq(30, i => i % 5); x[date(30)] = 100;
  const rows = Array.from({length:6}, (_, i) => ({x:'x',lag:i,status:'ok',rho:0.6,q:0.01,n:40,neff:25}));
  const out = hints({x},date(30),{rows},{candidates:['x'],baselineWindows:[28,60,90],unusualZ:2,minEffect:0.3,qThreshold:0.1,maxHints:4});
  assert.equal(out.length,4);
  assert.equal(out.some(h=>h.kind==='baseline'),true);
  assert.equal(out.some(h=>h.kind==='association'),true);
});

const opts = { candidates: ['x'], lags: [0], mode: 'raw', historyDays: 90,
  minPairs: 20, minEffective: 10, mechanical: () => false };
const seq = (count, f = i => (i * 17) % 41) => Object.fromEntries(Array.from({ length: count }, (_, i) => [date(i), f(i)]));

test('baseline has honest insufficient, absent-current, and zero-MAD states', () => {
  const { baseline } = require(enginePath);
  assert.equal(baseline({}, date(30), 28).status, 'insufficient');
  const flat = seq(30, () => 5);
  flat[date(30)] = 20;
  const b = baseline(flat, date(30), 28);
  assert.equal(b.status, 'zero_mad');
  assert.equal(b.median, 5);
  assert.equal(b.rsd, 0);
  assert.equal(b.z, null);
  delete flat[date(30)];
  assert.equal(baseline(flat, date(30), 28).status, 'missing');
});

test('long baselines require at least half of calendar dates, not row counts', () => {
  const { baseline } = require(enginePath);
  const x = seq(44);
  x[date(10)] = null;
  x[date(11)] = NaN;
  x[date(12)] = '12';
  x[date(13)] = true;
  const b = baseline(x, date(44), 90);
  assert.equal(b.n, 40);
  assert.equal(b.required, 45);
  assert.equal(b.status, 'insufficient');
  assert.equal(b.median, null);
  assert.equal(b.z, null);
});

test('baselines count local date labels once across both DST transitions', () => {
  const { baseline } = require(enginePath);
  for (const end of ['2026-03-10', '2026-11-03']) {
    const values = {};
    for (let i = 1; i <= 28; i++) values[new Date(Date.parse(end + 'T00:00:00Z') - i * 864e5).toISOString().slice(0, 10)] = i;
    const b = baseline(values, end, 28);
    assert.equal(b.n, 28);
    assert.equal(b.median, 14.5);
    assert.equal(b.status, 'missing');
  }
});

test('mechanically linked candidates are excluded while sparse tests still enter BH', () => {
  const { scan } = require(enginePath);
  const x = seq(40), y = { ...x }, sparse = { [date(1)]: 1 };
  const sc = scan({ x, y, sparse, linked: x }, 'y', date(39), {
    ...opts, candidates: ['x', 'sparse', 'linked', 'y'], mechanical: key => key === 'linked'
  });
  assert.deepEqual(sc.excluded, ['linked', 'y']);
  assert.equal(sc.m, 2);
  const row = sc.rows.find(r => r.x === 'x');
  assert.equal(row.q, Math.min(1, row.p * 2));
  const missing = sc.rows.find(r => r.x === 'sparse');
  assert.equal(missing.status, 'insufficient');
  assert.equal(missing.p, 1);
  assert.equal(missing.q, 1);
});

test('tied values receive midranks and constant series cannot generate a signal', () => {
  const { scan } = require(enginePath);
  const x = seq(40, i => i % 4), y = seq(40, i => 3 - i % 4);
  const r = scan({ x, y }, 'y', date(39), { ...opts, minEffective: 4 }).rows[0];
  assert.equal(r.rho, -1);
  const flat = scan({ x: seq(40, () => 5), y }, 'y', date(39), opts).rows[0];
  assert.equal(flat.status, 'constant');
  assert.equal(flat.rho, null);
  assert.equal(flat.p, 1);
});

test('low effective n is not presented as significant despite a high correlation', () => {
  const { scan } = require(enginePath);
  const x = seq(40, i => i), y = { ...x };
  const r = scan({ x, y }, 'y', date(39), opts).rows[0];
  assert.equal(r.status, 'low_neff');
  assert.equal(r.neff, 4);
  assert.equal(r.p, 1);
  assert.equal(r.q, 1);
});

test('future mutations cannot change a historical prior-deviation scan', () => {
  const { scan } = require(enginePath);
  const x = seq(70), y = seq(70, i => (i * 13) % 37);
  const options = { ...opts, mode: 'prior', baselineDays: 28, lags: [0, 1, 2] };
  const before = scan({ x, y }, 'y', date(60), options);
  for (let i = 61; i < 70; i++) { x[date(i)] = 9999; y[date(i)] = -9999; }
  assert.deepEqual(scan({ x, y }, 'y', date(60), options), before);
  for (const row of before.rows) for (const p of row.pairs) {
    assert.ok(p.xDate <= date(60) && p.yDate <= date(60));
    assert.ok(p.xDate >= date(14), 'prior window needs 14 earlier dates');
  }
});

test('unavailable adjacent-day autocorrelation prevents inferential hints', () => {
  const { scan } = require(enginePath);
  const x = {}, y = {};
  for (let i = 0; i < 30; i++) x[date(i * 2)] = y[date(i * 2)] = (i * 17) % 41;
  const r = scan({ x, y }, 'y', date(60), opts).rows[0];
  assert.equal(r.n, 30);
  assert.equal(r.rho, 1);
  assert.equal(r.status, 'autocorr_unavailable');
  assert.equal(r.p, 1);
});

test('constant adjacent subsets cannot silently imply independent observations', () => {
  const { scan } = require(enginePath);
  const x = {}, y = {};
  for (let i = 0; i < 25; i++) x[date(i * 2)] = y[date(i * 2)] = (i * 17) % 41;
  for (let i = 50; i <= 53; i++) x[date(i)] = y[date(i)] = 5;
  const r = scan({ x, y }, 'y', date(54), opts).rows[0];
  assert.equal(r.n, 29);
  assert.equal(r.rho, 1);
  assert.equal(r.status, 'autocorr_unavailable');
  assert.equal(r.neff, null);
  assert.equal(r.p, 1);
});

test('prior-deviation scan: equal deviations are tied even when the float subtraction differs', () => {
  const { scan } = require(enginePath);
  assert.notEqual(20.1 - 18, 2.4 - 0.3, 'precondition: the raw differences are different floats');
  const x = {}, y = {};
  for (let i = 0; i < 120; i++) { x[date(i)] = i < 60 ? 18 : 0.3; y[date(i)] = (i * 13) % 37; }
  x[date(40)] = 20.1;
  x[date(100)] = 2.4;
  const sc = scan({ x, y }, 'y', date(119), { ...opts, mode: 'prior', baselineDays: 28, lags: [0] });
  const pairs = sc.rows[0].pairs;
  const at = d => pairs.find(p => p.xDate === date(d));
  assert.ok(at(40) && at(100), 'both days are in the scan');
  assert.equal(at(40).x, 2.1);
  assert.equal(at(100).x, 2.1);
  assert.equal(at(40).x, at(100).x, 'equal deviations are equal numbers, so ranks() ties them');
});
