// The window on screen as the user browses (chart/view.js): the arithmetic of clamping,
// buffering and reading the window back from the chart. Synthetic tests, no page or chart library needed.
// The gestures themselves are driven on the page (steps_chart.mjs, steps_served_chart.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const V = require(path.join(__dirname, 'chart', 'view.js'));
const DAY = 86400;

test('a window is moved inside the data with its span kept; one wider than the data becomes the data', () => {
  assert.deepEqual(V.clampWindow(10, 20, 0, 100), { from: 10, to: 20 });
  assert.deepEqual(V.clampWindow(-5, 5, 0, 100), { from: 0, to: 10 });
  assert.deepEqual(V.clampWindow(95, 105, 0, 100), { from: 90, to: 100 });
  assert.deepEqual(V.clampWindow(-50, 150, 0, 100), { from: 0, to: 100 });
  assert.deepEqual(V.clampWindow(0, 100, 0, 100), { from: 0, to: 100 });
});

test('what is drawn is the window and one span on each side, cut at the ends of the data', () => {
  assert.deepEqual(V.bufferWindow({ from: 40, to: 50 }, 0, 100), { from: 30, to: 60 });
  assert.deepEqual(V.bufferWindow({ from: 5, to: 15 }, 0, 100), { from: 0, to: 25 });
  assert.deepEqual(V.bufferWindow({ from: 90, to: 100 }, 0, 100), { from: 80, to: 100 });
  assert.deepEqual(V.bufferWindow({ from: 0, to: 100 }, 0, 100), { from: 0, to: 100 });
});

test('a move is a change of either edge beyond the tolerance', () => {
  const w = { from: 100, to: 200 };
  assert.equal(V.windowMoved({ from: 101, to: 199 }, w, 2), false);
  assert.equal(V.windowMoved({ from: 103, to: 200 }, w, 2), true);
  assert.equal(V.windowMoved({ from: 100, to: 197 }, w, 2), true);
  assert.equal(V.windowMoved(w, w, 0), false);
});

test('a window counts as a range preset within 2 % of its span; ALL has no span to match', () => {
  assert.equal(V.spanMatches(30 * DAY, 30 * DAY), true);
  assert.equal(V.spanMatches(30 * DAY * 1.019, 30 * DAY), true);
  assert.equal(V.spanMatches(30 * DAY * 0.97, 30 * DAY), false);
  assert.equal(V.spanMatches(7 * DAY, 30 * DAY), false);
  assert.equal(V.spanMatches(30 * DAY, null), false);
});

test('the window on screen runs to the pane edges at the bars\' seconds per pixel', () => {
  // Bars fill the pane: nothing is added.
  assert.deepEqual(V.seenWindow(1000, 2000, 0, 500, 500), { from: 1000, to: 2000 });
  // Dragged past the first bar: 100 px of empty pane on the left are 200 s more (2 s per px).
  assert.deepEqual(V.seenWindow(1000, 2000, 100, 600, 600), { from: 800, to: 2000 });
  // Empty pane on the right.
  assert.deepEqual(V.seenWindow(1000, 2000, 0, 500, 550), { from: 1000, to: 2100 });
  // A bar left of the pane edge adds nothing; one bar on screen has no rate to go by.
  assert.deepEqual(V.seenWindow(1000, 2000, -10, 490, 490), { from: 1000, to: 2000 });
  assert.deepEqual(V.seenWindow(1000, 1000, 50, 50, 500), { from: 1000, to: 1000 });
});
