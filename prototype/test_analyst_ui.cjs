// Synthetic DOM only. Run via tests.test_analyst_ui; Python supplies owned JS/CSS
// on stdin so this suite needs only node:test, node:assert and node:vm.
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const sources = new Promise((resolve, reject) => {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { input += chunk; });
  process.stdin.on('end', () => {
    try { resolve(JSON.parse(input)); } catch (error) { reject(error); }
  });
  process.stdin.on('error', reject);
});

const CHOICE = 'constellation.analyst.choice';
const MODE = "Explain · answers come from Constellation's docs, not your data";
const NOTE = "Exploratory, not medical advice. The analyst explains Constellation's metrics and methods; it can't forecast symptoms or relapses.";
const NOT_SETUP = "The analyst isn't set up on this server yet.";
const providers = () => ({
  enabled: true, default: { provider: 'local', model: 'qwen' }, providers: [
    { id: 'local', label: 'the local model', local: true, status: 'ok', default_model: 'gemma', models: ['gemma', 'qwen'] },
    { id: 'other', label: 'Other machine', local: false, status: 'ok', default_model: 'small', models: ['small', 'large'] },
    { id: 'offline', label: 'Offline machine', local: true, status: 'unreachable', default_model: null, models: [] }
  ]
});
const citation = { id: 'M5.2', title: 'Robust z', source: 'prototype/METRICS.md' };
const answer = (extra = {}) => ({
  mode: 'explain', provider: 'local', model: 'qwen', answer: 'A robust z compares deviations.',
  abstain: false, verified: true, unverified: [], citations: [citation], retried: false,
  elapsed_ms: 8700, answered_at: '2026-11-12T10:15:00-05:00', ...extra
});
const pageCitation = { id: 'P-correlate', title: 'Correlate · lag-aware Spearman', source: 'page' };
const pageAnswer = (extra = {}) => ({
  mode: 'page', provider: 'local', model: 'qwen', answer: 'Here is what Correlate shows.',
  abstain: false, verified: true, unverified: [], citations: [pageCitation],
  ui_refs: [{ id: 'cxY', label: 'Outcome (y)' }], retried: false,
  elapsed_ms: 6200, answered_at: '2026-11-12T10:16:00-05:00', ...extra
});
const response = (json, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => json });
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve(); };
function event(type, extra = {}) {
  return { type, bubbles: true, defaultPrevented: false, stopPropagationCalled: false,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() { this.stopPropagationCalled = true; },
    stopImmediatePropagation() { this.stopPropagationCalled = true; },
    ...extra };
}
function eventTarget(target) {
  const listeners = new Map();
  target.addEventListener = (type, fn, options) => {
    const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
    if (!listeners.has(type)) listeners.set(type, []);
    listeners.get(type).push({ fn, capture });
  };
  target.removeEventListener = (type, fn, options) => {
    const capture = typeof options === 'boolean' ? options : !!(options && options.capture);
    const list = listeners.get(type);
    if (list) {
      listeners.set(type, list.filter(item => !(item.fn === fn && item.capture === capture)));
    }
  };
  target.dispatchEvent = ev => {
    if (!ev.target) ev.target = target;
    const path = [];
    let p = target.parentElement;
    while (p) {
      path.unshift(p);
      p = p.parentElement;
    }
    // Capture phase on ancestors
    for (const ancestor of path) {
      if (ev.stopPropagationCalled) break;
      const list = ancestor._getListeners ? ancestor._getListeners(ev.type) : [];
      for (const item of list) {
        if (item.capture) item.fn(ev);
        if (ev.stopPropagationCalled) break;
      }
    }
    // Target phase
    if (!ev.stopPropagationCalled) {
      const list = listeners.get(ev.type) || [];
      for (const item of list) {
        item.fn(ev);
        if (ev.stopPropagationCalled) break;
      }
    }
    // Bubble phase
    if (ev.bubbles && !ev.stopPropagationCalled) {
      for (let i = path.length - 1; i >= 0; i--) {
        const ancestor = path[i];
        if (ev.stopPropagationCalled) break;
        const list = ancestor._getListeners ? ancestor._getListeners(ev.type) : [];
        for (const item of list) {
          if (!item.capture) item.fn(ev);
          if (ev.stopPropagationCalled) break;
        }
      }
    }
    return !ev.defaultPrevented;
  };
  target._getListeners = type => listeners.get(type) || [];
  return target;
}

// Copied approach, not dependencies, from test_noteworthy_ui.cjs. No HTML parser is
// needed: rejecting HTML sinks makes the text-only rendering guarantee stronger.
function createDOM(downloads, blobs, options) {
  let doc;
  function makeElement(tag) {
    const attributes = new Map();
    let text = '';
    const el = eventTarget({
      tagName: tag.toUpperCase(), children: [], parentElement: null, value: '',
      hidden: false, disabled: false, readOnly: false, style: {}, className: '',
      get id() { return attributes.get('id') || ''; },
      set id(value) { attributes.set('id', String(value)); },
      setAttribute(key, value) {
        attributes.set(key, String(value));
        if (key === 'class') el.className = String(value);
      },
      getAttribute(key) { return attributes.get(key) ?? null; },
      hasAttribute(key) { return attributes.has(key); },
      removeAttribute(key) { attributes.delete(key); },
      appendChild(child) {
        if (child.parentElement) child.parentElement.removeChild(child);
        el.children.push(child); child.parentElement = el; return child;
      },
      removeChild(child) {
        el.children.splice(el.children.indexOf(child), 1); child.parentElement = null; return child;
      },
      remove() { if (el.parentElement) el.parentElement.removeChild(el); },
      contains(child) { return child === el || el.children.some(c => c.contains(child)); },
      get textContent() { return text + el.children.map(c => c.textContent).join(''); },
      set textContent(value) {
        text = String(value);
        for (const child of el.children) child.parentElement = null;
        el.children = [];
      },
      set innerHTML(_) { throw new Error('HTML sinks are forbidden in this harness'); },
      get options() { return el.children.filter(c => c.tagName === 'OPTION'); },
      get classList() {
        return {
          contains: cls => el.className.split(/\s+/).filter(Boolean).includes(cls),
          add: cls => {
            const parts = el.className.split(/\s+/).filter(Boolean);
            if (!parts.includes(cls)) el.className = parts.concat(cls).join(' ');
          },
          remove: cls => {
            el.className = el.className.split(/\s+/).filter(c => c && c !== cls).join(' ');
          }
        };
      },
      focus() { if (!el.disabled) doc.activeElement = el; },
      click() {
        if (el.disabled) return;
        if (el.tagName === 'A' && el.download) {
          if (options.downloadFails) throw new Error('download blocked');
          downloads.push({ filename: el.download, blob: blobs.get(el.href) });
        }
        el.dispatchEvent(event('click'));
      },
      querySelectorAll(selector) {
        const selectors = selector.split(',').map(s => s.trim());
        const matches = node => selectors.some(sel => {
          if (sel.startsWith('#')) return node.id === sel.slice(1);
          if (sel.startsWith('.')) return node.classList.contains(sel.slice(1));
          return node.tagName === sel.toUpperCase();
        });
        const found = [];
        function walk(node) {
          for (const child of node.children) { if (matches(child)) found.push(child); walk(child); }
        }
        walk(el); return found;
      },
      querySelector(selector) { return el.querySelectorAll(selector)[0] || null; },
      scrollIntoView() { el._scrolledIntoView = true; }
    });
    return el;
  }
  doc = eventTarget({ readyState: options.loading ? 'loading' : 'complete', createElement: makeElement });
  doc.body = makeElement('body');
  doc.body.parentElement = doc;
  doc.activeElement = doc.body;
  doc.getElementById = id => doc.body.querySelector('#' + id);
  const mount = () => {
    const button = makeElement('button'); button.id = 'btnAnalyst';
    button.setAttribute('aria-controls', 'analyst');
    button.setAttribute('aria-expanded', 'false'); doc.body.appendChild(button);
    const panel = makeElement('aside'); panel.id = 'analyst'; panel.className = 'analyst';
    panel.hidden = true; doc.body.appendChild(panel);
  };
  if (!options.lateMount && !options.noMount) mount();
  return { doc, mount };
}

function fakeSections(doc, overrides = {}) {
  const sectionRoot = doc.createElement('section');
  sectionRoot.id = 'sec-correlate';
  sectionRoot.className = 'stage-section';
  const controlEl = doc.createElement('select');
  controlEl.id = 'cxY';
  controlEl.className = 'metric-picker';
  sectionRoot.appendChild(controlEl);
  doc.body.appendChild(sectionRoot);

  const sec = {
    id: 'correlate',
    title: 'Correlate · lag-aware Spearman',
    root: sectionRoot
  };

  const instance = {
    _sectionRoot: sectionRoot,
    _controlEl: controlEl,
    list: () => [sec],
    fromElement: el => {
      if (!el) return null;
      if (sectionRoot.contains(el)) return sec;
      return null;
    },
    visible: () => [{ id: sec.id, title: sec.title }],
    capture: (id, opts = {}) => {
      if (overrides.captureError) return { error: overrides.captureError };
      return {
        selection: {
          id: sec.id,
          title: sec.title,
          highlighted_text: opts.highlightedText || '',
          controls: [{ id: 'cxY', label: 'Outcome (y)', value: 'Deep sleep %' }],
          shown: { rho: -0.31, lag: 1, n_eff: 52 },
          underlying: { pairs: { n: 88 } },
          notes: [],
          trimmed: false
        },
        refs: { cxY: '#cxY' }
      };
    },
    pageContext: selection => ({
      page: 'review',
      view: 'night',
      selected_day: '2026-11-10',
      range_days: 30,
      viewport: [{ id: 'correlate', title: 'Correlate' }],
      selection
    }),
    resolveRef: (sectionId, refId) => {
      if (overrides.resolveNull) return null;
      if (sectionId === 'correlate' && refId === 'cxY') return controlEl;
      return null;
    },
    highlightedText: root => (overrides.highlightedText ?? ''),
    ...overrides
  };
  return instance;
}

async function setup(options = {}) {
  const source = await sources;
  const calls = [], warms = [], writes = [], downloads = [], blobs = new Map(), revoked = [], confirms = [];
  const intervals = new Map(), timeouts = new Map();
  let now = Date.parse(options.now || '2026-11-12T10:20:00-05:00'), nextTimer = 0;
  const { doc, mount } = createDOM(downloads, blobs, options);
  const storage = new Map(options.choice === undefined ? [] : [[CHOICE, options.choice]]);
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
    getTimezoneOffset() { return options.timezoneOffset ?? 300; }
    local() { return new Date(this.getTime() - this.getTimezoneOffset() * 60000); }
    getFullYear() { return this.local().getUTCFullYear(); }
    getMonth() { return this.local().getUTCMonth(); }
    getDate() { return this.local().getUTCDate(); }
    getHours() { return this.local().getUTCHours(); }
    getMinutes() { return this.local().getUTCMinutes(); }
    getSeconds() { return this.local().getUTCSeconds(); }
  }
  const win = eventTarget({
    CONSTELLATION_SERVED: Object.prototype.hasOwnProperty.call(options, 'served') ? options.served : true,
    innerWidth: options.innerWidth ?? 1024,
    matchMedia: query => ({
      matches: query.includes('max-width: 480px') ? (options.innerWidth ?? 1024) <= 480 : false
    }),
    confirm(message) { confirms.push(message); return options.confirm !== false; },
    fetch: async (url, init = {}) => {
      const call = { url, ...init, headers: init.headers ? { ...init.headers } : undefined,
        body: init.body ? JSON.parse(init.body) : undefined };
      if (url === '/api/analyst/warm') {  // fire-and-forget warm-ups are tracked apart from asks
        warms.push(call);
        return options.warm ? options.warm(call) : response({ warming: true }, 202);
      }
      calls.push(call);
      if (url === '/api/analyst/providers') {
        return options.get ? options.get(call) : response(options.providers || providers());
      }
      assert.equal(url, '/api/analyst/ask', 'only documented relative endpoints');
      return options.ask ? options.ask(call) : response(answer());
    },
    URL: {
      createObjectURL(blob) { const url = 'blob:fake-' + blobs.size; blobs.set(url, blob); return url; },
      revokeObjectURL(url) { revoked.push(url); }
    },
    Blob: class {
      constructor(parts, init) { this.parts = parts; this.type = init.type; }
      async text() { return this.parts.join(''); }
    },
    setInterval(fn) { const id = ++nextTimer; intervals.set(id, fn); return id; },
    clearInterval(id) { intervals.delete(id); },
    setTimeout(fn) { const id = ++nextTimer; timeouts.set(id, fn); return id; },
    clearTimeout(id) { timeouts.delete(id); }
  });
  if (typeof options.sections === 'function') {
    win.AnalystSections = options.sections(doc);
  } else if (options.sections !== undefined) {
    win.AnalystSections = options.sections;
  }
  if (options.insights !== undefined) win.AnalystInsights = options.insights;
  Object.defineProperty(win, 'localStorage', { get() {
    if (options.storageBlocked) throw new Error('storage unavailable');
    return {
      getItem(key) { assert.equal(key, CHOICE); return storage.get(key) ?? null; },
      setItem(key, value) { writes.push({ key, value }); storage.set(key, value); }
    };
  } });
  const ctx = vm.createContext({ window: win, document: doc, Date: Clock,
    Blob: win.Blob, URL: win.URL, setInterval: win.setInterval, clearInterval: win.clearInterval,
    setTimeout: win.setTimeout, clearTimeout: win.clearTimeout, fetch: win.fetch,
    matchMedia: win.matchMedia, innerWidth: win.innerWidth });
  assert.doesNotThrow(() => vm.runInContext(source.js, ctx), 'panel failure cannot escape its script block');
  const h = {
    doc, win, calls, warms, writes, downloads, confirms, intervals, revoked, mount, ctx,
    sections: win.AnalystSections,
    el(id) { const el = doc.getElementById(id); assert.ok(el, id + ' exists'); return el; },
    status() { return h.el('analystStatus').textContent; },
    async open() { h.el('btnAnalyst').click(); await flush(); },
    async send(question, key) {
      h.el('analystQuestion').value = question;
      if (key) h.el('analystQuestion').dispatchEvent(event('keydown', { key: 'Enter', ...key }));
      else h.el('analystSend').click();
      await flush();
    },
    posts() { return calls.filter(c => c.method === 'POST'); },
    tick(seconds) { now += seconds * 1000; for (const fn of intervals.values()) fn(); },
    finishTimeouts() { for (const fn of timeouts.values()) fn(); timeouts.clear(); },
    unload() { const ev = event('beforeunload'); win.dispatchEvent(ev); return ev; }
  };
  return h;
}

// All interactions go through native controls/events, not test-only panel exports.
test('first open mounts fixed text and picker, focuses question, fetches once; Escape and toggle sync aria', async () => {
  const h = await setup();
  assert.equal(h.calls.length, 0);
  assert.equal(h.el('analyst').hidden, true);
  await h.open();
  assert.equal(h.calls.length, 1);
  assert.equal(h.calls[0].url, '/api/analyst/providers');
  assert.equal(h.calls[0].method, 'GET');
  assert.equal(h.el('analyst').hidden, false);
  assert.equal(h.el('btnAnalyst').getAttribute('aria-expanded'), 'true');
  assert.equal(h.doc.activeElement, h.el('analystQuestion'));
  assert.equal(h.el('analystMode').textContent, MODE);
  assert.equal(h.el('analystNote').textContent, NOTE);
  assert.equal(h.el('analystStatus').getAttribute('aria-live'), 'polite');
  assert.equal(h.el('analystProvider').tagName, 'SELECT');
  assert.equal(h.el('analystModel').tagName, 'SELECT');
  assert.equal(h.el('analystQuestion').tagName, 'TEXTAREA');
  assert.equal(h.el('analystQuestion').getAttribute('maxlength'), '2000');
  h.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(h.el('analyst').hidden, true);
  assert.equal(h.el('btnAnalyst').getAttribute('aria-expanded'), 'false');
  assert.equal(h.doc.activeElement, h.el('btnAnalyst'));
  await h.open(); h.el('btnAnalyst').click();
  assert.equal(h.el('analyst').hidden, true);
  assert.equal(h.el('btnAnalyst').getAttribute('aria-expanded'), 'false');
  assert.equal(h.calls.length, 1);
  await h.open(); h.el('analystClose').click();
  assert.equal(h.el('analyst').hidden, true);
  assert.equal(h.doc.activeElement, h.el('btnAnalyst'));
});

test('initializes after DOMContentLoaded or immediately after deferred page loading; missing mounts are harmless', async () => {
  const h = await setup({ loading: true, lateMount: true });
  h.mount(); h.doc.readyState = 'complete';
  h.doc.dispatchEvent(event('DOMContentLoaded'));
  await h.open();
  assert.equal(h.calls.length, 1);
  const absent = await setup({ noMount: true });
  assert.equal(absent.calls.length, 0);
});

for (const served of [false, undefined, 'true']) {
  test('static mode never fetches: served=' + String(served), async () => {
    const h = await setup({ served }); await h.open();
    assert.equal(h.status(), 'The analyst needs the Constellation server.');
    assert.equal(h.el('analystQuestion').disabled, true);
    assert.equal(h.el('analystSend').disabled, true);
    await h.send('Explain');
    assert.equal(h.calls.length, 0);
  });
}
for (const disabled of ['disabled', 'not_implemented']) {
  test(disabled + ' providers disables input with setup notice', async () => {
    const h = await setup({ get: () => disabled === 'disabled'
      ? response({ enabled: false, default: null, providers: [] })
      : response({ code: 'not_implemented' }, 501) });
    await h.open(); assert.equal(h.status(), NOT_SETUP);
    assert.equal(h.el('analystQuestion').disabled, true);
    assert.equal(h.el('analystSend').disabled, true);
  });
}

test('stored choice wins; only changing the provider/model writes the choice key', async () => {
  const h = await setup({ choice: JSON.stringify({ provider: 'other', model: 'large' }) });
  await h.open();
  assert.equal(h.el('analystProvider').value, 'other');
  assert.equal(h.el('analystModel').value, 'large');
  assert.equal(h.writes.length, 0);
  const offline = h.el('analystProvider').options.find(o => o.value === 'offline');
  assert.equal(offline.textContent, 'Offline machine (unreachable)');
  assert.equal(offline.disabled, true);
  h.el('analystProvider').value = 'local';
  h.el('analystProvider').dispatchEvent(event('change'));
  assert.equal(h.el('analystModel').value, 'qwen');
  h.el('analystModel').value = 'gemma';
  h.el('analystModel').dispatchEvent(event('change'));
  await h.send('Synthetic question');
  h.el('analystExportJSON').click(); h.el('analystClear').click();
  assert.equal(h.writes.length, 2);
  assert.ok(h.writes.every(w => w.key === CHOICE));
  assert.deepEqual(JSON.parse(h.writes[1].value), { provider: 'local', model: 'gemma' });
  assert.ok(!h.writes.some(w => w.value.includes('Synthetic question')));
});

test('invalid storage falls back to server default, provider default_model, then first offered model', async () => {
  for (const choice of ['not json', 'null', JSON.stringify({ provider: 'offline', model: 'gone' }),
    JSON.stringify({ provider: 'local', model: 'gone' })]) {
    const h = await setup({ choice }); await h.open();
    assert.equal(h.el('analystProvider').value, 'local');
    assert.equal(h.el('analystModel').value, 'qwen');
  }
  const data = providers(); data.default.model = 'gone';
  const h = await setup({ providers: data }); await h.open();
  assert.equal(h.el('analystModel').value, 'gemma');
  data.providers[0].default_model = 'gone';
  const first = await setup({ providers: data }); await first.open();
  assert.equal(first.el('analystModel').value, 'gemma');
  const blocked = await setup({ storageBlocked: true }); await blocked.open();
  blocked.el('analystModel').value = 'gemma';
  assert.doesNotThrow(() => blocked.el('analystModel').dispatchEvent(event('change')));
  await blocked.send('Still works'); assert.equal(blocked.posts().length, 1);
});

test('unreachable defaults and providers without models cannot be selected or sent', async () => {
  const data = providers(); data.default.provider = 'offline';
  data.providers[0].models = [];
  const h = await setup({ providers: data }); await h.open();
  assert.equal(h.el('analystProvider').value, 'other');
  const empty = await setup({ providers: { enabled: true, default: null, providers: [data.providers[2]] } });
  await empty.open(); assert.equal(empty.el('analystQuestion').disabled, true);
  assert.match(empty.status(), /no.*models|no.*providers/i);
});

test('ask uses exactly documented headers/body; whitespace/over-limit refused; both shortcuts send', async () => {
  const h = await setup(); await h.open();
  await h.send('   '); assert.equal(h.posts().length, 0); assert.match(h.status(), /question/i);
  await h.send('x'.repeat(2001)); assert.equal(h.posts().length, 0); assert.match(h.status(), /2000/);
  await h.send('  What is robust z?  ', { ctrlKey: true });
  const first = h.posts()[0];
  assert.deepEqual(first.headers, { 'Content-Type': 'application/json', 'X-Constellation': 'analyst' });
  assert.deepEqual(first.body, { mode: 'explain', provider: 'local', model: 'qwen',
    question: 'What is robust z?', history: [] });
  await h.send('Next question', { metaKey: true });
  assert.deepEqual(h.posts()[1].body.history, [
    { role: 'user', content: 'What is robust z?' }, { role: 'assistant', content: answer().answer }
  ]);
  h.el('analystQuestion').value = 'Do not send plain Enter';
  h.el('analystQuestion').dispatchEvent(event('keydown', { key: 'Enter' }));
  await flush(); assert.equal(h.posts().length, 2);
});

test('history is last 12 alternating messages, text only, capped at 4000 characters each', async () => {
  let n = 0;
  const h = await setup({ ask: () => response(answer({ answer: 'a' + n++ + 'x'.repeat(4100) })) });
  await h.open();
  for (let i = 0; i < 9; i++) await h.send('q' + i);
  const history = h.posts()[8].body.history;
  assert.equal(history.length, 12);
  assert.deepEqual(history[0], { role: 'user', content: 'q2' });
  assert.equal(history[11].role, 'assistant');
  assert.ok(history[11].content.startsWith('a7'));
  history.forEach((turn, i) => {
    assert.deepEqual(Object.keys(turn).sort(), ['content', 'role']);
    assert.equal(turn.role, i % 2 ? 'assistant' : 'user');
    assert.ok(turn.content.length <= 4000);
  });
});

test('thinking timer, cold-load hint, duplicate sends, and state restoration after request', async () => {
  let finish;
  const h = await setup({ ask: () => new Promise(resolve => { finish = resolve; }) }); await h.open();
  await h.send('Explain');
  assert.equal(h.el('analystSend').disabled, true);
  assert.equal(h.el('analystQuestion').readOnly, true);
  assert.match(h.status(), /^Thinking… 0s/);
  h.tick(9); assert.equal(h.status(), 'Thinking… 9s');
  h.tick(1); assert.match(h.status(), /^Thinking… 10s.*first answer after the model loads.*minute/i);
  await h.send('Explain', { ctrlKey: true }); assert.equal(h.posts().length, 1);
  h.el('analystClear').click(); assert.equal(h.confirms.length, 0, 'cannot clear in-flight history');
  finish(response(answer())); await flush();
  assert.equal(h.intervals.size, 0);
  assert.equal(h.el('analystSend').disabled, false);
  assert.equal(h.el('analystQuestion').readOnly, false);
  assert.equal(h.el('analystQuestion').value, '');
});

const errors = {
  bad_request: 'The question or conversation is not valid. Use a question of 1–2000 characters.',
  unsupported_mode: 'This server does not support Explain mode.',
  unknown_provider: 'That provider is no longer configured. Reopen the page to refresh the picker.',
  unknown_model: 'That model is no longer available. Choose another model.',
  busy: 'Another question is being answered; try again in a moment.',
  provider_error: 'The selected provider could not answer. Try again in a moment.',
  bad_answer: 'The selected model did not return a usable answer. Try again.',
  disabled: NOT_SETUP,
  timeout: 'The answer took too long. Try again; the model may still be loading.',
  not_implemented: NOT_SETUP
};
for (const [code, message] of Object.entries(errors)) {
  test('plain error message: ' + code + '; failed draft retained, not added to history', async () => {
    let fail = true;
    const h = await setup({ ask: () => fail ? response({ code, detail: '<private server detail>' }, 502) : response(answer()) });
    await h.open(); await h.send('Keep this question');
    assert.equal(h.status(), message);
    assert.equal(h.el('analystQuestion').value, 'Keep this question');
    assert.equal(h.intervals.size, 0);
    assert.equal(h.unload().defaultPrevented, false);
    if (!['disabled', 'not_implemented'].includes(code)) {
      fail = false; await h.send('Retry question');
      assert.deepEqual(h.posts()[1].body.history, []);
    } else assert.equal(h.el('analystQuestion').disabled, true);
  });
}

test('network, guard, unknown and malformed responses are distinct plain failures; question retained', async () => {
  for (const [ask, expected] of [
    [() => { throw new Error('private network detail'); }, 'Could not reach the Constellation server. Check the connection and try again.'],
    [() => response({ detail: 'host not allowed' }, 403), 'The server refused this request. Reload the served Constellation page and try again.'],
    [() => response({ code: 'future_code' }, 500), 'The analyst could not answer. Try again in a moment.'],
    [() => ({ ok: true, status: 200, json: async () => { throw new Error('JSON'); } }), 'The server returned an invalid analyst response. Try again.'],
    [() => response({ answer: 'incomplete' }), 'The server returned an invalid analyst response. Try again.']
  ]) {
    const h = await setup({ ask }); await h.open(); await h.send('Keep me');
    assert.equal(h.status(), expected); assert.equal(h.el('analystQuestion').value, 'Keep me');
    assert.equal(h.el('analystSend').disabled, false);
  }
  const h = await setup({ get: () => { throw new Error('offline'); } }); await h.open();
  assert.equal(h.status(), 'Could not reach the Constellation server. Check the connection and try again.');
  assert.equal(h.el('analystQuestion').disabled, true);
});

test('model answer, question, citations and unverified values use text only; decline and caution visible', async () => {
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const h = await setup({ ask: () => response(answer({ answer: hostile, abstain: true, verified: false,
    unverified: ['9001', '<img onerror=boom>'], citations: [citation, { id: '<script>', title: hostile, source: 'docs/example.md' }] })) });
  await h.open(); await h.send(hostile);
  assert.equal(h.el('analystTurns').querySelectorAll('script').length, 0);
  assert.equal(h.el('analystTurns').querySelectorAll('img').length, 0);
  const text = h.el('analystTurns').textContent;
  assert.ok(text.includes(hostile));
  assert.ok(text.includes('M5.2 · Robust z (prototype/METRICS.md)'));
  assert.match(text, /local.*qwen/);
  assert.match(text, /Declined/);
  assert.match(text, /9001/); assert.ok(text.includes('<img onerror=boom>'));
  assert.ok(h.el('analystTurns').querySelector('.analyst-decline'));
  assert.ok(h.el('analystTurns').querySelector('.analyst-caution'));
  assert.equal(h.el('analyst').textContent.split(NOTE).length - 1, 1);
});

test('Markdown and JSON exports include every turn, exact filenames and metadata; downloads cleaned up', async () => {
  let n = 0;
  const h = await setup({ ask: () => response(answer(n++ ? { provider: 'other', model: 'small',
    abstain: true, verified: false, unverified: ['17'], answer: 'Cannot forecast.' } : {})) });
  await h.open(); await h.send('First question'); await h.send('Second question');
  assert.equal(h.unload().defaultPrevented, true);
  h.el('analystExportJSON').click();
  assert.equal(h.downloads[0].filename, 'constellation-analyst-20261112-1020.json');
  assert.equal(h.downloads[0].blob.type, 'application/json;charset=utf-8');
  const json = JSON.parse(await h.downloads[0].blob.text());
  assert.deepEqual(Object.keys(json).sort(), ['exported_at', 'format', 'turns', 'version']);
  assert.equal(json.format, 'constellation-analyst-conversation'); assert.equal(json.version, 1);
  assert.equal(json.exported_at, '2026-11-12T10:20:00-05:00');
  assert.deepEqual(json.turns, [
    { role: 'user', content: 'First question', at: '2026-11-12T10:20:00-05:00' },
    { role: 'assistant', content: answer().answer, at: answer().answered_at,
      provider: 'local', model: 'qwen', abstain: false, verified: true, citations: [citation] },
    { role: 'user', content: 'Second question', at: '2026-11-12T10:20:00-05:00' },
    { role: 'assistant', content: 'Cannot forecast.', at: answer().answered_at,
      provider: 'other', model: 'small', abstain: true, verified: false, citations: [citation] }
  ]);
  assert.equal(h.unload().defaultPrevented, false);
  h.el('analystExportMarkdown').click();
  assert.equal(h.downloads[1].filename, 'constellation-analyst-20261112-1020.md');
  const markdown = await h.downloads[1].blob.text();
  for (const turn of json.turns) {
    assert.ok(markdown.includes(turn.content)); assert.ok(markdown.includes(turn.at));
    if (turn.role === 'assistant') {
      assert.ok(markdown.includes(turn.provider)); assert.ok(markdown.includes(turn.model));
      for (const cite of turn.citations) {
        assert.ok(markdown.includes(cite.id)); assert.ok(markdown.includes(cite.title)); assert.ok(markdown.includes(cite.source));
      }
    }
  }
  assert.match(markdown, /Abstain: true/); assert.match(markdown, /Verified: false/);
  assert.equal(h.el('analyst').querySelectorAll('a').length, 0);
  h.finishTimeouts(); assert.equal(h.revoked.length, 2);
  await h.send('New unsaved turn'); assert.equal(h.unload().defaultPrevented, true);
  assert.equal(h.writes.length, 0);
});

test('clear confirms only unexported turns; beforeunload blocks only dirty conversations', async () => {
  const h = await setup({ confirm: false });
  assert.equal(h.unload().defaultPrevented, false); await h.open();
  h.el('analystQuestion').value = 'unsent draft';
  assert.equal(h.unload().defaultPrevented, false);
  await h.send('Unsaved question');
  const dirty = h.unload(); assert.equal(dirty.defaultPrevented, true); assert.equal(dirty.returnValue, '');
  h.el('analystClear').click(); assert.equal(h.confirms.length, 1);
  assert.ok(h.el('analystTurns').textContent.includes('Unsaved question'));
  h.el('analystExportMarkdown').click(); h.el('analystClear').click();
  assert.equal(h.confirms.length, 1); assert.equal(h.el('analystTurns').textContent, '');
  assert.equal(h.unload().defaultPrevented, false);
  await h.send('After clear'); assert.deepEqual(h.posts()[1].body.history, []);
  const yes = await setup(); await yes.open(); await yes.send('Clear me'); yes.el('analystClear').click();
  assert.equal(yes.el('analystTurns').textContent, ''); assert.equal(yes.unload().defaultPrevented, false);
});

test('failed export does not mark saved and cannot escape event handler', async () => {
  const h = await setup({ downloadFails: true }); await h.open(); await h.send('Keep safe');
  assert.doesNotThrow(() => h.el('analystExportJSON').click());
  assert.equal(h.unload().defaultPrevented, true); assert.match(h.status(), /could not.*export|download/i);
  h.finishTimeouts(); assert.equal(h.revoked.length, 1);
});

test('styles define fixed responsive drawer, hidden handling, wrapping, keyboard focus and decline', async () => {
  const { css } = await sources;
  assert.match(css, /position:\s*fixed/); assert.match(css, /width:\s*420px/);
  assert.match(css, /max-width:\s*100%/); assert.match(css, /\[hidden\]/);
  assert.match(css, /@media\s*\(max-width:\s*\d+px\)/); assert.match(css, /width:\s*100%/);
  assert.match(css, /overflow-y:\s*auto/); assert.match(css, /overflow-wrap:\s*anywhere/);
  assert.match(css, /:focus-visible/); assert.match(css, /\.analyst-decline/);
});

test('successful JSON with null, scalar or array body is an honest invalid-response error', async () => {
  for (const value of [null, false, 'not an object', []]) {
    const h = await setup({ ask: () => response(value) }); await h.open(); await h.send('Retain draft');
    assert.equal(h.status(), 'The server returned an invalid analyst response. Try again.');
    assert.equal(h.el('analystQuestion').value, 'Retain draft');
    assert.equal(h.el('analystSend').disabled, false);
    const get = await setup({ get: () => response(value) }); await get.open();
    assert.equal(get.status(), 'The server returned an invalid analyst response. Try again.');
    assert.equal(get.el('analystSend').disabled, true);
  }
});

test('sending from focused Send keeps keyboard focus on the enabled question control', async () => {
  let finish;
  const h = await setup({ ask: () => new Promise(resolve => { finish = resolve; }) }); await h.open();
  h.el('analystSend').focus(); await h.send('Question');
  assert.equal(h.doc.activeElement, h.el('analystQuestion'));
  assert.equal(h.doc.activeElement.disabled, false);
  finish(response(answer())); await flush();
  assert.equal(h.doc.activeElement, h.el('analystQuestion'));
});

test('exports preserve the complete conversation and full answers beyond the history cap', async () => {
  const fullAnswer = 'Untruncated answer ' + 'x'.repeat(4100);
  const h = await setup({ ask: () => response(answer({ answer: fullAnswer })) }); await h.open();
  for (let i = 0; i < 9; i++) await h.send('Question ' + i);
  h.el('analystExportJSON').click(); h.el('analystExportMarkdown').click();
  const json = JSON.parse(await h.downloads[0].blob.text());
  const markdown = await h.downloads[1].blob.text();
  assert.equal(json.turns.length, 18);
  for (let i = 0; i < 9; i++) {
    assert.equal(json.turns[i * 2].content, 'Question ' + i);
    assert.equal(json.turns[i * 2 + 1].content, fullAnswer);
    assert.ok(markdown.includes('Question ' + i));
  }
  assert.equal(markdown.split(fullAnswer).length - 1, 9);
});

test('initialization failures and synchronous event failures do not escape into the page', async () => {
  const { js } = await sources;
  assert.doesNotThrow(() => vm.runInNewContext(js, {
    document: { readyState: 'complete', getElementById() { throw new Error('broken DOM'); } }
  }));
  const h = await setup(); await h.open(); await h.send('Saved in memory');
  h.win.confirm = () => { throw new Error('confirmation unavailable'); };
  assert.doesNotThrow(() => h.el('analystClear').click());
  assert.equal(h.unload().defaultPrevented, true);
  assert.match(h.status(), /panel could not complete/);
});

test('closing while providers load does not steal focus back or issue another GET', async () => {
  let finish;
  const h = await setup({ get: () => new Promise(resolve => { finish = resolve; }) });
  await h.open(); h.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  finish(response(providers())); await flush();
  assert.equal(h.el('analyst').hidden, true); assert.equal(h.doc.activeElement, h.el('btnAnalyst'));
  await h.open(); assert.equal(h.calls.length, 1);
  assert.equal(h.doc.activeElement, h.el('analystQuestion'));
});

test('export clock uses local date and offset, including midnight rollover and fractional-hour offsets', async () => {
  for (const [timezoneOffset, expectedAt, expectedFilename] of [
    [240, '2026-06-01T19:45:00-04:00', 'constellation-analyst-20260601-1945.json'],
    [-330, '2026-06-02T05:15:00+05:30', 'constellation-analyst-20260602-0515.json'],
    [0, '2026-06-01T23:45:00+00:00', 'constellation-analyst-20260601-2345.json']
  ]) {
    const h = await setup({ timezoneOffset, now: '2026-06-01T23:45:00Z' }); await h.open(); await h.send('Local time');
    h.el('analystExportJSON').click();
    const json = JSON.parse(await h.downloads[0].blob.text());
    assert.equal(json.exported_at, expectedAt);
    assert.equal(json.turns[0].at, expectedAt);
    assert.equal(h.downloads[0].filename, expectedFilename);
  }
});

test('provider changes rebuild model options, use default_model, and send the selected ids', async () => {
  const h = await setup(); await h.open();
  h.el('analystProvider').value = 'other';
  h.el('analystProvider').dispatchEvent(event('change'));
  assert.deepEqual(h.el('analystModel').options.map(o => o.value), ['small', 'large']);
  assert.equal(h.el('analystModel').value, 'small');
  h.el('analystModel').value = 'large'; h.el('analystModel').dispatchEvent(event('change'));
  await h.send('Choice test');
  assert.equal(h.posts()[0].body.provider, 'other'); assert.equal(h.posts()[0].body.model, 'large');
  assert.deepEqual(JSON.parse(h.writes[1].value), { provider: 'other', model: 'large' });
});

test('loading blocks questions, composing shortcuts do not send, and exports do not run mid-request', async () => {
  let finishProviders, finishAnswer;
  const h = await setup({ get: () => new Promise(resolve => { finishProviders = resolve; }),
    ask: () => new Promise(resolve => { finishAnswer = resolve; }) });
  await h.open(); assert.equal(h.el('analystSend').disabled, true);
  finishProviders(response(providers())); await flush();
  h.el('analystQuestion').value = 'Do not send while composing';
  h.el('analystQuestion').dispatchEvent(event('keydown', { key: 'Enter', ctrlKey: true, isComposing: true }));
  await flush(); assert.equal(h.posts().length, 0);
  await h.send('First answer'); finishAnswer(response(answer())); await flush();
  h.el('analystExportJSON').click(); assert.equal(h.unload().defaultPrevented, false);
  await h.send('Still waiting');
  h.el('analystExportJSON').click(); h.el('analystClear').click();
  assert.equal(h.downloads.length, 1); assert.equal(h.confirms.length, 0);
  assert.equal(h.unload().defaultPrevented, false, 'pending draft alone is not an unexported completed turn');
  finishAnswer(response(answer())); await flush();
  assert.equal(h.unload().defaultPrevented, true);
});

// ------------------------------------------------------------------ warm-up
test('opening warms the chosen model once, with the ask headers and only provider and model', async () => {
  const h = await setup(); await h.open();
  assert.equal(h.warms.length, 1);
  const w = h.warms[0];
  assert.equal(w.method, 'POST');
  assert.deepEqual(w.headers, { 'Content-Type': 'application/json', 'X-Constellation': 'analyst' });
  assert.deepEqual(w.body, { provider: 'local', model: 'qwen' });
  h.el('btnAnalyst').click(); await flush(); await h.open();
  assert.equal(h.warms.length, 1, 'reopening does not warm again');
  assert.equal(h.status(), 'Ready for a question.', 'warming is silent');
});

test('changing the provider or model warms the new choice', async () => {
  const h = await setup(); await h.open();
  h.el('analystProvider').value = 'other'; h.el('analystProvider').dispatchEvent(event('change')); await flush();
  h.el('analystModel').value = 'large'; h.el('analystModel').dispatchEvent(event('change')); await flush();
  assert.deepEqual(h.warms.map(w => w.body), [
    { provider: 'local', model: 'qwen' }, { provider: 'other', model: 'small' }, { provider: 'other', model: 'large' }]);
});

test('no warm-up on the static build, when the analyst is not set up, or with no reachable model', async () => {
  const s = await setup({ served: false }); await s.open(); assert.equal(s.warms.length, 0);
  const off = await setup({ get: () => response({ enabled: false, default: null, providers: [] }) });
  await off.open(); assert.equal(off.warms.length, 0);
  const none = await setup({ providers: { enabled: true, default: null, providers: [
    { id: 'offline', label: 'Offline machine', status: 'unreachable', default_model: null, models: [] }] } });
  await none.open(); assert.equal(none.warms.length, 0);
});

test('a failed warm-up is ignored: no message, and asking still works', async () => {
  for (const warm of [() => response({ code: 'provider_error' }, 502), () => Promise.reject(new Error('offline'))]) {
    const h = await setup({ warm }); await h.open(); await flush();
    assert.equal(h.status(), 'Ready for a question.');
    await h.send('Still answers'); assert.equal(h.posts().length, 1);
  }
});

test('turn times show as short local clock times, with the full ISO time kept in datetime', async () => {
  const h = await setup(); await h.open();
  await h.send('Time display');
  const times = h.el('analystTurns').querySelectorAll('time');
  assert.equal(times.length, 2);
  assert.equal(times[0].textContent, '10:20'); assert.equal(times[0].getAttribute('datetime'), '2026-11-12T10:20:00-05:00');
  assert.equal(times[1].textContent, '10:15'); assert.equal(times[1].getAttribute('datetime'), '2026-11-12T10:15:00-05:00');
});

// ------------------------------------------------------------------ pick mode and page mode
test('pick mode outlines section on pointermove and clears on leave or cancel', async () => {
  const h = await setup({ sections: fakeSections });
  await h.open();
  assert.equal(h.el('analystSelection').hidden, true);
  h.el('analystPick').click();
  assert.match(h.status(), /pick mode active/i);

  // Move pointer over section root
  h.doc.dispatchEvent(event('pointermove', { target: h.sections._sectionRoot }));
  assert.equal(h.sections._sectionRoot.classList.contains('analyst-pick-highlight'), true);

  // Move pointer away to another element (e.g. body)
  h.doc.dispatchEvent(event('pointermove', { target: h.doc.body }));
  assert.equal(h.sections._sectionRoot.classList.contains('analyst-pick-highlight'), false);

  // Move back over section
  h.doc.dispatchEvent(event('pointermove', { target: h.sections._sectionRoot }));
  assert.equal(h.sections._sectionRoot.classList.contains('analyst-pick-highlight'), true);

  // Escape cancels pick mode
  h.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(h.sections._sectionRoot.classList.contains('analyst-pick-highlight'), false);
  assert.equal(h.doc.activeElement, h.el('analystPick'));
  assert.equal(h.el('analystSelection').hidden, true);
});

test('pick by mouse selects section, displays chip, sets page mode, and focuses Explain this', async () => {
  const h = await setup({ sections: fakeSections });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();

  assert.equal(h.el('analystSelection').hidden, false);
  assert.equal(h.el('analystSelectionTitle').textContent, 'Selected: Correlate · lag-aware Spearman');
  assert.equal(h.el('analystSelectionPrivacy').hidden, false);
  assert.match(h.el('analystSelectionPrivacy').textContent, /Page mode sends this section's values to the local model/);
  assert.match(h.el('analystMode').textContent, /Page ·/);
  assert.equal(h.el('analystExplainThis').hidden, false);
  assert.equal(h.doc.activeElement, h.el('analystExplainThis'));
  assert.equal(h.sections._sectionRoot.classList.contains('analyst-pick-highlight'), false);
});

test('pick by touch selects section via touchend', async () => {
  const h = await setup({ sections: fakeSections });
  await h.open();
  h.el('analystPick').click();
  const touchEv = event('touchend', { target: h.sections._sectionRoot });
  h.doc.dispatchEvent(touchEv);

  assert.equal(h.el('analystSelection').hidden, false);
  assert.equal(h.el('analystSelectionTitle').textContent, 'Selected: Correlate · lag-aware Spearman');
  assert.equal(touchEv.defaultPrevented, true);
  assert.equal(touchEv.stopPropagationCalled, true);
});

test('keyboard path lists registered sections and selects via button click', async () => {
  const h = await setup({ sections: fakeSections });
  await h.open();
  const select = h.el('analystSectionSelect');
  assert.equal(select.options.length, 2); // placeholder + correlate
  assert.equal(select.options[1].value, 'correlate');
  assert.equal(select.options[1].textContent, 'Correlate · lag-aware Spearman');

  select.value = 'correlate';
  h.el('analystSectionSelectBtn').click();

  assert.equal(h.el('analystSelection').hidden, false);
  assert.equal(h.el('analystSelectionTitle').textContent, 'Selected: Correlate · lag-aware Spearman');
  assert.equal(h.doc.activeElement, h.el('analystExplainThis'));
});

test('clicks during pick mode preventDefault, stopPropagation, and page handlers do not fire', async () => {
  const h = await setup({ sections: fakeSections });
  const pageBtn = h.doc.createElement('button');
  pageBtn.id = 'pageBtn';
  h.doc.body.appendChild(pageBtn);

  let pageHandlerFired = false;
  pageBtn.addEventListener('click', () => { pageHandlerFired = true; });

  await h.open();
  h.el('analystPick').click();

  const clickEv = event('click', { target: pageBtn });
  pageBtn.dispatchEvent(clickEv);

  assert.equal(pageHandlerFired, false, 'page handler must not run during pick mode');
  assert.equal(clickEv.defaultPrevented, true, 'preventDefault must be called');
  assert.equal(clickEv.stopPropagationCalled, true, 'stopPropagation must be called');
});

test('desktop keeps drawer open during pick mode; 390px hides drawer and restores on selection or Escape', async () => {
  // Desktop
  const desktop = await setup({ innerWidth: 1024, sections: fakeSections });
  await desktop.open();
  assert.equal(desktop.el('analyst').hidden, false);
  desktop.el('analystPick').click();
  assert.equal(desktop.el('analyst').hidden, false, 'drawer stays open beside page on desktop');
  desktop.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(desktop.el('analyst').hidden, false);

  // Mobile 390px - section chosen restores drawer
  const mobile = await setup({ innerWidth: 390, sections: fakeSections });
  await mobile.open();
  assert.equal(mobile.el('analyst').hidden, false);
  mobile.el('analystPick').click();
  assert.equal(mobile.el('analyst').hidden, true, 'picking hides drawer at 390px');
  mobile.sections._sectionRoot.click();
  assert.equal(mobile.el('analyst').hidden, false, 'drawer restored after section chosen');
  assert.equal(mobile.el('analystSelection').hidden, false);

  // Mobile 390px - Escape restores drawer and focuses Explain a section button
  const mobileCancel = await setup({ innerWidth: 390, sections: fakeSections });
  await mobileCancel.open();
  mobileCancel.el('analystPick').click();
  assert.equal(mobileCancel.el('analyst').hidden, true);
  mobileCancel.doc.dispatchEvent(event('keydown', { key: 'Escape' }));
  assert.equal(mobileCancel.el('analyst').hidden, false, 'drawer restored on Escape cancel');
  assert.equal(mobileCancel.doc.activeElement, mobileCancel.el('analystPick'));
  assert.equal(mobileCancel.el('analystSelection').hidden, true);
});

test('clearing selection chip restores Explain mode, hides page controls, and subsequent asks send Explain mode', async () => {
  const h = await setup({ sections: fakeSections, ask: () => response(answer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();
  assert.equal(h.el('analystSelection').hidden, false);

  // Click clear on selection chip
  h.el('analystSelectionClear').click();
  assert.equal(h.el('analystSelection').hidden, true);
  assert.equal(h.el('analystSelectionPrivacy').hidden, true);
  assert.equal(h.el('analystExplainThis').hidden, true);
  assert.equal(h.el('analystMode').textContent, MODE);
  assert.equal(h.el('analystQuestion').getAttribute('placeholder'), 'Ask about Constellation\'s metrics or methods');
  assert.equal(h.doc.activeElement, h.el('analystPick'));

  // Ask sends in Explain mode without context
  await h.send('Back in explain mode');
  assert.equal(h.posts().length, 1);
  assert.equal(h.posts()[0].body.mode, 'explain');
  assert.equal(Object.prototype.hasOwnProperty.call(h.posts()[0].body, 'context'), false);
});

test('Explain this button sends documented page-mode request with context; custom question also sends page mode', async () => {
  const h = await setup({ sections: fakeSections, ask: () => response(pageAnswer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();

  // Click "Explain this" button
  h.el('analystExplainThis').click();
  await flush();

  assert.equal(h.posts().length, 1);
  const p1 = h.posts()[0];
  assert.equal(p1.body.mode, 'page');
  assert.equal(p1.body.question, 'Explain this selection.');
  assert.ok(p1.body.context, 'context must be present');
  assert.equal(p1.body.context.page, 'review');
  assert.equal(p1.body.context.selection.id, 'correlate');
  assert.equal(p1.body.context.selection.title, 'Correlate · lag-aware Spearman');

  // Follow-up custom question in page mode
  await h.send('What does rho mean here?');
  assert.equal(h.posts().length, 2);
  const p2 = h.posts()[1];
  assert.equal(p2.body.mode, 'page');
  assert.equal(p2.body.question, 'What does rho mean here?');
  assert.equal(p2.body.context.selection.id, 'correlate');
  assert.deepEqual(p2.body.history, [
    { role: 'user', content: 'Explain this selection.' },
    { role: 'assistant', content: 'Here is what Correlate shows.' }
  ]);
});

test('capture error announces plainly, retains draft question, and makes no network request', async () => {
  const h = await setup({
    sections: doc => fakeSections(doc, { captureError: 'That section isn\'t on the page any more.' })
  });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();

  h.el('analystQuestion').value = 'Explain this';
  h.el('analystSend').click();
  await flush();

  assert.equal(h.posts().length, 0);
  assert.equal(h.status(), 'That section isn\'t on the page any more.');
  assert.equal(h.el('analystQuestion').value, 'Explain this');
});

test('non-local provider disables page mode; switching dynamically updates; local_only error mapped', async () => {
  const h = await setup({ sections: fakeSections });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();

  // Initially the selected provider is local: page mode enabled
  assert.equal(h.el('analystExplainThis').disabled, false);
  assert.equal(h.el('analystSend').disabled, false);
  assert.equal(h.el('analystQuestion').disabled, false);
  assert.match(h.el('analystSelectionPrivacy').textContent, /Page mode sends this section's values to the local model/);

  // Switch to 'other' machine which is local: false
  h.el('analystProvider').value = 'other';
  h.el('analystProvider').dispatchEvent(event('change'));

  assert.equal(h.el('analystExplainThis').disabled, true);
  assert.equal(h.el('analystSend').disabled, true);
  assert.equal(h.el('analystQuestion').disabled, true);
  assert.match(h.el('analystSelectionPrivacy').textContent, /Page mode is only available with local providers/);

  // Switch back to 'local'
  h.el('analystProvider').value = 'local';
  h.el('analystProvider').dispatchEvent(event('change'));
  assert.equal(h.el('analystExplainThis').disabled, false);
  assert.equal(h.el('analystSend').disabled, false);
  assert.equal(h.el('analystQuestion').disabled, false);

  // Test server error 400 local_only mapped plainly
  const h2 = await setup({
    sections: fakeSections,
    ask: () => response({ code: 'local_only', detail: 'Local only' }, 400)
  });
  await h2.open();
  h2.el('analystPick').click();
  h2.sections._sectionRoot.click();
  h2.el('analystExplainThis').click();
  await flush();
  assert.equal(h2.status(), 'Page mode is only available with local providers. Choose a local provider and try again.');
});

test('Show me button highlights control and scrolls into view for 3s, never clicking or operating it', async () => {
  const h = await setup({ sections: fakeSections, ask: () => response(pageAnswer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();
  h.el('analystExplainThis').click();
  await flush();

  const controlEl = h.sections._controlEl;
  let clicked = false, changed = false, focused = false;
  controlEl.addEventListener('click', () => { clicked = true; });
  controlEl.addEventListener('change', () => { changed = true; });
  controlEl.addEventListener('focus', () => { focused = true; });

  const showMe = h.el('analystTurns').querySelector('.analyst-ref-btn');
  assert.ok(showMe);
  assert.equal(showMe.textContent, 'Show me: Outcome (y)');

  showMe.click();

  assert.equal(controlEl.classList.contains('analyst-ref-highlight'), true);
  assert.equal(controlEl._scrolledIntoView, true);
  assert.equal(clicked, false, 'Show me must NEVER click the control');
  assert.equal(changed, false, 'Show me must NEVER change the control');
  assert.equal(focused, false, 'Show me must NEVER focus the control');

  // After 3 seconds, highlight is removed
  h.finishTimeouts();
  assert.equal(controlEl.classList.contains('analyst-ref-highlight'), false);
});

test('Show me on missing control announces plain message', async () => {
  const h = await setup({
    sections: doc => fakeSections(doc, { resolveNull: true }),
    ask: () => response(pageAnswer())
  });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();
  h.el('analystExplainThis').click();
  await flush();

  const showMe = h.el('analystTurns').querySelector('.analyst-ref-btn');
  showMe.click();

  assert.equal(h.status(), 'That control isn\'t on the page right now.');
});

test('citations with source page display as This section in turns and Markdown export', async () => {
  const h = await setup({ sections: fakeSections, ask: () => response(pageAnswer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();
  h.el('analystExplainThis').click();
  await flush();

  const citeUl = h.el('analystTurns').querySelector('.analyst-citations');
  assert.ok(citeUl);
  const citeLi = citeUl.querySelector('li');
  assert.ok(citeLi);
  assert.equal(citeLi.textContent, 'This section');

  h.el('analystExportMarkdown').click();
  const md = await h.downloads[0].blob.text();
  assert.ok(md.includes('- This section'));
});

test('exports carry selection title and never carry raw context in JSON or Markdown', async () => {
  const h = await setup({ sections: fakeSections, ask: () => response(pageAnswer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._sectionRoot.click();
  h.el('analystExplainThis').click();
  await flush();

  // Export JSON
  h.el('analystExportJSON').click();
  const json = JSON.parse(await h.downloads[0].blob.text());
  assert.equal(json.turns.length, 2);
  const assistantTurn = json.turns[1];
  assert.deepEqual(assistantTurn.selection, { id: 'correlate', title: 'Correlate · lag-aware Spearman' });
  assert.equal(assistantTurn.context, undefined, 'raw context must not be in export');
  const jsonStr = JSON.stringify(json);
  assert.equal(jsonStr.includes('viewport'), false, 'viewport data must not be in export');
  assert.equal(jsonStr.includes('pairs'), false, 'underlying data must not be in export');

  // Export Markdown
  h.el('analystExportMarkdown').click();
  const md = await h.downloads[1].blob.text();
  assert.ok(md.includes('Selection: Correlate · lag-aware Spearman'));
  assert.equal(md.includes('viewport'), false);
  assert.equal(md.includes('pairs'), false);
});

test('missing or throwing window.AnalystSections leaves pick mode unavailable and the analyst panel functions normally', async () => {
  // Missing AnalystSections
  const h = await setup({ sections: undefined });
  await h.open();
  assert.equal(h.el('analystPick').disabled, true);
  assert.equal(h.el('analystSectionSelect').disabled, true);
  assert.equal(h.el('analystSectionSelectBtn').disabled, true);

  h.el('analystPick').dispatchEvent(event('click'));
  assert.equal(h.status(), 'Section picking is unavailable.');

  // Normal ask works
  await h.send('What is robust z?');
  assert.equal(h.posts().length, 1);
  assert.equal(h.posts()[0].body.mode, 'explain');

  // Throwing AnalystSections
  const throwing = await setup({
    sections: {
      list() { throw new Error('registry broken'); },
      fromElement() { throw new Error('registry broken'); }
    }
  });
  await throwing.open();
  assert.equal(throwing.el('analystPick').disabled, true);
  assert.doesNotThrow(() => throwing.el('analystPick').dispatchEvent(event('click')));
  await throwing.send('Still works');
  assert.equal(throwing.posts().length, 1);
});

// ------------------------------------------------------------------ insights digest
const bundle = () => ({
  page: 'review', view: 'night', range_days: 30, latest_day: '2026-11-11',
  items: [
    { id: 'I-1', source: 'signal', title: 'Resting HR above your baseline',
      data: { metric: 'rhr', value: 58, zz_marker: 47.11 },
      target: { section: 'signals', element: 'sig-hr' } },
    { id: 'I-2', source: 'finding', title: 'Deep sleep % lower after late workouts',
      data: { rho: -0.34 }, target: { section: 'noteworthy', element: null } },
    { id: 'I-3', source: 'event', title: 'Logged: head cold',
      data: { kind: 'symptom' }, target: { section: 'rail', element: null } }
  ],
  notes: [{ item: 'I-3', text: 'sore throat' }],
  trimmed: false
});
const standsOut = () => [
  { text: 'Resting HR has been above baseline for 4 nights (z 2.6).', strength: 'strong', cites: ['I-1', 'I-3'] },
  { text: 'Deep sleep % has been lower after late workouts.', strength: 'moderate', cites: ['I-2'] },
  { text: 'A minor blip in coverage.', strength: 'weak', cites: ['I-9'] }
];
const suggestions = () => [
  { text: 'Log how you feel for the next few days.', kind: 'app', cites: ['I-3'] },
  { text: 'Keep an eye on evening workout timing.', kind: 'habit', cites: ['I-2'] }
];
const insightsCitation = { id: 'I-1', title: 'Resting HR above your baseline', source: 'insights' };
const insightsAnswer = (extra = {}) => ({
  mode: 'insights', provider: 'local', model: 'qwen',
  answer: 'Two things stand out in the last 30 nights.',
  abstain: false, verified: true, unverified: [], citations: [insightsCitation],
  stands_out: standsOut(), suggestions: suggestions(),
  targets: [
    { id: 'I-1', label: 'Resting HR above your baseline', section: 'signals', element: 'sig-hr' },
    { id: 'I-2', label: 'Deep sleep % lower after late workouts', section: 'noteworthy', element: null }
  ],
  retried: false, elapsed_ms: 9100, answered_at: '2026-11-12T10:30:00-05:00', ...extra
});
function fakeInsights(overrides = {}) {
  return {
    calls: [],
    build(opts) {
      this.calls.push(opts);
      if (overrides.throw) throw new Error('engine failed');
      if (overrides.return !== undefined) return overrides.return;
      return { context: overrides.context || bundle(), stats: { trimmed: false } };
    }
  };
}
function fakeInsightsSections(doc) {
  const mk = (id, childId) => {
    const root = doc.createElement('section');
    root.id = 'sec-' + id;
    let child = null;
    if (childId) { child = doc.createElement('div'); child.id = childId; root.appendChild(child); }
    doc.body.appendChild(root);
    return { root, child };
  };
  const signals = mk('signals', 'sig-hr');
  const noteworthy = mk('noteworthy', null);
  const rail = mk('rail', null);
  const defs = [
    { id: 'signals', title: 'Signals', root: signals.root },
    { id: 'noteworthy', title: 'Noteworthy', root: noteworthy.root },
    { id: 'rail', title: 'Rail', root: rail.root }
  ];
  return {
    _signals: signals, _noteworthy: noteworthy, _rail: rail,
    list: () => defs.map(d => ({ id: d.id, title: d.title, root: d.root })),
    fromElement(el) {
      for (const d of defs) if (d.root.contains(el)) return { id: d.id, title: d.title, root: d.root };
      return null;
    },
    visible: () => defs.map(d => ({ id: d.id, title: d.title })),
    resolveRef: () => null,
    highlightedText: () => ''
  };
}

test('What stands out? button sits next to Explain a section and shares its disabled states', async () => {
  const h = await setup({ insights: fakeInsights() });
  await h.open();
  const btn = h.el('analystInsights');
  assert.equal(btn.tagName, 'BUTTON');
  assert.equal(btn.textContent, 'What stands out?');
  assert.equal(btn.parentElement, h.el('analystPick').parentElement, 'same row/group as the pick button');
  assert.equal(btn.disabled, false);
  // static build / analyst not set up: disabled like the pick button
  const s = await setup({ served: false, insights: fakeInsights() });
  await s.open();
  assert.equal(s.el('analystInsights').disabled, true);
  const off = await setup({ get: () => response({ enabled: false, default: null, providers: [] }),
    insights: fakeInsights() });
  await off.open();
  assert.equal(off.el('analystInsights').disabled, true);
  // while a request is pending: disabled; restored after
  let finish;
  const p = await setup({ ask: () => new Promise(resolve => { finish = resolve; }), insights: fakeInsights() });
  await p.open();
  await p.send('Busy');
  assert.equal(p.el('analystInsights').disabled, true);
  finish(response(answer())); await flush();
  assert.equal(p.el('analystInsights').disabled, false);
});

test('missing, throwing or context-less AnalystInsights shows a plain message and sends nothing', async () => {
  const h = await setup();
  await h.open();
  h.el('analystInsights').click(); await flush();
  assert.equal(h.posts().length, 0);
  assert.match(h.status(), /digest/i);
  assert.equal(h.el('analystInsightsChip').hidden, true);
  for (const bad of [{ throw: true }, { return: null }, { return: {} }, { return: { context: null } }]) {
    const f = fakeInsights(bad);
    const t = await setup({ insights: f });
    await t.open();
    t.el('analystInsights').click(); await flush();
    assert.equal(f.calls.length, 1, 'build attempted exactly once');
    assert.equal(t.posts().length, 0, 'no request without a context');
    assert.equal(t.el('analystInsightsChip').hidden, true, 'no chip without a context');
    assert.match(t.status(), /digest/i);
  }
});

test('click builds once, shows the chip with privacy line, and sends the documented insights request', async () => {
  const f = fakeInsights();
  const h = await setup({ insights: f, ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  assert.equal(f.calls.length, 1);
  assert.equal(h.posts().length, 1);
  const p = h.posts()[0];
  assert.equal(p.url, '/api/analyst/ask');
  assert.equal(p.method, 'POST');
  assert.deepEqual(p.headers, { 'Content-Type': 'application/json', 'X-Constellation': 'analyst' });
  assert.equal(p.body.mode, 'insights');
  assert.equal(p.body.question, 'What stands out?');
  assert.equal(p.body.provider, 'local');
  assert.equal(p.body.model, 'qwen');
  assert.deepEqual(p.body.history, []);
  assert.deepEqual(p.body.context, bundle());
  assert.equal(h.el('analystInsightsChip').hidden, false);
  assert.equal(h.el('analystInsightsChipTitle').textContent, 'Insights: last 30 nights · 3 items');
  assert.equal(h.el('analystInsightsPrivacy').hidden, false);
  assert.equal(h.el('analystInsightsPrivacy').textContent, 'These values go to the local model.');
  assert.equal(h.el('analystInsightsClear').tagName, 'BUTTON');
  assert.match(h.el('analystMode').textContent, /Insights ·/);
  assert.equal(h.el('analystQuestion').getAttribute('placeholder'), 'Ask a follow-up about your data');
});

test('insights chip and section selection are exclusive in both directions', async () => {
  const h = await setup({ insights: fakeInsights(), sections: fakeInsightsSections,
    ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystPick').click();
  h.sections._signals.root.click();
  assert.equal(h.el('analystSelection').hidden, false);
  h.el('analystInsights').click(); await flush();
  assert.equal(h.posts()[0].body.mode, 'insights');
  assert.equal(h.el('analystSelection').hidden, true, 'insights clears the section selection');
  assert.equal(h.el('analystSelectionPrivacy').hidden, true);
  assert.equal(h.el('analystExplainThis').hidden, true);
  assert.equal(h.el('analystInsightsChip').hidden, false);
  h.el('analystPick').click();
  h.sections._rail.root.click();
  assert.equal(h.el('analystInsightsChip').hidden, true, 'picking a section clears the insights chip');
  assert.equal(h.el('analystInsightsPrivacy').hidden, true);
  assert.equal(h.el('analystSelection').hidden, false);
});

test('clearing the insights chip returns to Explain mode without a context', async () => {
  const h = await setup({ insights: fakeInsights(), ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  assert.equal(h.el('analystInsightsChip').hidden, false);
  h.el('analystInsightsClear').click();
  assert.equal(h.el('analystInsightsChip').hidden, true);
  assert.equal(h.el('analystInsightsPrivacy').hidden, true);
  assert.equal(h.el('analystMode').textContent, MODE);
  assert.equal(h.el('analystQuestion').getAttribute('placeholder'), "Ask about Constellation's metrics or methods");
  assert.equal(h.doc.activeElement, h.el('analystInsights'));
  await h.send('Plain explain question');
  assert.equal(h.posts()[1].body.mode, 'explain');
  assert.equal(Object.prototype.hasOwnProperty.call(h.posts()[1].body, 'context'), false);
});

test('follow-up questions keep insights mode and the same bundle context', async () => {
  const h = await setup({ insights: fakeInsights(),
    ask: call => response(call.body.question === 'What stands out?'
      ? insightsAnswer()
      : insightsAnswer({ answer: 'Follow-up done.' })) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  await h.send('Why is resting HR high?');
  const p = h.posts()[1];
  assert.equal(p.body.mode, 'insights');
  assert.equal(p.body.question, 'Why is resting HR high?');
  assert.deepEqual(p.body.context, bundle());
  // The model needs its own digest for follow-ups, not just the one-line overview.
  assert.deepEqual(p.body.history, [
    { role: 'user', content: 'What stands out?' },
    { role: 'assistant', content: [
      'Two things stand out in the last 30 nights.',
      'Stands out:',
      '- (strong; I-1, I-3) Resting HR has been above baseline for 4 nights (z 2.6).',
      '- (moderate; I-2) Deep sleep % has been lower after late workouts.',
      '- (weak; I-9) A minor blip in coverage.',
      'Suggestions:',
      '- (app; I-3) Log how you feel for the next few days.',
      '- (habit; I-2) Keep an eye on evening workout timing.'
    ].join('\n') }
  ]);
});

test('digest renders stand-outs with strength badges, Show me buttons, and labelled suggestions', async () => {
  const h = await setup({ insights: fakeInsights(), sections: fakeInsightsSections,
    ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  const turns = h.el('analystTurns');
  assert.ok(turns.textContent.includes('Two things stand out in the last 30 nights.'));
  const rows = turns.querySelectorAll('.analyst-standout');
  assert.equal(rows.length, 3);
  assert.equal(rows[0].querySelector('.analyst-standout-strength').textContent, 'strong');
  assert.ok(rows[0].querySelector('.analyst-standout-strength').classList.contains('analyst-strength-strong'));
  assert.equal(rows[1].querySelector('.analyst-standout-strength').textContent, 'moderate');
  assert.equal(rows[2].querySelector('.analyst-standout-strength').textContent, 'weak');
  assert.ok(rows[0].textContent.includes('Resting HR has been above baseline'));
  const sugg = turns.querySelectorAll('.analyst-suggestion');
  assert.equal(sugg.length, 2);
  assert.equal(sugg[0].querySelector('.analyst-suggestion-kind').textContent, 'In the app');
  assert.equal(sugg[1].querySelector('.analyst-suggestion-kind').textContent, 'Worth trying or watching');
  assert.ok(sugg[0].textContent.includes('Log how you feel'));
  // Show me only where a target matches the cites (I-9 has none)
  const showBtns = turns.querySelectorAll('.analyst-show-btn');
  assert.equal(showBtns.length, 2);
  assert.equal(showBtns[0].tagName, 'BUTTON');
  assert.equal(showBtns[0].textContent, 'Show me');
  assert.equal(showBtns[0].disabled, false);
  // item citations render like other citations
  assert.ok(turns.textContent.includes('I-1 · Resting HR above your baseline (insights)'));
});

test('unverified digest values keep the caution line like other answers', async () => {
  const h = await setup({ insights: fakeInsights(),
    ask: () => response(insightsAnswer({ verified: false, unverified: ['9001'] })) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  const caution = h.el('analystTurns').querySelector('.analyst-caution');
  assert.ok(caution);
  assert.ok(caution.textContent.includes('9001'));
});

test('Show me scrolls to and highlights the target element, or the section root; never operates it', async () => {
  const h = await setup({ insights: fakeInsights(), sections: fakeInsightsSections,
    ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  const sigEl = h.sections._signals.child;
  let clicked = false, changed = false;
  sigEl.addEventListener('click', () => { clicked = true; });
  sigEl.addEventListener('change', () => { changed = true; });
  const btns = h.el('analystTurns').querySelectorAll('.analyst-show-btn');
  btns[0].click();
  assert.equal(sigEl._scrolledIntoView, true, 'element target scrolled into view');
  assert.equal(sigEl.classList.contains('analyst-ref-highlight'), true);
  assert.equal(h.sections._signals.root._scrolledIntoView, undefined, 'root not scrolled when the element is found');
  assert.equal(clicked, false, 'Show me must never click the target');
  assert.equal(changed, false, 'Show me must never change the target');
  h.finishTimeouts();
  assert.equal(sigEl.classList.contains('analyst-ref-highlight'), false, 'highlight cleared like page mode');
  // element null: the section root itself
  btns[1].click();
  assert.equal(h.sections._noteworthy.root._scrolledIntoView, true);
  assert.equal(h.sections._noteworthy.root.classList.contains('analyst-ref-highlight'), true);
  h.finishTimeouts();
});

test('Show me falls back to the root for a missing element and announces unknown sections plainly', async () => {
  const h = await setup({ insights: fakeInsights(), sections: fakeInsightsSections,
    ask: () => response(insightsAnswer({ targets: [
      { id: 'I-1', label: 'Resting HR above your baseline', section: 'signals', element: 'gone-element' },
      { id: 'I-2', label: 'Deep sleep', section: 'nowhere', element: null }
    ] })) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  const btns = h.el('analystTurns').querySelectorAll('.analyst-show-btn');
  btns[0].click();
  assert.equal(h.sections._signals.root._scrolledIntoView, true, 'falls back to the section root');
  assert.equal(h.sections._signals.root.classList.contains('analyst-ref-highlight'), true);
  h.finishTimeouts();
  btns[1].click();
  assert.equal(h.status(), "That section isn't on the page right now.");
});

test('exports carry the digest and chip title but never the bundle context', async () => {
  const h = await setup({ insights: fakeInsights(), ask: () => response(insightsAnswer()) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  h.el('analystExportJSON').click();
  const json = JSON.parse(await h.downloads[0].blob.text());
  const turn = json.turns[1];
  assert.equal(turn.context, undefined, 'raw context must not be exported');
  assert.deepEqual(turn.insights, {
    title: 'Insights: last 30 nights · 3 items',
    stands_out: [
      { text: 'Resting HR has been above baseline for 4 nights (z 2.6).', strength: 'strong' },
      { text: 'Deep sleep % has been lower after late workouts.', strength: 'moderate' },
      { text: 'A minor blip in coverage.', strength: 'weak' }
    ],
    suggestions: [
      { text: 'Log how you feel for the next few days.', kind: 'app' },
      { text: 'Keep an eye on evening workout timing.', kind: 'habit' }
    ]
  });
  const str = JSON.stringify(json);
  assert.equal(str.includes('47.11'), false, 'bundle values must not leak');
  assert.equal(str.includes('zz_marker'), false);
  assert.equal(str.includes('sore throat'), false, 'bundle notes must not leak');
  h.el('analystExportMarkdown').click();
  const md = await h.downloads[1].blob.text();
  assert.ok(md.includes('Insights: last 30 nights · 3 items'));
  assert.ok(md.includes('- [strong] Resting HR has been above baseline for 4 nights (z 2.6).'));
  assert.ok(md.includes('- [app] Log how you feel for the next few days.'));
  assert.equal(md.includes('47.11'), false);
  assert.equal(md.includes('sore throat'), false);
});

test('digest text is plain text only: no HTML sinks with response text', async () => {
  const hostile = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const a = insightsAnswer({
    answer: hostile,
    stands_out: [{ text: hostile, strength: 'strong', cites: ['I-1'] }],
    suggestions: [{ text: hostile, kind: 'app', cites: ['I-1'] }],
    targets: [{ id: 'I-1', label: hostile, section: 'signals', element: null }],
    citations: [{ id: '<script>', title: hostile, source: 'insights' }]
  });
  const h = await setup({ insights: fakeInsights(), sections: fakeInsightsSections, ask: () => response(a) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  const t = h.el('analystTurns');
  assert.equal(t.querySelectorAll('script').length, 0);
  assert.equal(t.querySelectorAll('img').length, 0);
  assert.ok(t.textContent.includes(hostile));
  assert.ok(t.querySelector('.analyst-standout-strength'));
});

test('insights need a local provider: refused up front, blocked when the provider changes', async () => {
  const f = fakeInsights();
  const h = await setup({ insights: f });
  await h.open();
  h.el('analystProvider').value = 'other';
  h.el('analystProvider').dispatchEvent(event('change'));
  h.el('analystInsights').click(); await flush();
  assert.equal(f.calls.length, 0, 'no bundle built for a non-local provider');
  assert.equal(h.posts().length, 0);
  assert.match(h.status(), /only available with local providers/i);

  const h2 = await setup({ insights: fakeInsights(), ask: () => response(insightsAnswer()) });
  await h2.open();
  h2.el('analystInsights').click(); await flush();
  h2.el('analystProvider').value = 'other';
  h2.el('analystProvider').dispatchEvent(event('change'));
  assert.equal(h2.el('analystQuestion').disabled, true);
  assert.equal(h2.el('analystSend').disabled, true);
  assert.match(h2.el('analystInsightsPrivacy').textContent, /only available with local providers/i);
  h2.el('analystProvider').value = 'local';
  h2.el('analystProvider').dispatchEvent(event('change'));
  assert.equal(h2.el('analystQuestion').disabled, false);
  assert.equal(h2.el('analystInsightsPrivacy').textContent, 'These values go to the local model.');
  await h2.send('Follow-up');
  assert.equal(h2.posts()[1].body.mode, 'insights');
});

test('a local_only server error in insights mode maps to an insights message', async () => {
  const h = await setup({ insights: fakeInsights(),
    ask: () => response({ code: 'local_only', detail: 'private server detail' }, 400) });
  await h.open();
  h.el('analystInsights').click(); await flush();
  assert.equal(h.status(), 'Insights are only available with local providers. Choose a local provider and try again.');
});

test('insights styles wrap at narrow widths, hide with [hidden], and keep keyboard focus visible', async () => {
  const { css } = await sources;
  assert.match(css, /\.analyst-pick-buttons\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.analyst-insights-chip\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.analyst-insights-chip\[hidden\]\s*\{\s*display:\s*none/);
  assert.match(css, /\.analyst-standout\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.analyst-suggestion\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /@media\s*\(max-width:\s*480px\)/);
  assert.match(css, /:focus-visible/);
});
