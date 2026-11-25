// Intraday lines on every range (chart/intraday.js): bucket choice, breaks at missing buckets and
// the mapping of store rows onto the chart's axis. Synthetic tests, no page or chart library needed.
// That the chart library really leaves a hole open for this data is checked on the page (steps_chart.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const I = require(path.join(__dirname, 'chart', 'intraday.js'));
const DAY = 86400;
const pts = (times, v = 60) => times.map((time, i) => ({ time, value: v + i }));
// "300" a value, "300!" a value whose stroke to the next point is not drawn, "_600" a place without a value.
const shape = out => out.map(p => (p.value == null ? `_${p.time}` : p.color === I.CLEAR ? `${p.time}!` : `${p.time}`)).join(' ');
const ascending = out => out.every((p, i) => i === 0 || p.time > out[i - 1].time);

test('the bucket follows the span: 5 min to a week, 30 min for a month, 2 h for three months, a day beyond', () => {
  const b = days => I.autoBucket(days * DAY);
  assert.deepEqual([4 / 24, 1, 7, 8].map(b), [300, 300, 300, 300]);
  assert.deepEqual([9, 30, 31, 45].map(b), [1800, 1800, 1800, 1800]);
  assert.deepEqual([46, 90, 120].map(b), [7200, 7200, 7200]);
  assert.deepEqual([121, 365, 1800].map(b), [DAY, DAY, DAY]);
  // Every range button stays under 2,500 points per line.
  for (const days of [7, 30, 90, 365, 1800]) assert.ok(days * DAY / b(days) <= 2500, `${days} days`);
  assert.deepEqual([300, 900, 1800, 3600, 7200, DAY].map(I.bucketLabel), ['5m', '15m', '30m', '1h', '2h', '1d']);
});

test('a run of buckets without a hole is left as it is', () => {
  const run = pts([0, 300, 600, 900]);
  assert.deepEqual(I.withBreaks(run, 300), run);
  assert.deepEqual(I.withBreaks([], 300), []);
});

test('a hole: the stroke out of the last bucket before it is cleared, and each missing bucket keeps its place', () => {
  // 600 is missing: 300 -> 900 is two widths.
  const out = I.withBreaks(pts([0, 300, 900, 1200]), 300);
  assert.equal(shape(out), '0 300! _600 900 1200');
  // The cleared point keeps its value (the tooltip still reads it), and the input is not modified.
  assert.deepEqual(out[1], { time: 300, value: 61, color: I.CLEAR });
  const input = pts([0, 300, 900, 1200]);
  I.withBreaks(input, 300);
  assert.deepEqual(input, pts([0, 300, 900, 1200]));
  // A 45-minute hole in 5-minute buckets is eight places wide: the hole is as long on the axis as it lasted.
  assert.equal(shape(I.withBreaks(pts([0, 300, 3000, 3300]), 300)), '0 300! _600 _900 _1200 _1500 _1800 _2100 _2400 _2700 3000 3300');
  // One and a half widths is still the next bucket (a 2-hour bucket after the clock change), not a hole.
  assert.equal(shape(I.withBreaks(pts([0, 450, 900]), 300)), '0 450 900');
});

test('a bucket with a hole on both sides is drawn as a short flat stroke, not dropped', () => {
  const out = I.withBreaks(pts([0, 300, 1500, 3000, 3300]), 300);
  // 1500 stands alone: 1500 -> 1650 is its stroke, and the stroke out of 1650 is the cleared one.
  assert.equal(shape(out), '0 300! _600 _900 _1200 1500 1650! _1800 _2100 _2400 _2700 3000 3300');
  const lone = out.filter(p => p.time === 1500 || p.time === 1650);
  assert.equal(lone[0].value, lone[1].value);
  assert.equal(lone[0].color, undefined);
  // A single point overall, and a lone last point, are strokes too; nothing follows them to clear.
  assert.equal(shape(I.withBreaks(pts([900]), 300)), '900 1050');
  assert.equal(shape(I.withBreaks(pts([0, 300, 1500]), 300)), '0 300! _600 _900 _1200 1500 1650');
  // A lone first point before a hole.
  assert.equal(shape(I.withBreaks(pts([0, 900, 1200]), 300)), '0 150! _300 _600 900 1200');
  assert.ok(ascending(out));
});

test('the last point of a line is never cleared, so its value label keeps the line colour', () => {
  for (const times of [[0, 300], [0, 300, 1500], [0, 900, 1200], [900]]) {
    const out = I.withBreaks(pts(times), 300);
    assert.notEqual(out[out.length - 1].color, I.CLEAR, times.join());
    assert.notEqual(out[out.length - 1].value, undefined, times.join());
  }
});

test('day buckets: a missing day is a hole, consecutive days are not', () => {
  assert.equal(shape(I.withBreaks(pts([0, DAY, 2 * DAY]), DAY)), `0 ${DAY} ${2 * DAY}`);
  assert.equal(shape(I.withBreaks(pts([0, DAY, 3 * DAY, 4 * DAY]), DAY)), `0 ${DAY}! _${2 * DAY} ${3 * DAY} ${4 * DAY}`);
});

test('the hour the wall clock skips in spring is not a hole', () => {
  // 5-minute buckets on wall time: 01:55, then 03:00. The step is 65 minutes, 60 of them the skipped hour.
  const run = pts([6900, 10800, 11100]);
  const jump = (a, b) => (a < 7200 && b >= 10800 ? 3600 : 0);
  assert.ok(shape(I.withBreaks(run, 300)).startsWith('6900 7050! _7200 '), 'without the rule it would break');
  assert.equal(shape(I.withBreaks(run, 300, jump)), '6900 10800 11100');
  // A real hole across the change still breaks.
  const real = I.withBreaks(pts([6600, 6900, 12600, 12900]), 300, jump);
  assert.ok(shape(real).startsWith('6600 6900! _7200 '));
  assert.ok(shape(real).endsWith(' _12300 12600 12900'));
  assert.ok(ascending(real));
});

test('the points a line carries never outnumber the buckets of its span', () => {
  // Samples at night only, for a week of 5-minute buckets: the days are holes.
  const times = [];
  for (let d = 0; d < 7; d++) for (let t = 0; t < 8 * 3600; t += 300) times.push(d * DAY + t);
  const out = I.withBreaks(pts(times), 300);
  assert.ok(ascending(out));
  assert.ok(out.length <= 7 * DAY / 300, String(out.length));
  assert.equal(out.filter(p => p.color === I.CLEAR).length, 6);
  assert.equal(out.filter(p => p.value != null).length, times.length);
});

test('store rows land on the axis in order; buckets on the same axis time are merged by their kind', () => {
  const shift = t => t - 18000;
  assert.deepEqual(I.axisPoints([[21600, 50], [21900, 52]], shift, false), [{ time: 3600, value: 50 }, { time: 3900, value: 52 }]);
  // The repeated hour in autumn: two store buckets, one wall time. Means are averaged, totals added.
  const twice = t => (t === 100 || t === 200 ? 7 : t);
  assert.deepEqual(I.axisPoints([[100, 60], [200, 70], [300, 80]], twice, false), [{ time: 7, value: 65 }, { time: 300, value: 80 }]);
  assert.deepEqual(I.axisPoints([[100, 60], [200, 70], [300, 80]], twice, true), [{ time: 7, value: 130 }, { time: 300, value: 80 }]);
  assert.deepEqual(I.axisPoints([], shift, false), []);
  assert.deepEqual(I.axisPoints(null, shift, false), []);
});
