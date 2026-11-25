// Chart scale transform and window statistics (chart/stats.js): synthetic tests, no page or chart
// library needed. The file is a plain script, so it is loaded into a VM with the two globals it reads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, 'chart', 'stats.js'), 'utf8');

function load(scale) {
  const ctx = vm.createContext({ state: { scale, interval: 300 }, useIntra: () => false });
  vm.runInContext(SRC, ctx);
  return ctx;
}
const DAY = 86400;
const pts = vals => vals.map((v, i) => ({ time: DAY * (i + 1), value: v }));
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);

for (const scale of ['z', 'pct']) {
  test(`${scale}: a window with fewer than two readings has no transform, so nothing is drawn`, () => {
    const c = load(scale);
    assert.equal(c.makeTransform(pts([20.01])), null, 'a single reading must not pass through as a raw value');
    assert.equal(c.makeTransform([]), null);
  });
}

test('raw: the transform is the identity for any window size', () => {
  const c = load('raw');
  assert.equal(c.makeTransform(pts([20.01]))(20.01), 20.01);
  assert.equal(c.makeTransform([])(7), 7);
  assert.equal(c.makeTransform(pts([1, 2, 3]))(2), 2);
});

test('two readings are enough for both rescaled modes', () => {
  const z = load('z').makeTransform(pts([10, 20]));
  near(z(10), -5 / (1.4826 * 5));
  near(z(20), 5 / (1.4826 * 5));
  near(z(15), 0);
  const pct = load('pct').makeTransform(pts([10, 20]));
  assert.equal(pct(10), 0);
  assert.equal(pct(20), 100);
  assert.equal(pct(12.5), 25);
});

test('windowStats: a flat window reports zero spread, also when the mean of equal decimals is not exact', () => {
  const c = load('raw');
  for (const v of [20.01, 0.1, 7]) {
    const st = c.windowStats(pts([v, v, v]), 0, 3 * DAY);
    assert.equal(st.rsd, 0, `robust SD of three readings of ${v}`);
    assert.equal(st.med, v);
    assert.equal(st.q1, v);
    assert.equal(st.q3, v);
    assert.equal(st.slope, 0);
    assert.equal(st.tau, 0);
  }
});

test('windowStats: the spread is 1.4826·MAD, or the SD where the MAD is zero in a window that is not flat', () => {
  const c = load('raw');
  const a = c.windowStats(pts([10, 12, 14, 16, 18]), 0, 5 * DAY);
  assert.equal(a.med, 14);
  near(a.rsd, 1.4826 * 2);
  const b = c.windowStats(pts([5, 5, 5, 5, 9]), 0, 5 * DAY);
  assert.equal(b.med, 5);
  near(b.rsd, 1.6);
});

test('windowStats: fewer than three readings give no statistics', () => {
  const c = load('raw');
  assert.equal(c.windowStats(pts([1, 2]), 0, 2 * DAY), null);
  assert.equal(c.windowStats([], 0, DAY), null);
});
