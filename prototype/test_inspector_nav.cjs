// Cross-page navigation between Chart, Review and Correlate (final review findings).
// Each page has its own metric vocabulary; these tests pin the explicit mapping between them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function makeEl(doc, tag) {
  const attrs = new Map(), listeners = new Map(), kids = [];
  const el = {
    tagName: tag.toUpperCase(), _id: '', dataset: {}, parentElement: null, isConnected: true,
    get id() { return el._id; },
    set id(v) { el._id = String(v); doc._byId.set(el._id, el); },
    get children() { return kids; },
    setAttribute(k, v) { attrs.set(k, String(v)); if (k === 'id') el.id = v; },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    removeAttribute(k) { attrs.delete(k); },
    appendChild(c) { kids.push(c); c.parentElement = el; return c; },
    contains(n) { return n === el || kids.some(k => k.contains(n)); },
    addEventListener(t, f) { (listeners.get(t) || listeners.set(t, []).get(t)).push(f); },
    focus() { doc._active = el; },
    _html: '',
    get innerHTML() { return el._html; },
    set innerHTML(h) {
      el._html = h;
      // Register the controls the inspector wires by id, with their disabled state.
      for (const m of h.matchAll(/<(button|a)([^>]*)>([\s\S]*?)<\/\1>/g)) {
        const idm = m[2].match(/id="([^"]+)"/);
        if (!idm) continue;
        const c = makeEl(doc, m[1]);
        c.setAttribute('id', idm[1]);
        if (/\sdisabled(\s|$|=)/.test(m[2])) c.setAttribute('disabled', '');
        c.click = () => (listeners => (listeners || []).forEach(f => f({ stopPropagation() {}, preventDefault() {} })))(c._listeners.get('click'));
        c._listeners = new Map();
        c.addEventListener = (t, f) => { (c._listeners.get(t) || c._listeners.set(t, []).get(t)).push(f); };
      }
    },
    get textContent() { return el._html.replace(/<[^>]+>/g, ' '); },
    querySelector(sel) {
      const m = sel.match(/^#(.+)$/);
      return m ? doc._byId.get(m[1]) || null : null;
    },
    querySelectorAll() { return []; },
  };
  return el;
}

function context(globals) {
  const doc = { _byId: new Map(), _active: null, readyState: 'complete' };
  doc.body = makeEl(doc, 'body');
  doc.createElement = tag => makeEl(doc, tag);
  doc.getElementById = id => doc._byId.get(id) || null;
  Object.defineProperty(doc, 'activeElement', { get: () => doc._active || doc.body });
  doc.addEventListener = () => {};
  const win = { document: doc, location: { href: '', search: '' }, addEventListener() {} };
  const ctx = { document: doc, window: win, ...globals };
  ctx.globalThis = ctx;
  ctx.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'shared/inspector.js'), 'utf8'), ctx);
  for (const k of ['openMetricInspector', 'openFindingInspector', 'closeInspector', 'wireInspectorTriggers']) ctx[k] = win[k];
  return ctx;
}

// The chart page: METRICS/DEF_BY/dailyMaps, no review globals and no correlate state.
function chartPage() {
  const METRICS = [
    { id: 'hrv', label: 'Overnight HRV', unit: 'ms', group: 'Truth', src: 'night' },
    { id: 'deep', label: 'Deep', unit: 'min', group: 'Truth', src: 'night' },
    { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Truth', src: 'night' },
    { id: 'score', label: 'Sleep score (noise)', unit: '', group: 'Noise', src: 'night' },
    { id: 'bb', label: 'Body battery avg', unit: '', group: 'Day', src: 'daily' },
    { id: 'caffeine', label: 'Caffeine', unit: 'mg', group: 'Events', src: 'event' },
    { id: 'agent_tok', label: 'Agent tokens', unit: 'tok', group: 'Agent', src: 'agent' },
    { id: 'indoor_c', label: 'Indoor °C', unit: '°C', group: 'Events', src: 'event' },
    { id: 'hr', label: 'Heart rate', unit: 'bpm', group: 'Intraday', src: 'intra' },
    { id: 'x_adi', label: 'ADI', unit: '', group: 'Composite', src: 'derived', key: 'adi' },
  ];
  const DEF_BY = Object.fromEntries(METRICS.map(m => [m.id, { id: m.id, label: m.label, unit: m.unit, group: m.group, method: '', tip: '' }]));
  DEF_BY.rhr.coverage = { min: '2026-10-01', max: '2026-11-09', n: 40 }; // derived rhr merged into the raw alias
  return context({ METRICS, DEF_BY, dailyMaps: {}, state: { source: 'hrv', selDate: '2026-11-03' } });
}

// The review page: DEF/DEFS/SER, seriesValue/dval, and correlate state. No chart globals.
function reviewPage() {
  const DEFS = [
    { id: 'adi', label: 'ADI', unit: '', group: 'Composite', grain: 'night', coverage: { n: 40 } },
    { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Autonomic', grain: 'night', coverage: { n: 40 } },
    { id: 'tst_h', label: 'Total sleep', unit: 'h', group: 'Sleep architecture', grain: 'night', coverage: { n: 40 } },
  ];
  const SERIES = [
    ...DEFS.map(d => ({ key: 'x_' + d.id, label: d.label, unit: d.unit, group: d.group, grain: d.grain })),
    { key: 'deep_min', label: 'Deep min', unit: 'min', group: 'Raw review extract', grain: 'night' },
    { key: 'body_battery', label: 'Body battery avg', unit: '', group: 'Raw review extract', grain: 'day' },
    { key: 'agent_tokens', label: 'Agent tokens', unit: 'tok', group: 'Raw review extract', grain: 'day' },
    { key: 'caffeine_mg', label: 'Caffeine', unit: 'mg', group: 'Logged events', grain: 'day' },
  ];
  const ctx = context({
    DEFS, DEF: Object.fromEntries(DEFS.map(d => [d.id, d])), SERIES,
    SER: Object.fromEntries(SERIES.map(s => [s.key, s])),
    dval: () => null, seriesValue: () => null,
    state: { selected: '2026-11-03', cx: { x: 'x_adi', y: 'x_tst_h', lag: 1, mode: 'anom', win: 'all', dir: 'y' } },
    renderStage() { ctx.rendered = (ctx.rendered || 0) + 1; },
  });
  return ctx;
}

const html = ctx => ctx.document.getElementById('metricInspector').innerHTML;
const href = (h, page) => (h.match(new RegExp(`href="(${page}[^"]*)"`)) || [])[1] || null;

test('chart inspector links supported chart metrics to the matching review series', () => {
  const ctx = chartPage();
  for (const [chartId, reviewKey] of [['hrv', 'hrv_ms'], ['deep', 'deep_min'], ['score', 'sleep_score'], ['bb', 'body_battery'],
    ['caffeine', 'caffeine_mg'], ['agent_tok', 'agent_tokens'], ['rhr', 'rhr'], ['x_adi', 'adi']]) {
    ctx.openMetricInspector(chartId, '2026-11-03');
    const link = href(html(ctx), 'constellation-review.html');
    assert.equal(link, `constellation-review.html?selected=2026-11-03&metric=${encodeURIComponent(reviewKey)}`, chartId);
    ctx.closeInspector();
  }
});

test('chart-only series say so instead of linking to an empty review inspector', () => {
  const ctx = chartPage();
  for (const chartId of ['hr', 'indoor_c']) {
    ctx.openMetricInspector(chartId, '2026-11-03');
    assert.equal(href(html(ctx), 'constellation-review.html'), null, chartId);
    assert.match(html(ctx), /Not available in Review/, chartId);
    ctx.closeInspector();
  }
});

test('review inspector links review series back to the chart vocabulary', () => {
  const ctx = reviewPage();
  for (const [reviewKey, chartId] of [['hrv_ms', 'hrv'], ['deep_min', 'deep'], ['sleep_score', 'score'], ['body_battery', 'bb'],
    ['caffeine_mg', 'caffeine'], ['agent_tokens', 'agent_tok'], ['adi', 'x_adi'], ['tst_h', 'x_tst_h'], ['rhr', 'rhr']]) {
    ctx.openMetricInspector(reviewKey, '2026-11-03');
    const link = href(html(ctx), 'constellation-chart.html');
    assert.equal(link, `constellation-chart.html?source=${encodeURIComponent(chartId)}&date=2026-11-03`, reviewKey);
    ctx.closeInspector();
  }
});

test('review inspector labels raw night series it has no definition for', () => {
  const ctx = reviewPage();
  ctx.openMetricInspector('hrv_ms', '2026-11-03');
  assert.match(html(ctx), /id="inspectorTitle"[^>]*>Overnight HRV</);
  ctx.closeInspector();
});

test('intraday chart metrics are plotted in the chart and have no single daily value', () => {
  const ctx = chartPage();
  ctx.openMetricInspector('hr', '2026-11-03');
  const h = html(ctx);
  assert.equal(href(h, 'constellation-chart.html'), 'constellation-chart.html?source=hr&date=2026-11-03');
  assert.doesNotMatch(h, /Not plotted in Chart/);
  assert.doesNotMatch(h, /Not recorded or missing/);
  assert.match(h, /Intraday series/);
  ctx.closeInspector();
});

test('Examine in Correlate from the chart sends the correlate series key', () => {
  const ctx = chartPage();
  for (const [chartId, key] of [['deep', 'deep_min'], ['bb', 'body_battery'], ['x_adi', 'x_adi'], ['rhr', 'x_rhr']]) {
    ctx.window.location.href = '';
    ctx.openMetricInspector(chartId, '2026-11-03');
    ctx.document.getElementById('btnInspectCorrelate').click();
    assert.equal(ctx.window.location.href, `constellation-review.html?selected=2026-11-03&cx_x=${encodeURIComponent(key)}`, chartId);
  }
});

test('Examine in Correlate is disabled for series the correlate panel does not have', () => {
  const ctx = chartPage();
  for (const chartId of ['hrv', 'hr', 'score']) {
    ctx.openMetricInspector(chartId, '2026-11-03');
    assert.equal(ctx.document.getElementById('btnInspectCorrelate').hasAttribute('disabled'), true, chartId);
    ctx.closeInspector();
  }
});

test('Examine in Correlate on the review page selects the existing series key', () => {
  const ctx = reviewPage();
  for (const [metric, key] of [['deep_min', 'deep_min'], ['adi', 'x_adi'], ['caffeine_mg', 'caffeine_mg'], ['rhr', 'x_rhr']]) {
    ctx.openMetricInspector(metric, '2026-11-03');
    ctx.document.getElementById('btnInspectCorrelate').click();
    assert.equal(ctx.state.cx.x, key, metric);
  }
});

test('Daytime Lab method text follows the scan mode and baseline window', () => {
  for (const [lls, expected] of [
    [{ mode: 'prior', baselineDays: 60 }, /DaytimeAnalysis prior 60d baseline deviation scan/],
    [{ mode: 'raw', baselineDays: 28 }, /DaytimeAnalysis raw-value lag scan/],
  ]) {
    const ctx = reviewPage();
    const btn = ctx.document.createElement('button');
    btn.className = 'btn-inspect-lab';
    btn.dataset = { cand: 'x_adi', lag: '0', idx: '0' };
    const listeners = [];
    btn.addEventListener = (t, f) => { if (t === 'click') listeners.push(f); };
    const root = { querySelectorAll: sel => (sel === '.btn-inspect-lab' ? [btn] : []), querySelector: () => null };
    ctx.window.__lastLabScan = Object.assign({ selectedOutcome: 'x_tst_h', historyDays: 180,
      scanResult: { m: 3, rows: [{ x: 'x_adi', lag: 0, rho: 0.2, n: 30, neff: 20, p: 0.2, q: 0.4, status: 'ok' }] } }, lls);
    ctx.wireInspectorTriggers(root);
    listeners[0]({ stopPropagation() {} });
    assert.match(html(ctx), expected);
    if (lls.mode === 'raw') assert.doesNotMatch(html(ctx), /baseline deviation scan/);
    ctx.closeInspector();
  }
});

test('raw unrounded value is escaped before it reaches the dialog markup', () => {
  const ctx = reviewPage();
  ctx.dval = (id, date) => (id === 'adi' && date === '2026-11-03' ? '<img src=x onerror=alert(1)>' : null);
  ctx.openMetricInspector('adi', '2026-11-03');
  assert.doesNotMatch(html(ctx), /<img src=x/);
  ctx.closeInspector();
});

test('feed finding opens its own evidence date and applies the exact scan mode, window and direction', () => {
  const ctx = reviewPage();
  const finding = { x: 'x_rhr', y: 'x_tst_h', lag: 2, rho: 0.6, n: 30, neff: 18, p: 0.001, q: 0.02, status: 'ok',
    mode: 'raw', win: '90', dir: 'y', date: '2026-10-20', period: { start: '2026-09-01', end: '2026-10-20' }, m: 100 };
  ctx.state.cx.dir = 'x';
  ctx.openFindingInspector(finding);
  assert.equal(href(html(ctx), 'constellation-chart.html'), 'constellation-chart.html?source=rhr&date=2026-10-20');
  assert.match(html(ctx), /2026-09-01.*2026-10-20/);
  ctx.document.getElementById('btnFindingApply').click();
  assert.deepEqual(ctx.state.cx, { x: 'x_rhr', y: 'x_tst_h', lag: 2, mode: 'raw', win: '90', dir: 'y' });
  assert.equal(ctx.state.selected, '2026-10-20');
});

test('finding handoff from the chart preserves scan settings in its review URL', () => {
  const ctx = chartPage();
  ctx.openFindingInspector({ x: 'x_adi', y: 'deep_min', lag: 1, rho: 0.5, n: 40, neff: 25, q: 0.01,
    mode: 'raw', win: '365', dir: 'y', date: '2026-10-20' });
  ctx.document.getElementById('btnFindingApply').click();
  const url = new URL(ctx.window.location.href, 'http://127.0.0.1:8765/');
  for (const [key, value] of Object.entries({ cx_x: 'x_adi', cx_y: 'deep_min', cx_lag: '1', cx_mode: 'raw', cx_win: '365', cx_dir: 'y', selected: '2026-10-20' })) {
    assert.equal(url.searchParams.get(key), value, key);
  }
});
