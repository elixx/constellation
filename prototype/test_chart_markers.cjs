// Marker lane helpers: synthetic tests, no page or chart library needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const ChartMarkers = require("./chart/markers.js");

const day = d => Math.floor(Date.UTC(2026, 6, d, 12) / 1000);
const mark = (t, text) => ({ time: t, position: "aboveBar", shape: "circle", color: "#9aaa62", text });

test("every marker gets a lane point at its own time, one point per distinct time, sorted", () => {
  const marks = [mark(day(10), "c"), mark(day(2), "a"), mark(day(10), "d"), mark(day(5), "b")];
  const lane = ChartMarkers.lane(marks);
  assert.deepEqual(lane.markers.map(m => m.text), ["a", "b", "c", "d"]);
  assert.deepEqual(lane.data.map(p => p.time), [day(2), day(5), day(10)]);
  const times = new Set(lane.data.map(p => p.time));
  assert.ok(lane.markers.every(m => times.has(m.time)));
  assert.ok(lane.data.every(p => Number.isFinite(p.value)));
});

test("the cap keeps the newest markers and the lane has no points for dropped ones", () => {
  const marks = Array.from({ length: 10 }, (_, i) => mark(day(1 + i), "m" + i));
  const lane = ChartMarkers.lane(marks, 4);
  assert.deepEqual(lane.markers.map(m => m.text), ["m6", "m7", "m8", "m9"]);
  assert.deepEqual(lane.data.map(p => p.time), [day(7), day(8), day(9), day(10)]);
});

test("an empty marker list gives an empty lane", () => {
  assert.deepEqual(ChartMarkers.lane([]), { markers: [], data: [] });
});

test("markers on a date the host series has a point for stay anchored on it; the rest go to the lane", () => {
  const hostTimes = [day(5), day(6), day(8)];
  const marks = [mark(day(1), "before"), mark(day(5), "on5"), mark(day(7), "gap"), mark(day(8), "on8a"), mark(day(8), "on8b"), mark(day(30), "after")];
  const split = ChartMarkers.split(marks, hostTimes);
  assert.deepEqual(split.anchored.map(m => m.text), ["on5", "on8a", "on8b"]);
  assert.deepEqual(split.offLine.map(m => m.text), ["before", "gap", "after"]);
});

test("with no host series every marker goes to the lane", () => {
  const marks = [mark(day(5), "a"), mark(day(6), "b")];
  assert.deepEqual(ChartMarkers.split(marks, []), { anchored: [], offLine: marks });
  assert.deepEqual(ChartMarkers.split(marks, null), { anchored: [], offLine: marks });
});

test("intraday times snap to the start of their bucket, the same way the chart buckets samples", () => {
  const t = Math.floor(Date.UTC(2026, 10, 3, 14, 7, 31) / 1000);
  assert.equal(ChartMarkers.snapTime(t, 900), Math.floor(Date.UTC(2026, 10, 3, 14, 0) / 1000));
  assert.equal(ChartMarkers.snapTime(t, 300), Math.floor(Date.UTC(2026, 10, 3, 14, 5) / 1000));
  assert.equal(ChartMarkers.snapTime(t, 900), t - (t % 900)); // resample(): p.t - (p.t % bucket)
  assert.equal(ChartMarkers.snapTime(t, 0), t);
});

test("a wall-clock time becomes axis time: wall time as if GMT, whatever the real offset was", () => {
  assert.equal(ChartMarkers.wallUnix("2026-11-19", "17:42"), Date.UTC(2026, 10, 19, 17, 42) / 1000);
  assert.equal(ChartMarkers.wallUnix("2026-05-01", "00:15"), Date.UTC(2026, 4, 1, 0, 15) / 1000);
});

test("the evening of a night is its GMT start shifted by the night's offset, in local calendar dates", () => {
  // night 2026-11-20 started 00:44 GMT = 19:44 ET on the 19th: the pre-sleep window sat on the 19th
  assert.equal(ChartMarkers.eveningYmd("2026-11-20 00:44:33.000000", -5.0), "2026-11-19");
  // a start at 08:20 GMT is 03:20 ET the same calendar day
  assert.equal(ChartMarkers.eveningYmd("2026-11-19 08:20:01.000000", -5.0), "2026-11-19");
  // in daylight time the offset carries its own hour
  assert.equal(ChartMarkers.eveningYmd("2026-05-02 01:30:00.000000", -4.0), "2026-05-01");
  assert.equal(ChartMarkers.eveningYmd("2026-05-01 12:00:00.000000", -4.0), "2026-05-01");
});
