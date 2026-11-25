// Analyst section describers B1: Signals, Correlate, FDR scan, Noteworthy, inspector.
// Synthetic mini-DOM in a vm: no page, no personal data, no server, nothing fetched. Modelled on
// the markup the review page actually renders (signals.js, correlate.js, noteworthy_panel.js,
// shared/inspector.js) with fully synthetic values.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const J = v => JSON.parse(JSON.stringify(v));
const REG_SRC = fs.readFileSync(path.join(__dirname, 'review', 'analyst_sections.js'), 'utf8');
const B1_SRC = fs.readFileSync(path.join(__dirname, 'review', 'analyst_sections_b1.js'), 'utf8');

// ------------------------------------------------------------------ mini DOM
function createDOM() {
  let activeElement = null;
  const elementsById = new Map();
  let listenerTotal = 0;

  // Leaf supports tag, #id, .class and [attr] / [attr="v"] / [attr^="v"] / [attr*="v"];
  // ancestor parts are verified by walking parentElement (descendant combinator only).
  function matches(n, sel) {
    if (!sel || n.tagName === '#TEXT') return false;
    const parts = sel.trim().split(/\s+/);
    let node = n, pi = parts.length - 1;
    while (node && node.tagName !== '#BODY' && pi >= 0) {
      const leaf = parts[pi];
      // Attribute values may contain dots/hashes (e.g. a[href^="x.html"]); tokenize
      // tag/id/class only on the leaf with bracket groups removed.
      const bare = leaf.replace(/\[[^\]]*\]/g, '');
      const tagMatch = bare.match(/^([a-z0-9_-]+)/i);
      if (tagMatch && node.tagName !== tagMatch[1].toUpperCase()) return false;
      const idMatch = bare.match(/#([A-Za-z0-9_-]+)/);
      if (idMatch && node.id !== idMatch[1]) return false;
      for (const cm of [...bare.matchAll(/\.([A-Za-z0-9_-]+)/g)]) {
        if (!node.classList.contains(cm[1])) return false;
      }
      for (const am of [...leaf.matchAll(/\[([A-Za-z0-9_-]+)(?:([*^$])?="([^"]*)")?\]/g)]) {
        if (!node.hasAttribute(am[1])) return false;
        const want = am[3];
        if (want === undefined) continue;
        const actual = node.getAttribute(am[1]);
        if (am[2] === '*' && !actual.includes(want)) return false;
        else if (am[2] === '^' && !actual.startsWith(want)) return false;
        else if (am[2] === '$' && !actual.endsWith(want)) return false;
        else if (!am[2] && actual !== want) return false;
      }
      if (pi === 0) return true;
      pi -= 1;
      node = node.parentElement;
    }
    return false;
  }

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
      value: '', parentElement: null,
      _box: { top: 0, bottom: 100, width: 100 },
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
      getBoundingClientRect() { return el._box; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn); listenerTotal += 1;
      },
      removeEventListener(type, fn) { const a = listeners.get(type); if (a) { const i = a.indexOf(fn); if (i >= 0) { a.splice(i, 1); listenerTotal -= 1; } } },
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
        this._html = String(html); children.length = 0;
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
  return { doc, win, listenerCount: () => listenerTotal };
}

function serialize(el) {
  const has = (el, a) => (el.hasAttribute && el.hasAttribute(a)) ? '[' + a + ']' : '';
  const parts = [el.tagName + (el.id ? '#' + el.id : '') + (el.className ? '.' + el.className.replace(/\s+/g, '.') : ''),
    el.disabled ? '[disabled]' : '', has(el, 'hidden'), has(el, 'open'), has(el, 'selected'),
    has(el, 'aria-pressed') ? '[aria-pressed=' + el.getAttribute('aria-pressed') + ']' : ''];
  let out = parts.filter(Boolean).join('') + '{v=' + String(el.value) + '}';
  (el.children || []).forEach(c => { out += serialize(c); });
  return out;
}

// ------------------------------------------------------------------ synthetic page
// Markup mirrors the real render output (signals.js / correlate.js scan table / noteworthy_panel.js /
// shared/inspector.js) with synthetic values only. U+2212 is the minus sign the page renders.
const SIGNALS_HTML = `
<div class="panel" id="signals">
  <h2>Signals · derived, vs own prior 28 days</h2>
  <div class="sig">
    <h3>Night ending 2026-11-10</h3>
    <div class="row-kv" data-sig="rhr" title="Resting HR, overnight mean"><span>Resting HR</span><b>55.0 bpm<small>28d med 48.2 bpm</small></b><span class="z bad">z +2.1</span></div>
    <div class="row-kv" data-sig="hrv7"><span>HRV 7d</span><b>41 ms<small>normal 36–48</small></b><span class="z good">z +1.6</span></div>
    <div class="row-kv" data-sig="spo2_nadir"><span>SpO2 nadir</span><b>88 %<small>28d med 90 %</small></b><span class="z odd">z −1.8</span></div>
    <h3>Day 2026-11-10</h3>
    <div class="row-kv" data-sig="steps"><span>Steps</span><b>8432<small>28d med 9100</small></b><span class="z"></span></div>
  </div>
  <p class="note">ADI parts (robust z vs prior 28 nights, + = strain): RHR <b>+0.42</b> · resp <b>+0.10</b> · HRV <b>+0.31</b> · sleep stress <b>+0.15</b></p>
  <button type="button" class="linkish" id="sigAll">Show 12 more in-range signals</button>
  <h3 class="sub">Regime on this date · mean-shift change-points</h3>
  <div class="sig">
    <div class="row-kv"><span>Resting HR</span><b>48.2 bpm from 2026-09-01<small>prev 47.9 bpm</small></b></div>
  </div>
  <p class="note">z = (value − median) / (1.4826·MAD) over the prior 28 days.</p>
</div>`;

const CORRELATE_HTML = `
<div class="panel" id="correlate">
  <h2>Correlate · lag-aware Spearman</h2>
  <div class="ctl">
    <label title="The outcome">Outcome y <select id="cy"><option value="x_ln_rmssd">ln RMSSD</option><option value="x_rhr" selected>Resting HR (bpm)</option></select></label>
    <label title="The driver">Exposure x <select id="cxk"><option value="x_caffeine_mg" selected>Caffeine (mg)</option><option value="x_steps">Steps</option></select></label>
    <label>Values <select id="cmode"><option value="anom" selected>Anomaly vs ±14d median</option><option value="raw">Raw</option></select></label>
    <label>Window <select id="cwin"><option value="90">90 days</option><option value="365">365 days</option><option value="all" selected>All history</option></select></label>
    <label>Scan <select id="cdir"><option value="y" selected>exposures for outcome y</option><option value="x">outcomes for exposure x</option></select></label>
  </div>
  <p class="note" id="cxSummary">night→D · day D+1 · x precedes y · ρ <b>−0.31</b> · n <b>88</b> · n_eff <b>52</b> · p <b>0.040</b></p>
  <div class="lagstrip">
    <button type="button" data-lag="-3" title="night→D−3 · day D+1 · y precedes x · n=80 n_eff=48 p=0.310"><span class="lv">−0.05</span><i></i><span>lag −3</span></button>
    <button type="button" data-lag="-2" title="night→D−2 · day D+1 · y precedes x · n=82 n_eff=49 p=0.280"><span class="lv">−0.08</span><i></i><span>lag −2</span></button>
    <button type="button" data-lag="-1" title="night→D−1 · day D+1 · y precedes x · n=84 n_eff=50 p=0.190"><span class="lv">−0.12</span><i></i><span>lag −1</span></button>
    <button type="button" data-lag="0" title="night→D · day D+1 · y precedes x · n=88 n_eff=52 p=0.060"><span class="lv">−0.29</span><i></i><span>lag 0</span></button>
    <button type="button" data-lag="1" class="on" title="night→D · day D+1 · x precedes y · n=88 n_eff=52 p=0.040"><span class="lv">−0.31</span><i></i><span>lag +1</span></button>
    <button type="button" data-lag="2" title="night→D · day D+2 · x precedes y · n=86 n_eff=51 p=0.090"><span class="lv">−0.22</span><i></i><span>lag +2</span></button>
    <button type="button" data-lag="3" title="night→D · day D+3 · x precedes y · n=85 n_eff=50 p=0.240"><span class="lv">−0.09</span><i></i><span>lag +3</span></button>
  </div>
  <div class="legend"><span>x Δ Caffeine (mg) 120…180</span><span>y Δ Resting HR 46…52</span><span>orange = selected day as x</span></div>
  <h2 style="margin-top:14px">FDR scan · what moves with Resting HR</h2>
  <p class="note" id="scanSummary">246 tests (lags 0, 1, 2 × candidates) · Benjamini–Hochberg q · <b>3</b> at q &lt; 0.10 · 58 same-family series excluded · 12 pairings skipped for n &lt; 20. Click a row to inspect it.</p>
  <div class="scanwrap"><table class="scan"><thead><tr><th>Exposure x</th><th>Pairing</th><th class="num">ρ</th><th class="num">n</th><th class="num">n_eff</th><th class="num">q (BH)</th><th class="act">Inspect</th></tr></thead><tbody>
    <tr class="pass on" data-x="x_caffeine_mg" data-lag="1"><td title="Caffeine">Caffeine<small>Logged events</small></td><td>day D · night→D+1</td><td class="num neg">−0.31</td><td class="num">88</td><td class="num">52</td><td class="num">0.040</td><td class="act"><button type="button" class="btn-inspect-scan" data-scan-x="x_caffeine_mg" data-scan-y="x_rhr" data-scan-lag="1" data-scan-idx="0" aria-label="Inspect finding for Caffeine">Inspect</button></td></tr>
    <tr data-x="x_steps" data-lag="2"><td title="Steps">Steps<small>Movement</small></td><td>day D · night→D+2<em class="rev">reverse</em></td><td class="num pos">0.24</td><td class="num">85</td><td class="num">49</td><td class="num">0.062</td><td class="act"><button type="button" class="btn-inspect-scan" data-scan-x="x_steps" data-scan-y="x_rhr" data-scan-lag="2" data-scan-idx="1">Inspect</button></td></tr>
  </tbody></table></div>
  <section id="eventContext">
    <h2>Logged symptom context · descriptive</h2>
    <label class="note">Flag <select id="cmarker"><option value="symptom.fog" selected>symptom fog (12 logged days)</option></select></label>
  </section>
  <p class="note">Association, not cause.</p>
</div>`;

const NOTEWORTHY_HTML = `
<div class="panel noteworthy" id="noteworthy">
  <h2>Noteworthy findings · on demand</h2>
  <p class="note">Candidates are generated only when you ask; they never update in the background.</p>
  <div class="ctl nw-controls">
    <label>Outcome y <select id="nwOutcome"><option value="x_rhr" selected>Resting HR (bpm)</option></select></label>
    <label>Values <select id="nwMode"><option value="anom" selected>Anomaly vs ±14d median</option></select></label>
    <label>Window <select id="nwWin"><option value="all" selected>All history</option></select></label>
    <button type="button" id="nwGenerate" data-act="generate" class="nw-generate">Refresh findings</button>
  </div>
  <div class="nw-status" id="nwStatus" role="status">Generated 24 candidates. Use the filters to explore; Show more reveals additional variants.</div>
  <p class="note nw-snapshot"><b>Snapshot 2026-11-10</b> · outcome <b>Resting HR</b> · anomaly values · all history · generated 2026-11-11 09:12 · policy: Grouped by observation type (unusual, sustained, association, coverage).</p>
  <div class="nw-cats">
    <div class="nw-cat" data-cat="unusual"><b>unusual</b><span class="nw-cat-count">2</span><span class="nw-cat-reason">Selection rules and evidence are shown on the cards.</span></div>
    <div class="nw-cat" data-cat="sustained"><b>sustained</b><span class="nw-cat-count">0</span><span class="nw-cat-reason">No sustained deviation: requires 3 consecutive measured days.</span></div>
  </div>
  <div class="nw-filters" role="group">
    <button type="button" class="nw-filter on" data-act="filter" data-filter="active" aria-pressed="true">Active (2)</button>
    <button type="button" class="nw-filter" data-act="filter" data-filter="saved" aria-pressed="false">Saved (0)</button>
    <button type="button" class="nw-filter" data-act="filter" data-filter="dismissed" aria-pressed="false">Dismissed (0)</button>
    <button type="button" class="nw-filter" data-act="filter" data-filter="stale" aria-pressed="false">Stale (1)</button>
  </div>
  <div class="nw-list" id="nwList">
    <article class="nw-item" data-ix="0" data-key="k0">
      <h3>Resting HR unusual<span class="nw-cat-chip">unusual</span></h3>
      <p class="nw-card-summary">55.0 bpm, compared with your prior 28-day median of 48.2 bpm (28/28 measured dates).</p>
      <details class="nw-details"><summary>Why this appears · evidence &amp; limits</summary><p class="nw-reason">|robust z| ≥ 3 against the trailing baseline.</p></details>
      <div class="nw-actions">
        <button type="button" data-act="inspect" data-ix="0">Inspect metric</button>
        <button type="button" data-act="day" data-date="2026-11-07">Day 2026-11-07</button>
        <button type="button" class="nw-persist" data-act="bookmark" data-ix="0" aria-pressed="true">Bookmark</button>
        <button type="button" class="nw-persist" data-act="dismiss" data-ix="0" aria-pressed="false">Dismiss</button>
      </div>
      <details class="nw-note" open><summary>Your saved note · shared on this server</summary><label>Your note<textarea maxlength="4000" data-act="note" data-ix="0" placeholder="Why this matters to you">Watch caffeine on race weeks.</textarea></label>
      <button type="button" class="nw-persist" data-act="save-note" data-ix="0">Save note</button></details>
    </article>
    <article class="nw-item" data-ix="1" data-key="k1">
      <h3>Steps ↔ Resting HR<span class="nw-cat-chip">association</span></h3>
      <p class="nw-card-summary">These series moved together across 88 paired dates at lag 1 calendar days. Exploratory association, not cause.</p>
      <div class="nw-actions"><button type="button" data-act="inspect" data-ix="1">Inspect pair</button><button type="button" class="nw-persist" data-act="bookmark" data-ix="1" aria-pressed="false">Bookmark</button><button type="button" class="nw-persist" data-act="dismiss" data-ix="1" aria-pressed="false">Dismiss</button></div>
    </article>
    <article class="nw-item nw-stale-item">
      <h3>Deep sleep %<span class="nw-cat-chip">stale</span></h3>
      <p class="nw-reason">Saved bookmark · note from noteworthy-v1 · 2026-10-30 — no longer matching current evidence, kept for your record.</p>
      <p class="nw-reason">“Started magnesium.”</p>
    </article>
    <button type="button" class="nw-more" data-act="more">Show more (10 more variants)</button>
  </div>
</div>`;

const INSPECTOR_METRIC_HTML = `
<div class="inspector-overlay" id="metricInspector" role="dialog" aria-modal="true">
  <div class="inspector-card">
    <div class="inspector-head">
      <div class="inspector-title-wrap">
        <span class="inspector-badge bad">Autonomic · night</span>
        <h2 class="inspector-title" id="inspectorTitle" tabindex="0">Resting HR</h2>
        <p class="inspector-sub">Key: rhr · Units: bpm</p>
      </div>
      <button type="button" class="inspector-close" id="inspectorCloseBtn" aria-label="Close inspector">×</button>
    </div>
    <div class="inspector-meaning"><p>Overnight resting heart rate.</p></div>
    <div class="inspector-value-box">
      <div class="inspector-stat"><span class="inspector-stat-label">Observation on 2026-11-10</span><span class="inspector-stat-val bad">55.0 bpm</span><span class="inspector-stat-sub">Robust z: +2.10</span></div>
      <div class="inspector-stat"><span class="inspector-stat-label">Directional interpretation</span><span class="inspector-stat-val">Lower values are favorable</span></div>
    </div>
    <div class="inspector-section">
      <h3 class="inspector-section-title">Comparison Baseline (Prior 28 days through D−1)</h3>
      <dl class="inspector-dl"><dt>Valid days</dt><dd>28 of 28 days measured</dd><dt>Rolling median</dt><dd>48.2 bpm</dd><dt>Robust SD (1.4826·MAD)</dt><dd>2.8</dd><dt>Robust z-score</dt><dd>+2.10 (threshold |z| ≥ 1.5)</dd></dl>
    </div>
    <div class="inspector-section">
      <h3 class="inspector-section-title">Source, Method &amp; Scientific Citations</h3>
      <dl class="inspector-dl"><dt>Data source</dt><dd>Garmin wearable sensor telemetry (read-only)</dd><dt>Calculation method</dt><dd>Overnight mean HR</dd></dl>
    </div>
    <div class="inspector-notice limit"><b>Appropriate limitations:</b> Wrist-worn sensor telemetry provides screening proxies.</div>
    <details class="inspector-tech"><summary>Expand technical details</summary><div class="inspector-tech-body"><dl class="inspector-dl"><dt>Internal key</dt><dd>rhr</dd><dt>Raw unrounded</dt><dd>55.04</dd></dl></div></details>
    <div class="inspector-actions">
      <a href="constellation-chart.html?source=rhr&amp;date=2026-11-10" class="inspector-btn primary">View in Chart →</a>
      <a href="constellation-review.html?selected=2026-11-10&amp;metric=rhr" class="inspector-btn">View in Review →</a>
      <button type="button" class="inspector-btn" id="btnInspectCorrelate">Examine in Correlate</button>
    </div>
  </div>
</div>`;

const INSPECTOR_FINDING_HTML = `
<div class="inspector-overlay" id="metricInspector" role="dialog" aria-modal="true">
  <div class="inspector-card">
    <div class="inspector-head">
      <div class="inspector-title-wrap">
        <span class="inspector-badge">Correlation finding · Spearman + BH</span>
        <h2 class="inspector-title" id="inspectorTitle" tabindex="0">Caffeine → Resting HR</h2>
        <p class="inspector-sub">lag +1 · night→D · day D+1 · x precedes y</p>
      </div>
      <button type="button" class="inspector-close" id="inspectorCloseBtn" aria-label="Close inspector">×</button>
    </div>
    <div class="inspector-value-box">
      <div class="inspector-stat"><span class="inspector-stat-label">ρ (Spearman, anomaly mode)</span><span class="inspector-stat-val neg">−0.31</span><span class="inspector-stat-sub">88 paired dates · n_eff 52</span></div>
      <div class="inspector-stat"><span class="inspector-stat-label">FDR q (Benjamini–Hochberg)</span><span class="inspector-stat-val">0.040</span><span class="inspector-stat-sub">across 246 tested pairings</span></div>
    </div>
    <div class="inspector-actions">
      <a href="constellation-chart.html?source=x_caffeine_mg&amp;date=2026-11-10" class="inspector-btn">View Exposure in Chart →</a>
      <a href="constellation-chart.html?source=x_rhr&amp;date=2026-11-10" class="inspector-btn">View Outcome in Chart →</a>
      <button type="button" class="inspector-btn primary" id="btnFindingApply">Apply to Correlate panel</button>
    </div>
  </div>
</div>`;

// Synthetic in-memory engine results (what the page would already have computed).
function lastCorrelateScan() {
  return {
    sc: {
      rows: [
        { x: 'x_caffeine_mg', y: 'x_rhr', lag: 1, rho: -0.31, n: 88, neff: 52, p: 0.04, q: 0.04, status: 'ok' },
        { x: 'x_steps', y: 'x_rhr', lag: 2, rho: 0.24, n: 85, neff: 49, p: 0.05, q: 0.062, status: 'ok' }
      ],
      m: 246, skipped: 12, excluded: 58
    },
    sx: { key: 'x_caffeine_mg', label: 'Caffeine', grain: 'day' },
    sy: { key: 'x_rhr', label: 'Resting HR', grain: 'night' },
    mode: 'anom', win: 'all', dir: 'y'
  };
}

const C1 = {
  category: 'unusual', metric: 'rhr', start: '2026-11-07', end: '2026-11-07', evidence_key: { metric: 'rhr', start: '2026-11-07' },
  evidence: { value: 55, z: 2.1, baseline: { n: 28, median: 48.2, mad: 2.8 } }
};
const C2 = {
  category: 'association', metric: 'x_steps', start: '2026-11-07', end: '2026-11-07', evidence_key: { x: 'x_steps', y: 'x_rhr', lag: 1 },
  evidence: { x: 'x_steps', y: 'x_rhr', lag: 1, rho: -0.24, n: 85, neff: 49, p: 0.05, q: 0.062 }
};
function nwState() {
  return {
    generating: false, filter: 'active', expanded: false, error: null,
    config: { outcome: 'x_rhr', mode: 'anom', win: 'all', end: '2026-11-10', generatedAt: '2026-11-11 09:12' },
    result: {
      rule_version: 'noteworthy-v1', start: '2026-10-12', end: '2026-11-10',
      policy: 'Grouped by observation type (unusual, sustained, association, coverage).',
      candidates: [C1, C2]
    },
    selected: [C1, C2],
    reconciled: {
      current: [
        { candidate: C1, annotation: { bookmarked: true, note: 'Watch caffeine on race weeks.' } },
        { candidate: C2, annotation: null }
      ],
      stale: [{ key: { metric: 'sleep.deep_pct' }, annotation: { bookmarked: true, note: 'Started magnesium.' } }]
    }
  };
}

const STATE = { view: 'night', selected: '2026-11-10', range: 30, sigAll: false,
  cx: { x: 'x_caffeine_mg', y: 'x_rhr', lag: 1, mode: 'anom', win: 'all', dir: 'y' } };

function addDaysFn(s, n) {
  const d = new Date(s + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
const DVAL_DATA = {};
for (const m of ['rhr', 'hrv7', 'spo2_nadir', 'steps']) {
  DVAL_DATA[m] = {};
  for (let k = 13; k >= 0; k--) DVAL_DATA[m][addDaysFn('2026-11-10', -k)] = 40 + k + (m === 'rhr' ? 15 : 0);
}
const dvalFn = (id, date) => (DVAL_DATA[id] && DVAL_DATA[id][date] != null ? DVAL_DATA[id][date] : null);

// ------------------------------------------------------------------ page loader
function pageHTML(opts) {
  let html = [
    opts.signals === null ? '' : SIGNALS_HTML,
    opts.correlate === null ? '' : CORRELATE_HTML,
    opts.noteworthy === null ? '' : NOTEWORTHY_HTML,
    opts.inspector === 'finding' ? INSPECTOR_FINDING_HTML
      : opts.inspector === null ? '' : INSPECTOR_METRIC_HTML
  ].join('\n');
  if (opts.stripIds) html = html.replace(/ id="(signals|correlate|noteworthy)"/g, ''); // exercise heading fallback
  return html;
}

function loadPage(opts = {}) {
  const dom = createDOM();
  dom.doc.body.innerHTML = pageHTML(opts);
  const logs = [];
  const counters = { fetch: 0 };
  if (!opts.noScan) dom.win.__lastCorrelateScan = lastCorrelateScan();
  const ctx = vm.createContext({
    window: dom.win, document: dom.doc,
    state: opts.noState ? undefined : STATE,
    NW: opts.noNW ? undefined : nwState(),
    dval: opts.noDval ? undefined : dvalFn,
    addDays: opts.noDval ? undefined : addDaysFn,
    JSON, Math, Number, String, Array, Object, RegExp, Date, decodeURIComponent, encodeURIComponent,
    console: { log: (...a) => logs.push(['log', ...a]), error: (...a) => logs.push(['error', ...a]), warn: (...a) => logs.push(['warn', ...a]) },
    fetch: (...a) => { counters.fetch += 1; throw new Error('describers must not fetch'); }
  });
  vm.runInContext(REG_SRC, ctx, { filename: 'analyst_sections.js' });
  vm.runInContext(B1_SRC, ctx, { filename: 'analyst_sections_b1.js' });
  return { S: dom.win.AnalystSections, dom, logs, counters };
}

const REF_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const ALL_IDS = ['signals', 'correlate', 'fdr-scan', 'noteworthy', 'inspector'];

// Runs capture() through the real registry: control ids must be valid refs, every emitted
// selector must resolve inside the section root, and resolveRef must round-trip it.
function captureWellFormed(S, id) {
  const r = S.capture(id, {});
  assert.ok(!r.error, id + ' capture error: ' + (r.error || ''));
  const d = r.selection;
  assert.equal(d.id, id);
  assert.ok(d.controls.length > 0, id + ' has controls');
  assert.ok(d.controls.length <= 40, id + ' within the 40-control cap');
  for (const c of d.controls) {
    assert.match(c.id, REF_RE, id + ' control id ' + JSON.stringify(c.id));
    assert.equal(typeof c.label, 'string');
    assert.ok(['string', 'number', 'boolean'].includes(typeof c.value) || c.value === null,
      id + ' control ' + c.id + ' scalar value');
  }
  const root = S.list().find(s => s.id === id).root;
  for (const [cid, sel] of Object.entries(r.refs)) {
    const el = root.querySelector(sel);
    assert.ok(el, id + ' ref ' + cid + ' selector resolves: ' + sel);
    const viaRef = S.resolveRef(id, cid);
    assert.ok(viaRef === el, id + ' resolveRef round-trips ' + cid);
  }
  return d;
}

// ------------------------------------------------------------------ tests
test('B1 registers all five sections in order with rendered titles', () => {
  const { S } = loadPage();
  assert.deepEqual(J(S.list().map(s => s.id)), ALL_IDS);
  const titles = Object.fromEntries(S.list().map(s => [s.id, s.title]));
  assert.equal(titles.signals, 'Signals · derived, vs own prior 28 days');
  assert.equal(titles.correlate, 'Correlate · lag-aware Spearman');
  assert.equal(titles['fdr-scan'], 'FDR scan · what moves with Resting HR');
  assert.equal(titles.noteworthy, 'Noteworthy findings · on demand');
  assert.equal(titles.inspector, 'Resting HR');
});

test('sections without element ids are still found by their panel heading', () => {
  const { S } = loadPage({ stripIds: true });
  assert.deepEqual(J(S.list().map(s => s.id)), ALL_IDS);
  assert.equal(S.list().find(s => s.id === 'fdr-scan').title, 'FDR scan · what moves with Resting HR');
});

test('absent sections are simply not listed', () => {
  const { S } = loadPage({ signals: null, noteworthy: null, inspector: null });
  assert.deepEqual(J(S.list().map(s => s.id)), ['correlate', 'fdr-scan']);
});

test('signals describe: rows, z flags, ADI, regimes, hidden count, prior-day series', () => {
  const { S } = loadPage();
  const d = captureWellFormed(S, 'signals');
  const sh = d.shown;
  assert.equal(sh.date, '2026-11-10');
  assert.equal(sh.view, 'night');
  assert.deepEqual(J(sh.sections), ['Night ending 2026-11-10', 'Day 2026-11-10']);
  assert.equal(sh.rows.length, 4);
  assert.deepEqual(J(sh.rows[0]), { metric: 'rhr', label: 'Resting HR', value: '55.0 bpm', baseline: '28d med 48.2 bpm', z: 2.1, flag: 'bad' });
  assert.equal(sh.rows[1].flag, 'good');
  assert.equal(sh.rows[2].z, -1.8, 'U+2212 minus parsed');
  assert.equal(sh.rows[2].flag, 'odd');
  assert.ok(!('z' in sh.rows[3]), 'empty z omitted but the row is kept');
  assert.ok(sh.adi_parts.startsWith('ADI parts'));
  assert.ok(sh.adi_parts.includes('RHR +0.42'));
  assert.equal(sh.regimes.length, 1);
  assert.equal(sh.regimes[0].label, 'Resting HR');
  assert.ok(sh.regimes[0].detail.startsWith('48.2 bpm from 2026-09-01'));
  assert.equal(sh.hidden_in_range, 12);
  assert.equal(sh.showing_all, false);
  const ids = d.controls.map(c => c.id);
  assert.ok(ids.includes('sigAll'));
  assert.ok(ids.includes('sig-rhr'));
  assert.ok(ids.includes('sig-steps'));
  const rhr = d.underlying.prior_days.rhr;
  assert.equal(rhr.n, 14);
  assert.equal(rhr.last14[rhr.last14.length - 1], 55, 'series ends on the current value');
  assert.ok(d.underlying.prior_days.steps.last14[0] > 0);
});

test('correlate describe: selects, lag strip, summary stats, scatter legend; event-context select excluded', () => {
  const { S } = loadPage();
  const d = captureWellFormed(S, 'correlate');
  const sh = d.shown;
  assert.deepEqual(J(sh.outcome_y), { key: 'x_rhr', label: 'Resting HR (bpm)' });
  assert.deepEqual(J(sh.exposure_x), { key: 'x_caffeine_mg', label: 'Caffeine (mg)' });
  assert.equal(sh.values.mode, 'anom');
  assert.equal(sh.window.days, 'all');
  assert.equal(sh.scan.direction, 'y');
  assert.equal(sh.lag, 1, 'lag read from the active lagstrip button');
  assert.equal(sh.pairing, 'night→D · day D+1');
  assert.equal(sh.order, 'x precedes y');
  assert.equal(sh.rho, -0.31);
  assert.equal(sh.n_pairs, 88);
  assert.equal(sh.n_eff, 52);
  assert.equal(sh.p, 0.04);
  assert.equal(d.underlying.lag_strip.length, 7);
  assert.deepEqual(J(d.underlying.lag_strip[4]), { lag: 1, rho: -0.31, n: 88, n_eff: 52, p: 0.04 });
  assert.equal(d.underlying.lag_strip[0].lag, -3);
  assert.equal(d.underlying.scatter_legend.length, 3);
  const ids = d.controls.map(c => c.id);
  assert.deepEqual(J(ids.filter(i => i.startsWith('lag'))), ['lag-3', 'lag-2', 'lag-1', 'lag0', 'lag1', 'lag2', 'lag3']);
  assert.deepEqual(J(ids.filter(i => ['cy', 'cxk', 'cmode', 'cwin', 'cdir'].includes(i))),
    ['cy', 'cxk', 'cmode', 'cwin', 'cdir']);
  assert.ok(!ids.includes('cmarker'), 'the event-context select belongs to another section');
  const cy = d.controls.find(c => c.id === 'cy');
  assert.equal(cy.label, 'Outcome y');
  assert.equal(cy.value, 'Resting HR (bpm)');
});

test('fdr-scan is a nested section rooted at the scan table, not the whole correlate panel', () => {
  const { S, dom } = loadPage();
  const root = S.list().find(s => s.id === 'fdr-scan').root;
  assert.equal(root.className, 'scanwrap');
  assert.ok(!root.contains(dom.doc.getElementById('eventContext')));
  assert.equal(S.fromElement(dom.doc.querySelector('tr[data-x="x_steps"]')).id, 'fdr-scan');
  assert.equal(S.fromElement(dom.doc.getElementById('cy')).id, 'correlate');
  const d = captureWellFormed(S, 'fdr-scan');
  const sh = d.shown;
  assert.equal(sh.tests, 246);
  assert.equal(sh.passing_q10, 3);
  assert.equal(sh.excluded_same_family, 58);
  assert.equal(sh.skipped_low_n, 12);
  assert.deepEqual(J(sh.lags), [0, 1, 2]);
  assert.deepEqual(J(sh.outcome_y), { key: 'x_rhr', label: 'Resting HR' });
  assert.equal(sh.values_mode, 'anom');
  assert.equal(sh.window, 'all');
  assert.equal(d.underlying.rows.length, 2);
  const r0 = d.underlying.rows[0];
  assert.deepEqual(J({ x: r0.x, label: r0.label, group: r0.group, lag: r0.lag, rho: r0.rho, n: r0.n, n_eff: r0.n_eff, q: r0.q }),
    { x: 'x_caffeine_mg', label: 'Caffeine', group: 'Logged events', lag: 1, rho: -0.31, n: 88, n_eff: 52, q: 0.04 });
  assert.equal(r0.pairing, 'day D · night→D+1');
  assert.equal(d.underlying.rows[1].reverse_order, true);
  const ids = d.controls.map(c => c.id);
  assert.ok(ids.includes('scan-x_caffeine_mg-lag1'));
  assert.ok(ids.includes('inspect-x_caffeine_mg-lag1'));
});

test('fdr-scan falls back to the summary line when the scan table is absent', () => {
  const { S, dom } = loadPage();
  const wrap = dom.doc.querySelector('.scanwrap');
  wrap.parentElement.removeChild(wrap);
  const entry = S.list().find(s => s.id === 'fdr-scan');
  assert.equal(entry.root.id, 'scanSummary');
  const r = S.capture('fdr-scan', {});
  assert.ok(!r.error);
  assert.equal(r.selection.shown.tests, 246);
  assert.deepEqual(J(r.selection.underlying), {});
  assert.deepEqual(J(r.selection.controls), []);
});

test('noteworthy describe: snapshot, categories, findings, notes, annotations, engine briefs', () => {
  const { S } = loadPage();
  const d = captureWellFormed(S, 'noteworthy');
  const sh = d.shown;
  assert.equal(sh.outcome_y.key, 'x_rhr');
  assert.ok(sh.snapshot.startsWith('Snapshot 2026-11-10'));
  assert.ok(sh.snapshot.includes('generated 2026-11-11 09:12'));
  assert.equal(sh.generating, false);
  assert.equal(sh.filter, 'active');
  assert.equal(sh.annotations_available, true);
  assert.deepEqual(J(sh.categories), [
    { category: 'unusual', count: 2, reason: 'Selection rules and evidence are shown on the cards.' },
    { category: 'sustained', count: 0, reason: 'No sustained deviation: requires 3 consecutive measured days.' }
  ]);
  assert.equal(sh.findings.length, 2);
  const f0 = sh.findings[0];
  assert.equal(f0.heading, 'Resting HR unusual');
  assert.equal(f0.category, 'unusual');
  assert.equal(f0.start, '2026-11-07');
  assert.equal(f0.bookmarked, true);
  assert.equal(f0.dismissed, false);
  assert.equal(sh.findings[1].category, 'association');
  assert.equal(sh.stale_annotations.length, 1);
  assert.equal(sh.stale_annotations[0].had_note, true);
  assert.equal(sh.more_variants_hidden, 10);
  assert.deepEqual(J(d.notes), ['Watch caffeine on race weeks.', 'Started magnesium.']);
  assert.equal(d.underlying.rule_version, 'noteworthy-v1');
  assert.deepEqual(J(d.underlying.window), { start: '2026-10-12', end: '2026-11-10' });
  assert.equal(d.underlying.total_candidates, 2);
  assert.deepEqual(J(d.underlying.annotations), { matched: 1, stale: 1 });
  assert.equal(d.underlying.default_view.length, 2);
  assert.deepEqual(J(d.underlying.default_view[0].baseline), { n: 28, median: 48.2, mad: 2.8 });
  assert.deepEqual(J(d.underlying.default_view[1].pair),
    { x: 'x_steps', y: 'x_rhr', lag: 1, rho: -0.24, n: 85, neff: 49, p: 0.05, q: 0.062 });
  const ids = d.controls.map(c => c.id);
  for (const want of ['nwOutcome', 'nwMode', 'nwWin', 'nwGenerate', 'nwFilter-active', 'nwFilter-stale',
    'nwInspect-0', 'nwDay-0', 'nwBookmark-0', 'nwDismiss-0', 'nwInspect-1', 'nwMore']) {
    assert.ok(ids.includes(want), 'control ' + want);
  }
  assert.equal(d.controls.find(c => c.id === 'nwBookmark-0').value, true);
  assert.equal(d.controls.find(c => c.id === 'nwDay-0').value, '2026-11-07');
});

test('noteworthy briefs cover the sustained and coverage categories too', () => {
  const cSust = { category: 'sustained', metric: 'hrv7', start: '2026-11-01', end: '2026-11-05',
    evidence: { direction: 'down', length: 5, days: [{ date: '2026-11-01', value: 30, z: -2.1 }, { date: '2026-11-02', value: 31, z: -2.0 }] } };
  const cCov = { category: 'coverage', metric: 'spo2_nadir', start: '2026-11-08', end: '2026-11-10',
    evidence: { recent: { n: 1, days: 14 }, previous: { n: 12, days: 14 } } };
  const NW2 = nwState();
  NW2.selected = [cSust, cCov];
  const dom = createDOM();
  dom.doc.body.innerHTML = NOTEWORTHY_HTML;
  const ctx = vm.createContext({
    window: dom.win, document: dom.doc, state: STATE, NW: NW2,
    JSON, Math, Number, String, Array, Object, RegExp, Date, decodeURIComponent, encodeURIComponent,
    console: { log() {}, error() {}, warn() {} }, fetch: () => { throw new Error('no fetch'); }
  });
  vm.runInContext(REG_SRC, ctx, { filename: 'analyst_sections.js' });
  vm.runInContext(B1_SRC, ctx, { filename: 'analyst_sections_b1.js' });
  const S = dom.win.AnalystSections;
  const r = S.capture('noteworthy', {});
  assert.ok(!r.error);
  const dv = r.selection.underlying.default_view;
  assert.equal(dv[0].category, 'sustained');
  assert.equal(dv[0].direction, 'down');
  assert.equal(dv[0].days.length, 2);
  assert.equal(dv[1].category, 'coverage');
  assert.deepEqual(J(dv[1].recent), { n: 1, days: 14 });
  assert.deepEqual(J(dv[1].previous), { n: 12, days: 14 });
});

test('inspector (metric): stats, sections, limitations, technical, actions', () => {
  const { S, dom } = loadPage();
  const d = captureWellFormed(S, 'inspector');
  const sh = d.shown;
  assert.equal(sh.kind, 'metric');
  assert.equal(sh.title, 'Resting HR');
  assert.equal(sh.badge, 'Autonomic · night');
  assert.equal(sh.meaning, 'Overnight resting heart rate.');
  assert.equal(sh.stats[0].label, 'Observation on 2026-11-10');
  assert.equal(sh.stats[0].value, '55.0 bpm');
  assert.equal(sh.stats[0].sub, 'Robust z: +2.10');
  const baseline = sh.sections.find(s => s.title.startsWith('Comparison Baseline'));
  assert.equal(baseline.entries['Valid days'], '28 of 28 days measured');
  assert.equal(baseline.entries['Rolling median'], '48.2 bpm');
  assert.ok(sh.limitations.includes('Appropriate limitations'));
  assert.equal(sh.technical['Internal key'], 'rhr');
  assert.equal(sh.technical_open, false);
  const ids = d.controls.map(c => c.id);
  for (const want of ['inspectorCloseBtn', 'techDetails', 'chart-rhr', 'view-in-review', 'btnInspectCorrelate']) {
    assert.ok(ids.includes(want), 'control ' + want);
  }
  // hidden inspector = section gone
  dom.doc.getElementById('metricInspector').setAttribute('hidden', '');
  assert.equal(S.list().some(s => s.id === 'inspector'), false);
});

test('inspector (finding): badge kind, two chart refs, apply button', () => {
  const { S } = loadPage({ inspector: 'finding' });
  const d = captureWellFormed(S, 'inspector');
  assert.equal(d.shown.kind, 'finding');
  assert.equal(d.shown.title, 'Caffeine → Resting HR');
  assert.equal(d.shown.stats[1].value, '0.040');
  const chartIds = d.controls.filter(c => c.id.startsWith('chart-')).map(c => c.id);
  assert.deepEqual(J(chartIds), ['chart-x_caffeine_mg', 'chart-x_rhr']);
  for (const cid of chartIds) {
    const el = S.resolveRef('inspector', cid);
    assert.ok(el && el.tagName === 'A', 'chart ref resolves to the link: ' + cid);
  }
  assert.ok(d.controls.some(c => c.id === 'btnFindingApply'));
});

test('capture() runs the full pipeline within the size budget and hides selectors', () => {
  const { S } = loadPage();
  for (const id of ALL_IDS) {
    const r = S.capture(id, { highlightedText: 'ρ −0.31' });
    assert.ok(!r.error, id + ' capture error: ' + (r.error || ''));
    const json = JSON.stringify(r.selection);
    assert.ok(json.length <= 18000, id + ' within budget: ' + json.length);
    assert.equal(r.selection.trimmed, false, id + ' not trimmed on a realistic page');
    assert.deepEqual(J(Object.keys(r.selection).sort()),
      ['controls', 'highlighted_text', 'id', 'notes', 'shown', 'title', 'trimmed', 'underlying']);
    assert.ok(!json.includes('"selector"'), id + ' selectors never leave the page');
    assert.ok(Object.keys(r.refs).length > 0, id + ' has refs');
  }
  const sig = S.capture('signals', {});
  assert.ok(sig.refs['sig-rhr']);
  const el = S.resolveRef('signals', 'sig-rhr');
  assert.ok(el && el.getAttribute('data-sig') === 'rhr');
});

test('a deliberately oversized signals page stays within the budget (may trim)', () => {
  const { S, dom } = loadPage();
  const body = dom.doc.querySelector('#signals .sig');
  for (let i = 0; i < 44; i++) {
    body.innerHTML += `<div class="row-kv" data-sig="extra${i}"><span>Extra metric ${i} with a fairly long label</span><b>${40 + i}.0 unit<small>28d med ${30 + i}.0 unit</small></b><span class="z good">z +1.6</span></div>`;
  }
  const r = S.capture('signals', {});
  const json = JSON.stringify(r.selection);
  assert.ok(json.length <= 18000, 'within budget: ' + json.length);
  assert.ok(r.selection.shown.rows.length > 0);
});

test('missing globals give partial results, never exceptions', () => {
  const { S } = loadPage({ noState: true, noNW: true, noDval: true, noScan: true });
  for (const id of ALL_IDS) {
    const r = S.capture(id, {});
    assert.ok(!r.error, id + ' capture error: ' + (r.error || ''));
  }
  const sig = S.capture('signals', {});
  assert.equal(sig.selection.shown.date, null, 'no state → null date, still described');
  assert.deepEqual(J(sig.selection.underlying), {}, 'no dval → no prior-day series');
  const nw = S.capture('noteworthy', {});
  assert.equal(nw.selection.shown.findings.length, 2, 'DOM still described without NW');
  assert.deepEqual(J(nw.selection.underlying), {}, 'no NW → no engine briefs');
  const scan = S.capture('fdr-scan', {});
  assert.equal(scan.selection.shown.tests, 246, 'summary line still parsed');
  assert.ok(!('outcome_y' in scan.selection.shown), 'no __lastCorrelateScan → no fixed-series label');
});

test('describers never fetch, log, mutate state, change the DOM or add listeners', () => {
  const { S, dom, logs, counters } = loadPage();
  const beforeDom = serialize(dom.doc.body);
  const beforeState = JSON.stringify(STATE);
  const beforeListeners = dom.listenerCount();
  for (let i = 0; i < 2; i++) {
    for (const id of ALL_IDS) {
      const r = S.capture(id, {});
      assert.ok(!r.error, id + ' error: ' + (r.error || ''));
    }
  }
  assert.equal(counters.fetch, 0, 'nothing fetched');
  assert.deepEqual(logs, [], 'nothing logged');
  assert.equal(JSON.stringify(STATE), beforeState, 'state untouched');
  assert.equal(serialize(dom.doc.body), beforeDom, 'DOM untouched');
  assert.equal(dom.listenerCount(), beforeListeners, 'no listeners added');
});
