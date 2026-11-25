// Line looks (chart/style.js): which colour, dash and width each plotted line gets. Synthetic
// tests, no page or chart library needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const S = require(path.join(__dirname, 'chart', 'style.js'));

// The page's real default colours that collide: five metrics share the red, and Overnight HRV / REM
// are near-identical oranges.
const DEFAULTS = {
  hrv: '#d08a3a', rem: '#c9843a', deep: '#6d7a9a', resp: '#8b9bb8',
  rhr: '#c45c52', awake: '#c45c52', day_hr: '#c45c52', hr: '#c45c52', symptom_spasm: '#c45c52',
};
const resolve = (ids, overrides = {}, source = ids[0]) => S.resolveStyles(ids, id => DEFAULTS[id], overrides, source);
// Every pair of lines differs in dash, or is at least COLOR_NEAR apart in colour.
function assertDistinct(looks) {
  const ids = Object.keys(looks);
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const a = looks[ids[i]], b = looks[ids[j]];
    assert.ok(a.style !== b.style || S.colorDistance(a.color, b.color) >= S.COLOR_NEAR,
      `${ids[i]} and ${ids[j]} look the same: ${a.color}/${a.style} vs ${b.color}/${b.style}`);
  }
}

test('the palette colours are distinct from each other and visible on the page background', () => {
  const P = S.SERIES_PALETTE;
  assert.equal(new Set(P).size, P.length);
  for (let i = 0; i < P.length; i++) {
    assert.ok(S.colorDistance(P[i], '#10100e') > 0.4, `${P[i]} is too dark for the page background`);
    for (let j = i + 1; j < P.length; j++) {
      assert.ok(S.colorDistance(P[i], P[j]) >= 0.1, `${P[i]} and ${P[j]} are too close`);
    }
  }
});

test('a line alone, or next to clearly different lines, keeps its default colour', () => {
  assert.deepEqual(resolve(['hrv']).hrv, { color: '#d08a3a', style: 0, width: 2, auto: false });
  const looks = resolve(['hrv', 'deep', 'rhr']);
  assert.deepEqual(Object.values(looks).map(v => v.color), ['#d08a3a', '#6d7a9a', '#c45c52']);
  assert.ok(Object.values(looks).every(v => !v.auto && v.style === 0));
});

test('near-identical defaults: the first selected keeps its colour, the later one moves to the palette', () => {
  const looks = resolve(['hrv', 'rem']);
  assert.equal(looks.hrv.color, '#d08a3a');
  assert.equal(looks.hrv.auto, false);
  assert.ok(S.SERIES_PALETTE.includes(looks.rem.color), looks.rem.color);
  assert.equal(looks.rem.auto, true);
  assertDistinct(looks);
  // Selection order decides, not the order of the metric list.
  assert.equal(resolve(['rem', 'hrv']).rem.color, '#c9843a');
  assert.equal(resolve(['rem', 'hrv']).hrv.auto, true);
});

test('five metrics with the same default red all come out distinct', () => {
  const looks = resolve(['rhr', 'awake', 'day_hr', 'hr', 'symptom_spasm']);
  assert.equal(looks.rhr.color, '#c45c52');
  assert.equal(new Set(Object.values(looks).map(v => v.color)).size, 5);
  assert.ok(Object.values(looks).every(v => v.style === 0), 'colours are enough here; no dashes needed');
  assertDistinct(looks);
});

test('slate and periwinkle read as one colour on a thin line, so they are separated too', () => {
  assert.ok(S.colorDistance(DEFAULTS.deep, DEFAULTS.resp) < S.COLOR_NEAR);
  assertDistinct(resolve(['deep', 'resp']));
});

test('adding a line never changes the lines selected before it', () => {
  const ids = ['hrv', 'rem', 'rhr', 'awake', 'deep', 'resp', 'hr'];
  for (let n = 1; n < ids.length; n++) {
    const before = resolve(ids.slice(0, n), {}, 'hrv'), after = resolve(ids.slice(0, n + 1), {}, 'hrv');
    ids.slice(0, n).forEach(id => assert.deepEqual(after[id], before[id], `${id} changed when ${ids[n]} was added`));
  }
});

test('a colour the user chose always wins, whatever the selection order', () => {
  // REM is set to HRV's amber: REM keeps it, and HRV (selected first, default colour) is the one that moves.
  const looks = resolve(['hrv', 'rem'], { rem: { color: '#d08a3a' } });
  assert.equal(looks.rem.color, '#d08a3a');
  assert.equal(looks.rem.auto, false);
  assert.notEqual(looks.hrv.color, '#d08a3a');
  assert.equal(looks.hrv.auto, true);
  assertDistinct(looks);
});

test('two lines the user gave the same colour are told apart by dash, unless the dash was chosen too', () => {
  const same = { rhr: { color: '#4da1d8' }, hr: { color: '#4da1d8' } };
  const looks = resolve(['rhr', 'hr'], same);
  assert.deepEqual([looks.rhr.color, looks.hr.color], ['#4da1d8', '#4da1d8']);
  assert.deepEqual([looks.rhr.style, looks.hr.style], [0, 2]);
  // Colour and dash both chosen and identical: left exactly as the user set them.
  const forced = resolve(['rhr', 'hr'], { rhr: { color: '#4da1d8', style: 0 }, hr: { color: '#4da1d8', style: 0 } });
  assert.deepEqual([forced.rhr, forced.hr].map(v => v.color + '/' + v.style), ['#4da1d8/0', '#4da1d8/0']);
});

test('changing a line\'s dash or width never changes its colour, or any other line', () => {
  const ids = ['rhr', 'awake', 'hrv', 'rem'];
  const plain = resolve(ids);
  assert.equal(plain.awake.auto, true);
  for (const style of [1, 2, 3, 4]) {
    const looks = resolve(ids, { awake: { style, width: 3 } });
    assert.deepEqual(Object.values(looks).map(v => v.color), Object.values(plain).map(v => v.color), `dash ${style}`);
    assert.deepEqual([looks.awake.style, looks.awake.width, looks.awake.auto], [style, 3, true]);
  }
});

test('width: the Source line is 2 and the rest 1 by default; a chosen width is used as is', () => {
  const looks = resolve(['hrv', 'deep', 'rhr'], { deep: { width: 4 }, hrv: { width: 1 } }, 'hrv');
  assert.deepEqual([looks.hrv.width, looks.deep.width, looks.rhr.width], [1, 4, 1]);
  assert.equal(resolve(['hrv', 'deep'], {}, 'deep').deep.width, 2);
  assert.equal(resolve(['hrv', 'deep'], {}, 'deep').hrv.width, 1);
});

test('more same-coloured lines than the palette holds: dashes take over before any look repeats', () => {
  const ids = Array.from({ length: 20 }, (_, i) => 'm' + i);
  const looks = S.resolveStyles(ids, () => '#c45c52', {}, 'm0');
  assertDistinct(looks);
  assert.ok(Object.values(looks).some(v => v.style !== 0));
  // Far past what can be told apart, every line still gets a valid look.
  const many = S.resolveStyles(Array.from({ length: 80 }, (_, i) => 'n' + i), () => '#c45c52', {}, 'n0');
  assert.equal(Object.keys(many).length, 80);
  assert.ok(Object.values(many).every(v => /^#[0-9a-f]{6}$/.test(v.color) && [0, 1, 2].includes(v.style)));
});

test('saved looks are validated field by field', () => {
  assert.deepEqual(S.cleanStyles({
    ok: { color: '#AABBCC', style: 3, width: 4 },
    partial: { color: 'red', style: 2, width: 9 },
    junk: { color: 'javascript:alert(1)', style: '2', width: null },
    notObject: 'x',
  }), { ok: { color: '#aabbcc', style: 3, width: 4 }, partial: { style: 2 } });
  for (const bad of [null, undefined, 'x', 7, []]) assert.deepEqual(S.cleanStyles(bad), {});
  assert.deepEqual(S.cleanStyle({ color: '#12345', style: 5, width: 0 }), {});
});

test('the line sample carries the look: colour, dash and width', () => {
  const svg = S.swatchSVG({ color: '#4da1d8', style: 2, width: 3 });
  assert.match(svg, /stroke="#4da1d8"/);
  assert.match(svg, /stroke-width="3.5"/);
  assert.match(svg, /stroke-dasharray="4 3"/);
  assert.doesNotMatch(S.swatchSVG({ color: '#4da1d8', style: 0, width: 1 }), /dasharray/);
  assert.equal(S.fadeColor('#4da1d8', 0.2), 'rgba(77, 161, 216, 0.2)');
});
