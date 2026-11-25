// Noteworthy findings Review UI tests. Synthetic DOM wiring, annotation persistence,
// stale/conflict behaviour, keyboard/focus affordances - no personal data, no server needed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const PANEL_SRC = path.join(__dirname, 'review', 'noteworthy_panel.js');
const STAGE_SRC = fs.readFileSync(path.join(__dirname, 'review', 'stage.js'), 'utf8');
const BOOT_SRC = fs.readFileSync(path.join(__dirname, 'review', 'boot.js'), 'utf8');
const INDEX_SRC = fs.readFileSync(path.join(__dirname, 'review', 'index.html'), 'utf8');
const ENGINE_SRC = path.join(__dirname, 'noteworthy.js');

// ------------------------------------------------------------------ mini DOM
function createDOM() {
  let activeElement = null;
  const elementsById = new Map();

  function matches(n, sel) {
    if (!sel || n.tagName === '#TEXT') return false;
    const parts = sel.trim().split(/\s+/);
    const leaf = parts[parts.length - 1];
    const tagMatch = leaf.match(/^([a-z0-9]+)/i);
    if (tagMatch && n.tagName !== tagMatch[1].toUpperCase()) return false;
    const idMatch = leaf.match(/#([a-z0-9_-]+)/i);
    if (idMatch && n.id !== idMatch[1]) return false;
    for (const cm of [...leaf.matchAll(/\.([a-z0-9_-]+)/gi)]) {
      if (!n.classList.contains(cm[1])) return false;
    }
    for (const am of [...leaf.matchAll(/\[([a-z0-9_-]+)(?:[*^$]?="?([^"\]]*)"?)?\]/gi)]) {
      if (!n.hasAttribute(am[1])) return false;
      if (am[2] !== undefined && am[2] !== '' && n.getAttribute(am[1]) !== am[2]) return false;
    }
    return true;
  }

  // Void tags never get children pushed onto the parse stack.
const VOID_TAGS = new Set(['BR', 'HR', 'IMG', 'INPUT', 'META', 'LINK', 'SOURCE', 'WBR']);
const decodeEnt = s => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');

function makeElement(tag) {
    const tagName = tag.toUpperCase();
    const children = [];
    const attributes = new Map();
    const classSet = new Set();
    const listeners = new Map();
    const el = {
      tagName, id: '', className: '', dataset: {}, style: {}, inert: false, disabled: false,
      hidden: false, value: '', parentElement: null,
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
        if (k === 'id') { el.id = String(v); elementsById.set(el.id, el); }
        if (k === 'class') {
          el.className = String(v); classSet.clear();
          String(v).split(/\s+/).filter(Boolean).forEach(c => classSet.add(c));
        }
        if (k === 'disabled') el.disabled = true;
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          el.dataset[camel] = String(v);
        }
      },
      getAttribute(k) { return attributes.has(k) ? attributes.get(k) : null; },
      hasAttribute(k) { return attributes.has(k); },
      removeAttribute(k) { attributes.delete(k); },
      appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        children.push(child); child.parentElement = el; return child;
      },
      removeChild(child) {
        const i = children.indexOf(child);
        if (i >= 0) children.splice(i, 1);
        child.parentElement = null; return child;
      },
      contains(node) { return node === el || children.some(c => c.contains(node)); },
      get isConnected() { let cur = el; while (cur) { if (cur === doc.body) return true; cur = cur.parentElement; } return false; },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener(type, fn) { const a = listeners.get(type); if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } },
      dispatchEvent(event) {
        if (!event.target) event.target = el;
        if (event.type === 'click' && el.disabled) return false;
        for (const fn of listeners.get(event.type) || []) fn(event);
        if (event.bubbles && el.parentElement) el.parentElement.dispatchEvent(event);
        return !event.defaultPrevented;
      },
      click() { el.dispatchEvent({ type: 'click', bubbles: true, cancelable: true, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } }); },
      focus() { activeElement = el; },
      blur() { if (activeElement === el) activeElement = doc.body; },
      _text: '',
      get textContent() { return (this._text || '') + children.map(c => c.textContent).join(''); },
      set textContent(v) { this._text = String(v); children.length = 0; },
      _html: '',
      get innerHTML() { return this._html || ''; },
      set innerHTML(html) {
        if (activeElement !== el && el.contains(activeElement)) activeElement = doc.body;
        this._html = String(html); children.length = 0;
        // Stack-based mini parser: handles nested same-tag elements (regex pairing cannot).
        const stack = [el];
        const tagRe = /<\/?([a-z0-9_-]+)((?:"[^"]*"|[^>])*)>/gi;
        let m, last = 0;
        const addText = (from, to, parent) => {
          if (to > from) {
            const raw = this._html.slice(from, to);
            if (raw.trim()) {
              parent.appendChild({ tagName: '#TEXT', textContent: decodeEnt(raw), parentElement: null, children: [], contains: () => false });
            }
          }
        };
        while ((m = tagRe.exec(this._html)) !== null) {
          addText(last, m.index, stack[stack.length - 1]);
          last = m.index + m[0].length;
          const full = m[0], rawName = m[1];
          let attrs = m[2] || '';
          if (full.startsWith('</')) {
            const name = rawName.toUpperCase();
            while (stack.length > 1) { const top = stack.pop(); if (top.tagName === name) break; }
            continue;
          }
          const selfClosing = /\/\s*$/.test(attrs);
          attrs = attrs.replace(/\/\s*$/, '');
          const node = makeElement(rawName);
          const attrRe = /([a-z0-9_-]+)(?:="([^"]*)")?/gi;
          let am;
          while ((am = attrRe.exec(attrs)) !== null) node.setAttribute(am[1], am[2] ?? '');
          stack[stack.length - 1].appendChild(node);
          if (!selfClosing && !VOID_TAGS.has(node.tagName)) stack.push(node);
        }
        addText(last, this._html.length, stack[stack.length - 1]);
      },
      querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const out = [];
        (function walk(node) {
          node.children.forEach(c => { if (matches(c, sel)) out.push(c); walk(c); });
        })(el);
        return out;
      }
    };
    return el;
  }

  const doc = {
    createElement: makeElement,
    body: makeElement('body'),
    documentElement: { scrollWidth: 390, clientWidth: 390 },
    get activeElement() { return activeElement || doc.body; },
    readyState: 'complete',
    getElementById(id) { return elementsById.has(id) ? elementsById.get(id) : doc.body.querySelector('#' + id); },
    querySelector(sel) { return doc.body.querySelector(sel); },
    querySelectorAll(sel) { return doc.body.querySelectorAll(sel); },
    addEventListener() {}, removeEventListener() {}
  };
  activeElement = doc.body;
  const win = {
    document: doc, innerWidth: 390, innerHeight: 844,
    location: { href: 'http://127.0.0.1:8000/review', search: '' },
    addEventListener() {}, removeEventListener() {}
  };
  return { doc, win };
}

// ------------------------------------------------------------------ synthetic contract engine
// Implements the engine contract for UI tests. The real prototype/noteworthy.js is
// exercised separately; this one is deterministic and covers all four categories.
function nwCandidates() {
  // evidence_key is the bounded canonical JSON object (exact fingerprint, never re-hashed by the UI).
  return [
    {
      id: 'noteworthy-v1|unusual|x_rhr|2026-11-07|', rule_version: 'noteworthy-v1', category: 'unusual',
      metric: 'x_rhr', label: 'Resting HR', title: 'Resting HR · unusual', start: '2026-11-07', end: '2026-11-07',
      reason: '55 bpm sits far above the strictly prior 28-day baseline (n=28).',
      limitations: ['Personal wearable estimate, not a diagnosis.', 'Single-night deviation.'],
      evidence: {
        value: 55, z: 3.4,
        baseline: { start: '2026-10-10', end: '2026-11-06', n: 28, days: 28, median: 48.2, mad: 1.9, scale: 2.8, status: 'ok' },
        baseline_points: Array.from({ length: 28 }, (_, i) => ['2026-10-' + String(10 + i).padStart(2, '0'), 48 + (i % 3)])
      },
      evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_rhr', unit: 'bpm', grain: 'night', evidence: { value: 55, z: 3.4 } },
      finding: null
    },
    {
      id: 'noteworthy-v1|unusual|x_rhr|2026-11-04|', rule_version: 'noteworthy-v1', category: 'unusual',
      metric: 'x_rhr', label: 'Resting HR', title: 'Resting HR · unusual', start: '2026-11-04', end: '2026-11-04',
      reason: '54 bpm sits far above the strictly prior 28-day baseline (n=28).',
      limitations: ['Personal wearable estimate, not a diagnosis.'],
      evidence: { value: 54, z: 3.1, baseline: { start: '2026-10-07', end: '2026-11-03', n: 28, days: 28, median: 47.9, mad: 1.8, scale: 2.7, status: 'ok' }, baseline_points: [] },
      evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_rhr', unit: 'bpm', grain: 'night', evidence: { value: 54, z: 3.1 } },
      finding: null
    },
    {
      id: 'noteworthy-v1|sustained|x_sleep_h|2026-11-05|', rule_version: 'noteworthy-v1', category: 'sustained',
      metric: 'x_sleep_h', label: 'Sleep duration', title: 'Sleep duration · sustained', start: '2026-11-05', end: '2026-11-07',
      reason: 'Three consecutive nights above the prior baseline.',
      limitations: ['Wrist estimate, not EEG.'],
      evidence: {
        direction: 'below', length: 3,
        days: [
          { date: '2026-11-05', value: 5.1, z: -2.4, baseline: { start: '2026-10-08', end: '2026-11-04', n: 28, days: 28, median: 6.8 } },
          { date: '2026-11-06', value: 5.0, z: -2.2, baseline: { start: '2026-10-09', end: '2026-11-05', n: 28, days: 28, median: 6.9 } },
          { date: '2026-11-07', value: 5.2, z: -2.5, baseline: { start: '2026-10-10', end: '2026-11-06', n: 28, days: 28, median: 6.8 } }
        ]
      },
      evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_sleep_h', unit: 'h', evidence: { direction: 'below', length: 3 } },
      finding: null
    },
    {
      id: 'noteworthy-v1|association|x_rhr|2026-11-07|x_steps', rule_version: 'noteworthy-v1', category: 'association',
      metric: 'x_rhr', label: 'Resting HR', title: 'Steps ↔ Resting HR · association', start: '2026-08-11', end: '2026-11-07',
      reason: 'Steps on day D move with resting HR on D+1 across the scanned window.',
      limitations: ['Exploratory hypothesis, not cause.'],
      evidence: { x: 'x_steps', y: 'x_rhr', lag: 1, rho: 0.42, n: 88, neff: 31, q: 0.06, mode: 'anom', win: 'all', period: { start: '2026-08-11', end: '2026-11-07' } },
      evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_rhr', x: 'x_steps', evidence: { rho: 0.42, q: 0.06 } },
      finding: { x: 'x_steps', y: 'x_rhr', lag: 1, mode: 'anom', win: 'all', rho: 0.42, n: 88, neff: 31, p: 0.012, q: 0.06, status: 'ok', m: 2, method: 'spear_lag_bh', date: '2026-11-07', sx: { key: 'x_steps', label: 'Steps', grain: 'day' }, sy: { key: 'x_rhr', label: 'Resting HR', grain: 'night' } }
    },
    {
      id: 'noteworthy-v1|coverage|x_spo2_avg|2026-11-07|', rule_version: 'noteworthy-v1', category: 'coverage',
      metric: 'x_spo2_avg', label: 'SpO2 average', title: 'SpO2 average · coverage', start: '2026-10-10', end: '2026-11-07',
      reason: 'Only 9 of the last 28 nights have SpO2 data, down from 26 of 28 in the previous window.',
      limitations: ['Missing observations are unknown, not normal.'],
      evidence: {
        recent: { start: '2026-10-11', end: '2026-11-07', n: 9, days: 28 },
        previous: { start: '2026-09-13', end: '2026-10-10', n: 26, days: 28 },
        change: -17
      },
      evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_spo2_avg', evidence: { recent: 9, previous: 26 } },
      finding: null
    }
  ];
}

function nwCategories(cands) {
  const cats = ['unusual', 'sustained', 'association', 'coverage'];
  return cats.map(category => ({
    category,
    count: cands.filter(c => c.category === category).length,
    reason: category === 'coverage'
      ? 'No coverage gaps: every selected metric has at least 14 of 28 prior days.'
      : category === 'sustained'
        ? 'No eligible sustained runs: needs three consecutive same-direction deviations.'
        : 'No eligible values: requires finite data, at least 14 of 28 prior days and nonzero MAD.',
    excluded: category === 'unusual' ? { sparse: 3, zero_mad: 1, missing: 40, unsupported: 2 } : {}
  }));
}

function syntheticEngine(log, opts = {}) {
  const cands = opts.candidates || nwCandidates();
  return {
    // opts.generate lets tests make generation async or throw to exercise UI states.
    generate(input) {
      log.push({
        fn: 'generate',
        end: input.end,
        defs: input.defs,
        daily: input.daily,
        scan: input.scan && {
          outcome: input.scan.outcome, mode: input.scan.mode, win: input.scan.win,
          m: input.scan.m, excluded: input.scan.excluded, skipped: input.scan.skipped,
          rows: input.scan.rows, pairs: input.scan.pairs,
          pairShape: input.scan.pairs && input.scan.pairs.map(p => Object.keys(p).sort().join(',')),
          dates: input.scan.dates, series: input.scan.series === null ? null : 'SER'
        }
      });
      const r = {
        rule_version: 'noteworthy-v1', start: '2026-10-09', end: input.end,
        candidates: cands, categories: nwCategories(cands),
        policy: 'Grouped by observation type; newest first, then deviation magnitude. Not clinical importance.'
      };
      return opts.generate ? opts.generate(input, r) : r;
    },
    select(cands, o = {}) {
      log.push({ fn: 'select', count: cands.length, perMetric: o.perMetric, limit: o.limit });
      const perMetric = o.perMetric == null ? 1 : o.perMetric;
      const limit = o.limit == null ? 12 : o.limit;
      const seen = new Map(); const out = [];
      for (const c of cands) {
        const k = c.category + '~' + c.metric;
        if ((seen.get(k) || 0) >= perMetric) continue;
        seen.set(k, (seen.get(k) || 0) + 1);
        out.push(c);
      }
      return out.slice(0, limit);
    },
    reconcile(cands, annotations) {
      // Contract: exact canonical evidence_key match (deep), not reference identity — annotations
      // come back from the server as fresh JSON objects.
      const current = cands.map(c => ({
        candidate: c,
        annotation: annotations.find(a => a.id === c.id &&
          JSON.stringify(a.evidence_key) === JSON.stringify(c.evidence_key) &&
          a.rule_version === c.rule_version) || null
      }));
      const matched = new Set(current.filter(p => p.annotation).map(p => p.annotation));
      return { current, stale: annotations.filter(a => !matched.has(a)) };
    },
    annotationBody(candidate, previous, changes) {
      const ch = changes || {};
      return {
        id: candidate.id, evidence_key: candidate.evidence_key, rule_version: candidate.rule_version,
        category: candidate.category, metric: candidate.metric, start: candidate.start, end: candidate.end,
        title: candidate.title,
        bookmarked: 'bookmarked' in ch ? !!ch.bookmarked : !!(previous && previous.bookmarked),
        dismissed: 'dismissed' in ch ? !!ch.dismissed : !!(previous && previous.dismissed),
        note: 'note' in ch ? String(ch.note) : String((previous && previous.note) || ''),
        revision: previous && previous.revision != null ? previous.revision : 0
      };
    }
  };
}

// ------------------------------------------------------------------ fetch stub
function makeFetch(handler) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', headers: Object.assign({}, opts.headers), body: opts.body ? JSON.parse(opts.body) : null });
    const r = handler(url, opts, calls);
    if (r instanceof Error) throw r;
    return { ok: r.status >= 200 && r.status < 300, status: r.status, json: async () => r.json };
  };
  fn.calls = calls;
  return fn;
}

// ------------------------------------------------------------------ context
function setupContext(overrides = {}) {
  const { doc, win } = createDOM();
  const log = [];
  const ctx = {
    document: doc, window: win,
    state: { selected: '2026-11-08', view: 'night', cx: { x: 'x_steps', y: 'x_rhr', lag: 1, mode: 'anom', win: 'all', dir: 'y' } },
    lastNight: '2026-11-08',
    SERIES: [
      { key: 'x_rhr', label: 'Resting HR', unit: 'bpm', group: 'Truth', grain: 'night' },
      { key: 'x_steps', label: 'Steps', unit: 'n', group: 'Movement', grain: 'day' },
      { key: 'x_sleep_h', label: 'Sleep duration', unit: 'h', group: 'Sleep', grain: 'night' },
      { key: 'x_spo2_avg', label: 'SpO2 average', unit: '%', group: 'Truth', grain: 'night' }
    ],
    DEFS: [
      { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Truth', grain: 'night', coverage: { n: 90 } },
      { id: 'sleep_h', label: 'Sleep duration', unit: 'h', group: 'Sleep', grain: 'night', coverage: { n: 90 } }
    ],
    DX: { defs: [], daily: { rhr: {}, sleep_h: {} }, flags: {}, findings: [] },
    SCAN_CALLS: [],
    SPEAR_CALLS: [],
    scan(yk, mode, win) {
      ctx.SCAN_CALLS.push({ yk, mode, win });
      return {
        rows: [
          { x: 'x_steps', y: yk, lag: 1, rho: 0.42, n: 88, neff: 31, p: 0.012, q: 0.06, status: 'ok' },
          { x: 'x_sleep_h', y: yk, lag: 0, rho: 0.31, n: 88, neff: 40, p: 0.04, q: 0.12, status: 'ok' },
          { x: 'x_deep_pct', y: yk, lag: 2, rho: 0.5, n: 88, neff: 5, p: 0.01, q: 0.05, status: 'ok' },
          { x: 'x_hrv_cv7', y: yk, lag: 1, rho: 0.4, n: 30, neff: 20, p: 0.03, q: 0.07, status: 'autocorr_unavailable' }
        ],
        m: 4, excluded: 5, skipped: 7
      };
    },
    spearLag(xk, yk, lag, mode, win) {
      ctx.SPEAR_CALLS.push({ xk, yk, lag, mode, win });
      return { idx: [3, 4, 5], xs: [1, 2, 3], ys: [2, 4, 6], n: 3, rho: 0.5, neff: 2, p: 0.2, status: 'ok' };
    },
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    fmt: (v, d = 1) => (v == null || Number.isNaN(Number(v)) ? '—' : Number(v).toFixed(d)),
    sgn: (v, d = 1) => (v == null ? '—' : (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(d)),
    fmtP: p => (p == null ? '—' : p < 0.001 ? p.toExponential(1) : p.toFixed(3)),
    groupedOptions: sel => ctx.SERIES.map(s => `<option value="${s.key}" ${s.key === sel ? 'selected' : ''}>${s.label}</option>`).join(''),
    openMetricInspector: (metric, date, options) => log.push({ fn: 'openMetricInspector', metric, date, options }),
    openFindingInspector: (finding, options) => log.push({ fn: 'openFindingInspector', finding, options }),
    __log: log
  };
  ctx.SER = Object.fromEntries(ctx.SERIES.map(s => [s.key, s]));
  ctx.ALL_DATES = Array.from({ length: 90 }, (_, i) => new Date(Date.UTC(2026, 7, 11 + i)).toISOString().slice(0, 10));
  Object.assign(ctx, overrides);
  // window properties (Noteworthy, CONSTELLATION_SERVED, fetch...) go on the context window, not the root.
  if (overrides.win) Object.assign(ctx.window, overrides.win);
  ctx.globalThis = ctx; ctx.global = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(PANEL_SRC, 'utf8'), ctx);
  return ctx;
}

function mountPanel(ctx) {
  const root = ctx.document.createElement('div');
  root.innerHTML = ctx.noteworthyPanel();
  ctx.document.body.appendChild(root);
  ctx.wireNoteworthy(root);
  return root;
}

const flush = () => new Promise(r => setTimeout(r, 0));

// ================================================================== tests
test('idle panel renders generate controls with current correlate defaults and honest unserved persistence notice', () => {
  const ctx = setupContext();
  const root = mountPanel(ctx);
  const panel = root.querySelector('#noteworthy');
  assert.ok(panel, 'panel container exists');
  const html = root.innerHTML; // raw source of the mounted panel (parsed children keep no raw html)
  assert.match(html, /Noteworthy findings/i);

  const gen = root.querySelector('#nwGenerate');
  assert.ok(gen, 'generate button exists');
  assert.equal(gen.tagName, 'BUTTON');
  assert.equal(gen.getAttribute('type'), 'button');
  assert.ok(!gen.disabled, 'generate enabled when idle');

  const outcome = root.querySelector('#nwOutcome');
  assert.ok(outcome, 'outcome select exists');
  assert.match(html, /value="x_rhr"[^>]*selected|selected[^>]*value="x_rhr"/, 'defaults to current correlate outcome y');
  assert.match(html, /value="anom"[^>]*selected|selected[^>]*value="anom"/, 'defaults to current values mode');
  assert.match(html, /value="all"[^>]*selected|selected[^>]*value="all"/, 'defaults to current window');
  assert.ok(!html.includes('nw-item'), 'no findings shown before generation');

  // Persistence honestly unavailable without the served page.
  assert.match(html, /server/i, 'unserved page says the annotations server is required');

  const status = root.querySelector('#nwStatus');
  assert.ok(status, 'status region exists');
  assert.equal(status.getAttribute('role'), 'status');
  assert.equal(status.getAttribute('aria-live'), 'polite');

  // No engine wired yet, no computation happened.
  assert.equal(ctx.SCAN_CALLS.length, 0);
  assert.equal(ctx.SPEAR_CALLS.length, 0);
});

test('feed is wired into all three review view modes, boot marks it stale on logbook edits, and assets are included', () => {
  const stageCount = (STAGE_SRC.match(/\$\{noteworthyPanel\(\)\}/g) || []).length;
  assert.ok(stageCount >= 3, `panel inserted in stage for all view modes (found ${stageCount})`);
  const wireCount = (STAGE_SRC.match(/wireNoteworthy\(/g) || []).length;
  assert.ok(wireCount >= 3, `panel wired in all view modes (found ${wireCount})`);
  assert.match(INDEX_SRC, /noteworthy_panel\.css/, 'stylesheet included');
  assert.match(INDEX_SRC, /noteworthy_panel\.js/, 'script included');
  assert.match(BOOT_SRC, /onLogbookChange\(\(\) => \{[^}]*markNoteworthyStale/, 'boot registers a logbook-change staleness callback');
});

// ------------------------------------------------------------------ generation flow (batch B)
test('generate: one explicit scan of the selected outcome, eligibility-filtered pairs with dates+series attached, snapshot cached and rendered', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const engine = syntheticEngine(log, { generate: (input, r) => new Promise(res => setTimeout(() => res(r), 5)) });
  Object.assign(ctx.window, { Noteworthy: engine });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();

  // Mid-flight: disabled with honest status, nothing presented as a result yet.
  assert.ok(root.querySelector('#nwGenerate').disabled, 'generate disabled while running');
  assert.match(root.querySelector('#nwGenerate').textContent, /generating/i);
  assert.match(root.querySelector('#nwStatus').textContent, /generating/i);
  assert.equal(root.querySelectorAll('.nw-item').length, 0, 'no findings shown mid-generation');

  await new Promise(r => setTimeout(r, 15));

  const g = log.find(e => e.fn === 'generate');
  assert.ok(g, 'engine.generate called');
  assert.equal(g.end, '2026-11-08', 'end = lastNight');
  assert.strictEqual(g.defs, ctx.DEFS, 'defs passed through');
  assert.strictEqual(g.daily, ctx.DX.daily, 'cached approved DX daily passed through');
  assert.equal(ctx.SCAN_CALLS.length, 1, 'scan() called exactly once');
  assert.deepEqual(ctx.SCAN_CALLS[0], { yk: 'x_rhr', mode: 'anom', win: 'all' }, 'scan is for the one chosen outcome, never all outcomes');
  assert.equal(g.scan.outcome, 'x_rhr');
  assert.equal(g.scan.mode, 'anom');
  assert.equal(g.scan.win, 'all');
  assert.equal(g.scan.m, 4, 'scan m passed through');
  assert.equal(g.scan.excluded, 5, 'scan excluded passed through');
  assert.equal(g.scan.skipped, 7, 'scan skipped passed through');
  assert.equal(g.scan.rows.length, 4, 'full scan rows passed through; engine applies its own exclusions/BH (no re-BH in UI)');
  assert.equal(g.scan.pairs.length, 1, 'pairs computed only for eligible rows');
  assert.deepEqual(g.scan.pairShape[0].split(','), ['idx', 'lag', 'x', 'xs', 'y', 'ys'], 'pair shape {x,y,lag,idx,xs,ys}');
  assert.strictEqual(g.scan.dates, ctx.ALL_DATES, 'scan.dates = ALL_DATES attached');
  assert.equal(g.scan.series, 'SER', 'scan.series = SER attached');
  assert.equal(ctx.SPEAR_CALLS.length, 1, 'spearLag computed once per eligible row only');
  assert.deepEqual(ctx.SPEAR_CALLS[0], { xk: 'x_steps', yk: 'x_rhr', lag: 1, mode: 'anom', win: 'all' });
  assert.ok(!ctx.SPEAR_CALLS.some(c => c.xk === 'x_sleep_h'), 'q=0.12 row gets no pairs (conservative effective-N/q gate explained in UI)');
  assert.ok(!ctx.SPEAR_CALLS.some(c => c.xk === 'x_deep_pct'), 'neff=5 row gets no pairs');
  assert.ok(!ctx.SPEAR_CALLS.some(c => c.xk === 'x_hrv_cv7'), 'non-ok status row gets no pairs');

  const sel = log.find(e => e.fn === 'select');
  assert.equal(sel.perMetric, 1, 'default perMetric 1');
  assert.equal(sel.limit, 12, 'default limit 12');

  const panelNow = () => root.querySelector('#noteworthy');
  assert.equal(root.querySelectorAll('.nw-item').length, 4, 'bounded default list (one per category~metric; second unusual variant awaits Show more)');
  assert.equal(root.querySelectorAll('.nw-cat').length, 4, 'four category summaries');
  assert.match(panelNow().innerHTML, /Snapshot 2026-11-08/, 'snapshot line shows end date');
  assert.match(panelNow().innerHTML, /Resting HR/, 'snapshot line shows chosen outcome label');
  assert.match(panelNow().innerHTML, /Not clinical importance/, 'grouping policy shown verbatim');
  assert.match(root.querySelector('#nwStatus').textContent, /generated/i, 'aria-live status announces completion');
  assert.ok(!root.querySelector('#nwGenerate').disabled, 're-enabled after completion');
  assert.match(root.querySelector('#nwGenerate').textContent, /refresh findings/i, 'button becomes Refresh findings');
});

test('stage rerender never regenerates; correlate drift and explicit logbook staleness each show a refresh banner, never auto-regen', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log) });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush();
  assert.equal(log.filter(e => e.fn === 'generate').length, 1);
  assert.equal(ctx.SCAN_CALLS.length, 1);

  // Stage rerender rebuilds the DOM from the cached snapshot: no new engine calls.
  const root2 = ctx.document.createElement('div');
  root2.innerHTML = ctx.noteworthyPanel();
  assert.equal(log.filter(e => e.fn === 'generate').length, 1, 'no regeneration on stage rerender');
  assert.equal(ctx.SCAN_CALLS.length, 1);
  assert.equal(root2.querySelectorAll('.nw-item').length, 4, 'cached snapshot still rendered after rerender');
  assert.ok(!root2.innerHTML.includes('nw-stale-banner'), 'no stale banner when config still matches');

  // Correlate config changed after generation -> refresh-stale banner, still no regen.
  ctx.state.cx.win = '90';
  const root3 = ctx.document.createElement('div');
  root3.innerHTML = ctx.noteworthyPanel();
  assert.equal(log.filter(e => e.fn === 'generate').length, 1, 'banner does not regenerate');
  assert.ok(root3.querySelector('.nw-stale-banner'), 'drift banner shown');
  assert.match(root3.innerHTML, /changed since this snapshot/i);
  assert.equal(root3.querySelectorAll('.nw-item').length, 4, 'snapshot stays visible under the banner');

  // Explicit invalidation (the boot.js logbook-edit callback).
  ctx.markNoteworthyStale('Logbook edited after this snapshot');
  assert.match(root.querySelector('#noteworthy').innerHTML, /Logbook edited after this snapshot/, 'stale reason rendered on the wired root');
  assert.equal(log.filter(e => e.fn === 'generate').length, 1, 'marking stale never auto-regenerates');
});

test('logbook staleness before any snapshot invents nothing: no banner, no Refresh-now, no auto-generation', async () => {
  const ctx = setupContext();
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log) });
  const root = mountPanel(ctx);
  await flush();
  ctx.markNoteworthyStale('Logbook edited after this snapshot — Refresh so evidence matches the current logbook.');
  const html = root.querySelector('#noteworthy').innerHTML;
  assert.ok(root.querySelector('.nw-idle'), 'panel is still honestly idle');
  assert.ok(!root.querySelector('.nw-stale-banner'), 'no stale banner before a result exists');
  assert.ok(!html.includes('Refresh now'), 'no Refresh-now affordance invented');
  assert.ok(!root.querySelector('[data-act="regen"]'), 'no regen button without a snapshot');
  assert.equal(ctx.__log.filter(e => e.fn === 'generate').length, 0, 'staleness never generates automatically');
  assert.equal(ctx.SCAN_CALLS.length, 0, 'no scan either');
  // Post-generation staleness must keep working: edit after Generate still warns.
  root.querySelector('#nwGenerate').click();
  await flush();
  ctx.markNoteworthyStale('Logbook edited again');
  assert.ok(root.querySelector('.nw-stale-banner'), 'stale banner still shown after a real snapshot exists');
  assert.match(root.querySelector('.nw-stale-banner').textContent, /Logbook edited again/);
});

test('engine failure is honest: explicit error, previous snapshot retained, button re-enabled', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  let fail = false;
  const engine = syntheticEngine(log, { generate: (input, r) => { if (fail) throw new Error('engine exploded'); return r; } });
  Object.assign(ctx.window, { Noteworthy: engine });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 4);

  fail = true;
  root.querySelector('#nwGenerate').click();
  await flush();
  const panelHtml = root.querySelector('#noteworthy').innerHTML;
  assert.match(panelHtml, /Not generated/i, 'error is explicit, not silent');
  assert.match(panelHtml, /engine exploded/, 'error carries the engine message');
  assert.equal(root.querySelectorAll('.nw-item').length, 4, 'previous snapshot stays visible after failure');
  assert.ok(!root.querySelector('#nwGenerate').disabled, 'generate re-enabled after failure');
});

// ------------------------------------------------------------------ annotation persistence (batch C)
test('annotation persistence: paginated load, exact-evidence_key POST with header, read-after-write before saved', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const cands = nwCandidates();
  const ann1 = {
    id: cands[4].id, evidence_key: cands[4].evidence_key, rule_version: 'noteworthy-v1',
    category: cands[4].category, metric: cands[4].metric, start: cands[4].start, end: cands[4].end,
    title: cands[4].title, bookmarked: true, dismissed: false, note: 'watch spo2', revision: 3
  };
  const server = [ann1];
  const fetchStub = makeFetch((url, opts) => {
    const method = opts.method || 'GET';
    if (method === 'GET') {
      // Page 1: single annotation + cursor; page 2 (cursor=p2): empty, null cursor.
      if (url.includes('cursor=p2')) return { status: 200, json: { annotations: server.slice(1), next_cursor: null } };
      return { status: 200, json: { annotations: server.slice(0, 1), next_cursor: 'p2' } };
    }
    const b = JSON.parse(opts.body);
    const doc = Object.assign({}, b, { revision: (b.revision || 0) + 1 });
    const i = server.findIndex(a => a.id === doc.id);
    if (i >= 0) server[i] = doc; else server.push(doc);
    return { status: 200, json: { annotation: doc } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  const gets = () => fetchStub.calls.filter(c => !c.method || c.method === 'GET');
  assert.equal(gets().length, 2, 'pagination followed until next_cursor null');
  assert.ok(gets()[1].url.includes('cursor=p2'), 'second page requested with the cursor');

  root.querySelector('#nwGenerate').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 3, 'pre-existing bookmarked annotation leaves the active list');

  const bm = root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]');
  assert.equal(bm.getAttribute('aria-pressed'), 'false', 'not bookmarked yet');
  bm.click();
  await flush(); await flush();

  const posts = fetchStub.calls.filter(c => c.method === 'POST');
  assert.equal(posts.length, 1, 'exactly one POST');
  assert.equal(posts[0].url, '/api/finding_annotations');
  assert.equal(posts[0].headers['X-Constellation'], 'findings', 'write header X-Constellation: findings');
  const body = posts[0].body;
  assert.equal(body.id, cands[0].id);
  assert.deepEqual(body.evidence_key, cands[0].evidence_key, 'evidence_key posted as the exact canonical object, never re-hashed or truncated');
  assert.equal(body.rule_version, cands[0].rule_version);
  assert.equal(body.revision, 0, 'revision 0 creates when no previous annotation');
  assert.equal(body.bookmarked, true);
  assert.ok(gets().length > 2, 'annotations re-read after the exact write before presenting saved state');
  assert.equal(root.querySelectorAll('.nw-item').length, 3, 'bookmarked item leaves active; the next unannotated variant is now reachable');
  assert.match(root.querySelector('[data-act="filter"][data-filter="saved"]').textContent, /Saved \(2\)/);
  assert.match(root.querySelector('#nwStatus').textContent, /saved/i);
});

test('offline failure is explicit: nothing looks saved, no storage fallback', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const fetchStub = makeFetch(() => { throw new Error('Failed to fetch'); });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  const bm = root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]');
  bm.click();
  await flush(); await flush();
  assert.match(root.querySelector('#nwStatus').textContent, /not saved/i, 'status says not saved');
  assert.match(root.querySelector('#nwStatus').textContent, /failed to fetch/i, 'error text is explicit');
  const bmAfter = root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]');
  assert.equal(bmAfter.getAttribute('aria-pressed'), 'false', 'nothing pretends to be saved');
  // No browser-storage fallback: a localStorage reference would throw ReferenceError in this context.
  assert.equal(fetchStub.calls.filter(c => c.method === 'POST').length, 1, 'POST attempted exactly once');
});

test('409 conflict: shown explicitly, reload re-reads server state, no silent overwrite', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const cands = nwCandidates();
  const theirs = {
    id: cands[0].id, evidence_key: cands[0].evidence_key, rule_version: 'noteworthy-v1',
    category: cands[0].category, metric: cands[0].metric, start: cands[0].start, end: cands[0].end,
    title: cands[0].title, bookmarked: true, dismissed: false, note: 'created elsewhere', revision: 1
  };
  let visibleToGet = false;
  const fetchStub = makeFetch((url, opts) => {
    const method = opts.method || 'GET';
    if (method === 'GET') return { status: 200, json: { annotations: visibleToGet ? [theirs] : [], next_cursor: null } };
    if (!visibleToGet) return { status: 409, json: { error: 'annotation changed; reload it before editing' } };
    return { status: 200, json: { annotation: theirs } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]').click();
  await flush(); await flush();

  assert.equal(fetchStub.calls.filter(c => c.method === 'POST').length, 1, 'single POST attempt, not retried blindly');
  assert.match(root.querySelector('#nwStatus').textContent, /conflict/i, 'conflict surfaced in live status');
  assert.ok(root.querySelector('.nw-conflict'), 'conflict banner shown');
  assert.match(root.querySelector('.nw-conflict').textContent, /reload/i, 'banner tells the user to reload');
  assert.equal(root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]').getAttribute('aria-pressed'), 'false', 'no local state change on conflict');

  visibleToGet = true;
  root.querySelector('.nw-conflict [data-act="reload"]').click();
  await flush(); await flush();
  assert.ok(!root.querySelector('.nw-conflict'), 'conflict banner cleared after reload');
  // Server state adopted: the bookmarked item left Active and shows pressed in Saved.
  assert.match(root.querySelector('[data-act="filter"][data-filter="active"]').textContent, /Active \(4\)/);
  root.querySelector('[data-act="filter"][data-filter="saved"]').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 1, 'saved tab shows the adopted annotation');
  assert.equal(root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]').getAttribute('aria-pressed'), 'true', 'server state adopted after reload');
  assert.equal(fetchStub.calls.filter(c => c.method === 'POST').length, 1, 'no silent second write');
});

test('stale annotations: exact-match transfer only; unmatched keep saved identity, no live inspect, note preserved', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const cands = nwCandidates();
  const oldAnn = {
    id: cands[1].id, // same finding id as the 2026-11-04 unusual candidate
    evidence_key: { rule_version: 'noteworthy-v1', metric: 'x_rhr', unit: 'bpm', evidence: { value: 51.0, z: 2.2 } }, // different evidence
    rule_version: 'noteworthy-v1', category: 'unusual', metric: 'x_rhr',
    start: '2026-11-04', end: '2026-11-04', title: 'Resting HR · unusual',
    bookmarked: true, dismissed: false, note: 'old note kept', revision: 2
  };
  const fetchStub = makeFetch((url, opts) => {
    if ((opts.method || 'GET') === 'GET') return { status: 200, json: { annotations: [oldAnn], next_cursor: null } };
    return { status: 200, json: { annotation: JSON.parse(opts.body) } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();

  // The current candidate has different evidence -> annotation is stale, not transferred.
  assert.equal(root.querySelectorAll('.nw-item')[0].querySelector('[data-act="bookmark"]').getAttribute('aria-pressed'), 'false', 'no automatic transfer to changed evidence');
  assert.match(root.querySelector('[data-act="filter"][data-filter="stale"]').textContent, /Stale \(1\)/);

  root.querySelector('[data-act="filter"][data-filter="stale"]').click();
  await flush();
  const staleItem = root.querySelector('.nw-stale-item');
  assert.ok(staleItem, 'stale annotation listed');
  assert.match(staleItem.textContent, /Resting HR · unusual/, 'saved title shown');
  assert.match(staleItem.textContent, /noteworthy-v1/, 'saved rule version shown');
  assert.match(staleItem.textContent, /2026-11-04/, 'saved date shown');
  assert.match(staleItem.textContent, /old note kept/, 'note preserved verbatim');
  assert.equal(staleItem.querySelectorAll('[data-act]').length, 0, 'no live inspection of stale results');
});

test('filters: bookmark and dismiss move items between active/saved/dismissed with counts', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const server = [];
  const fetchStub = makeFetch((url, opts) => {
    if ((opts.method || 'GET') === 'GET') return { status: 200, json: { annotations: server.slice(), next_cursor: null } };
    const b = JSON.parse(opts.body);
    const doc = Object.assign({}, b, { revision: (b.revision || 0) + 1 });
    const i = server.findIndex(a => a.id === doc.id);
    if (i >= 0) server[i] = doc; else server.push(doc);
    return { status: 200, json: { annotation: doc } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 4, 'all active initially');

  const items = () => root.querySelectorAll('.nw-item');
  items()[0].querySelector('[data-act="bookmark"]').click();
  await flush(); await flush();
  items()[0].querySelector('[data-act="dismiss"]').click(); // first remaining active item (sustained)
  await flush(); await flush();

  assert.equal(root.querySelectorAll('.nw-item').length, 3, 'active list includes the remaining eligible variants after filtering');
  assert.match(root.querySelector('[data-act="filter"][data-filter="active"]').textContent, /Active \(3\)/, 'count also includes hidden repeated variants');
  assert.match(root.querySelector('[data-act="filter"][data-filter="saved"]').textContent, /Saved \(1\)/);
  assert.match(root.querySelector('[data-act="filter"][data-filter="dismissed"]').textContent, /Dismissed \(1\)/);

  root.querySelector('[data-act="filter"][data-filter="dismissed"]').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 1, 'dismissed tab shows the dismissed item');
  assert.equal(root.querySelectorAll('.nw-item')[0].querySelector('[data-act="dismiss"]').getAttribute('aria-pressed'), 'true');
  // Un-dismissing returns it to active.
  root.querySelectorAll('.nw-item')[0].querySelector('[data-act="dismiss"]').click();
  await flush(); await flush();
  assert.match(root.querySelector('[data-act="filter"][data-filter="active"]').textContent, /Active \(4\)/);
});

test('unserved page with results: persistence controls disabled and explained, no note editor', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log) });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush();
  assert.equal(root.querySelectorAll('.nw-item').length, 4, 'findings still render');
  const persist = root.querySelectorAll('.nw-persist');
  assert.ok(persist.length >= 8, 'persist controls present on cards');
  persist.forEach(b => assert.ok(b.disabled, 'persistence disabled while unserved'));
  assert.equal(root.querySelectorAll('textarea').length, 0, 'no note editor when unserved');
  assert.match(root.querySelector('.nw-noserver').textContent, /server required/i);
});

test('user note: typed text saved via POST, preserved after save re-render, draft kept on unrelated rerender', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const server = [];
  const fetchStub = makeFetch((url, opts) => {
    if ((opts.method || 'GET') === 'GET') return { status: 200, json: { annotations: server.slice(), next_cursor: null } };
    const b = JSON.parse(opts.body);
    const doc = Object.assign({}, b, { revision: (b.revision || 0) + 1 });
    server.push(doc);
    return { status: 200, json: { annotation: doc } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  const ta = root.querySelector('textarea[data-act="note"]');
  ta.value = 'tracking this after the flu';
  ta.focus();
  root.querySelector('[data-act="save-note"]').click();
  await flush(); await flush();
  const post = fetchStub.calls.filter(c => c.method === 'POST')[0];
  assert.equal(post.body.note, 'tracking this after the flu');
  assert.equal(post.body.revision, 0);
  const taAfter = root.querySelector('textarea[data-act="note"]');
  assert.equal(taAfter.value, 'tracking this after the flu', 'saved note re-rendered from the re-read annotation');
  assert.match(root.querySelector('#nwStatus').textContent, /saved/i);
});

// ------------------------------------------------------------------ real engine + loader order + a11y (batch D)
test('index.html loads daytime_analysis.js before noteworthy.js before the panel (loader-order compatible)', () => {
  const day = INDEX_SRC.indexOf('../daytime_analysis.js');
  const eng = INDEX_SRC.indexOf('"../noteworthy.js"');
  const panel = INDEX_SRC.indexOf('"noteworthy_panel.js"');
  assert.ok(day >= 0, 'daytime_analysis.js loaded by the review page');
  assert.ok(eng > day, 'engine noteworthy.js loads after daytime_analysis.js (it resolves DaytimeAnalysis at generate time)');
  assert.ok(panel > eng, 'panel loads after the engine');
});

test('real engine boots in the VM harness with daytime_analysis.js loaded first', () => {
  const ctx = setupContext();
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'daytime_analysis.js'), 'utf8'), ctx);
  assert.ok(vm.runInContext('window.DaytimeAnalysis || globalThis.DaytimeAnalysis', ctx), 'DaytimeAnalysis resolves for the engine');
  vm.runInContext(fs.readFileSync(ENGINE_SRC, 'utf8'), ctx);
  const eng = vm.runInContext('window.Noteworthy', ctx);
  assert.ok(eng && ['generate', 'select', 'reconcile', 'annotationBody'].every(k => typeof eng[k] === 'function'), 'full engine API present');
  const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const end = '2026-11-08';
  const daily = { rhr: {} };
  for (let i = 40; i >= 1; i--) daily.rhr[shift(end, -i)] = 48 + ((i % 3) - 1) * 1.4; // jitter keeps MAD nonzero
  daily.rhr[end] = 60; // robust z ~ 5.8 against the strictly prior 28-day baseline
  const res = eng.generate({
    end,
    defs: [{ id: 'rhr', label: 'Resting HR', unit: 'bpm', source: 'Oura Ring', method: 'photoplethysmography', group: 'Truth', grain: 'night' }],
    daily, scan: null
  });
  assert.equal(res.rule_version, 'noteworthy-v1');
  assert.equal(res.categories.length, 4);
  const unusual = res.candidates.filter(c => c.category === 'unusual');
  assert.ok(unusual.length >= 1, 'spike detected through the reused DaytimeAnalysis baseline');
  assert.equal(typeof unusual[0].evidence_key, 'string', 'evidence_key is the bounded canonical JSON string');
  assert.equal(unusual[0].source.source, 'Oura Ring');
  assert.equal(unusual[0].source.method, 'photoplethysmography');
  assert.match(res.categories.find(c => c.category === 'association').reason, /Not scanned/i);
  assert.equal(typeof eng.annotationBody(unusual[0], null, { bookmarked: true }).revision, 'number');
});

test('panel renders real-engine output: source/method exposed, unknown when absent', async () => {
  const shift = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const end = '2026-11-08';
  const daily = { rhr: {}, sleep_h: {} };
  for (let i = 40; i >= 1; i--) {
    daily.rhr[shift(end, -i)] = 48 + ((i % 3) - 1) * 1.4;
    daily.sleep_h[shift(end, -i)] = 7 + ((i % 2) - 0.5) * 0.3;
  }
  daily.rhr[end] = 60;
  const ctx = setupContext({
    lastNight: end,
    DEFS: [
      { id: 'rhr', label: 'Resting HR', unit: 'bpm', group: 'Truth', grain: 'night', source: 'Oura Ring', method: 'photoplethysmography' },
      { id: 'sleep_h', label: 'Sleep duration', unit: 'h', group: 'Sleep', grain: 'night', source: null, method: null }
    ],
    DX: { defs: [], daily, flags: {}, findings: [] }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, 'daytime_analysis.js'), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(ENGINE_SRC, 'utf8'), ctx);
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush(); await flush();
  const panel = root.querySelector('#noteworthy');
  assert.ok(!panel.querySelector('.nw-error'), 'no generation error with the real engine');
  const items = panel.querySelectorAll('.nw-item');
  assert.ok(items.length >= 1, 'real-engine candidates rendered');
  const html = panel.innerHTML;
  assert.match(html, /Source/, 'source row present in details');
  assert.match(html, /Oura Ring/);
  assert.match(html, /photoplethysmography/);
});

test('details render source/method with unknown fallback and logged-association limitations verbatim', async () => {
  const logged = 'Optional confirmed-only logging creates selection bias; unlogged days are unknown, not symptom-free. A numeric association on these selected days is not a complete daily survey.';
  const baseEv = (x) => ({ x, y: 'x_rhr', lag: 1, rho: 0.42, n: 88, neff: 31, p: 0.012, q: 0.06, period: { start: '2026-08-15', end: '2026-11-07' } });
  const cands = [
    { id: 'noteworthy-v1|association|x_steps|2026-08-15|2026-11-07|x_rhr:1:anom:all:2026-11-07', evidence_key: JSON.stringify({ k: 1 }), rule_version: 'noteworthy-v1', category: 'association', metric: 'x_steps', label: 'Steps', title: 'Steps ↔ Resting HR', start: '2026-08-15', end: '2026-11-07', reason: 'Existing Correlate scan row.', evidence: baseEv('x_steps'), source: { source: 'Oura Ring', method: 'photoplethysmography', cite: null, group: 'Movement', grain: 'day', unit: 'n', outcome: { label: 'Resting HR', unit: 'bpm' } }, limitations: ['Association, not causation or clinical importance.', logged, 'Raw values can share seasonal drift or device-era changes.'], finding: { x: 'x_steps', y: 'x_rhr', lag: 1, mode: 'anom', win: 'all', date: '2026-11-07', m: 4 } },
    { id: 'noteworthy-v1|association|x_sleep_h|2026-08-15|2026-11-07|x_rhr:1:anom:all:2026-11-07', evidence_key: JSON.stringify({ k: 2 }), rule_version: 'noteworthy-v1', category: 'association', metric: 'x_sleep_h', label: 'Sleep duration', title: 'Sleep duration ↔ Resting HR', start: '2026-08-15', end: '2026-11-07', reason: 'Existing Correlate scan row.', evidence: baseEv('x_sleep_h'), source: { source: null, method: null, cite: null, group: 'Sleep', grain: 'night', unit: 'h', outcome: null }, limitations: [], finding: { x: 'x_sleep_h', y: 'x_rhr', lag: 1, mode: 'anom', win: 'all', date: '2026-11-07', m: 4 } }
  ];
  const ctx = setupContext();
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log, { candidates: cands }) });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush(); await flush();
  const html = root.querySelector('#noteworthy').innerHTML;
  assert.match(html, /Source/, 'source row rendered');
  assert.match(html, /Oura Ring/);
  assert.match(html, /photoplethysmography/);
  assert.match(html, /unknown/, 'null source renders as unknown, never invented');
  assert.ok(html.indexOf(logged) !== -1, 'logged-selection-bias limitation rendered verbatim');
  assert.ok(html.indexOf('unlogged days are unknown') !== -1);
});

test('status region is announced; native controls; narrow-screen CSS conventions', async () => {
  const ctx = setupContext();
  const root = mountPanel(ctx);
  await flush();
  assert.equal(root.querySelector('#nwStatus').getAttribute('aria-live'), 'polite', 'save/generate status announced politely');
  const buttons = root.querySelectorAll('button');
  assert.ok(buttons.length >= 1, 'Generate control present before first generation');
  assert.ok(root.querySelectorAll('select').length >= 2, 'outcome/mode/window selects are native elements');
  buttons.forEach(b => assert.equal(b.tagName, 'BUTTON', 'native buttons only — keyboard and touch work for free'));
  const css = fs.readFileSync(path.join(__dirname, 'review', 'noteworthy_panel.css'), 'utf8');
  assert.match(css, /:focus-visible/, 'visible focus style for keyboard users');
  assert.doesNotMatch(css, /min-width:\s*[4-9]\d\dpx/, 'no fixed min-width that would overflow a 390px viewport');
  assert.match(css, /overflow-wrap|word-break/, 'long evidence strings wrap instead of overflowing');
  assert.match(css, /overflow-x:\s*auto/, 'key previews scroll instead of stretching the page');
});

test('redraw keeps one panel and outcome/mode/window change handlers alive', async () => {
  const ctx = setupContext();
  ctx.window.Noteworthy = syntheticEngine(ctx.__log);
  const root = mountPanel(ctx);
  await ctx.nwGenerate();
  assert.equal(root.querySelectorAll('#noteworthy').length, 1);
  const mode = root.querySelector('#nwMode');
  mode.value = 'raw';
  mode.dispatchEvent({ type: 'change', bubbles: true, target: mode });
  assert.equal(ctx.state.cx.mode, 'raw');
  const win = root.querySelector('#nwWin');
  win.value = '90';
  win.dispatchEvent({ type: 'change', bubbles: true, target: win });
  assert.equal(ctx.state.cx.win, '90');
});

test('evidence rendering uses real contract fields, escaped labels and explicit scan family', () => {
  const ctx = setupContext();
  const c = nwCandidates()[3];
  c.evidence = { ...c.evidence, period: undefined, sample_period: { start: '2026-08-11', end: '2026-11-07' }, m: 97, p: 0.012 };
  ctx.SER.x_steps.label = '<img src=x onerror=alert(1)>';
  const html = ctx.nwItemHtml({ candidate: c, annotation: null }, 0);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img/);
  assert.match(html, /Paired period/);
  assert.match(html, /97 tests/);
  const coverage = nwCandidates()[4];
  coverage.evidence.change = 'decreased';
  const rows = ctx.nwEvidenceRows(coverage);
  assert.ok(rows.some(([k,v]) => k === 'Change' && v.includes('decreased')));
  assert.ok(rows.every(([,v]) => !String(v).includes('NaN')));
});

// ------------------------------------------------------------------ lifecycle regressions
test('first Generate retains focus on an enabled panel control during and after generation', async () => {
  const ctx = setupContext();
  let finish = null;
  ctx.window.Noteworthy = syntheticEngine(ctx.__log, { generate: (_input, result) => new Promise(resolve => { finish = () => resolve(result); }) });
  const root = mountPanel(ctx);
  const button = root.querySelector('#nwGenerate');
  button.focus(); button.click();
  assert.ok(root.contains(ctx.document.activeElement), 'focus does not fall onto body or a detached button');
  assert.equal(ctx.document.activeElement.id, 'nwOutcome');
  assert.ok(!ctx.document.activeElement.disabled);
  finish(); await flush(); await flush();
  assert.equal(ctx.document.activeElement.id, 'nwOutcome');
  assert.ok(root.contains(ctx.document.activeElement));
});

test('a non-conforming null server note stays empty after refresh', async () => {
  const ctx = setupContext();
  const candidate = nwCandidates()[0];
  const annotation = { ...candidate, note: null, bookmarked: false, dismissed: false, revision: 1 };
  const fetchStub = makeFetch(() => ({ status: 200, json: { annotations: [annotation], next_cursor: null } }));
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush(); await ctx.nwGenerate();
  ctx.nwRefresh();
  assert.equal(root.querySelector('textarea[data-act="note"]').value, '');
});

test('stage re-mount captures the latest open and closed evidence state before replacing the root', async () => {
  const ctx = setupContext();
  ctx.window.Noteworthy = syntheticEngine(ctx.__log);
  let root = mountPanel(ctx);
  await ctx.nwGenerate();
  const remount = () => {
    const next = ctx.document.createElement('div');
    next.innerHTML = ctx.noteworthyPanel();
    ctx.document.body.removeChild(root);
    ctx.document.body.appendChild(next);
    ctx.wireNoteworthy(next);
    root = next;
  };
  root.querySelector('details.nw-details').setAttribute('open', '');
  remount();
  assert.ok(root.querySelector('details.nw-details').hasAttribute('open'), 'newly opened evidence survives the stage replacement');
  root.querySelector('details.nw-details').removeAttribute('open');
  remount();
  assert.ok(!root.querySelector('details.nw-details').hasAttribute('open'), 'a user close is not undone by the next stage replacement');
});

test('filter round-trip restores details open state by exact evidence identity, never positionally', async () => {
  const ctx = setupContext();
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log) });
  const root = mountPanel(ctx);
  root.querySelector('#nwGenerate').click();
  await flush();
  root.querySelector('[data-act="more"]').click(); // reveal the 2026-11-04 RHR variant
  const items = () => root.querySelectorAll('.nw-item');
  assert.equal(items().length, 5, 'bounded view expanded');
  assert.match(items()[1].querySelector('.nw-reason').textContent, /54 bpm/, 'items[1] is the 2026-11-04 variant');

  // Open exactly one finding's evidence; identity, not index, must carry the state.
  items()[1].querySelector('details.nw-details').setAttribute('open', '');
  root.querySelector('[data-act="filter"][data-filter="saved"]').click();
  assert.equal(items().length, 0, 'saved filter hides everything');

  root.querySelector('[data-act="filter"][data-filter="active"]').click();
  assert.equal(items().length, 5, 'round trip back to active');
  assert.ok(items()[1].querySelector('details.nw-details').hasAttribute('open'),
    'the exact finding that was open is open again after the round trip');
  assert.ok(!items()[0].querySelector('details.nw-details').hasAttribute('open'),
    'a different-evidence finding with the same metric does not inherit the open state');
  assert.ok(!items()[2].querySelector('details.nw-details').hasAttribute('open'),
    'unrelated findings stay closed');
});

test('saving a note keeps the editor and evidence open with visible focus on the same finding', async () => {
  const ctx = setupContext();
  const log = ctx.__log;
  const server = [];
  let releasePost = null;
  const fetchStub = (url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ annotations: server.slice(), next_cursor: null }) });
    }
    return new Promise(res => {
      releasePost = () => {
        const body = JSON.parse(opts.body);
        const doc = Object.assign({}, body, { revision: (body.revision || 0) + 1 });
        server.push(doc);
        res({ ok: true, status: 200, json: async () => ({ annotation: doc }) });
      };
    });
  };
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  const items = () => root.querySelectorAll('.nw-item');

  // Real interaction shape: note editor open, evidence open, draft typed, focus on Save note.
  const card = items()[0];
  card.querySelector('details.nw-note').setAttribute('open', '');
  card.querySelector('details.nw-details').setAttribute('open', '');
  const ta = card.querySelector('textarea[data-act="note"]');
  ta.value = 'watch this trend';
  ta.dispatchEvent({ type: 'input', bubbles: true, target: ta });
  const save = card.querySelector('[data-act="save-note"]');
  save.focus();
  save.click();

  // Mid-save: persist buttons are disabled; editor and evidence stay open; focus stays
  // on a visible, ENABLED control of the SAME finding — never the disabled button, never body.
  const cardMid = items()[0];
  const saveMid = cardMid.querySelector('[data-act="save-note"]');
  assert.ok(saveMid.disabled, 'save button disabled while saving');
  assert.ok(cardMid.querySelector('details.nw-note').hasAttribute('open'), 'note editor stays open mid-save');
  assert.ok(cardMid.querySelector('details.nw-details').hasAttribute('open'), 'evidence stays open mid-save');
  const aeMid = ctx.document.activeElement;
  assert.ok(cardMid.contains(aeMid), 'mid-save focus stays on the same finding');
  assert.ok(!aeMid.disabled, 'mid-save focus is not on a disabled control');
  assert.equal(aeMid.tagName, 'TEXTAREA', 'focus falls back to the open note editor');

  releasePost();
  await flush(); await flush(); await flush();

  const cardAfter = items()[0];
  const taAfter = cardAfter.querySelector('textarea[data-act="note"]');
  assert.ok(cardAfter.querySelector('details.nw-note').hasAttribute('open'), 'note editor still open after save');
  assert.ok(cardAfter.querySelector('details.nw-details').hasAttribute('open'), 'evidence still open after save');
  assert.equal(taAfter.value, 'watch this trend', 'draft text preserved through the save');
  assert.ok(!cardAfter.querySelector('[data-act="save-note"]').disabled, 'save re-enabled after completion');
  assert.match(root.querySelector('#nwStatus').textContent, /saved/i);
  const aeAfter = ctx.document.activeElement;
  assert.ok(cardAfter.contains(aeAfter) && !aeAfter.disabled, 'focus visible and enabled on the same finding after save');
});

test('bookmark redraw keeps unrelated evidence open and focus off replacement findings', async () => {
  const ctx = setupContext();
  const server = [];
  const fetchStub = (url, opts = {}) => {
    if ((opts.method || 'GET') === 'GET') {
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ annotations: server.slice(), next_cursor: null }) });
    }
    const body = JSON.parse(opts.body);
    const doc = Object.assign({}, body, { revision: (body.revision || 0) + 1 });
    server.push(doc);
    return Promise.resolve({ ok: true, status: 200, json: async () => ({ annotation: doc }) });
  };
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  root.querySelector('#nwGenerate').click();
  await flush();
  const items = () => root.querySelectorAll('.nw-item');

  // Bounded active view: the 2026-11-07 variant (55 bpm) holds the unusual|x_rhr slot;
  // the 2026-11-04 variant (54 bpm) is hidden until a bookmark frees the slot.
  assert.match(items()[0].querySelector('.nw-reason').textContent, /55 bpm/);

  // Unrelated finding: its evidence must stay open across the bookmark redraw.
  const sleep = [...items()].find(el => /Three consecutive nights/.test(el.textContent));
  sleep.querySelector('details.nw-details').setAttribute('open', '');

  // Bookmark the visible finding with focus on its button (real click focus shape).
  const bm = items()[0].querySelector('[data-act="bookmark"]');
  bm.focus();
  bm.click();
  await flush(); await flush(); await flush();

  // The hidden 2026-11-04 variant is promoted into the freed unusual|x_rhr slot.
  const promoted = [...items()].find(el => /54 bpm/.test(el.textContent));
  assert.ok(promoted, 'hidden variant promoted after the slot freed');
  assert.ok(![...items()].some(el => /55 bpm/.test(el.textContent)), 'bookmarked finding left the active view');

  const sleepAfter = [...items()].find(el => /Three consecutive nights/.test(el.textContent));
  assert.ok(sleepAfter.querySelector('details.nw-details').hasAttribute('open'),
    'unrelated evidence stays open through the bookmark redraw');

  // Focus never transfers to the replacement: it rests on a visible, enabled panel control.
  const ae = ctx.document.activeElement;
  assert.ok(ae && ae !== ctx.document.body, 'focus is not dropped to body');
  assert.ok(!promoted.contains(ae), 'focus is not transferred to the promoted replacement');
  assert.ok(![...items()].some(el => el.contains(ae)), 'focus rests on a panel control, not another candidate');
  assert.ok(!ae.disabled, 'focused panel control is enabled');
});

test('saved repeated variants remain reachable even when hidden by the original active selection', async () => {
  const ctx = setupContext();
  const candidates = nwCandidates();
  const annotation = { ...candidates[1], bookmarked: true, dismissed: false, note: 'older variant saved', revision: 1 };
  const fetchStub = makeFetch(() => ({ status: 200, json: { annotations: [annotation], next_cursor: null } }));
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx);
  await flush();
  await ctx.nwGenerate();
  root.querySelector('[data-act="filter"][data-filter="saved"]').click();
  assert.equal(root.querySelectorAll('.nw-item').length, 1);
  assert.match(root.querySelector('.nw-item').textContent, /older variant saved/);
});

test('association scan failure is an error, never a plausible no-results snapshot', async () => {
  const ctx = setupContext({ scan() { throw new Error('synthetic adapter failure'); } });
  ctx.window.Noteworthy = syntheticEngine(ctx.__log);
  const root = mountPanel(ctx);
  await ctx.nwGenerate();
  assert.match(root.querySelector('.nw-error').textContent, /adapter failure/);
  assert.equal(ctx.__log.filter(e => e.fn === 'generate').length, 0);
});

test('readback must match the requested annotation content, not just id and revision', async () => {
  const ctx = setupContext();
  let saved = null;
  const fetchStub = makeFetch((url, opts) => {
    if ((opts.method || 'GET') === 'GET') return { status: 200, json: { annotations: saved ? [saved] : [], next_cursor: null } };
    const body = JSON.parse(opts.body);
    saved = { ...body, bookmarked: false, revision: 1 };
    return { status: 200, json: { annotation: saved } };
  });
  Object.assign(ctx.window, { Noteworthy: syntheticEngine(ctx.__log), CONSTELLATION_SERVED: true, fetch: fetchStub });
  ctx.fetch = fetchStub;
  const root = mountPanel(ctx); await flush(); await ctx.nwGenerate();
  await ctx.nwSaveChange(0, { bookmarked: true });
  assert.notEqual(root.querySelector('#nwStatus').textContent, 'Saved.');
  assert.match(root.querySelector('#nwStatus').textContent, /not saved|verify|match|not visible/i);
});

test('cards lead with a readable comparison and keep technical evidence collapsed', () => {
  const ctx = setupContext();
  const root = ctx.document.createElement('div');
  root.innerHTML = ctx.nwItemHtml({candidate:nwCandidates()[0],annotation:null},0);
  const summary = root.querySelector('.nw-card-summary');
  assert.ok(summary);
  assert.match(summary.textContent, /55.*prior.*48/);
  const details = root.querySelector('details.nw-details');
  assert.ok(details && !details.hasAttribute('open'));
  assert.ok(details.querySelector('.nw-key'));
});

test('card heading names each category once (chip only, not repeated in the title)', () => {
  const ctx = setupContext();
  for (const candidate of nwCandidates()) {
    const root = ctx.document.createElement('div');
    root.innerHTML = ctx.nwItemHtml({candidate, annotation: null}, 0);
    const heading = root.querySelector('.nw-item h3');
    assert.ok(heading, 'card has a heading');
    const chip = heading.querySelector('.nw-cat-chip');
    assert.ok(chip, 'heading keeps the category chip');
    assert.equal(chip.textContent, candidate.category);
    const titleText = heading.textContent.slice(0, heading.textContent.length - chip.textContent.length);
    assert.ok(!titleText.includes(candidate.category),
      `heading title repeats "${candidate.category}": ${JSON.stringify(heading.textContent)}`);
    assert.equal(heading.textContent.split(candidate.category).length - 1, 1,
      `category appears once in heading: ${JSON.stringify(heading.textContent)}`);
  }
});

test('real Correlate scan adapter preserves the family and generates association cards', async () => {
  const shift = (d,n) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0,10);
  const start = '2026-08-11', end = shift(start,89), daily = { rhr:{}, steps:{}, ln_rmssd:{} };
  let seed = 331;
  for (let i=0;i<90;i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const x = seed / 4294967296;
    daily.rhr[shift(start,i)] = 50 + 15*x;
    daily.steps[shift(start,i)] = 1000 + 5000*x;
    daily.ln_rmssd[shift(start,i)] = 3 + (i%7)/10;
  }
  const defs = ['rhr','steps','ln_rmssd'].map(id => ({id,label:id,grain:'day',group:id,coverage:{min:start,max:end,n:90}}));
  const ctx = setupContext({ CORRELATE_FAMILIES: JSON.parse(fs.readFileSync(path.join(__dirname, 'correlate_families.json'), 'utf8')), lastNight:end, DEFS:defs, DX:{daily}, DATA:{nights:[{calendar_date:start},{calendar_date:end}]}, extraFields:[], addDays:shift,
    median(values) { const a=values.slice().sort((a,b)=>a-b),i=Math.floor(a.length/2);return a.length%2?a[i]:(a[i-1]+a[i])/2; },
    seriesValue(date,key) { return daily[key.replace(/^x_/,'')]?.[date] ?? null; } });
  ctx.state.cx.y = 'x_rhr'; ctx.state.cx.mode = 'raw';
  vm.runInContext(fs.readFileSync(path.join(__dirname,'daytime_analysis.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname,'review/correlate.js'),'utf8'),ctx);
  vm.runInContext(fs.readFileSync(ENGINE_SRC,'utf8'),ctx);
  const expected = ctx.scan('x_rhr','raw','all');
  let input = null; const generate = ctx.window.Noteworthy.generate;
  ctx.window.Noteworthy.generate = arg => {input=arg; return generate(arg);};
  const root = mountPanel(ctx); await ctx.nwGenerate();
  assert.ok(input, root.querySelector('.nw-error')?.textContent);
  assert.equal(input.scan.m, expected.m);
  assert.equal(input.scan.rows.length, expected.rows.length);
  assert.equal(input.scan.excluded, expected.excluded);
  assert.equal(input.scan.skipped, expected.skipped);
  const result = vm.runInContext('NW.result',ctx);
  const cards = result.candidates.filter(c=>c.category==='association');
  assert.ok(cards.length>0, 'genuine eligible scan rows reach the feed');
  for (const card of cards) {
    const row=expected.rows.find(r=>r.x===card.evidence.x && r.y===card.evidence.y && r.lag===card.evidence.lag);
    assert.equal(card.evidence.m,expected.m); assert.equal(card.evidence.q,row.q); assert.equal(card.evidence.n,row.n);
  }
});
