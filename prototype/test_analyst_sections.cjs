// Analyst section registry: synthetic tests, no page, no data, no server.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Values from the vm realm have other prototypes; compare plain JSON copies.
const J = v => JSON.parse(JSON.stringify(v));
const SRC = fs.readFileSync(path.join(__dirname, 'review', 'analyst_sections.js'), 'utf8');

// Minimal element: containment by parent links, a bounding box, and querySelector by a test map.
function el(name, parent = null, box = { top: 0, bottom: 100, width: 100 }, kids = {}) {
  return {
    name, parent, box, kids,
    contains(other) { for (let n = other; n; n = n.parent) if (n === this) return true; return false; },
    getBoundingClientRect() { return this.box; },
    querySelector(sel) { return this.kids[sel] || null; },
    get isConnected() { return true; }
  };
}

function load(extra = {}) {
  const ctx = vm.createContext({ window: { innerHeight: 800, getSelection: () => extra.selection || null },
    state: extra.state, JSON, Math, Number, String, Array, Object, RegExp });
  vm.runInContext(SRC, ctx);
  return ctx.window.AnalystSections;
}

test('register validates the definition and list() returns present sections in registration order', () => {
  const S = load();
  const page = el('page');
  const a = el('a', page), b = el('b', page);
  assert.throws(() => S.register({ id: 'Bad Id', title: 'x', find: () => a, describe: () => ({}) }), /id/);
  assert.throws(() => S.register({ id: 'ok', title: 'x', find: 'nope', describe: () => ({}) }), /find/);
  S.register({ id: 'signals', title: 'Signals', find: () => a, describe: () => ({ shown: {} }) });
  S.register({ id: 'gone', title: 'Gone', find: () => null, describe: () => ({}) });
  S.register({ id: 'correlate', title: r => 'Correlate · ' + r.name, find: () => b, describe: () => ({ shown: {} }) });
  assert.deepEqual(J(S.list().map(s => [s.id, s.title])), [['signals', 'Signals'], ['correlate', 'Correlate · b']]);
});

test('a throwing find() or title() hides that section instead of breaking the list', () => {
  const S = load();
  const a = el('a');
  S.register({ id: 'bad', title: 'Bad', find: () => { throw new Error('boom'); }, describe: () => ({}) });
  S.register({ id: 'bad-title', title: () => { throw new Error('boom'); }, find: () => a, describe: () => ({}) });
  S.register({ id: 'good', title: 'Good', find: () => a, describe: () => ({}) });
  assert.deepEqual(J(S.list().map(s => s.id)), ['bad-title', 'good']);
  assert.equal(S.list()[0].title, 'bad-title', 'falls back to the id');
});

test('fromElement picks the innermost section containing the element', () => {
  const S = load();
  const page = el('page'), outer = el('outer', page), inner = el('inner', outer), cell = el('cell', inner);
  S.register({ id: 'outer', title: 'Outer', find: () => outer, describe: () => ({}) });
  S.register({ id: 'inner', title: 'Inner', find: () => inner, describe: () => ({}) });
  assert.equal(S.fromElement(cell).id, 'inner');
  assert.equal(S.fromElement(el('elsewhere')), null);
});

test('visible() lists sections intersecting the viewport', () => {
  const S = load();
  S.register({ id: 'above', title: 'Above', find: () => el('a', null, { top: -500, bottom: -10, width: 100 }), describe: () => ({}) });
  S.register({ id: 'in', title: 'In', find: () => el('b', null, { top: 700, bottom: 1200, width: 100 }), describe: () => ({}) });
  S.register({ id: 'hidden', title: 'Hidden', find: () => el('c', null, { top: 10, bottom: 10, width: 0 }), describe: () => ({}) });
  assert.deepEqual(J(S.visible()), [{ id: 'in', title: 'In' }]);
});

test('capture normalizes the selection and keeps control selectors out of what is sent', () => {
  const S = load();
  const root = el('correlate', null, undefined, { 'select.cx-y': el('ysel') });
  S.register({ id: 'correlate', title: 'Correlate', find: () => root, describe: () => ({
    shown: { rho: -0.31, q: 0.04 }, underlying: { n: 88 },
    controls: [{ id: 'cxY', label: 'Outcome (y)', value: 'Deep sleep %', selector: 'select.cx-y' },
               { id: 'bad id', label: 'x', value: 1, selector: 'x' }],
    notes: ['felt <b>tired</b>', 42] }) });
  const r = S.capture('correlate', { highlightedText: 'rho = -0.31 '.repeat(200) });
  assert.equal(r.selection.id, 'correlate');
  assert.equal(r.selection.title, 'Correlate');
  assert.deepEqual(J(r.selection.controls), [{ id: 'cxY', label: 'Outcome (y)', value: 'Deep sleep %' }]);
  assert.deepEqual(J(r.selection.notes), ['felt <b>tired</b>']);
  assert.equal(r.selection.highlighted_text.length, 1000);
  assert.equal(r.selection.trimmed, false);
  assert.deepEqual(J(r.refs), { cxY: 'select.cx-y' });
  assert.ok(!JSON.stringify(r.selection).includes('select.cx-y'));
  assert.equal(S.resolveRef('correlate', 'cxY').name, 'ysel');
  assert.equal(S.resolveRef('correlate', 'nope'), null);
});

test('capture reports a describe() failure without throwing', () => {
  const S = load();
  S.register({ id: 'xx', title: 'X', find: () => el('x'), describe: () => { throw new Error('private detail'); } });
  const r = S.capture('xx', {});
  assert.match(r.error, /couldn't be described/);
  assert.ok(!r.error.includes('private detail'));
  assert.equal(S.capture('missing', {}).error.length > 0, true);
});

test('capture trims large underlying data first, then shown, and marks trimmed', () => {
  const S = load();
  const series = Array.from({ length: 4000 }, (_, i) => ({ day: i, v: i / 7 }));
  S.register({ id: 'big', title: 'Big', find: () => el('big'), describe: () => ({
    shown: { headline: 3.2, rows: series.slice(0, 50) }, underlying: { series } }) });
  const r = S.capture('big', {});
  assert.equal(r.selection.trimmed, true);
  assert.ok(JSON.stringify(r.selection).length <= S.SELECTION_MAX_CHARS);
  assert.equal(r.selection.shown.headline, 3.2, 'headline values survive');
  const huge = 'x'.repeat(30000);
  S.register({ id: 'huge', title: 'Huge', find: () => el('huge'), describe: () => ({ shown: { blob: huge } }) });
  const h = S.capture('huge', {});
  assert.ok(JSON.stringify(h.selection).length <= S.SELECTION_MAX_CHARS);
  assert.equal(h.selection.trimmed, true);
});

test('pageContext wraps the selection with view, day, range and the visible sections', () => {
  const S = load({ state: { view: 'night', selected: '2026-11-10', range: 30 } });
  S.register({ id: 'signals', title: 'Signals', find: () => el('s'), describe: () => ({ shown: { z: -3.2 } }) });
  const { selection } = S.capture('signals', {});
  const c = S.pageContext(selection);
  assert.deepEqual(J(Object.keys(c)), ['page', 'view', 'selected_day', 'range_days', 'viewport', 'selection']);
  assert.equal(c.page, 'review'); assert.equal(c.view, 'night'); assert.equal(c.selected_day, '2026-11-10');
  assert.equal(c.range_days, 30);
  assert.deepEqual(J(c.viewport), [{ id: 'signals', title: 'Signals' }]);
  assert.equal(S.pageContext(null).selection, null);
  assert.ok(JSON.stringify(c).length <= S.CONTEXT_MAX_CHARS);
});

test('highlightedText returns selected text only when the selection lies inside the section', () => {
  const root = el('root'), inside = el('t', root);
  const S = load({ selection: { toString: () => '  rho -0.31  ', anchorNode: inside, focusNode: inside } });
  assert.equal(S.highlightedText(root), 'rho -0.31');
  assert.equal(S.highlightedText(el('other')), '');
});
