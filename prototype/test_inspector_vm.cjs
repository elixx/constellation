// Comprehensive unit tests for Metric / Finding Inspector logic, accessibility, focus restore,
// real wiring, baseline math, provenance integrity, and contextual navigation without personal data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

// Realistic DOM hierarchy simulation
function createDOMEnvironment() {
  let activeElement = null;
  const elementsById = new Map();

  function makeElement(tag) {
    const tagName = tag.toUpperCase();
    const children = [];
    const attributes = new Map();
    const classSet = new Set();
    const listeners = new Map();

    const el = {
      tagName,
      id: '',
      className: '',
      dataset: {},
      style: {},
      inert: false,
      parentElement: null,
      get children() { return children; },
      classList: {
        add(...cls) { cls.forEach(c => classSet.add(c)); el.className = [...classSet].join(' '); },
        remove(...cls) { cls.forEach(c => classSet.delete(c)); el.className = [...classSet].join(' '); },
        contains(c) { return classSet.has(c); },
        toggle(c, force) {
          if (force !== undefined) { force ? classSet.add(c) : classSet.delete(c); }
          else { classSet.has(c) ? classSet.delete(c) : classSet.add(c); }
          el.className = [...classSet].join(' ');
        }
      },
      setAttribute(k, v) {
        attributes.set(k, String(v));
        if (k === 'id') {
          el.id = String(v);
          elementsById.set(el.id, el);
        }
        if (k === 'class') {
          el.className = String(v);
          classSet.clear();
          String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
        }
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return attributes.get(k) ?? null; },
      hasAttribute(k) { return attributes.has(k); },
      removeAttribute(k) {
        attributes.delete(k);
        if (k === 'id') elementsById.delete(el.id);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete el.dataset[camel];
        }
      },
      appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        children.push(child);
        child.parentElement = el;
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentElement = null;
        return child;
      },
      contains(node) {
        if (node === el) return true;
        return children.some(c => c.contains(node));
      },
      get isConnected() {
        let cur = el;
        while (cur) {
          if (cur === doc.body) return true;
          cur = cur.parentElement;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type);
        if (arr) {
          const idx = arr.indexOf(fn);
          if (idx >= 0) arr.splice(idx, 1);
        }
      },
      getListeners(type) {
        return listeners.get(type) || [];
      },
      dispatchEvent(event) {
        event.target = el;
        const arr = listeners.get(event.type) || [];
        for (const fn of arr) fn(event);
        if (event.bubbles && el.parentElement) el.parentElement.dispatchEvent(event);
        return !event.defaultPrevented;
      },
      click() {
        const ev = { type: 'click', bubbles: true, cancelable: true, defaultPrevented: false, stopPropagation() { this.bubbles = false; }, preventDefault() { this.defaultPrevented = true; } };
        el.dispatchEvent(ev);
      },
      focus() {
        activeElement = el;
        el._focused = true;
      },
      blur() {
        if (activeElement === el) activeElement = doc.body;
        el._focused = false;
      },
      getBoundingClientRect() {
        return { width: 360, height: 400, top: 20, bottom: 420, left: 15, right: 375 };
      },
      _text: '',
      get textContent() {
        return (this._text || '') + children.map(c => c.textContent).join('');
      },
      set textContent(v) {
        this._text = v;
        children.length = 0;
      },
      _html: '',
      get innerHTML() { return this._html || ''; },
      set innerHTML(html) {
        this._html = html;
        children.length = 0;
        function parseFragment(text, parent) {
          const tagRegex = /<([a-z0-9_-]+)([^>]*)>([\s\S]*?)<\/\1>|<([a-z0-9_-]+)([^>]*)\/?>/gi;
          let match;
          while ((match = tagRegex.exec(text)) !== null) {
            const isPair = match[1] !== undefined;
            const tagName = isPair ? match[1] : match[4];
            const attrStr = isPair ? match[2] : match[5];
            const inner = isPair ? match[3] : '';
            const subEl = makeElement(tagName);
            const attrRegex = /([a-z0-9_-]+)(?:="([^"]*)")?/gi;
            let aMatch;
            while ((aMatch = attrRegex.exec(attrStr)) !== null) {
              subEl.setAttribute(aMatch[1], aMatch[2] ?? '');
            }
            if (inner) {
              if (inner.includes('<')) {
                parseFragment(inner, subEl);
              } else {
                subEl.textContent = inner;
              }
            }
            parent.appendChild(subEl);
          }
        }
        parseFragment(html, el);
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      querySelectorAll(sel) {
        const results = [];
        function walk(node) {
          node.children.forEach(c => {
            if (matches(c, sel)) results.push(c);
            walk(c);
          });
        }
        walk(el);
        return results;
      }
    };

    function matches(n, sel) {
      if (!sel) return false;
      const parts = sel.trim().split(/\s+/);
      const leaf = parts[parts.length - 1];
      const tagMatch = leaf.match(/^([a-z0-9]+)/i);
      if (tagMatch && n.tagName !== tagMatch[1].toUpperCase()) return false;
      const idMatch = leaf.match(/#([a-z0-9_-]+)/i);
      if (idMatch && n.id !== idMatch[1]) return false;
      const classMatches = [...leaf.matchAll(/\.([a-z0-9_-]+)/gi)];
      for (const cm of classMatches) {
        if (!n.classList.contains(cm[1])) return false;
      }
      const attrMatches = [...leaf.matchAll(/\[([a-z0-9_-]+)(?:[*^$]?="?([^"\]]*)"?)?\]/gi)];
      for (const am of attrMatches) {
        const attr = am[1], val = am[2];
        if (!n.hasAttribute(attr)) return false;
        if (val !== undefined && n.getAttribute(attr) !== val) return false;
      }
      return true;
    }

    return el;
  }

  const doc = {
    createElement: makeElement,
    body: makeElement('body'),
    documentElement: {
      scrollWidth: 380,
      clientWidth: 390
    },
    get activeElement() { return activeElement || doc.body; },
    set activeElement(el) { activeElement = el; },
    readyState: 'complete',
    getElementById(id) {
      if (elementsById.has(id)) return elementsById.get(id);
      return doc.body.querySelector('#' + id);
    },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    addEventListener() {},
    removeEventListener() {}
  };
  activeElement = doc.body;

  const win = {
    document: doc,
    innerWidth: 390,
    innerHeight: 844,
    location: { href: '', search: '' },
    addEventListener(evt, fn) {
      if (!win._listeners) win._listeners = new Map();
      if (!win._listeners.has(evt)) win._listeners.set(evt, []);
      win._listeners.get(evt).push(fn);
    },
    removeEventListener(evt, fn) {
      const arr = win._listeners && win._listeners.get(evt);
      if (arr) {
        const i = arr.indexOf(fn);
        if (i >= 0) arr.splice(i, 1);
      }
    },
    dispatchEvent(ev) {
      const arr = win._listeners && win._listeners.get(ev.type);
      if (arr) arr.forEach(fn => fn(ev));
    }
  };

  return { doc, win };
}

function setupTestContext(customData = {}) {
  const { doc, win } = createDOMEnvironment();

  const dates = [];
  const start = new Date('2026-10-01T12:00:00Z');
  for (let i = 0; i < 40; i++) {
    const d = new Date(start);
    d.setUTCDate(start.getUTCDate() + i);
    dates.push(d.toISOString().slice(0, 10));
  }

  const dailyMaps = {
    hrv: {},
    sleep_h: {},
    rhr: {},
    steps: {},
    x_adi: {},
    x_tst_h: {},
    x_const: {}
  };

  dates.forEach((d, i) => {
    dailyMaps.hrv[d] = 50 + (i % 7) * 2;
    dailyMaps.sleep_h[d] = 7.0 + (i % 5) * 0.2;
    dailyMaps.rhr[d] = 58 + (i % 3);
    dailyMaps.steps[d] = 8000 + i * 100;
    dailyMaps.x_adi[d] = 1.2 + (i % 4) * 0.1;
    dailyMaps.x_tst_h[d] = 6.8 + (i % 5) * 0.2;
    dailyMaps.x_const[d] = 10.0; // Zero MAD constant
    // Nonconstant zero-MAD: median is 10.0, 18 of 28 points are 10.0, but other points are 12, 14, 8, etc.
    // Variance is non-zero, but MAD is exactly 0.0 because >50% of observations equal the median.
    dailyMaps.x_zero_mad_nonconst = dailyMaps.x_zero_mad_nonconst || {};
    dailyMaps.x_zero_mad_nonconst[d] = (i % 3 === 0) ? (10.0 + (i % 5)) : 10.0;
  });

  const METRICS = [
    { id: 'hrv', label: 'Overnight HRV', unit: 'ms', group: 'Truth', src: 'night', key: 'hrv_ms' },
    { id: 'sleep_h', label: 'Sleep duration', unit: 'h', group: 'Architecture', src: 'night', key: 'sleep_h' },
    { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Truth', src: 'night', key: 'rhr' },
    { id: 'steps', label: 'Steps', unit: 'steps', group: 'Day', src: 'daily', key: 'steps' },
    { id: 'x_adi', label: 'Autonomic Deficit', unit: '', group: 'Composite', src: 'derived', key: 'adi' },
    { id: 'x_tst_h', label: 'Total sleep', unit: 'h', group: 'Sleep architecture', src: 'derived', key: 'tst_h' }
  ];

  const DEF_BY = {};
  METRICS.forEach(m => {
    DEF_BY[m.id] = { id: m.id, label: m.label, unit: m.unit, group: m.group, method: 'Raw sensor', tip: 'Raw measure' };
  });

  const ctx = {
    document: doc,
    window: win,
    dailyMaps,
    METRICS,
    DEF_BY,
    state: { selected: '2026-11-03', selDate: '2026-11-03', source: 'hrv', cx: { x: 'x_stress_awake', y: 'x_ln_rmssd', lag: 1, mode: 'anom', win: 'all', dir: 'y' } },
    lastNight: '2026-11-03',
    ALL_DATES: dates,
    SERIES: [
      { key: 'x_stress_awake', label: 'Awake stress', group: 'Day load', grain: 'day' },
      { key: 'x_ln_rmssd', label: 'Overnight ln(RMSSD)', group: 'Autonomic', grain: 'night' },
      { key: 'x_steps', label: 'Steps', group: 'Movement', grain: 'day' },
      { key: 'sleep_h', label: 'Sleep duration', group: 'Sleep', grain: 'night' },
      { key: 'x_tst_h', label: 'Total sleep', group: 'Sleep', grain: 'night' }
    ],
    DEFS: [
      { id: 'ln_rmssd', label: 'Overnight ln(RMSSD)', unit: '', group: 'Autonomic', grain: 'night', tip: 'Nightly vagal tone.', method: 'ln(RMSSD in ms)', better: 'up', digits: 2, coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } },
      { id: 'tst_h', label: 'Total sleep', unit: 'h', group: 'Sleep architecture', grain: 'night', tip: 'Derived total sleep time.', method: 'sleep_time_seconds', better: 'up', digits: 1, coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } },
      { id: 'agent_tok', label: 'Agent tokens', unit: 'tok', group: 'Agent', grain: 'day', tip: 'Local LLM tokens', method: 'state.db count', coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } },
      { id: 'wx_temp', label: 'Outdoor temp', unit: '°C', group: 'Environment', grain: 'day', tip: 'Daily temperature', method: 'ERA5 reanalysis', coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } }
    ],
    order: (sx, sy, lag) => {
      const tx = sx.grain === "night" ? 0.1 : 0.6, ty = lag + (sy.grain === "night" ? 0.1 : 0.6);
      return Math.sign(Math.round((ty - tx) * 10));
    },
    orderText: o => (o > 0 ? "x precedes y" : o < 0 ? "y precedes x (reverse direction)" : "concurrent"),
    pairShort: (sx, sy, lag) => {
      const dLab = l => (l === 0 ? "D" : "D" + (l > 0 ? "+" : "−") + Math.abs(l));
      return (sx.grain === "night" ? "night→D" : "day D") + " · " + (sy.grain === "night" ? "night→" : "day ") + dLab(lag);
    },
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmt: (v, d = 1) => (v == null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(d)),
    sgn: (v, d = 1) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d)),
    fmtP: p => (p == null ? '—' : p < 0.001 ? p.toExponential(1) : p.toFixed(3)),
    RAW_NOTES: {
      hrv: "Garmin overnight HRV: mean RMSSD over the sleep window (ms). Exists only from the watch era.",
      rhr: "Resting HR for the night/day (bpm). Long history back to 2021, so this is the best multi-year autonomic series.",
      steps: "Sum of 15-min step buckets per ET day. Zero-filled placeholder days (no activity level) are dropped."
    },
    ...customData
  };
  ctx.SER = Object.fromEntries(ctx.SERIES.map(s => [s.key, s]));
  ctx.DEF = Object.fromEntries(ctx.DEFS.map(d => [d.id, d]));
  ctx.global = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);

  const inspectorSrc = fs.readFileSync(path.join(__dirname, 'shared/inspector.js'), 'utf8');
  vm.runInContext(inspectorSrc, ctx);
  Object.assign(ctx, ctx.window);
  return ctx;
}

// --------------------------------------------------------------------------------
// MUST-FIX 1: Provenance & Baseline integrity tests
// --------------------------------------------------------------------------------
test('inspector does not fabricate provenance and correctly identifies Agent, Weather, Garmin, and unknown', () => {
  const ctx = setupTestContext();

  // 1. Agent metric
  ctx.openMetricInspector('agent_tok', '2026-11-03');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Agent state\.db local compute metrics/);
  assert.doesNotMatch(html, /Garmin wearable sensor telemetry/);
  ctx.closeInspector();

  // 2. Weather metric
  ctx.openMetricInspector('wx_temp', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Open-Meteo ERA5 historical weather reanalysis/);
  assert.doesNotMatch(html, /Garmin wearable sensor telemetry/);
  ctx.closeInspector();

  // 3. Known Garmin raw metric
  ctx.openMetricInspector('hrv', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Garmin wearable sensor telemetry/);
  ctx.closeInspector();

  // 4. Metric with unknown metadata (must state explicitly unknown, NOT Garmin)
  ctx.openMetricInspector('completely_unknown_metric', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Explicitly unknown/);
  assert.match(html, /Definition unavailable/);
  assert.doesNotMatch(html, /Garmin wearable sensor/);
  assert.doesNotMatch(html, /Derived time-series metric evaluated against trailing observational baselines/);
  ctx.closeInspector();
});

test('inspector shows the traced source of derived metrics and an explicit fallback for older snapshots', () => {
  const DERIVED_FALLBACK = 'Derived by Constellation; inputs not recorded in this snapshot';
  // New snapshot: the derived def carries an explicit, traced source that must win verbatim.
  // (Empty chart registries force resolution through the review derived registry DEF/DEFS.)
  const ctx = setupTestContext({
    METRICS: [],
    DEF_BY: {},
    DEFS: [
      { id: 'tst_h', label: 'Total sleep', unit: 'h', group: 'Sleep architecture', grain: 'night',
        tip: 'Derived total sleep time.', method: 'sleep_time_seconds', better: 'up', digits: 2,
        source: 'Derived by Constellation from Garmin sleep-stage summaries',
        coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } },
      // Older snapshot: a derived def from the derived registry (DEFS/DEF) without source.
      { id: 'sri7', label: 'Sleep Regularity Index', unit: '', group: 'Circadian', grain: 'night',
        tip: 'Sleep regularity.', method: 'Phillips SRI over noon-to-noon blocks.', digits: 0,
        coverage: { min: '2026-10-01', max: '2026-11-09', n: 40 } }
    ]
  });
  ctx.openMetricInspector('x_tst_h', '2026-11-03');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Derived by Constellation from Garmin sleep-stage summaries/);
  assert.doesNotMatch(html, /Explicitly unknown/);
  ctx.closeInspector();

  // Older snapshot path: source-less derived def resolves to the recorded-fallback, never "Explicitly unknown".
  ctx.openMetricInspector('x_sri7', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, new RegExp(DERIVED_FALLBACK.replace(/([;.])/g, '\\$1')));
  assert.doesNotMatch(html, /Explicitly unknown/);
  ctx.closeInspector();

  // Chart registry path: a chart-page derived def (src "derived") from an older snapshot gets the same fallback.
  const chartCtx = setupTestContext({
    DEF_BY: Object.assign({}, Object.fromEntries([
      ['x_hrv_band_lo', { id: 'x_hrv_band_lo', label: 'HRV band low', unit: '', group: 'Autonomic',
        grain: 'night', method: '5th percentile of the prior 60 nights', tip: 'HRV band', src: 'derived' }]
    ]))
  });
  chartCtx.openMetricInspector('x_hrv_band_lo', '2026-11-03');
  html = chartCtx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /inputs not recorded in this snapshot/);
  assert.doesNotMatch(html, /Explicitly unknown/);
  chartCtx.closeInspector();
});

test('chart baseline from dailyMaps computes exact 1.4826 MAD and distinguishes states', () => {
  const ctx = setupTestContext();

  // 1. Valid baseline in chart dailyMaps (28 trailing days)
  ctx.openMetricInspector('hrv', '2026-11-03');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Comparison Baseline \(Prior 28 days through D−1\)/);
  assert.match(html, /28 of 28 days measured/);
  assert.match(html, /Robust SD \(1\.4826·MAD\)/);
  ctx.closeInspector();

  // 2. Zero MAD baseline (constant values)
  ctx.openMetricInspector('x_const', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Zero MAD baseline/);
  assert.match(html, /Median absolute deviation is 0/);
  assert.doesNotMatch(html, /Fewer than 7 valid days/);
  ctx.closeInspector();

  // 3. Sparse baseline (< 7 days)
  ctx.openMetricInspector('hrv', '2026-10-04'); // only 3 days prior in fixture
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Sparse baseline/);
  assert.match(html, /Fewer than 7 valid days \(3 of 28 measured\)/);
  ctx.closeInspector();

  // 4. No data (0 days)
  ctx.openMetricInspector('hrv', '2026-09-01'); // well before fixture start
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /No baseline data/);
  assert.match(html, /0 of 28 trailing calendar days recorded/);
  ctx.closeInspector();

  // 5. Unavailable baseline mechanism (no map or accessor)
  ctx.openMetricInspector('non_existent_series', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Baseline unavailable/);
  assert.match(html, /Baseline calculation mechanism unavailable/);
  ctx.closeInspector();
});

test('review inspector never substitutes unrelated daily stress for missing metric observations', () => {
  const ctx = setupTestContext();
  ctx.DATA = {daily: {stress: {}}};
  for (let day = 1; day <= 28; day++) {
    const date = new Date(Date.UTC(2026, 9, 6 + day)).toISOString().slice(0, 10);
    ctx.DATA.daily.stress[date] = {avg: 99};
  }
  ctx.dval = (id, date) => id === 'ln_rmssd' && date === '2026-11-02' ? 1.25 : null;
  ctx.seriesValue = () => null;
  ctx.openMetricInspector('ln_rmssd', '2026-11-03');
  const html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Not recorded or missing/);
  assert.match(html, /1 of 28 measured/);
  assert.doesNotMatch(html, />99(?:\.0+)?</);
  ctx.closeInspector();
});

test('inspector honors metric-specific decimal precision', () => {
  const ctx = setupTestContext();
  ctx.dval = (id, date) => id === 'ln_rmssd' && date === '2026-11-03' ? 1.23 : null;
  ctx.openMetricInspector('ln_rmssd', '2026-11-03');
  assert.match(ctx.document.getElementById('metricInspector').innerHTML, /inspector-stat-val [^"]*">1\.23</);
  ctx.closeInspector();
});

test('chart-only derived metrics link back to their corresponding review definition', () => {
  const ctx = setupTestContext();
  ctx.DEF = undefined;
  ctx.DEFS = undefined;
  ctx.SER = undefined;
  ctx.openMetricInspector('x_tst_h', '2026-11-03');
  const html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /constellation-review\.html\?selected=2026-11-03&metric=tst_h/);
  ctx.closeInspector();
});

test('navigation preserves metric semantics and never produces x_undefined or metric=undefined', () => {
  const ctx = setupTestContext();

  // Raw sleep_h vs derived tst_h semantics
  ctx.openMetricInspector('sleep_h', '2026-11-03');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /constellation-chart\.html\?source=sleep_h&date=2026-11-03/);
  assert.doesNotMatch(html, /x_undefined/);
  assert.doesNotMatch(html, /metric=undefined/);
  ctx.closeInspector();

  // Derived tst_h maps to x_tst_h in chart
  ctx.openMetricInspector('tst_h', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /constellation-chart\.html\?source=x_tst_h&date=2026-11-03/);
  assert.match(html, /constellation-review\.html\?selected=2026-11-03&metric=tst_h/);
  ctx.closeInspector();

  // Raw hrv
  ctx.openMetricInspector('hrv', '2026-10-15');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /constellation-chart\.html\?source=hrv&date=2026-10-15/);
  assert.match(html, /constellation-review\.html\?selected=2026-10-15&metric=hrv/);
  ctx.closeInspector();

  // Missing/unplottable target disables button instead of inventing broken link
  ctx.openMetricInspector('not_in_chart', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Not plotted in Chart/);
  assert.doesNotMatch(html, /constellation-chart\.html\?source=x_not_in_chart/);
  ctx.closeInspector();
});

test('openFindingInspector preserves numeric zeros, small q, exact test family, and chronological order', () => {
  const ctx = setupTestContext();

  // Finding with numeric zero rho and tiny q
  const finding = {
    x: 'x_stress_awake',
    y: 'x_ln_rmssd',
    lag: 0,
    rho: 0.0,
    n: 85,
    neff: 42,
    p: 0.00004,
    q: 0.00012,
    status: 'ok',
    mode: 'raw',
    m: 24,
    sx: { label: 'Awake stress', grain: 'day' },
    sy: { label: 'Overnight ln(RMSSD)', grain: 'night' }
  };

  ctx.openFindingInspector(finding);
  const html = ctx.document.getElementById('metricInspector').innerHTML;

  // Numeric zero preserved
  assert.match(html, />0\.00</, 'rho=0 must be preserved as 0.00');
  // Small formatted q
  assert.match(html, /1\.2e-4|0\.000/, 'small q must be preserved');
  // Lag 0 with Day exposure and Night outcome: Night occurs at 02:00, Day at 14:00 -> Outcome precedes exposure!
  assert.match(html, /y precedes x \(reverse direction\)/);
  // Raw mode semantics
  assert.match(html, /Raw mode: plain values without anomaly baseline/);
  assert.doesNotMatch(html, /Centered ±14d running median/);
  // Multiple testing family bounds
  assert.match(html, /24 tests/);
  // Repeat scan and observational limitations
  assert.match(html, /Repeat scanning across multiple combinations or exploratory outcome hunting/);
  assert.match(html, /Association, not causation/);
  ctx.closeInspector();
});

test('openFindingInspector handles unavailable q and null neff honestly', () => {
  const ctx = setupTestContext();

  const finding = {
    x: 'x_steps',
    y: 'x_ln_rmssd',
    lag: 1,
    rho: 0.35,
    n: 20,
    neff: null,
    p: 1.0,
    q: null,
    status: 'autocorr_unavailable',
    mode: 'anom',
    m: 10
  };

  ctx.openFindingInspector(finding);
  const html = ctx.document.getElementById('metricInspector').innerHTML;

  assert.match(html, /FDR q \(BH\)[\s\S]*?unavailable/);
  assert.match(html, /q unavailable/);
  assert.doesNotMatch(html, /q ≥ 0\.10/, 'Must NOT state q >= 0.10 when q is null');
  assert.match(html, /Effective N \(n_eff\)[\s\S]*?unavailable/);
  assert.match(html, /Lag-1 autocorrelation could not be computed due to calendar gaps/);
  ctx.closeInspector();
});

test('scan table retains semantic row role, explicit buttons open inspector without row re-render, and focus restores', () => {
  const ctx = setupTestContext();

  // Build a realistic scan table container
  const container = ctx.document.createElement('div');
  container.id = 'stage';
  ctx.document.body.appendChild(container);

  container.innerHTML = `
    <table class="scan" id="scanExposures">
      <tbody>
        <tr data-x="x_stress_awake" data-lag="1">
          <td>Awake stress</td>
          <td>night→D · day D+1</td>
          <td class="num neg">−0.35</td>
          <td class="num">80</td>
          <td class="num">40</td>
          <td class="num">0.025</td>
          <td class="act"><button type="button" class="btn-inspect-scan" data-scan-x="x_stress_awake" data-scan-y="x_ln_rmssd" data-scan-lag="1" data-scan-idx="0">Inspect</button></td>
        </tr>
      </tbody>
    </table>
  `;

  ctx.window.__lastCorrelateScan = {
    sc: {
      m: 15,
      rows: [{
        x: 'x_stress_awake',
        y: 'x_ln_rmssd',
        lag: 1,
        rho: -0.35,
        n: 80,
        neff: 40,
        p: 0.001,
        q: 0.025,
        status: 'ok'
      }]
    },
    mode: 'anom',
    win: 'all',
    dir: 'y'
  };

  // Wire inspector triggers
  ctx.wireInspectorTriggers(container);

  // Row should retain semantic role: NOT have role="button" or tabindex="0"
  const tr = container.querySelector('tr[data-x]');
  assert.equal(tr.getAttribute('role'), null);
  assert.equal(tr.getAttribute('tabindex'), null);

  // Inspect button has focus and opens inspector
  const btn = container.querySelector('.btn-inspect-scan');
  btn.focus();
  assert.equal(ctx.document.activeElement, btn);

  btn.click();
  const overlay = ctx.document.getElementById('metricInspector');
  assert.equal(overlay.getAttribute('hidden'), null, 'Overlay should be visible');
  assert.match(overlay.innerHTML, /Awake stress/);

  // Background should be inert
  assert.equal(container.hasAttribute('inert'), true);

  // Close inspector: focus must be restored to still-connected button
  ctx.closeInspector();
  assert.equal(overlay.getAttribute('hidden'), 'true');
  assert.equal(container.hasAttribute('inert'), false);
  assert.equal(ctx.document.activeElement, btn, 'Focus must return to the scan inspect button');
});

test('wireInspectorTriggers prevents duplicate listeners on repeated calls', () => {
  const ctx = setupTestContext();
  const container = ctx.document.createElement('div');
  ctx.document.body.appendChild(container);
  container.innerHTML = `<button type="button" class="btn-inspect-scan" data-scan-x="x_test" data-scan-y="y_test" data-scan-lag="0">Inspect</button>`;

  const btn = container.querySelector('.btn-inspect-scan');

  // Call wire twice
  ctx.wireInspectorTriggers(container);
  ctx.wireInspectorTriggers(container);

  assert.equal(btn.getListeners('click').length, 1, 'Event listener must only register once despite multiple wiring passes');
});

test('Daytime Lab integration opens finding inspector with exact scan rows', () => {
  const ctx = setupTestContext();
  const container = ctx.document.createElement('div');
  container.id = 'daytimeLab';
  ctx.document.body.appendChild(container);

  container.innerHTML = `
    <table class="scan lab-scan">
      <tbody>
        <tr data-cand="x_sed_bouts_60" data-lag="0">
          <td>Sedentary bouts 60m</td>
          <td>day D · day D</td>
          <td class="num pos">+0.42</td>
          <td class="num">0.005</td>
          <td class="num">0.035</td>
          <td class="num">65</td>
          <td class="num">38</td>
          <td><span class="lab-status lab-status-ok">ok</span></td>
          <td class="act"><button type="button" class="btn-inspect-lab" data-cand="x_sed_bouts_60" data-lag="0" data-idx="0">Inspect</button></td>
        </tr>
      </tbody>
    </table>
  `;

  ctx.window.__lastLabScan = {
    selectedOutcome: 'x_ln_rmssd',
    historyDays: 180,
    baselineDays: 28,
    scanResult: {
      m: 14,
      rows: [{
        x: 'x_sed_bouts_60',
        y: 'x_ln_rmssd',
        lag: 0,
        rho: 0.42,
        n: 65,
        neff: 38,
        p: 0.005,
        q: 0.035,
        status: 'ok'
      }]
    }
  };

  ctx.wireInspectorTriggers(container);
  const btn = container.querySelector('.btn-inspect-lab');
  btn.click();

  const overlay = ctx.document.getElementById('metricInspector');
  assert.equal(overlay.getAttribute('hidden'), null);
  assert.match(overlay.innerHTML, /x_sed_bouts_60/);
  assert.match(overlay.innerHTML, /0\.42/);
  assert.match(overlay.innerHTML, /0\.035/);
  assert.match(overlay.innerHTML, /DaytimeAnalysis prior 28d baseline deviation scan/);
  ctx.closeInspector();
});

test('synthetic wiring regression: exposure-only and outcome-only scan rows preserve x/y, title, exact rho/q, and Apply', () => {
  const ctx = setupTestContext();
  const container = ctx.document.createElement('div');
  ctx.document.body.appendChild(container);

  // Direction 1: Exposure scan (dir = 'y'). Outcome y is fixed ('x_resp_rate').
  // The row object from correlate scan() ONLY contains x, NOT y!
  container.innerHTML = `
    <table class="scan" id="scanExposures">
      <tbody>
        <tr data-x="x_deep_min" data-lag="0">
          <td class="act">
            <button type="button" class="btn-inspect-scan" id="btnExp"
              data-scan-x="x_deep_min" data-scan-y="x_resp_rate" data-scan-lag="0" data-scan-idx="0">Inspect</button>
          </td>
        </tr>
      </tbody>
    </table>
  `;

  ctx.SERIES.push({ key: 'x_deep_min', label: 'Deep min', group: 'Architecture', grain: 'night' });
  ctx.SERIES.push({ key: 'x_resp_rate', label: 'Sleep respiration', group: 'Respiratory', grain: 'night' });
  ctx.SER['x_deep_min'] = ctx.SERIES[ctx.SERIES.length - 2];
  ctx.SER['x_resp_rate'] = ctx.SERIES[ctx.SERIES.length - 1];

  ctx.window.__lastCorrelateScan = {
    sc: {
      m: 10,
      rows: [
        // Realistic exposure scan row: HAS x, DOES NOT HAVE y!
        { x: 'x_deep_min', lag: 0, rho: 0.384, n: 60, neff: 45, p: 0.002, q: 0.015, status: 'ok' }
      ]
    },
    mode: 'anom',
    win: 'all',
    dir: 'y'
  };

  ctx.wireInspectorTriggers(container);
  const btnExp = container.querySelector('#btnExp');
  btnExp.click();

  const overlay = ctx.document.getElementById('metricInspector');
  assert.equal(overlay.getAttribute('hidden'), null, 'Modal should open');
  const titleExp = ctx.document.getElementById('inspectorTitle').textContent;
  // Modal title must NOT say "Unknown" for y!
  assert.doesNotMatch(titleExp, /Unknown/, 'Modal title for exposure scan must not contain Unknown');
  assert.match(titleExp, /Deep min/, 'Modal title must include exposure label');
  assert.match(titleExp, /Sleep respiration/, 'Modal title must include outcome label');

  // Exact rho and q must be preserved
  assert.match(overlay.innerHTML, /\+0\.38/, 'Modal must display exact rho');
  assert.match(overlay.innerHTML, /0\.015/, 'Modal must display exact q');

  // Clicking Apply must write both x and y to state.cx (neither can be undefined!)
  const btnApplyExp = ctx.document.getElementById('btnFindingApply');
  assert.ok(btnApplyExp, 'Apply button must exist');
  btnApplyExp.click();
  assert.equal(ctx.state.cx.x, 'x_deep_min', 'Apply must preserve exposure x');
  assert.equal(ctx.state.cx.y, 'x_resp_rate', 'Apply must preserve outcome y from exposure scan without undefined');
  assert.equal(ctx.state.cx.lag, 0);

  // Direction 2: Outcome scan (dir = 'x'). Exposure x is fixed ('wx_temp').
  // The row object from correlate scanOutcomes() ONLY contains y, NOT x!
  const container2 = ctx.document.createElement('div');
  ctx.document.body.appendChild(container2);
  container2.innerHTML = `
    <table class="scan" id="scanOutcomes">
      <tbody>
        <tr data-y="x_resp_rate" data-lag="1">
          <td class="act">
            <button type="button" class="btn-inspect-scan" id="btnOut"
              data-scan-x="wx_temp" data-scan-y="x_resp_rate" data-scan-lag="1" data-scan-idx="0">Inspect</button>
          </td>
        </tr>
      </tbody>
    </table>
  `;

  ctx.window.__lastCorrelateScan = {
    sc: {
      m: 10,
      rows: [
        // Realistic outcome scan row: HAS y, DOES NOT HAVE x!
        { y: 'x_resp_rate', lag: 1, rho: -0.421, n: 70, neff: 50, p: 0.001, q: 0.008, status: 'ok' }
      ]
    },
    mode: 'anom',
    win: 'all',
    dir: 'x'
  };

  ctx.wireInspectorTriggers(container2);
  const btnOut = container2.querySelector('#btnOut');
  btnOut.click();

  const titleOut = ctx.document.getElementById('inspectorTitle').textContent;
  assert.doesNotMatch(titleOut, /Unknown/, 'Modal title for outcome scan must not contain Unknown');
  assert.match(titleOut, /Outdoor temp/, 'Modal title must include exposure label');
  assert.match(titleOut, /Sleep respiration/, 'Modal title must include outcome label');
  assert.match(overlay.innerHTML, /−0\.42/, 'Modal must display exact rho');
  assert.match(overlay.innerHTML, /0\.008/, 'Modal must display exact q');

  const btnApplyOut = ctx.document.getElementById('btnFindingApply');
  btnApplyOut.click();
  assert.equal(ctx.state.cx.x, 'wx_temp', 'Apply must preserve exposure x from outcome scan without undefined');
  assert.equal(ctx.state.cx.y, 'x_resp_rate', 'Apply must preserve outcome y');
  assert.equal(ctx.state.cx.lag, 1);
});

test('zero MAD baseline correctly labels at least half observations at median without claiming zero variance or constant values', () => {
  const ctx = setupTestContext();

  ctx.openMetricInspector('x_zero_mad_nonconst', '2026-11-03');
  const html = ctx.document.getElementById('metricInspector').innerHTML;

  assert.match(html, /Zero MAD baseline/i);
  assert.match(html, /at least half observations at median/i);
  assert.match(html, /Robust z-score is undefined/i);
  assert.doesNotMatch(html, /zero variance/i, 'Must not claim zero variance');
  assert.doesNotMatch(html, /constant values across all/i, 'Must not claim constant values across all');
  assert.doesNotMatch(html, /all constant/i, 'Must not claim all constant');
  ctx.closeInspector();
});

test('provenance: server mode events, metadata-only Garmin and ERA5, unknown method and source fidelity', () => {
  const ctx = setupTestContext();

  // 1. Confirmed events in server mode
  ctx.window.CONSTELLATION_SERVED = true;
  ctx.DEFS.push({ id: 'caffeine_mg', label: 'Caffeine', unit: 'mg', group: 'Events', grain: 'day' });
  ctx.DEF['caffeine_mg'] = ctx.DEFS[ctx.DEFS.length - 1];
  ctx.openMetricInspector('caffeine_mg', '2026-11-03');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /server pool|server store/i, 'Server mode events must indicate server pool / server store');
  assert.doesNotMatch(html, /browser storage/i, 'Server mode events must not claim browser storage');
  ctx.closeInspector();

  // 2. Confirmed events in static / browser mode
  ctx.window.CONSTELLATION_SERVED = false;
  ctx.openMetricInspector('caffeine_mg', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /browser storage/i, 'Browser mode events come from browser storage');
  ctx.closeInspector();

  // 3. Metric in group "Truth" or "Movement" but with NO Garmin in metadata must NOT be attributed to Garmin!
  ctx.DEFS.push({ id: 'step_count_nongarmin', label: 'Steps Non-Garmin', unit: 'steps', group: 'Movement', grain: 'day' });
  ctx.DEF['step_count_nongarmin'] = ctx.DEFS[ctx.DEFS.length - 1];
  ctx.openMetricInspector('step_count_nongarmin', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.doesNotMatch(html, /Garmin wearable sensor telemetry/i, 'Must not guess Garmin solely from group or id');
  assert.match(html, /Unknown/i, 'Should state source is unknown when not provided');
  // Calculation method without metadata must be Unknown, not fabricated
  assert.doesNotMatch(html, /Observational time series measurement\./, 'Must not fabricate default method');
  assert.match(html, /Unknown/, 'Calculation method should state Unknown');
  ctx.closeInspector();

  // 4. Metric in group "Environment" but with NO ERA5 in metadata must NOT blindly claim ERA5!
  ctx.DEFS.push({ id: 'local_temp_sensor', label: 'Local Sensor Temp', unit: '°C', group: 'Environment', grain: 'day' });
  ctx.DEF['local_temp_sensor'] = ctx.DEFS[ctx.DEFS.length - 1];
  ctx.openMetricInspector('local_temp_sensor', '2026-11-03');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.doesNotMatch(html, /Open-Meteo ERA5 historical weather reanalysis/i, 'Must not blindly claim ERA5 without metadata');
  assert.match(html, /Unknown/i, 'Should state source is unknown');
  ctx.closeInspector();
});

test('fidelity: inspect actual computed status distinguishing untestable, and Lab mode respects finding.mode', () => {
  const ctx = setupTestContext();

  // 1. Untestable finding (e.g. autocorr_unavailable where p was withheld to 1)
  const untestableFinding = {
    x: 'x_stress_awake',
    y: 'x_ln_rmssd',
    lag: 1,
    rho: 0.35,
    n: 20,
    neff: null,
    p: 1.0,
    q: 1.0,
    status: 'autocorr_unavailable',
    mode: 'anom'
  };
  ctx.openFindingInspector(untestableFinding);
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  // Must distinguish untestable: FDR q must not be shown as a normal inferential q=1.000
  assert.match(html, /Inference withheld|Withheld/i, 'Untestable finding must clearly state inference is withheld');
  assert.doesNotMatch(html, /1\.000.*Discovery bar met/, 'Must not present withheld p=1 as normal discovery comparison');
  ctx.closeInspector();

  // 2. Lab mode finding: must respect finding.mode ('prior') even when state.cx.mode is 'raw'
  ctx.state.cx.mode = 'raw'; // Current correlate mode is raw
  const labPriorFinding = {
    x: 'x_stress_awake',
    y: 'x_ln_rmssd',
    lag: 0,
    rho: 0.45,
    n: 30,
    neff: 25,
    p: 0.01,
    q: 0.04,
    status: 'ok',
    mode: 'prior'
  };
  ctx.openFindingInspector(labPriorFinding);
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Prior baseline mode|strictly trailing prior/i, 'Lab prior finding must show prior mode, not raw mode');
  assert.doesNotMatch(html, /Raw mode: plain values without anomaly baseline/, 'Must not show raw mode when finding.mode is prior');
  ctx.closeInspector();

  // 3. Centered anomaly mode finding
  const centeredFinding = {
    x: 'x_stress_awake',
    y: 'x_ln_rmssd',
    lag: 0,
    rho: 0.45,
    n: 30,
    neff: 25,
    p: 0.01,
    q: 0.04,
    status: 'ok',
    mode: 'anom'
  };
  ctx.openFindingInspector(centeredFinding);
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Centered anomaly mode/i, 'Must identify centered anomaly mode');
  ctx.closeInspector();
});


test('chart visibleWindow: point selection preserves window and ALL range coverage, deep links center, short ranges clamp', () => {
  const { doc, win } = createDOMEnvironment();
  const nights = [];
  const startDay = new Date('2025-01-01T12:00:00Z');
  for (let i = 0; i < 600; i++) {
    const d = new Date(startDay);
    d.setUTCDate(startDay.getUTCDate() + i);
    nights.push({ calendar_date: d.toISOString().slice(0, 10), hrv_ms: 50 });
  }

  const chartCtx = {
    document: doc,
    window: win,
    DATA: { nights, daily: {}, agent: {}, intra: {} },
    DERIVED: { daily: {} },
    events: [],
    eventIsConfirmed: () => true,
    numGuard: v => (Number.isFinite(Number(v)) ? Number(v) : null),
    METRICS: [{ id: 'hrv', label: 'HRV', unit: 'ms' }],
    localStorage: { getItem: () => null, setItem: () => {} },
    loadJSON: () => ({}),
    saveJSON: () => {},
    LS_UI: 'constellation_chart_ui',
    RANGES: [
      { id: 'ALL', label: 'All', sec: 0 },
      { id: '1Y', label: '1y', sec: 365 * 86400 },
      { id: '3M', label: '3m', sec: 90 * 86400 },
      { id: '1M', label: '1m', sec: 30 * 86400 }
    ],
    state: {
      range: 'ALL',
      source: 'hrv',
      active: new Set(['hrv']),
      studies: {},
      showFlags: true,
      showCtx: false,
      selDate: null,
      navDate: null
    }
  };
  chartCtx.global = chartCtx;
  chartCtx.globalThis = chartCtx;
  vm.createContext(chartCtx);

  const coreSrc = fs.readFileSync(path.join(__dirname, 'shared/core.js'), 'utf8');
  const stateSrc = fs.readFileSync(path.join(__dirname, 'chart/state.js'), 'utf8');
  const dataSrc = fs.readFileSync(path.join(__dirname, 'chart/data.js'), 'utf8');

  // build.py puts shared/core.js first in every page script; data.js keeps stored °C intact.
  vm.runInContext(coreSrc, chartCtx);
  vm.runInContext(stateSrc, chartCtx);
  vm.runInContext(dataSrc, chartCtx);

  const dStart = win.dataStart();
  const dEnd = win.dataEnd();
  assert.ok(dEnd - dStart > 500 * 86400, 'Test fixture must have >500 days of history');

  // 1. ALL semantics: full coverage
  win.state.range = 'ALL';
  win.state.selDate = null;
  win.state.navDate = null;
  let winAll = win.visibleWindow();
  assert.equal(winAll.from, dStart, 'ALL range must start at dataStart');
  assert.equal(winAll.to, dEnd, 'ALL range must end at dataEnd');

  // Ordinary point selection on ALL range (e.g. chart click) MUST NOT truncate ALL history to 90 days!
  win.state.selDate = '2025-06-15';
  let winAllAfterClick = win.visibleWindow();
  assert.equal(winAllAfterClick.from, dStart, 'Point selection in ALL range must not truncate start');
  assert.equal(winAllAfterClick.to, dEnd, 'Point selection in ALL range must not truncate end');

  // 2. Ordinary point selection in bounded range (3M) MUST NOT alter the plotted window
  win.state.range = '3M';
  win.state.selDate = null;
  win.state.navDate = null;
  const win3MBefore = win.visibleWindow();
  const sec3M = 90 * 86400;
  assert.equal(win3MBefore.to, dEnd);
  assert.equal(win3MBefore.from, dEnd - sec3M);

  // User clicks a point in 3M range
  win.state.selDate = '2025-06-15';
  const win3MAfterClick = win.visibleWindow();
  assert.equal(win3MAfterClick.from, win3MBefore.from, 'Point selection must not change window start');
  assert.equal(win3MAfterClick.to, win3MBefore.to, 'Point selection must not change window end');

  // 3. Explicit navigation deep link ONLY (state.navDate) centers the window
  win.state.navDate = '2025-06-15';
  const winNav = win.visibleWindow();
  const navT = win.dayUnix('2025-06-15');
  assert.equal(winNav.from, navT - sec3M / 2, 'Explicit navDate must center window start');
  assert.equal(winNav.to, navT + sec3M / 2, 'Explicit navDate must center window end');

  // 4. Boundary validation: deep link near start
  win.state.navDate = '2025-01-05';
  const winNavStart = win.visibleWindow();
  assert.equal(winNavStart.from, dStart, 'Near start must clamp to dataStart');
  assert.equal(winNavStart.to, dStart + sec3M, 'Near start must maintain range duration');

  // Boundary validation: deep link near end
  win.state.navDate = '2026-11-02';
  const winNavEnd = win.visibleWindow();
  assert.equal(winNavEnd.to, dEnd, 'Near end must clamp to dataEnd');
  assert.equal(winNavEnd.from, dEnd - sec3M, 'Near end must maintain range duration');

  // 5. Short ranges: data span shorter than range duration
  const shortNights = nights.slice(0, 10);
  chartCtx.DATA.nights = shortNights;
  const shortStart = win.dataStart();
  const shortEnd = win.dataEnd();
  win.state.range = '3M';
  win.state.navDate = null;
  win.state.selDate = null;
  const winShort = win.visibleWindow();
  assert.equal(winShort.from, shortStart, 'Short range must clamp from to dataStart');
  assert.equal(winShort.to, shortEnd, 'Short range must clamp to to dataEnd');
});

test('inspector computes temperature baselines and chart range stats in °C and renders °F (no +32 on spreads or delta)', () => {
  const daily = { tmax_c: {}, t_range_c: {} };
  // 28 prior days ending 2026-07-14: alternating 20°C and 24°C -> median 22°C, MAD 2°C, rsd = 2.9652°C
  // t_range_c: alternating 8°C and 12°C -> median 10°C, MAD 2°C, rsd = 2.9652°C
  for (let i = 1; i <= 28; i++) {
    const dt = new Date(Date.UTC(2026, 6, 15 - i)).toISOString().slice(0, 10);
    daily.tmax_c[dt] = i % 2 ? 20 : 24;
    daily.t_range_c[dt] = i % 2 ? 8 : 12;
  }
  daily.tmax_c['2026-07-15'] = 30;     // 86.0 °F; z = (30 - 22) / (1.4826 * 2) = +2.70
  daily.t_range_c['2026-07-15'] = 15;  // 27.0 °F (delta: NO +32); z = (15 - 10) / (1.4826 * 2) = +1.69

  const defs = [
    { id: 'tmax_c', label: 'Outdoor max temp', unit: '°C', group: 'Environment', grain: 'day', digits: 1, method: 'ERA5', coverage: { min: '2026-06-17', max: '2026-07-15', n: 29 } },
    { id: 't_range_c', label: 'Temperature swing (day)', unit: '°C', group: 'Environment', grain: 'day', digits: 1, method: 'ERA5', coverage: { min: '2026-06-17', max: '2026-07-15', n: 29 } },
  ];
  const ctx = setupTestContext({
    DEFS: defs,
    DX: { defs, daily },
    dval: (id, date) => (daily[id] && daily[id][date] != null ? daily[id][date] : null),
    state: { range: '3M', source: 'tmax_c', selected: '2026-07-15', cx: { mode: 'anom' } },
    lastStats: { n: 29, cov: 100, med: 22, q1: 20, q3: 24, rsd: 2.9652, slope: -2.0, slopeUnit: '/30d', tau: -0.25 },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'shared/core.js'), 'utf8'), ctx);

  // Absolute temperature metric
  ctx.openMetricInspector('tmax_c', '2026-07-15');
  let html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Units: °F/);
  assert.match(html, /86\.0 °F/, 'observation converted to °F');
  assert.match(html, /71\.6 °F/, 'rolling median 22°C -> 71.6 °F');
  assert.match(html, /Robust SD \(1\.4826·MAD\)<\/dt><dd>5\.3<\/dd>/, 'MAD 2°C -> rsd 2.9652°C -> 5.3 °F (no +32)');
  assert.match(html, /71\.6 \[68\.0–75\.2\]/, 'Chart range median [IQR] converted to °F');
  assert.match(html, /<dt>Robust SD<\/dt><dd>5\.3<\/dd>/, 'Chart range Robust SD scaled by 9/5 (no +32)');
  assert.match(html, /-3\.6\/30d/, 'Theil-Sen slope -2.0°C/30d -> -3.6/30d (no +32)');
  assert.doesNotMatch(html, /°C/);
  ctx.closeInspector();

  // Delta temperature metric
  ctx.state.source = 't_range_c';
  ctx.lastStats = { n: 29, cov: 100, med: 10, q1: 8, q3: 12, rsd: 2.9652, slope: 1.0, slopeUnit: '/30d', tau: 0.15 };
  ctx.openMetricInspector('t_range_c', '2026-07-15');
  html = ctx.document.getElementById('metricInspector').innerHTML;
  assert.match(html, /Units: °F/);
  assert.match(html, /27\.0 °F/, 'delta 15°C -> 27.0 °F (no +32)');
  assert.match(html, /18\.0 °F/, 'delta median 10°C -> 18.0 °F (no +32)');
  assert.match(html, /18\.0 \[14\.4–21\.6\]/, 'delta IQR converted without +32');
  assert.match(html, /\+1\.8\/30d/, 'delta slope scaled by 9/5');
  assert.doesNotMatch(html, /°C/);
  ctx.closeInspector();

  // Stored °C data remained unmutated
  assert.equal(daily.tmax_c['2026-07-15'], 30);
  assert.equal(defs[0].unit, '°C');
});

test('inspector "Raw unrounded" keeps the converted precision and names the unit', () => {
  const day = '2026-07-15';
  const daily = { tmin_c: { [day]: 20.01 }, tmax_c: { [day]: 35.3 }, t_range_c: { [day]: 12.9 }, rhr: { [day]: 52 }, adi: { [day]: 0.3 } };
  const cov = { min: day, max: day, n: 1 };
  const defs = [
    { id: 'tmin_c', label: 'Outdoor min temp', unit: '°C', group: 'Environment', grain: 'day', digits: 1, method: 'ERA5', coverage: cov },
    { id: 'tmax_c', label: 'Outdoor max temp', unit: '°C', group: 'Environment', grain: 'day', digits: 1, method: 'ERA5', coverage: cov },
    { id: 't_range_c', label: 'Temperature swing (day)', unit: '°C', group: 'Environment', grain: 'day', digits: 1, method: 'ERA5', coverage: cov },
    { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Autonomic', grain: 'night', digits: 0, method: 'Garmin', coverage: cov },
    { id: 'adi', label: 'Autonomic deviation index', unit: '', group: 'Autonomic', grain: 'night', digits: 2, method: 'Composite', coverage: cov },
  ];
  const ctx = setupTestContext({
    DEFS: defs,
    DX: { defs, daily },
    dval: (id, date) => (daily[id] && daily[id][date] != null ? daily[id][date] : null),
    state: { range: '3M', source: 'rhr', selected: day, cx: { mode: 'anom' } },
    lastStats: null,
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'shared/core.js'), 'utf8'), ctx);
  const raw = id => {
    ctx.openMetricInspector(id, day);
    const html = ctx.document.getElementById('metricInspector').innerHTML;
    ctx.closeInspector();
    const m = html.match(/<dt>Raw unrounded<\/dt><dd>([^<]*)<\/dd>/);
    return m ? m[1] : null;
  };
  assert.equal(raw('tmin_c'), '68.018 °F', '20.01 °C is 68.018 °F: three decimals, not rounded to two');
  assert.equal(raw('tmax_c'), '95.54 °F', 'float noise of the conversion is not printed');
  assert.equal(raw('t_range_c'), '23.22 °F', 'a delta takes no +32');
  assert.equal(raw('rhr'), '52 bpm');
  assert.equal(raw('adi'), '0.3', 'no unit, no trailing space');
});
