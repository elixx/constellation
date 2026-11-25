// Synthetic tests for the °C → °F display helpers in shared/core.js.
// Stored data, page state and in-page statistics stay in °C; Fahrenheit appears only at display.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const CORE = fs.readFileSync(path.join(__dirname, 'shared', 'core.js'), 'utf8');
const REVIEW_DERIVED = fs.readFileSync(path.join(__dirname, 'review', 'derived.js'), 'utf8');

function load() {
  const ctx = vm.createContext({});
  vm.runInContext(CORE, ctx);
  return ctx;
}

test('cToF / dCToF / fToC / tempFText: logbook helpers keep working; absolute takes +32, delta does not', () => {
  const c = load();
  assert.equal(c.cToF(0), 32);
  assert.equal(c.cToF(100), 212);
  assert.equal(c.cToF(-40), -40);
  assert.equal(c.dCToF(10), 18);
  assert.equal(c.dCToF(-5), -9);
  assert.equal(c.cToF(null), null);
  assert.equal(c.dCToF(undefined), null);
  assert.equal(c.cToF(NaN), null);
  assert.equal(c.cToF(''), null);
  assert.equal(c.tempFText(21.5), '70.7');
  assert.equal(c.tempFText(null), '?');
});

test('fToC: typed °F returns stored °C rounded to 0.01, and round-trips', () => {
  const c = load();
  assert.equal(c.fToC(32), 0);
  assert.equal(c.fToC(212), 100);
  assert.equal(c.fToC(70.7), 21.5);
  assert.equal(c.fToC(71), 21.67);
  assert.equal(c.fToC(null), null);
  assert.equal(c.fToC(''), null);
  assert.equal(c.fToC(c.cToF(21.37)), 21.37);
});

test('tempKind classifies level, delta (with or without x_ prefix, id or key) and non-temperature defs', () => {
  const c = load();
  assert.equal(c.tempKind({ id: 'tmax_c', unit: '°C' }), 'level');
  assert.equal(c.tempKind({ id: 'x_dew_c', unit: '°C' }), 'level');
  assert.equal(c.tempKind({ key: 'indoor_c', unit: '°C' }), 'level');
  assert.equal(c.tempKind({ id: 't_range_c', unit: '°C' }), 'delta');
  assert.equal(c.tempKind({ id: 'x_t_range_c', unit: '°C' }), 'delta');
  assert.equal(c.tempKind({ key: 'x_tmax_d24', unit: '°C' }), 'delta');
  assert.equal(c.tempKind({ id: 'rhr', unit: 'bpm' }), null);
  assert.equal(c.tempKind({ id: 'adi', unit: '' }), null);
  assert.equal(c.tempKind(null), null);
});

test('displayValue: level converts ×9/5 + 32, delta converts ×9/5, other units pass through, null stays null', () => {
  const c = load();
  const abs = { id: 'tmax_c', unit: '°C' };
  const dlt = { id: 't_range_c', unit: '°C' };
  const d24 = { key: 'x_tmax_d24', unit: '°C' };
  const bpm = { id: 'rhr', unit: 'bpm' };

  assert.equal(c.displayValue(abs, 0), 32);
  assert.equal(c.displayValue(abs, 30), 86);
  assert.equal(c.displayValue(abs, -40), -40);
  assert.equal(c.displayValue(dlt, 10), 18);
  assert.ok(Math.abs(c.displayValue(dlt, 12.9) - 23.22) < 1e-9);
  assert.equal(c.displayValue(d24, -5), -9);
  assert.equal(c.displayValue(bpm, 50), 50);

  for (const def of [abs, dlt, bpm, null]) {
    assert.equal(c.displayValue(def, null), null);
    assert.equal(c.displayValue(def, undefined), null);
    assert.equal(c.displayValue(def, ''), null);
    assert.equal(c.displayValue(def, NaN), null);
    assert.equal(c.displayValue(def, Infinity), null);
  }
});

test('displaySpread: scales by ×9/5 with NO +32 for both level and delta temps; other units pass through', () => {
  const c = load();
  const abs = { id: 'tmax_c', unit: '°C' };
  const dlt = { id: 't_range_c', unit: '°C' };
  const bpm = { id: 'rhr', unit: 'bpm' };

  assert.ok(Math.abs(c.displaySpread(abs, 2.0) - 3.6) < 1e-9, 'MAD 2.0 °C is 3.6 °F, never 35.6 °F');
  assert.ok(Math.abs(c.displaySpread(abs, -4.0) - (-7.2)) < 1e-9, 'negative slope/anomaly scales only');
  assert.ok(Math.abs(c.displaySpread(dlt, 2.0) - 3.6) < 1e-9);
  assert.equal(c.displaySpread(bpm, 2.0), 2.0);
  assert.equal(c.displaySpread(abs, null), null);
  assert.equal(c.displaySpread(abs, ''), null);
  assert.equal(c.displaySpread(abs, NaN), null);
});

test('displayUnit: °C becomes °F; other units and missing defs pass through unchanged', () => {
  const c = load();
  assert.equal(c.displayUnit({ id: 'tmax_c', unit: '°C' }), '°F');
  assert.equal(c.displayUnit({ id: 't_range_c', unit: '°C' }), '°F');
  assert.equal(c.displayUnit({ key: 'indoor_c', unit: '°C' }), '°F');
  assert.equal(c.displayUnit({ id: 'rhr', unit: 'bpm' }), 'bpm');
  assert.equal(c.displayUnit({ id: 'adi', unit: '' }), '');
  assert.equal(c.displayUnit(null), '');
});

test('no in-place rewrite: displayTempsInPlace is removed and loading review/derived.js does not mutate DERIVED', () => {
  const c = load();
  assert.equal(typeof c.displayTempsInPlace, 'undefined');
  const DERIVED = {
    defs: [
      { id: 'tmax_c', label: 'Outdoor max temp', unit: '°C', digits: 1, coverage: { n: 1 } },
      { id: 't_range_c', label: 'Temperature swing (day)', unit: '°C', digits: 1, coverage: { n: 1 } },
      { id: 'rhr', label: 'Resting HR', unit: 'bpm', digits: 0, coverage: { n: 1 } },
    ],
    daily: {
      tmax_c: { '2026-07-01': 30 },
      t_range_c: { '2026-07-01': 10 },
      rhr: { '2026-07-01': 50 },
    },
    findings: [
      { metric: 'tmax_c', segments: [{ from: '2026-07-01', to: '2026-07-02', mean: 25 }] },
    ],
  };
  const before = JSON.stringify(DERIVED);
  const ctx = vm.createContext({ DERIVED });
  vm.runInContext(CORE, ctx);
  vm.runInContext(REVIEW_DERIVED, ctx);

  // Export object is untouched (still °C, no temps_display flag)
  assert.equal(JSON.stringify(DERIVED), before);
  assert.equal(DERIVED.temps_display, undefined);
  assert.equal(ctx.dval('tmax_c', '2026-07-01'), 30);
  assert.equal(ctx.dval('t_range_c', '2026-07-01'), 10);
  // Display formatting converts at render time
  assert.equal(vm.runInContext('fmtDef(DEF.tmax_c, 30)', ctx), '86.0 °F');
  assert.equal(vm.runInContext('fmtDef(DEF.t_range_c, 10)', ctx), '18.0 °F');
  assert.equal(vm.runInContext('fmtDef(DEF.rhr, 50)', ctx), '50 bpm');
});
