// Analyst section describers, part B2: synthetic tests, no page, no data, no server.
// Mirrors the fixtures of test_analyst_sections.cjs: a minimal element tree stands in for the
// stage markup (stage.js, overnight.js, intraday.js, fullday.js, families.js, event_context.js,
// rail.js, daytime_panel.js, shared/logbook.js), and the registry + B2 sources run in a vm.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const J = v => JSON.parse(JSON.stringify(v));
const SRC = {
  registry: fs.readFileSync(path.join(__dirname, 'review', 'analyst_sections.js'), 'utf8'),
  b2: fs.readFileSync(path.join(__dirname, 'review', 'analyst_sections_b2.js'), 'utf8')
};
const REF_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const SECTIONS = ['daytime-lab', 'overnight', 'day-so-far', 'full-day', 'daytime-physiology',
  'day-night-boundary', 'hypnogram', 'outdoor', 'agent-load', 'cycle-context', 'daytime-context',
  'symptom-context', 'context', 'rail', 'ops'];

// ---------- minimal element ----------
function E(tag, attrs = {}, ...kids) {
  const el = {
    tagName: String(tag).toUpperCase(), nodeType: 1, attrs: {}, children: [], parent: null,
    value: undefined, isConnected: true,
    get textContent() { return this.children.map(c => (c.nodeType === 3 ? c.text : c.textContent)).join(''); },
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; },
    hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); },
    get parentElement() { return this.parent && this.parent.nodeType === 1 ? this.parent : null; },
    get nextElementSibling() {
      if (!this.parent) return null;
      const sib = this.parent.children.filter(c => c.nodeType === 1);
      const i = sib.indexOf(this);
      return i >= 0 && i + 1 < sib.length ? sib[i + 1] : null;
    },
    contains(o) { for (let n = o; n; n = n.parent) if (n === this) return true; return false; },
    getBoundingClientRect() { return { top: 10, bottom: 200, width: 600, left: 0, right: 600, height: 190 }; },
    querySelector(sel) { return search(this, sel)[0] || null; },
    querySelectorAll(sel) { return search(this, sel); }
  };
  for (const [k, v] of Object.entries(attrs || {})) {
    el.attrs[k] = String(v);
    if (k === 'value') el.value = String(v);
  }
  for (const k of kids) {
    if (k == null) continue;
    if (Array.isArray(k)) {
      for (const kk of k) {
        if (kk == null) continue;
        const node = typeof kk === 'string' ? { nodeType: 3, text: kk, parent: el } : kk;
        if (node.parent == null) node.parent = el;
        el.children.push(node);
      }
      continue;
    }
    const node = typeof k === 'string' ? { nodeType: 3, text: k, parent: el } : k;
    if (node.parent == null) node.parent = el;
    el.children.push(node);
  }
  return el;
}

// ---------- tiny selector engine: tag, .class, #id, [attr], [attr="v"], descendants ----------
function parsePart(p) {
  const m = /^([a-zA-Z][\w-]*|\*)?/.exec(p);
  const part = { tag: m[1] && m[1] !== '*' ? m[1].toLowerCase() : null, id: null, classes: [], attrs: [] };
  let rest = p.slice(m[0].length);
  while (rest) {
    if (rest[0] === '.') { const x = /^\.([\w-]+)/.exec(rest); part.classes.push(x[1]); rest = rest.slice(x[0].length); }
    else if (rest[0] === '#') { const x = /^#([\w-]+)/.exec(rest); part.id = x[1]; rest = rest.slice(x[0].length); }
    else if (rest[0] === '[') { const x = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest); part.attrs.push({ name: x[1], value: x[2] !== undefined ? x[2] : null }); rest = rest.slice(x[0].length); }
    else break;
  }
  return part;
}
function matches(el, part) {
  if (part.tag && el.tagName.toLowerCase() !== part.tag) return false;
  if (part.id && el.attrs.id !== part.id) return false;
  const cls = (el.attrs.class || '').split(/\s+/);
  for (const c of part.classes) if (!cls.includes(c)) return false;
  for (const a of part.attrs) {
    const v = el.attrs[a.name];
    if (v === undefined || v === null || v === false) return false;
    if (a.value !== null && String(v) !== a.value) return false;
  }
  return true;
}
function descendants(root) {
  const out = [];
  (function walk(n) { for (const c of n.children) if (c.nodeType === 1) { out.push(c); walk(c); } })(root);
  return out;
}
function search(root, sel) {
  const parts = sel.split(/\s+/).filter(Boolean).map(parsePart);
  if (!parts.length) return [];
  const out = [];
  for (const el of descendants(root)) {
    if (!matches(el, parts[parts.length - 1])) continue;
    let pi = parts.length - 2, anc = el.parent;
    while (pi >= 0 && anc) {
      if (anc.nodeType === 1 && matches(anc, parts[pi])) pi--;
      anc = anc.parent;
    }
    if (pi < 0) out.push(el);
  }
  return out;
}
function makeDoc(body) {
  return {
    body, documentElement: body, activeElement: null,
    getElementById(id) { return descendants(body).find(e => e.attrs.id === id) || null; },
    querySelector(sel) { return search(body, sel)[0] || null; },
    querySelectorAll(sel) { return search(body, sel); }
  };
}

// ---------- fixtures (markup mirrors the render modules) ----------
const kv = (label, value, extra = {}) => E('div', Object.assign({ class: 'row-kv' }, extra),
  E('span', {}, label), E('b', {}, value));
const metricRow = (id, label, value, base, z, cls) => E('div', { class: 'row-kv ' + (cls || 'day-metric'), 'data-metric': id },
  E('span', {}, label), E('b', {}, value), E('small', {}, base), E('span', { class: 'z' }, z));
const lane = (keyAttr, key, opts = {}) => E('div', Object.assign({ class: 'intra-lane' }, opts.attrs || {}, { [keyAttr]: key }),
  E('div', { class: 'intra-head' },
    E('span', { class: 'ih-title' }, opts.title || key),
    E('span', { class: 'ih-val' }, opts.val || '')),
  opts.empty ? E('p', { class: 'empty intra-empty' }, 'No intraday samples in view.')
    : E('svg', { class: 'intra-svg', 'data-hover': '1', 'aria-label': opts.aria || key + ' series' }),
  E('div', { class: 'intra-meta' },
    E('span', {}, opts.t0 || '00:00'),
    E('span', { class: 'band' }, opts.band || ''),
    E('span', {}, opts.t1 || '23:59 ET')));

function dayContextRows() {
  return [
    kv('Wake time (morning start)', '07:41'),
    kv('Day HR min / avg / max', '48 / 58 / 112 bpm'),
    kv('Day stress min / avg / max', '8 / 37 / 92'),
    kv('Body Battery min / avg / max', '18 / 51 / 96 %'),
    kv('Steps (worn day)', '8,412'),
    kv('Recorded activities', 'Strength training 45 min'),
    kv('Training load / intensity', '214 / moderate'),
    kv('Scale weight', '—')
  ];
}

function buildLab(scanRowCount) {
  const scanRows = [];
  for (let i = 0; i < scanRowCount; i++) {
    const cand = 'x_cand_' + i;
    scanRows.push(E('tr', { 'data-cand': cand, 'data-lag': String(i % 3), class: i === 0 ? 'pass' : '' },
      E('td', {}, 'Candidate ' + i), E('td', {}, E('span', { title: 'x day D → y D+1' }, 'x → y · D+1')),
      E('td', { class: 'num pos' }, i === 0 ? '+0.31' : '—'),
      E('td', { class: 'num' }, i === 0 ? '0.021' : '—'),
      E('td', { class: 'num' }, i === 0 ? '0.062' : '—'),
      E('td', { class: 'num' }, '88'),
      E('td', { class: 'num' }, '61'),
      E('td', {}, E('span', { class: 'lab-status lab-status-' + (i === 0 ? 'ok' : 'insufficient') }, i === 0 ? 'ok' : 'insufficient')),
      E('td', { class: 'act' }, E('button', { type: 'button', class: 'btn-inspect-lab', 'data-cand': cand, 'data-lag': String(i % 3), 'aria-label': 'Inspect finding for Candidate ' + i }, 'Inspect'))));
  }
  return E('div', { id: 'daytimeLab', class: 'panel' },
    E('h2', {}, 'Daytime lab ', E('small', {}, 'Prior baselines & daytime-intraday scans')),
    E('div', { class: 'lab-section' },
      E('h3', {}, 'Baseline inspector (trailing prior history)'),
      E('div', { class: 'lab-ctl-row' }, E('label', { for: 'labMetric' }, 'Metric: ',
        E('select', { id: 'labMetric', class: 'lab-select' },
          E('option', { value: 'x_sed_bouts_60', selected: '' }, 'x_sed_bouts_60 · Sedentary bouts ≥60 min'),
          E('option', { value: 'x_steps' }, 'x_steps · Steps')))),
      E('div', { id: 'labSummary', class: 'lab-summary-box' },
        E('div', {}, 'Selected day (', E('b', {}, '2026-11-10'), ') value: ', E('b', {}, '11 bouts'), ' ',
          E('span', { class: 'lab-tip', title: 'Sedentary bouts of 60+ minutes during wear time.' }, 'ℹ')),
        E('div', { class: 'lab-metric-desc' }, 'Sedentary bouts of 60+ minutes during wear time.')),
      E('div', { id: 'labBaselines', class: 'scanwrap' },
        E('table', { class: 'lab-table' },
          E('thead', {}, E('tr', {}, E('th', {}, 'Window'), E('th', { class: 'num' }, 'n / required'),
            E('th', { class: 'num' }, 'Coverage'), E('th', { class: 'num' }, 'Median'), E('th', { class: 'num' }, 'Robust SD'),
            E('th', { class: 'num' }, 'z-score'), E('th', {}, 'Status'))),
          E('tbody', {},
            E('tr', {}, E('td', {}, E('b', {}, '28d'), ' ', E('small', { class: 'text-faint' }, '(2026-10-13 → 2026-11-09)'),
              ' '), E('td', { class: 'num' }, '24 / 14'), E('td', { class: 'num' }, '85%'), E('td', { class: 'num' }, '12.4'),
              E('td', { class: 'num' }, '3.10'), E('td', { class: 'num' }, '-0.54'),
              E('td', {}, E('span', { class: 'lab-status lab-status-ok' }, 'ok'))),
            E('tr', {}, E('td', {}, E('b', {}, '60d'), ' (… → …)'), E('td', { class: 'num' }, '9 / 30'), E('td', { class: 'num' }, '15%'),
              E('td', { class: 'num' }, '—'), E('td', { class: 'num' }, '—'), E('td', { class: 'num' }, '—'),
              E('td', {}, E('span', { class: 'lab-status lab-status-insufficient' }, 'insufficient'))),
            E('tr', {}, E('td', {}, E('b', {}, '90d'), ' (… → …)'), E('td', { class: 'num' }, '31 / 45'), E('td', { class: 'num' }, '34%'),
              E('td', { class: 'num' }, '11.9'), E('td', { class: 'num' }, '0.00'), E('td', { class: 'num' }, 'undefined'),
              E('td', {}, E('span', { class: 'lab-status lab-status-zero_mad' }, 'zero_mad'))))))),
    E('div', { class: 'lab-section' },
      E('div', { id: 'labSuggestions' },
        E('h3', {}, 'Rules suggested outcomes'),
        E('div', { class: 'lab-suggestions-list' },
          E('div', { class: 'sug-item' },
            E('div', { class: 'sug-head' }, E('b', {}, 'ln(RMSSD)'), E('small', {}, 'x_ln_rmssd')),
            E('div', { class: 'sug-reason' }, 'High coverage in the trailing window and not mechanical.'),
            E('div', { class: 'sug-footer' }, E('span', { class: 'sug-count' }, '88 / 20 req'),
              E('button', { type: 'button', class: 'btn-sug', 'data-outcome': 'x_ln_rmssd' }, 'Selected'))),
          E('div', { class: 'sug-item' },
            E('div', { class: 'sug-head' }, E('b', {}, 'Deep sleep %'), E('small', {}, 'deep_pct')),
            E('div', { class: 'sug-reason' }, 'Below the required paired-day count.'),
            E('div', { class: 'sug-footer' }, E('span', { class: 'sug-count' }, '9 / 20 req'),
              E('span', { class: 'sug-ineligible' }, 'Insufficient (9 < 20)')))),
        E('p', { class: 'note' }, 'Coverage count reflects raw outcome observations in the trailing 180d as of 2026-11-10, not proof of sufficient non-constant paired days or valid baselines.'))),
    E('div', { class: 'lab-section' },
      E('h3', {}, 'Outcome association scan'),
      E('div', { class: 'lab-ctl-row' },
        E('label', { for: 'labOutcome' }, 'Outcome: ',
          E('select', { id: 'labOutcome', class: 'lab-select' },
            E('option', { value: '' }, 'Choose an outcome'),
            E('optgroup', { label: 'Autonomic' },
              E('option', { value: 'x_ln_rmssd', selected: '' }, 'ln(RMSSD)')))),
        E('label', { for: 'labMode' }, 'Transform: ',
          E('select', { id: 'labMode', class: 'lab-select' },
            E('option', { value: 'prior', selected: '' }, 'Prior-only deviations (no future data)'),
            E('option', { value: 'raw' }, 'Raw values'))),
        E('label', { for: 'labBaseline' }, 'Baseline window: ',
          E('select', { id: 'labBaseline', class: 'lab-select' },
            E('option', { value: '28', selected: '' }, '28-day prior median'),
            E('option', { value: '60' }, '60-day prior median'),
            E('option', { value: '90' }, '90-day prior median')))),
      E('div', { id: 'labResults' },
        E('p', { class: 'note' }, 'Benjamini–Hochberg FDR correction across all 42 candidate pairings for outcome ln(RMSSD) (x_ln_rmssd) over trailing 180d as of 2026-11-10. FDR controls false discovery rate across candidate metrics for this single outcome; it does not correct across multiple manually inspected outcomes or settings.'),
        E('p', { class: 'note' }, 'Highlight/hint rule: q < 0.1 and |ρ| ≥ 0.3. Untestable rows stay in the correction with p = 1; a non-significant result is not evidence of no relationship. Tables scroll horizontally when needed.'),
        E('div', { class: 'scanwrap' },
          E('table', { class: 'scan lab-scan' },
            E('thead', {}, E('tr', {}, E('th', {}, 'Candidate (x)'), E('th', {}, 'Lag & Order'), E('th', { class: 'num' }, 'ρ'),
              E('th', { class: 'num' }, 'p'), E('th', { class: 'num' }, 'q (FDR)'), E('th', { class: 'num' }, 'n'),
              E('th', { class: 'num' }, 'n_eff'), E('th', {}, 'Status'), E('th', { class: 'act' }, 'Inspect'))),
            E('tbody', {}, ...scanRows))))),
    E('div', { class: 'lab-section' },
      E('div', { id: 'labHints' }, E('h3', {}, 'Rule hints'),
        E('div', { class: 'lab-hint' }, E('span', { class: 'lab-hint-kind' }, '[coverage]'),
          E('b', {}, 'ln(RMSSD)'), ' ', E('small', {}, '(x_ln_rmssd)'), ' · lag 1: ', E('span', {}, 'Trailing coverage 88/180 days.')),
        E('div', { class: 'lab-hint' }, E('span', { class: 'lab-hint-kind' }, '[stability]'),
          E('b', {}, 'Deep sleep %'), ' ', E('small', {}, '(deep_pct)'), ': ', E('span', {}, '90d baseline MAD is zero.')))),
    E('div', { class: 'lab-explainer' },
      E('p', {}, E('b', {}, 'Daytime metric grain:'), ' Metrics represent the calendar day D (00:00–24:00 ET), NOT noon-to-noon aggregates, even in Full-day view.'),
      E('p', {}, E('b', {}, 'Night outcome alignment:'), ' When an outcome is keyed by night wake date, lag 0 night woke on the morning of day D (preceding most of daytime D); lag +1 is the night following day D.'),
      E('p', {}, E('b', {}, 'Prior-only deviations:'), ' Prior mode subtracts the prior median (strictly preceding calendar dates, excluding current and future observations). The exploratory Correlate panel below uses centered ±14d anomalies.'),
      E('p', {}, E('b', {}, 'Observational signals only:'), ' All associations and baseline statistics are statistical exploratory hypotheses, not causal findings, health classifications, or medical recommendations.')));
}

function buildOps(eventCount) {
  const events = [];
  for (let i = 0; i < eventCount; i++) {
    const id = 'e' + (i + 1);
    events.push(E('article', { class: 'event' + (i === 1 ? ' draft' : ''), 'data-id': id },
      E('header', {},
        E('span', { class: 'kind' }, i === 0 ? 'Sleep note' : 'GI symptom'),
        E('span', { class: 'etime', title: 'Eastern time' }, '21:30'),
        E('span', { class: 'badges' }, E('span', { class: 'b' }, 'confirmed')),
        E('span', { class: 'ev-actions' },
          i === 1 ? E('button', { type: 'button', class: 'linkbtn', 'data-confirm': id, title: 'Keep this assistant entry in the log.' }, 'confirm') : '',
          E('button', { type: 'button', class: 'linkbtn', 'data-edit': id }, 'edit'),
          E('button', { type: 'button', class: 'linkbtn', 'data-del': id, title: 'Soft delete; reversible on the store.' }, 'delete'))),
      E('div', { class: 'ev-body' }, (i === 0 ? 'Slept poorly, woke twice. ' : 'Bloating in the evening. ') + 'body ' + i)));
  }
  return E('div', { id: 'ops', class: 'panel', 'data-date': '2026-11-10' },
    E('h2', {}, 'Log on 2026-11-10'),
    E('div', { class: 'kinds', id: 'kinds' },
      E('button', { type: 'button', 'data-kind': 'sleep_note', class: 'on' }, 'Sleep note'),
      E('button', { type: 'button', 'data-kind': 'gi_symptom', class: '' }, 'GI symptom'),
      E('button', { type: 'button', 'data-kind': 'symptom', class: '' }, 'Symptom')),
    E('form', { class: 'form', id: 'logform' },
      E('label', {}, 'When (ET) ', E('input', { id: 'when', type: 'datetime-local', title: 'Eastern time', value: '2026-11-10T21:30' })),
      E('p', { class: 'hint', id: 'formhint', role: 'status' }, ''),
      E('button', { class: 'primary', type: 'submit' }, 'Save to pool (this browser)')),
    E('h2', {}, 'This day'),
    E('div', { class: 'event-list' }, events.length ? events
      : E('p', { class: 'empty' }, 'Nothing logged. Blank means unknown — nothing is auto-zeroed.')),
    E('h2', {}, 'Add a field'),
    E('form', { class: 'form', id: 'fieldform' },
      E('div', { class: 'add-field' },
        E('label', {}, 'Key ', E('input', { id: 'fkey', placeholder: 'my.field', required: '', value: 'sample.field' })),
        E('label', {}, 'Label ', E('input', { id: 'flabel', placeholder: 'e.g. Headache', value: 'Sample field' })),
        E('label', {}, 'Type ', E('select', { id: 'ftype' },
          E('option', { selected: '' }, 'number'), E('option', {}, 'text'), E('option', {}, 'bool'), E('option', {}, 'scale10'))),
        E('label', {}, 'Unit ', E('input', { id: 'funit', placeholder: 'mg, °C, …', value: '' }))),
      E('p', { id: 'fieldhint', class: 'hint', role: 'status' }, ''),
      E('button', { type: 'submit' }, 'Add field definition')),
    E('p', { class: 'empty' }, 'Field defs: sample.field · scale10'));
}

function buildRail(rowCount) {
  const rows = [];
  for (let i = 0; i < rowCount; i++) {
    const d = '2026-10-' + String(12 + i).padStart(2, '0');
    const sel = i === Math.floor(rowCount / 2);
    rows.push(E('div', Object.assign({ class: 'rail-row', 'data-date': d }, sel ? { 'data-on': '' } : {}),
      E('span', { class: 'rail-hrv' }, String(40 + (i % 12))),
      E('span', { class: 'rail-spark' }, E('i', { style: 'width:30%' }), E('i', { style: 'width:50%' }))));
  }
  return E('div', { id: 'rail', class: 'rail', 'data-days': String(rowCount) }, ...rows);
}

function buildPage(opts = {}) {
  const labRows = opts.labScanRows == null ? 3 : opts.labScanRows;
  const opsEvents = opts.opsEvents == null ? 2 : opts.opsEvents;
  const railRows = opts.railRows == null ? 6 : opts.railRows;
  return E('body', {},
    // night view
    E('div', { class: 'panel' }, E('h2', {}, 'Hypnogram'),
      E('svg', { class: 'hypno', viewBox: '0 0 100 64', 'aria-label': 'Hypnogram 23:12 → 07:41' },
        E('rect', { class: 'hypno-stage stage-wake', x: '0', y: '10', width: '2.1', height: '26', fill: '#ccc' }),
        E('rect', { class: 'hypno-stage stage-deep', x: '2.1', y: '10', width: '12.5', height: '26' }),
        E('rect', { class: 'hypno-stage stage-rem', x: '14.6', y: '10', width: '9.4', height: '26' }),
        E('rect', { class: 'hypno-stage stage-light', x: '24.0', y: '10', width: '76.0', height: '26' }))),
    E('div', { class: 'panel', id: 'nightLanes', 'data-date': '2026-11-10', 'data-align': 'onset' },
      E('div', { class: 'night-lanes-head' },
        E('h2', {}, 'Overnight · intraday timeline & personal baseline bands'),
        E('span', { class: 'view-toggle night-align' },
          E('button', { type: 'button', class: 'vt-btn', 'data-night-align': 'onset', 'aria-pressed': 'true', title: 'Lock t=0 to sleep onset' }, 'Onset-lock'),
          E('button', { type: 'button', class: 'vt-btn', 'data-night-align': 'clock', 'aria-pressed': 'false', title: 'Align to clock time' }, 'Clock'))),
      E('p', { class: 'note' }, 'Sleep window 23:12 → 07:41 ET (shaded) with 30 min either side; the strip under each lane is the hypnogram. Bands = your median ± 1.4826·MAD onset-locked, over up to 14 prior nights’ sleep windows (at least 3 nights per 30-min slot).'),
      E('div', { class: 'intra-grid' },
        lane('data-night', 'hrv_asleep', { attrs: { 'data-pts': '96', 'data-band-nights': '14', 'data-band-slots': '13' }, title: 'HRV asleep', val: '52 ms asleep avg · range 41–68', t0: '23:12', t1: '07:41 ET', band: 'vs 14 prior nights: median 51 · z +0.4', aria: 'HRV asleep, 5-min medians' }),
        lane('data-night', 'rhr_asleep', { attrs: { 'data-pts': '96', 'data-band-nights': '14', 'data-band-slots': '13' }, title: 'RHR asleep', val: '48 bpm asleep avg · range 44–55' }),
        lane('data-night', 'stress_asleep', { attrs: { 'data-pts': '0' }, title: 'Stress asleep', empty: true }),
        lane('data-night', 'spo2_asleep', { attrs: { 'data-pts': '96', 'data-band-nights': '9', 'data-band-slots': '11' }, title: 'SpO₂ asleep', val: '95 % avg · range 90–99' }))),
    E('div', { class: 'panel' },
      E('h2', {}, 'Context'),
      kv('Sleep duration', '8.5 h'), kv('Overnight stress', '18'),
      kv('Day stress avg', '37'), kv('Day HR avg', '58 bpm'),
      kv('Body battery avg', '51 %'), kv('Steps', '8,412'),
      kv('Activities', 'Strength training 45 min'), kv('SpO2 avg / low', '95 / 91 %')),
    E('div', { class: 'panel' },
      // Outdoor has its own wrapper too, so its outline no longer takes in Agent load.
      E('div', { class: 'outdoor-wx', id: 'outdoorWx' },
        E('h2', {}, 'Outdoor · Open-Meteo'),
        kv('Temp min / max', '12.4 / 14.1 °C'), kv('Rain', '0.0 mm'), kv('Wind', '8 km/h'),
        kv('Humidity', '71 %'), kv('Pressure', '1015 hPa')),
      // The Agent block has its own wrapper (stage.js), so picking an Agent row selects it.
      E('div', { class: 'agent-load', id: 'agentLoad' },
        E('h2', { style: 'margin-top:12px' }, 'Agent load'),
        kv('Assistant messages', '120'), kv('User messages', '34'), kv('Tool messages', '210'),
        kv('Avg messages / 7d', '88'), kv('Avg messages / 30d', '74'), kv('Total messages', '364'),
        E('svg', { class: 'metric-line', title: 'Daily Agent messages, last 90 days' }))),
    // fullday view
    E('section', { class: 'panel', id: 'fullDayCanvas' },
      E('p', { class: 'note' }, '24-hour unified cycle canvas: ', E('b', {}, '12:00 2026-11-09 → 12:00 2026-11-10 ET'), ' (noon-to-noon). Shaded sleep band onset→wake with Day↔Night boundary contrast chips anchored at transitions. Personal baseline bands (median ± 1.4826·MAD) continuous across 24h.'),
      E('div', { class: 'boundary-anchors', id: 'fullDayBoundaryChips' },
        E('div', { class: 'chips' },
          E('span', { class: 'chip boundary-chip chip-pos', 'data-metric': 'hrv_evening', 'data-boundary-metric': 'hrv_evening', title: 'Evening HRV (20:00–23:00) vs 28d baseline' }, 'HRV evening 41 ms (z +0.6)'),
          E('span', { class: 'chip boundary-chip chip-neg', 'data-metric': 'rhr_morning', 'data-boundary-metric': 'rhr_morning', title: 'Morning RHR (07:00–09:00) vs 28d baseline' }, 'RHR morning 61 bpm (z +2.1)')),
        E('div', { class: 'chips' },
          E('span', { class: 'chip boundary-chip', 'data-metric': 'spo2_morning', 'data-boundary-metric': 'spo2_morning' }, 'SpO₂ morning 95% (z −0.4)'))),
      E('div', { class: 'track' }, E('h3', {}, '24-hour cycle'), E('div', { class: 'track-sub' }, 'Sleep 23:12 → 07:41 · 8.48 h')),
      E('svg', { class: 'full-day-svg' }),
      E('div', { class: 'intra-grid' },
        lane('data-day', 'hrv_cycle', { attrs: { 'data-pts': '288', 'data-band-days': '28', 'data-band-slots': '48', 'data-band-kind': 'prior-median', 'data-band-prov': 'garmin' }, title: 'HRV (5-min)', t0: '12:00', t1: '12:00 ET', band: 'vs 28 prior days: median band' }),
        lane('data-day', 'rhr_cycle', { attrs: { 'data-pts': '288', 'data-band-days': '28', 'data-band-slots': '48', 'data-band-kind': 'prior-median', 'data-band-prov': 'garmin' }, title: 'RHR (5-min)' }))),
    E('section', { class: 'panel', id: 'nightFamilies' },
      E('h2', {}, 'Day↔Night boundary · evening-to-morning transitions'),
      E('section', { class: 'day-fam', 'data-family': 'contrast' },
        metricRow('hrv_eve_mor', 'HRV evening → morning', '41 → 52 ms', '28d 44 → 51 ms', 'z −0.8 / +0.5', 'night-metric'),
        metricRow('rhr_eve_mor', 'RHR evening → morning', '61 → 48 bpm', '28d 56 → 49 bpm', 'z +2.1 / −0.5', 'night-metric'),
        metricRow('spo2_eve_mor', 'SpO₂ evening → morning', '95 → 96 %', '28d 95 → 96 %', 'z −0.3 / +0.2', 'night-metric'),
        metricRow('hrv_night_delta', 'HRV night rise', '+11 ms', '28d +7 ms', 'z +1.1', 'night-metric'),
        metricRow('stress_eve_mor', 'Stress evening → morning', '38 → 22', '28d 33 → 25', 'z +0.7 / −0.6', 'night-metric'),
        metricRow('bb_eve_mor', 'Body Battery evening → morning', '64 → 88 %', '28d 58 → 84 %', 'z +0.9 / +1.0', 'night-metric'),
        E('p', { class: 'night-note' }, 'Evening 20:00–23:00 vs morning 07:00–09:00 · 28 nights prior · median ± 1.4826·MAD'),
        E('svg', { class: 'metric-line', title: 'Boundary contrast sparkline' }))),
    E('div', { class: 'panel' },
      E('h2', {}, 'Cycle context & daytime telemetry'), ...dayContextRows()),
    // day view
    E('div', { class: 'panel', id: 'daySoFar' },
      E('h2', {}, 'Day so far · intraday timeline & baseline bands'),
      E('p', { class: 'note' }, '00:00 → 14:00 ET so far; bands = median ± 1.4826·MAD over up to 28 prior days at the same clock slot (at least 7 days per slot).'),
      E('div', { class: 'intra-grid' },
        lane('data-day', 'hrv_day', { attrs: { 'data-pts': '168', 'data-band-days': '28', 'data-band-slots': '28', 'data-band-kind': 'prior-median', 'data-band-prov': 'garmin' }, title: 'HRV (5-min)', t0: '00:00', t1: '14:00 ET', band: 'vs 28 prior days: median 55 · z +0.2' }),
        lane('data-day', 'rhr_day', { attrs: { 'data-pts': '168', 'data-band-days': '28', 'data-band-slots': '28' }, title: 'RHR (5-min)', val: '58 bpm avg · range 48–96' }))),
    E('section', { class: 'panel', id: 'dayFamilies' },
      E('h2', {}, 'Daytime physiology · own-baseline comparison (prior 28 days)'),
      E('div', { class: 'env-bar', title: 'Environment context comes from Open-Meteo days with activity-start locations; day count varies by family.' }, 'Outdoor context · 21/28 days'),
      E('section', { class: 'day-fam', 'data-family': 'cardio' },
        E('h3', {}, 'Cardio & autonomic'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('hrv_day_avg', 'HRV (worn avg)', '54 ms', '28d 51 ± 6', 'z +0.5'),
        metricRow('rhr_day_avg', 'RHR (worn avg)', '58 bpm', '28d 56 ± 3', 'z +0.7'),
        metricRow('steps', 'Steps', '8,412', '28d 7,900 ± 2,100', 'z +0.2'),
        E('p', { class: 'fam-note' }, 'n = 24 prior days · mechanical baseline'),
        E('svg', { class: 'metric-line', title: 'HRV trend' })),
      E('section', { class: 'day-fam', 'data-family': 'load' },
        E('h3', {}, 'Activity load'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('activity_min', 'Activity minutes', '45 min', '28d 38 ± 15', 'z +0.5'),
        metricRow('training_load', 'Training load', '214', '28d 180 ± 60', 'z +0.6'),
        E('p', { class: 'fam-note' }, 'n = 24 prior days · mechanical baseline'),
        E('svg', { class: 'metric-line' })),
      E('section', { class: 'day-fam', 'data-family': 'sleep_arch' },
        E('h3', {}, 'Prior-night spillover'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('deep_min', 'Deep sleep', '72 min', '28d 78 ± 12', 'z −0.5'),
        metricRow('rem_min', 'REM sleep', '96 min', '28d 92 ± 14', 'z +0.3'),
        E('p', { class: 'fam-note' }, 'n = 27 prior nights · mechanical baseline'),
        E('svg', { class: 'metric-line' })),
      E('section', { class: 'day-fam', 'data-family': 'spo2' },
        E('h3', {}, 'Oxygenation'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('spo2_day_avg', 'SpO₂ (worn avg)', '96 %', '28d 96 ± 1', 'z 0.0'),
        E('p', { class: 'fam-note' }, 'n = 24 prior days · mechanical baseline'),
        E('svg', { class: 'metric-line' })),
      E('section', { class: 'day-fam', 'data-family': 'stress' },
        E('h3', {}, 'Stress & recovery'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('stress_day_avg', 'Stress (worn avg)', '37', '28d 34 ± 5', 'z +0.6'),
        metricRow('bb_day_avg', 'Body Battery (worn avg)', '51 %', '28d 55 ± 10', 'z −0.4'),
        E('p', { class: 'fam-note' }, 'n = 24 prior days · mechanical baseline'),
        E('svg', { class: 'metric-line' })),
      E('section', { class: 'day-fam', 'data-family': 'env' },
        E('h3', {}, 'Outdoor context'), E('div', { class: 'fam-sub' }, 'median ± 1.4826·MAD vs prior 28 days'),
        metricRow('temp_out', 'Outdoor temp avg', '13 °C', '28d 11 ± 3', 'z +0.7'),
        E('p', { class: 'fam-note' }, 'n = 21 prior days with location · mechanical baseline'),
        E('p', { class: 'spark-empty' }, 'No baseline yet'))),
    E('div', { class: 'panel' },
      E('h2', {}, 'Daytime context & activities'), ...dayContextRows()),
    E('section', { id: 'eventContext', class: 'panel' },
      E('h2', {}, 'Logged symptom context · descriptive'),
      E('p', { class: 'note' }, 'Confirmed flags only; unconfirmed assistant inferences are excluded. Missing logs are unknown, not a report of no symptoms. These groups can differ in season, activity and logging habits; this is not a causal test.'),
      E('label', { class: 'note' }, 'Flag ',
        E('select', { id: 'cmarker' },
          E('option', { value: 'gi:overall:worse', selected: '' }, 'gi · worse (4 logged days)'),
          E('option', { value: 'symptom:fatigue:worse' }, 'symptom · fatigue · worse (2 logged days)'))),
      E('p', { class: 'note' }, 'ln(RMSSD) · outcome on D+1 relative to flag day D · medians (ms).'),
      E('div', { class: 'scanwrap' },
        E('table', { class: 'scan' },
          E('thead', {}, E('tr', {}, E('th', {}, 'Group'), E('th', { class: 'num' }, 'Measured days'), E('th', { class: 'num' }, 'Median'))),
          E('tbody', {},
            E('tr', {}, E('td', {}, 'Flagged days'), E('td', { class: 'num' }, '4'), E('td', { class: 'num' }, '3.98')),
            E('tr', {}, E('td', {}, 'Other measured days (not flagged)'), E('td', { class: 'num' }, '61'), E('td', { class: 'num' }, '4.12'))))),
      E('p', { class: 'note' }, 'No p-value or significance claim: optional logging creates selection bias.')),
    buildLab(labRows),
    buildRail(railRows),
    buildOps(opsEvents));
}

// ---------- vm harness ----------
function loadPage(globals = {}, opts = {}) {
  const body = buildPage(opts);
  const document = makeDoc(body);
  const win = { innerHeight: 900, getSelection: () => null };
  if (globals.lastScan) win.__lastLabScan = globals.lastScan;
  let fetches = 0, listeners = 0;
  const ctx = {
    window: win, document, console, JSON, Math, Number, String, Array, Object, RegExp, Boolean, Date,
    fetch: () => { fetches++; throw new Error('no network in tests'); },
    addEventListener: () => { listeners++; }
  };
  win.addEventListener = () => { listeners++; };
  win.fetch = ctx.fetch;
  for (const k of ['state', 'DATA', 'agent', 'DX']) if (globals[k] !== undefined) ctx[k] = globals[k];
  vm.createContext(ctx);
  vm.runInContext(SRC.registry, ctx, { filename: 'analyst_sections.js' });
  vm.runInContext(SRC.b2, ctx, { filename: 'analyst_sections_b2.js' });
  return { S: ctx.window.AnalystSections, ctx, body, counts: { get fetches() { return fetches; }, get listeners() { return listeners; } } };
}

const STATE = {
  view: 'night', selected: '2026-11-10', range: 30,
  lab: { metric: 'x_sed_bouts_60', outcome: 'x_ln_rmssd', mode: 'prior', baselineDays: 28 },
  cx: { x: 'x_stress_awake', y: 'x_ln_rmssd', lag: 1, mode: 'anom', win: 'all', dir: 'y', marker: 'gi:overall:worse' }
};
const DATA = {
  nights: [{ calendar_date: '2026-11-10', sleep_id: 'n812', local_bed: '2026-11-09T23:12:00', local_wake: '2026-11-10T07:41:00', deep_min: 72, rem_min: 96, light_min: 219 }],
  stages: { n812: [{ stage: 'deep', start: 10, end: 40 }, { stage: 'light', start: 40, end: 70 }] }
};
const AGENT = { '2026-11-10': { assistant_msgs: 120, user_msgs: 34, tool_msgs: 210, avg_7d: 88, avg_30d: 74, total: 364 } };
const DX = { location: { name: 'Home', lat: 40.71, lon: -74.0 }, daily: {} };
const LAST_SCAN = {
  scanResult: { m: 42, rows: [
    { x: 'x_sed_bouts_60', lag: 1, rho: 0.31, p: 0.021, q: 0.062, n: 88, neff: 61, status: 'ok' },
    { x: 'x_steps', lag: 0, rho: null, p: null, q: null, n: 30, neff: 22, status: 'insufficient' }] },
  selectedOutcome: 'x_ln_rmssd', mode: 'prior', baselineDays: 28, historyDays: 180
};

function full() { return loadPage({ state: STATE, DATA, agent: AGENT, DX, lastScan: LAST_SCAN }); }
const sel = (S, id) => { const r = S.capture(id, {}); assert.ok(!r.error, id + ': ' + (r.error || '')); return J(r.selection); };

// ---------- tests ----------
test('all fifteen B2 sections register and find their root on the synthetic page', () => {
  const { S } = full();
  assert.deepEqual(J(S.list().map(s => s.id)), SECTIONS);
  for (const s of S.list()) assert.ok(s.root, s.id + ' has a root');
});

test('overnight: lanes, band notes, align controls and the sleep window note', () => {
  const { S } = full();
  const s = sel(S, 'overnight');
  assert.equal(s.title, 'Overnight · intraday timeline & personal baseline bands');
  assert.equal(s.shown.align, 'onset');
  assert.deepEqual(J(s.shown.lanes.map(l => l.key)), ['hrv_asleep', 'rhr_asleep', 'stress_asleep', 'spo2_asleep']);
  assert.equal(s.shown.lanes[0].points, 96);
  assert.equal(s.shown.lanes[0].band_nights, 14);
  assert.match(s.shown.lanes[0].band_note, /vs 14 prior nights/);
  assert.equal(s.shown.lanes[2].empty, true);
  assert.deepEqual(J(s.underlying.night), { calendar_date: '2026-11-10', sleep_id: 'n812', local_bed: '2026-11-09T23:12:00', local_wake: '2026-11-10T07:41:00' });
  assert.match(s.notes[0], /Sleep window 23:12 → 07:41 ET/);
  const ctl = J(s.controls);
  assert.deepEqual(ctl.map(c => [c.id, c.value]), [['nightAlign_onset', true], ['nightAlign_clock', false]]);
});

test('day-so-far and full-day: day lanes, cycle track, boundary chips', () => {
  const { S } = full();
  const dsf = sel(S, 'day-so-far');
  assert.deepEqual(J(dsf.shown.lanes.map(l => l.key)), ['hrv_day', 'rhr_day']);
  assert.equal(dsf.shown.lanes[0].band_days, 28);
  assert.equal(dsf.shown.lanes[0].band_kind, 'prior-median');
  assert.equal(dsf.shown.lanes[0].band_prov, 'garmin');
  assert.equal(dsf.underlying.selected, '2026-11-10');

  const fd = sel(S, 'full-day');
  assert.equal(fd.shown.track_title, '24-hour cycle');
  assert.equal(fd.shown.track_sub, 'Sleep 23:12 → 07:41 · 8.48 h');
  assert.equal(fd.shown.boundary_chips.length, 3);
  assert.deepEqual(J(fd.shown.boundary_chips[0]), { metric: 'hrv_evening', text: 'HRV evening 41 ms (z +0.6)', badge: 'chip-pos' });
  assert.equal(fd.shown.lanes.length, 2);
  assert.equal(fd.underlying.night.deep_min, 72);
  assert.match(fd.notes[0], /24-hour unified cycle canvas/);
});

test('daytime-physiology and day-night-boundary families', () => {
  const { S } = full();
  const dp = sel(S, 'daytime-physiology');
  assert.equal(dp.shown.families.length, 6);
  assert.equal(dp.shown.families[0].family, 'cardio');
  assert.equal(dp.shown.families[0].rows.length, 3);
  assert.deepEqual(J(dp.shown.families[0].rows[0]), { metric: 'hrv_day_avg', label: 'HRV (worn avg)', value: '54 ms', baseline: '28d 51 ± 6', z: 'z +0.5' });
  assert.equal(dp.shown.families[5].spark.present, false);
  assert.equal(dp.shown.families[5].spark.empty, 'No baseline yet');
  assert.match(dp.notes[0], /Open-Meteo days with activity-start locations/);

  const b = sel(S, 'day-night-boundary');
  assert.equal(b.title, 'Day↔Night boundary · evening-to-morning transitions');
  assert.equal(b.shown.rows.length, 6);
  assert.equal(b.shown.rows[0].metric, 'hrv_eve_mor');
  assert.equal(b.shown.rows[0].value, '41 → 52 ms');
  assert.equal(b.shown.spark.present, true);
  assert.match(b.shown.note, /Evening 20:00–23:00 vs morning 07:00–09:00/);
});

test('hypnogram: segment counts, span and raw segments pass-through', () => {
  const { S } = full();
  const s = sel(S, 'hypnogram');
  assert.equal(s.title, 'Hypnogram');
  assert.equal(s.shown.segments, 4);
  assert.deepEqual(J(s.shown.stage_counts), { wake: 1, deep: 1, rem: 1, light: 1 });
  assert.equal(s.shown.span, 100);
  assert.equal(s.underlying.sleep_id, 'n812');
  assert.equal(s.underlying.segments.length, 4);
  assert.deepEqual(J(s.underlying.segments[0]), { stage: 'wake', x: 0, width: 2.1 });
});

test('outdoor and agent-load describe their own half of the shared panel', () => {
  const { S, body } = full();
  const out = sel(S, 'outdoor');
  assert.equal(out.shown.rows.length, 5);
  assert.deepEqual(J(out.shown.rows[0]), { label: 'Temp min / max', value: '12.4 / 14.1 °C' });
  assert.deepEqual(J(out.underlying.location), { name: 'Home', lat: 40.71, lon: -74.0 });

  const h = sel(S, 'agent-load');
  assert.equal(h.title, 'Agent load');
  assert.equal(h.shown.rows.length, 6);
  assert.equal(h.shown.spark.present, true);
  assert.equal(h.underlying.day.assistant_msgs, 120);
  assert.equal(h.underlying.day.total, 364);

  const outdoorRoot = S.list().find(x => x.id === 'outdoor').root;
  const agentRoot = S.list().find(x => x.id === 'agent-load').root;
  assert.equal(agentRoot.getAttribute('id'), 'agentLoad', 'the Agent wrapper is the section root');
  assert.equal(outdoorRoot.getAttribute('id'), 'outdoorWx', 'the Outdoor wrapper is the section root');
  assert.equal(outdoorRoot.querySelectorAll('h2').length, 1, 'the Outdoor root holds only its own heading');
  const agentH2 = agentRoot.querySelectorAll('h2').find(x => x.textContent.trim() === 'Agent load');
  assert.equal(S.fromElement(agentH2).id, 'agent-load');
  const tempRow = outdoorRoot.querySelectorAll('.row-kv')[0];
  assert.equal(S.fromElement(tempRow).id, 'outdoor');
  const agentRow = agentRoot.querySelectorAll('.row-kv')[0];
  assert.equal(S.fromElement(agentRow).id, 'agent-load', 'picking an Agent row selects Agent load');
});

test('context, cycle-context and daytime-context stay distinct', () => {
  const { S } = full();
  const ids = S.list().map(s => s.id);
  for (const id of ['context', 'cycle-context', 'daytime-context']) assert.ok(ids.includes(id), id);
  const c = sel(S, 'context');
  assert.equal(c.title, 'Context');
  assert.equal(c.shown.rows.length, 8);
  assert.equal(c.shown.rows[0].label, 'Sleep duration');
  assert.equal(c.shown.rows[0].value, '8.5 h');
  assert.equal(c.shown.rows[7].label, 'SpO2 avg / low');
  assert.equal(c.underlying.night_present, true);
  assert.equal(sel(S, 'cycle-context').title, 'Cycle context & daytime telemetry');
  assert.equal(sel(S, 'daytime-context').title, 'Daytime context & activities');
  for (const id of ['cycle-context', 'daytime-context']) {
    const s = sel(S, id);
    assert.equal(s.shown.rows.length, 8);
    assert.equal(s.shown.rows[1].label, 'Day HR min / avg / max');
  }
});

test('symptom-context: flag select, contrast table and caveat notes', () => {
  const { S } = full();
  const s = sel(S, 'symptom-context');
  assert.equal(s.shown.flag, 'gi · worse (4 logged days)');
  assert.deepEqual(J(s.shown.contrast), [
    { group: 'Flagged days', measured_days: 4, median: '3.98' },
    { group: 'Other measured days (not flagged)', measured_days: 61, median: '4.12' }]);
  assert.deepEqual(J(s.controls), [{ id: 'symptomFlag', label: 'Flag', value: 'gi · worse (4 logged days)' }]);
  assert.equal(s.underlying.cx.lag, 1);
  assert.equal(s.underlying.cx.marker, 'gi:overall:worse');
  assert.equal(s.underlying.flags.length, 2);
  assert.match(s.notes[0], /Confirmed flags only/);
  assert.match(s.notes[s.notes.length - 1], /No p-value or significance claim/);
});

test('rail: window, selected day and per-row summaries', () => {
  const { S } = full();
  const s = sel(S, 'rail');
  assert.equal(s.shown.days, 6);
  assert.equal(s.shown.first_date, '2026-10-12');
  assert.equal(s.shown.last_date, '2026-10-17');
  assert.equal(s.shown.selected_date, '2026-10-15');
  assert.equal(s.shown.rows.length, 6);
  assert.equal(s.shown.rows[3].selected, true);
  assert.equal(s.shown.rows[0].ticks, 2);
  assert.equal(s.underlying.range_days, 30);
  assert.equal(s.underlying.nights, 1);
});

test('ops: logbook form, kinds, events and user-written notes', () => {
  const { S } = full();
  const s = sel(S, 'ops');
  assert.equal(s.title, 'Ops · event log');
  assert.equal(s.shown.date, '2026-11-10');
  assert.equal(s.shown.kinds.filter(k => k.selected).length, 1);
  assert.equal(s.shown.when, '2026-11-10T21:30');
  assert.equal(s.shown.events.length, 2);
  assert.equal(s.shown.events[1].draft, true);
  assert.equal(s.shown.field_defs, 'Field defs: sample.field · scale10');
  assert.deepEqual(J(s.notes), ['Slept poorly, woke twice. body 0', 'Bloating in the evening. body 1']);
  const ctl = s.controls.map(c => c.id);
  assert.ok(ctl.includes('opsKind_sleep_note'));
  assert.ok(ctl.includes('opsWhen'));
  assert.ok(ctl.includes('opsSave'));
  assert.ok(ctl.includes('opsFieldKey'));
  assert.ok(ctl.includes('opsFieldType'));
  assert.ok(ctl.includes('opsEvent_edit_e1'));
  assert.ok(ctl.includes('opsEvent_confirm_e2'), 'draft confirm button is offered');
  const kindCtl = s.controls.find(c => c.id === 'opsKind_sleep_note');
  assert.equal(kindCtl.value, true);
  assert.equal(kindCtl.label, 'Log kind Sleep note');
});

test('daytime-lab: baselines, suggestions, scan rows, hints and engine results', () => {
  const { S } = full();
  const s = sel(S, 'daytime-lab');
  assert.ok(s.title.startsWith('Daytime lab'));
  assert.equal(s.shown.baselines.length, 3);
  assert.deepEqual(J(Object.keys(s.shown.baselines[0])), ['window', 'n_required', 'coverage', 'median', 'robust_sd', 'z', 'status']);
  assert.equal(s.shown.baselines[0].status, 'ok');
  assert.equal(s.shown.baselines[2].z, 'undefined');
  assert.match(s.shown.baselines[0].window, /^28d/);
  assert.equal(s.shown.metric.definition, 'Sedentary bouts of 60+ minutes during wear time.');
  assert.equal(s.shown.suggestions.length, 2);
  assert.equal(s.shown.suggestions[0].selected, true);
  assert.equal(s.shown.suggestions[1].eligible, false);
  assert.equal(s.shown.scan.present, true);
  assert.equal(s.shown.scan.rows.length, 3);
  assert.equal(s.shown.scan.rows[0].x, 'x_cand_0');
  assert.equal(s.shown.scan.rows[0].pass, true);
  assert.equal(s.shown.scan.rows[0].rho, '+0.31');
  assert.equal(s.shown.hints.length, 2);
  assert.equal(s.underlying.lab_state.outcome, 'x_ln_rmssd');
  assert.equal(s.underlying.last_scan.tests, 42);
  assert.equal(s.underlying.last_scan.rows[0].rho, 0.31);
  assert.ok(s.notes.length >= 4, 'explainer + FDR notes are carried');
  assert.match(s.notes[0], /Daytime metric grain/);
  const ctl = s.controls.map(c => c.id);
  for (const id of ['labMetric', 'labOutcome', 'labMode', 'labBaseline']) assert.ok(ctl.includes(id), id);
  assert.ok(ctl.includes('labSug_x_ln_rmssd'));
  assert.ok(ctl.includes('labInspect_x_cand_0_0'));
  const mode = s.controls.find(c => c.id === 'labMode');
  assert.equal(mode.value, 'Prior-only deviations (no future data)');
});

test('every control id matches the contract and its selector resolves inside the root', () => {
  const { S } = full();
  for (const id of SECTIONS) {
    const r = S.capture(id, {});
    assert.ok(!r.error, id);
    const root = S.list().find(s => s.id === id).root;
    assert.ok(r.selection.controls.length > 0 || ['day-so-far', 'full-day', 'daytime-physiology',
      'day-night-boundary', 'hypnogram', 'outdoor', 'agent-load', 'cycle-context', 'daytime-context', 'context', 'rail'].includes(id),
      id + ' has controls when it should');
    for (const c of r.selection.controls) {
      assert.match(c.id, REF_RE, id + ' control id ' + c.id);
      const el = root.querySelector(r.refs[c.id]);
      assert.ok(el, id + ' selector for ' + c.id + ' resolves');
    }
  }
});

test('describers tolerate missing page globals', () => {
  const { S } = loadPage({}); // no state, DATA, agent, DX or __lastLabScan
  for (const id of SECTIONS) {
    const r = S.capture(id, {});
    assert.ok(!r.error, id + ' should still describe: ' + (r.error || ''));
    assert.ok(r.selection && r.selection.shown, id);
  }
  assert.equal(J(S.capture('agent-load', {}).selection.underlying.day), null);
  assert.equal(J(S.capture('overnight', {}).selection.underlying.night), null);
  assert.equal(J(S.capture('daytime-lab', {}).selection.underlying.last_scan), null);
  assert.equal(J(S.capture('daytime-lab', {}).selection.underlying.lab_state), null);
  assert.equal(J(S.capture('rail', {}).selection.underlying.range_days), null);
});

test('sections hide when the stage has not rendered them', () => {
  const body = E('body', {}, E('div', { class: 'panel' }, E('h2', {}, 'Hypnogram'),
    E('svg', { class: 'hypno' }, E('rect', { class: 'hypno-stage stage-deep', x: '0', width: '100' }))));
  const document = makeDoc(body);
  const ctx = { window: { innerHeight: 900 }, document, console, JSON, Math, Number, String, Array, Object, RegExp, Boolean };
  vm.createContext(ctx);
  vm.runInContext(SRC.registry, ctx, { filename: 'analyst_sections.js' });
  vm.runInContext(SRC.b2, ctx, { filename: 'analyst_sections_b2.js' });
  const S = ctx.window.AnalystSections;
  assert.deepEqual(J(S.list().map(s => s.id)), ['hypnogram']);
});

test('describers only read: no fetches, no listeners, no DOM writes', () => {
  const h = full();
  const before = JSON.stringify(snapshot(h.body));
  for (const id of SECTIONS) h.S.capture(id, {});
  h.S.pageContext(null);
  const after = JSON.stringify(snapshot(h.body));
  assert.equal(after, before, 'the page tree is unchanged');
  assert.equal(h.counts.fetches, 0);
  assert.equal(h.counts.listeners, 0);

  function snapshot(el) {
    return { tag: el.tagName, attrs: el.attrs, value: el.value === undefined ? null : el.value,
      kids: el.children.filter(c => c.nodeType === 1).map(snapshot) };
  }
});

test('heavy pages stay inside the registry selection budget', () => {
  const { S } = full();
  const heavy = loadPage(
    { state: STATE, DATA, agent: AGENT, DX, lastScan: LAST_SCAN },
    { labScanRows: 42, opsEvents: 20, railRows: 90 });
  for (const id of SECTIONS) {
    const r = heavy.S.capture(id, {});
    assert.ok(!r.error, id);
    const size = JSON.stringify(r.selection).length;
    assert.ok(size <= S.SELECTION_MAX_CHARS, id + ' selection is ' + size + ' chars');
  }
  const rail = J(heavy.S.capture('rail', {}).selection);
  assert.equal(rail.shown.rows.length, 30, 'rail rows are capped');
  assert.equal(rail.shown.days, 90);
  const ops = J(heavy.S.capture('ops', {}).selection);
  assert.equal(ops.shown.events.length, 20);
  assert.equal(ops.notes.length, 20);
  const lab = J(heavy.S.capture('daytime-lab', {}).selection);
  assert.equal(lab.shown.scan.rows.length, 40, 'scan rows are capped');
  assert.ok(lab.controls.length <= 40);
});

test('fromElement picks the innermost registered section', () => {
  const { S, body } = full();
  const laneSvg = body.querySelector('#nightLanes .intra-lane svg');
  assert.equal(S.fromElement(laneSvg).id, 'overnight');
  const chip = body.querySelector('#fullDayBoundaryChips .chip');
  assert.equal(S.fromElement(chip).id, 'full-day');
  const famRow = body.querySelector('#dayFamilies .day-metric');
  assert.equal(S.fromElement(famRow).id, 'daytime-physiology');
  const flagSel = body.querySelector('#cmarker');
  assert.equal(S.fromElement(flagSel).id, 'symptom-context');
  assert.equal(S.fromElement(null), null);
});
