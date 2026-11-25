// Insights bundle contract: synthetic, no page data, no server. Stream B adds per-source tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const J = v => JSON.parse(JSON.stringify(v));
const SRC = fs.readFileSync(path.join(__dirname, 'review', 'analyst_insights.js'), 'utf8');
// The Logged environment line converts stored °C with cToF from shared/core.js (the page loads it first).
const CORE = fs.readFileSync(path.join(__dirname, 'shared', 'core.js'), 'utf8');

function load(globals = {}) {
  const window = { innerHeight: 800 };
  const ctx = vm.createContext(Object.assign({ window, JSON, Math, Number, String, Array, Object, RegExp, Date }, globals));
  vm.runInContext(CORE, ctx);
  vm.runInContext(SRC, ctx);
  return ctx.window.AnalystInsights;
}

// The shape every bundle must have (after awaiting build()) (docs/analyst.md, "Insights mode"); the server checks it again.
function assertContract(out, maxChars = 18000) {
  assert.ok(out && typeof out === 'object', 'build() returns {context, stats}');
  const c = J(out.context);
  assert.deepEqual(Object.keys(c).sort(), ['items', 'latest_day', 'notes', 'page', 'range_days', 'trimmed', 'view']);
  assert.equal(c.page, 'review');
  assert.ok(Array.isArray(c.items) && c.items.length <= 40);
  c.items.forEach((it, i) => {
    assert.deepEqual(Object.keys(it).sort(), ['data', 'id', 'source', 'target', 'title']);
    assert.equal(it.id, `I-${i + 1}`);
    assert.ok(['signal', 'finding', 'event', 'coverage'].includes(it.source), it.source);
    assert.match(it.target.section, /^[a-z][a-z0-9-]{1,40}$/);
  });
  const ids = new Set(c.items.map(it => it.id));
  c.notes.forEach(n => assert.ok(ids.has(n.item) && typeof n.text === 'string' && n.text.length <= 500));
  assert.equal(typeof c.trimmed, 'boolean');
  assert.ok(JSON.stringify(c.items).length + JSON.stringify(c.notes).length <= maxChars, 'within budget');
  return c;
}

test('an empty page builds an empty, valid bundle without throwing', async () => {
  const A = load();
  const p = A.build();
  assert.ok(p && typeof p.then === 'function', 'build() returns a Promise');
  const c = assertContract(await p);
  assert.equal(c.items.length, 0);
  assert.equal(c.trimmed, false);
});

test('build never fetches', async () => {
  let fetched = 0;
  const A = load({ fetch: () => { fetched++; return Promise.reject(new Error('no')); } });
  await A.build();
  assert.equal(fetched, 0);
});

// ===================================================================== stream B fixtures
// A synthetic 30-night page ending 2026-11-11: derived metrics, a logbook, a Noteworthy engine and
// coverage gaps, all in vm globals the way the real review page exposes them.

function shiftDay_(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
const NIGHTS = Array.from({ length: 30 }, (_, i) => shiftDay_('2026-10-13', i));
const LATEST = NIGHTS[NIGHTS.length - 1];            // 2026-11-11
const MISSING_NIGHTS = ['2026-10-20', '2026-10-21', '2026-11-02'];
const KINDS = [
  { id: 'symptom', label: 'symptom' }, { id: 'gi_symptom', label: 'GI' }, { id: 'meal', label: 'Meal' },
  { id: 'hydration', label: 'Hydration' }, { id: 'caffeine', label: 'Caffeine' },
  { id: 'environment', label: 'Indoor T/H' }, { id: 'note', label: 'Note' }, { id: 'custom', label: 'Custom' }
];

function pageDefs() {
  return [
    { id: 'rhr', label: 'Resting HR', unit: 'bpm', grain: 'night', digits: 0, group: 'Autonomic', better: 'down', coverage: { n: 30 } },
    { id: 'deep_pct', label: 'Deep sleep %', unit: '%', grain: 'night', digits: 1, group: 'Sleep architecture', better: 'up', coverage: { n: 30 } },
    { id: 'rem_pct', label: 'REM %', unit: '%', grain: 'night', digits: 1, group: 'Sleep architecture', coverage: { n: 30 } },
    { id: 'spo2_nadir', label: 'SpO2 nadir', unit: '%', grain: 'night', digits: 0, group: 'Respiratory', coverage: { n: 30 } },
    { id: 'steps', label: 'Steps', unit: 'steps', grain: 'day', digits: 0, group: 'Movement', coverage: { n: 30 } },
    { id: 'hrv_band_lo', label: 'HRV band low', unit: 'ms', grain: 'night', digits: 0, group: 'Autonomic', coverage: { n: 30 } }
  ];
}

// rhr: alternating 49/51 baseline, 58 on the last 4 nights -> z(latest) = +2.36, run 4.
// deep_pct: 14/15/16 cycle, 8 on the last 5 nights -> z(latest) = -4.72, run 5.
// rem_pct: cycling, newest night mid-baseline -> not flagged. spo2_nadir: no values (thin).
function pageDaily() {
  const daily = { rhr: {}, deep_pct: {}, rem_pct: {}, steps: {}, hrv_band_lo: {} };
  NIGHTS.forEach((d, i) => {
    daily.rhr[d] = i >= 26 ? 58 : (i % 2 ? 51 : 49);
    daily.deep_pct[d] = i >= 25 ? 8 : [14, 15, 16][i % 3];
    daily.rem_pct[d] = [24, 25, 26][i % 3];
    daily.steps[d] = i >= 26 ? 20000 : 8000;
    daily.hrv_band_lo[d] = i >= 26 ? 40 : 100;
  });
  return daily;
}

// The page's own engine code (derived.js / signals.js) as test doubles, formula-identical.
function engineGlobals(defs, daily) {
  const median = q => { const s = q.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const dval = (id, date) => { const m = daily[id]; const v = m ? m[date] : null; return v == null ? null : v; };
  const priorStats = (id, date, days) => {
    const q = [];
    for (let k = 1; k <= days; k++) { const v = dval(id, shiftDay_(date, -k)); if (v != null) q.push(v); }
    if (q.length < 7) return null;
    const m = median(q);
    return { m, s: 1.4826 * median(q.map(v => Math.abs(v - m))), n: q.length };
  };
  const zClass = (z, better) => { if (z == null || Math.abs(z) < 1.5) return ''; if (!better) return 'odd'; return (z > 0) === (better === 'up') ? 'good' : 'bad'; };
  return {
    DEFS: defs, DX: { defs, daily }, DEF: Object.fromEntries(defs.map(d => [d.id, d])),
    dval, priorStats, zClass, SIG_SKIP: new Set(['hrv_band_lo', 'hrv_band_hi'])
  };
}

function pageEvents() {
  const ev = (id, kind, payload, local_date, ts_local, extraProps = {}) => Object.assign({
    id, kind, payload, extra: {}, source: 'manual', status: 'confirmed', tags: [kind],
    ts_local: ts_local, ts_utc: local_date + 'T17:00:00Z', local_date, revision: 1
  }, extraProps);
  return [
    ev('e1', 'meal', { what: 'keto dinner', keto: 'yes', notes: 'sore throat, slept badly' }, '2026-11-08', '2026-11-08T19:10'),
    ev('e2', 'symptom', { changes: { energy: { overall: 'worse', regions: { legs_feet: 'worse' } } } }, '2026-11-09', '2026-11-09T08:00'),
    ev('e3', 'gi_symptom', { symptoms: ['bloating'], bristol: 4, notes: '' }, '2026-11-10', '2026-11-10T09:00'),
    ev('e4', 'note', { notes: 'N'.repeat(800) }, '2026-11-11', '2026-11-11T21:30'),
    ev('e5', 'caffeine', { mg: 120, source: 'coffee' }, '2026-11-11', '2026-11-11T08:00'),
    ev('e6', 'note', { notes: 'assistant draft text' }, '2026-11-11', '2026-11-11T07:00', { source: 'assistant', status: 'inferred' }),
    ev('e7', 'hydration', { ml: 500, kind: 'water' }, '2026-11-07', '2026-11-07T10:00'),
    ev('e8', 'note', { notes: 'deleted entry' }, '2026-11-06', '2026-11-06T10:00', { deleted_at: '2026-11-06T12:00:00Z' }),
    ev('e9', 'meal', { what: 'old meal outside the window' }, '2026-10-15', '2026-10-15T18:00'),
    ev('e10', 'environment', { temp_c: 21.5, humidity: 45 }, '2026-10-30', '2026-10-30T20:00'),
    ev('e11', 'note', { notes: 'assistant pending draft' }, '2026-11-05', '2026-11-05T09:00', { source: 'assistant', status: 'pending' })
  ];
}

function nwCandidates() {
  const base = (over) => Object.assign({
    rule_version: 'nw1', source: {}, reason: 'r', limitations: [], finding: null
  }, over);
  return [
    base({ id: 'c-unus', category: 'unusual', metric: 'rhr', label: 'Resting HR', title: 'Resting HR · unusual', start: LATEST, end: LATEST, evidence_key: 'ek-unus',
      evidence: { value: 58, z: 3.2, baseline: { n: 28, median: 50, mad: 1, status: 'ok', scale: 1.4826 } } }),
    base({ id: 'c-cov', category: 'coverage', metric: 'spo2_nadir', label: 'SpO2 nadir', title: 'SpO2 nadir · coverage', start: '2026-11-05', end: LATEST, evidence_key: 'ek-cov',
      evidence: { recent: { start: '2026-11-05', end: LATEST, days: 7, n: 2 }, previous: { start: '2026-10-08', end: '2026-11-04', days: 28, n: 20 }, change: 'decreased' } }),
    base({ id: 'c-assoc', category: 'association', metric: 'x_late_workout', label: 'Late workout', title: 'Late workout · association', start: '2026-09-13', end: LATEST, evidence_key: 'ek-assoc',
      evidence: { x: 'x_late_workout', y: 'deep_pct', lag: 0, rho: -0.34, n: 61, neff: 40, p: 0.012, q: 0.03 } }),
    base({ id: 'c-sust', category: 'sustained', metric: 'deep_pct', label: 'Deep sleep %', title: 'Deep sleep % · sustained', start: '2026-11-07', end: LATEST, evidence_key: 'ek-sust',
      evidence: { direction: 'below', length: 5, days: NIGHTS.slice(25).map(d => ({ date: d, value: 8 })), window_limited: false } })
  ];
}
function nwAnnotations() {
  return [
    { id: 'c-assoc', evidence_key: 'ek-assoc', rule_version: 'nw1', bookmarked: true, dismissed: false, note: 'watch this one', revision: 2 },
    { id: 'c-sust', evidence_key: 'ek-sust', rule_version: 'nw1', bookmarked: false, dismissed: true, note: '', revision: 1 }
  ];
}
function nwEngine(cands, opts = {}) {
  const calls = { generate: 0, select: 0, reconcile: 0, lastInput: null };
  const engine = {
    async generate(input) { calls.generate++; calls.lastInput = input; if (opts.reject) throw new Error('engine boom'); return { rule_version: 'nw1', start: '2026-10-13', end: input.end, candidates: cands, policy: 'test', categories: [] }; },
    select(cs, o) { calls.select++; return cs.slice(0, (o && o.limit) || 12); },
    reconcile(cs, anns) { calls.reconcile++; return { current: cs.map(c => ({ candidate: c, annotation: anns.find(a => a.id === c.id && a.evidence_key === c.evidence_key) || null })), stale: [] }; },
    annotationBody() { return {}; }
  };
  return { engine, calls };
}

function combinedPage(overrides = {}) {
  const defs = pageDefs();
  const daily = pageDaily();
  const evs = pageEvents();
  const { engine, calls } = nwEngine(nwCandidates());
  const nights = NIGHTS.filter(d => !MISSING_NIGHTS.includes(d)).map(d => ({ calendar_date: d }));
  const globals = Object.assign({
    state: { range: 30, view: 'night', selected: LATEST, cx: { x: 'x_late_workout', y: 'deep_pct', lag: 1, mode: 'anom', win: '90' } },
    DATA: { nights },
    nightsByDate: Object.fromEntries(nights.map(n => [n.calendar_date, n])),
    lastNight: LATEST,
    events: evs,
    NW: { generating: false, result: null, config: null, selected: [], reconciled: null, annotations: nwAnnotations() },
    kindMeta: id => KINDS.find(k => k.id === id) || { id, label: id },
    scan: y => ({ m: 3, excluded: 0, skipped: 0, rows: [
      { x: 'x_late_workout', y, lag: 0, status: 'ok', n: 61, neff: 40, rho: -0.34, p: 0.012, q: 0.03 },
      { x: 'x_junk', y, lag: 1, status: 'ok', n: 5, neff: 2, rho: 0.5, p: 0.5, q: 0.5 }
    ] }),
    spearLag: (x, y, lag) => ({ idx: [0, 1], xs: [1, 2], ys: [3, 4] }),
    ALL_DATES: NIGHTS,
    SER: { x_late_workout: { label: 'Late workouts' }, deep_pct: { label: 'Deep sleep %' } },
    window: { innerHeight: 800, Noteworthy: engine }
  }, engineGlobals(defs, daily), overrides);
  return { globals, calls, defs, daily, evs, nights };
}

const bySource = (c, s) => c.items.filter(it => it.source === s);

// ===================================================================== stream B tests

test('context basics: view, range and latest day come from the page state', async () => {
  const out = await load(combinedPage().globals).build();
  const c = assertContract(out);
  assert.equal(c.view, 'night');
  assert.equal(c.range_days, 30);
  assert.equal(c.latest_day, LATEST);
  const out2 = await load({ state: { view: 'day', range: 90, selected: '2026-11-05' }, DEFS: [], DX: { defs: [], daily: {} } }).build();
  const c2 = assertContract(out2);
  assert.equal(c2.view, 'day');
  assert.equal(c2.range_days, 90);
  assert.equal(c2.latest_day, null, 'no nights -> no latest day');
  const out3 = await load().build();
  assert.equal(out3.context.view, null);
  assert.equal(out3.context.range_days, null);
});

test('signal source: flagged metrics with value, baseline, z, direction and run', async () => {
  const out = await load(combinedPage().globals).build();
  const c = assertContract(out);
  const sig = bySource(c, 'signal');
  assert.equal(sig.length, 2, 'two flagged night metrics');
  assert.equal(sig[0].data.metric, 'deep_pct', 'stronger |z| first');
  assert.equal(sig[0].data.z, -4.72);
  assert.equal(sig[0].data.direction, 'down');
  assert.equal(sig[0].data.run_nights, 5);
  assert.equal(sig[0].data.value, 8);
  assert.equal(sig[0].data.unit, '%');
  assert.equal(sig[0].data.baseline_median, 15);
  assert.equal(sig[0].data.baseline_n, 28);
  assert.match(sig[0].title, /Deep sleep % below your baseline for 5 nights/);
  assert.equal(sig[1].data.metric, 'rhr');
  assert.equal(sig[1].data.z, 2.36);
  assert.equal(sig[1].data.direction, 'up');
  assert.equal(sig[1].data.run_nights, 4);
  assert.equal(sig[1].data.baseline_median, 51);
  sig.forEach(it => assert.deepEqual(J(it.target), { section: 'signals', element: null }));
  const metrics = sig.map(it => it.data.metric);
  assert.ok(!metrics.includes('rem_pct'), 'in-baseline metric not flagged');
  assert.ok(!metrics.includes('steps'), 'day-grain metric is not a night signal');
  assert.ok(!metrics.includes('hrv_band_lo'), 'SIG_SKIP metrics are not signals');
  assert.ok(!metrics.includes('spo2_nadir'), 'metric without values is skipped');
});

test('finding source: falls back to generate() with the panel inputs', async () => {
  const h = combinedPage();
  const out = await load(h.globals).build();
  const c = assertContract(out);
  assert.equal(h.calls.generate, 1, 'engine.generate ran once');
  assert.equal(h.calls.lastInput.end, LATEST);
  assert.equal(h.calls.lastInput.defs.length, 6);
  assert.equal(h.calls.lastInput.scan.outcome, 'deep_pct');
  assert.deepEqual(J(h.calls.lastInput.scan.pairs.map(p => p.x)), ['x_late_workout'],
    'only eligible scan rows are paired, exactly as the panel does');
  const fnd = bySource(c, 'finding');
  assert.equal(fnd.length, 4, 'bounded default view: 4 selected candidates');
  assert.deepEqual(J(fnd.map(f => f.data.category)), ['association', 'unusual', 'sustained', 'coverage'],
    'findings ranked by strength (q, then |z|, then run length)');
  const assoc = fnd[0].data;
  assert.equal(assoc.effect, -0.34);
  assert.equal(assoc.n, 61);
  assert.equal(assoc.q, 0.03);
  assert.equal(assoc.lag, 0);
  assert.equal(assoc.x_label, 'Late workouts');
  assert.equal(assoc.y_label, 'Deep sleep %');
  assert.equal(assoc.annotation, 'bookmarked');
  assert.deepEqual(J(assoc.period), { start: '2026-09-13', end: LATEST });
  assert.equal(fnd[1].data.annotation, 'unreviewed');
  assert.equal(fnd[1].data.effect, 3.2);
  assert.equal(fnd[2].data.annotation, 'dismissed');
  assert.equal(fnd[2].data.effect, 5);
  fnd.forEach(it => assert.deepEqual(J(it.target), { section: 'noteworthy', element: null }));
  const note = c.notes.find(n => n.text === 'watch this one');
  assert.ok(note, 'owner annotation text is carried as a note');
  assert.equal(note.item, fnd[0].id, 'the note cites its finding item');
});

test('finding source: uses the panel last generated result when present', async () => {
  const h = combinedPage();
  const cands = nwCandidates();
  const anns = nwAnnotations();
  h.globals.NW = {
    generating: false,
    result: { rule_version: 'nw1', start: '2026-10-13', end: LATEST, candidates: cands, policy: 'test', categories: [] },
    config: { outcome: 'deep_pct', mode: 'anom', win: '90', end: LATEST, generatedAt: '2026-11-12 09:00' },
    selected: [cands[2], cands[3]],
    reconciled: { current: cands.map(cand => ({ candidate: cand, annotation: anns.find(a => a.id === cand.id) || null })), stale: [] },
    annotations: anns
  };
  const out = await load(h.globals).build();
  const c = assertContract(out);
  assert.equal(h.calls.generate, 0, 'generate() is not re-run when a snapshot exists');
  const fnd = bySource(c, 'finding');
  assert.equal(fnd.length, 2);
  assert.equal(fnd[0].data.category, 'association');
  assert.equal(fnd[0].data.annotation, 'bookmarked');
  assert.equal(fnd[1].data.annotation, 'dismissed');
});

test('event source: last 14 days in range, confirmed only, kind/day/fields, notes', async () => {
  const out = await load(combinedPage().globals).build();
  const c = assertContract(out);
  const ev = bySource(c, 'event');
  assert.equal(ev.length, 7, 'confirmed entries in the 14-day window only');
  assert.deepEqual(J(ev.map(e => e.data.kind)), ['note', 'caffeine', 'gi_symptom', 'symptom', 'meal', 'hydration', 'environment'],
    'newest first');
  assert.equal(ev[0].data.day, '2026-11-11');
  assert.deepEqual(J(ev[2].data.tags), ['gi_symptom']);
  // Any string field is user-written (free text or a custom field), so it travels only in the
  // fenced notes; data keeps numbers, booleans and the logbook's fixed vocabularies (changes, symptoms).
  assert.equal(ev[4].data.fields.what, undefined, 'free text never rides in data');
  assert.ok(!JSON.stringify(c.items).includes('keto dinner'), 'no user text anywhere in items');
  assert.equal(ev[1].data.fields.mg, 120, 'numbers stay in data');
  assert.equal(ev[1].data.fields.source, undefined);
  assert.deepEqual(J(ev[2].data.fields.symptoms), ['bloating'], 'fixed symptom chips stay in data');
  assert.equal(c.notes.find(n => n.item === ev[1].id).text, 'source: coffee');
  assert.equal(ev[4].title, 'Logged: Meal', 'free text (meal what) never reaches the title');
  assert.equal(ev[1].title, 'Logged: Caffeine · 120 mg');
  assert.equal(ev[2].title, 'Logged: GI · bloating, Bristol 4');
  assert.equal(ev[3].title, 'Logged: symptom · energy worse (legs_feet worse)');
  assert.equal(ev[5].title, 'Logged: Hydration · 500 ml');
  assert.equal(ev[6].title, 'Logged: Indoor T/H · 70.7°F 45%');
  ev.forEach(it => assert.deepEqual(J(it.target), { section: 'rail', element: null }));
  const longNote = c.notes.find(n => n.item === ev[0].id);
  assert.equal(longNote.text.length, 500, 'an 800-char logbook note is cut to 500');
  assert.equal(longNote.text, 'N'.repeat(500));
  const mealNote = c.notes.find(n => n.item === ev[4].id);
  assert.equal(mealNote.text, 'sore throat, slept badly\nwhat: keto dinner\nketo: yes');
  assert.ok(!c.notes.some(n => /draft|deleted|old meal|pending/.test(n.text)), 'excluded entries leave no notes');
});

test('coverage source: missing nights, days without logs, thin metrics', async () => {
  const out = await load(combinedPage().globals).build();
  const c = assertContract(out);
  const cov = bySource(c, 'coverage');
  assert.equal(cov.length, 3);
  assert.deepEqual(J(cov[0].data), { missing_nights: 3, of: 30, last_missing: '2026-11-02' });
  assert.match(cov[0].title, /No sleep data on 3 of the last 30 nights/);
  assert.deepEqual(J(cov[1].data), { days_without_logs: 8, of: 14, last_logged: '2026-11-11' });
  assert.equal(cov[2].data.thin.length, 1);
  assert.equal(cov[2].data.thin[0].metric, 'spo2_nadir');
  assert.equal(cov[2].data.thin[0].n, 0);
  assert.deepEqual(J(cov[0].target), { section: 'rail', element: null });
  assert.deepEqual(J(cov[1].target), { section: 'rail', element: null });
  assert.deepEqual(J(cov[2].target), { section: 'signals', element: null });
});

test('ranking: signals and findings first, then events, then coverage; ids in final order', async () => {
  const out = await load(combinedPage().globals).build();
  const c = assertContract(out);
  assert.deepEqual(J(c.items.map(it => it.source)),
    ['signal', 'signal', 'finding', 'finding', 'finding', 'finding',
      'event', 'event', 'event', 'event', 'event', 'event', 'event',
      'coverage', 'coverage', 'coverage']);
  assert.deepEqual(J(c.items.map(it => it.id)), Array.from({ length: 16 }, (_, i) => `I-${i + 1}`));
  assert.deepEqual(J(out.stats.counts), { signal: 2, finding: 4, event: 7, coverage: 3 });
  assert.equal(out.stats.trimmed, false);
  assert.deepEqual(J(out.stats.failed), []);
  assert.deepEqual(Object.keys(out.stats).sort(), ['counts', 'failed', 'trimmed']);
});

test('budget: drops the lowest-ranked items and their notes, then reassigns ids', async () => {
  const A = load(combinedPage().globals);
  const out = await A.build({ maxChars: 900 });
  const c = assertContract(out, 900);
  assert.equal(out.context.trimmed, true);
  assert.ok(c.items.length < 16, 'items were dropped');
  assert.equal(bySource(c, 'coverage').length, 0, 'coverage ranks last and is dropped first');
  assert.equal(c.items[0].data.metric, 'deep_pct', 'the strongest item survives');
  assert.deepEqual(J(c.items.map(it => it.id)), Array.from({ length: c.items.length }, (_, i) => `I-${i + 1}`));
  const ids = new Set(c.items.map(it => it.id));
  c.notes.forEach(n => assert.ok(ids.has(n.item), 'surviving notes cite surviving items'));
  const tiny = await A.build({ maxChars: 10 });
  assertContract(tiny, 10);
  assert.equal(tiny.context.items.length, 0);
  assert.equal(tiny.context.trimmed, true);
  assert.deepEqual(J(tiny.context.notes), []);
});

test('caps: at most 40 items and 30 notes', async () => {
  // 30 flagged night metrics + 12 selected findings + 2 coverage items = 44 -> 40 kept.
  const defs = pageDefs().filter(d => !['rhr', 'deep_pct', 'rem_pct', 'spo2_nadir'].includes(d.id));
  const daily = { hrv_band_lo: {}, steps: {} };
  for (let k = 0; k < 30; k++) {
    const id = 'm' + k;
    defs.push({ id, label: 'M' + k, unit: 'u', grain: 'night', digits: 1, group: 'Body', coverage: { n: 30 } });
    daily[id] = {};
    NIGHTS.forEach((d, i) => { daily[id][d] = i >= 25 ? 20 : [10, 11, 12][i % 3]; });
  }
  NIGHTS.forEach((d, i) => { daily.hrv_band_lo[d] = i >= 26 ? 40 : 100; daily.steps[d] = 8000; });
  const manyCands = nwCandidates();
  for (let k = 0; k < 11; k++) manyCands.push(JSON.parse(JSON.stringify(manyCands[2]).replace(/c-assoc/g, 'c-assoc-' + k).replace(/ek-assoc/g, 'ek-assoc-' + k)));
  const { engine } = nwEngine(manyCands);
  const h = combinedPage(Object.assign(engineGlobals(defs, daily), {
    events: [], window: { innerHeight: 800, Noteworthy: engine },
    NW: { result: null, selected: [], reconciled: null, annotations: nwAnnotations() }
  }));
  const out = await load(h.globals).build();
  const c = assertContract(out);
  assert.equal(c.items.length, 40);
  assert.equal(out.context.trimmed, true);
  assert.deepEqual(J(out.stats.counts), { signal: 30, finding: 10, event: 0, coverage: 0 });
  assert.equal(c.items[39].id, 'I-40');

  // 12 annotated findings + 20 in-window events with notes = 32 notes -> 30 kept.
  const evs = Array.from({ length: 20 }, (_, i) => ({
    id: 'n' + i, kind: 'note', payload: { notes: 'note ' + i }, extra: {}, source: 'manual', status: 'confirmed',
    tags: ['note'], ts_local: NIGHTS[16 + (i % 14)] + 'T12:00', ts_utc: NIGHTS[16 + (i % 14)] + 'T17:00:00Z',
    local_date: NIGHTS[16 + (i % 14)], revision: 1
  }));
  const anns = manyCands.slice(0, 12).map((cd, i) => ({ id: cd.id, evidence_key: cd.evidence_key, rule_version: 'nw1', bookmarked: false, dismissed: false, note: 'owner note ' + i, revision: 1 }));
  const selEngine = nwEngine(manyCands);
  const h2 = combinedPage(Object.assign(engineGlobals(pageDefs(), pageDaily()), {
    events: evs, window: { innerHeight: 800, Noteworthy: selEngine.engine },
    NW: { result: null, selected: [], reconciled: null, annotations: anns }
  }));
  const out2 = await load(h2.globals).build();
  const c2 = assertContract(out2);
  assert.equal(c2.notes.length, 30, 'notes are capped at 30');
  assert.equal(out2.context.trimmed, true);
});

test('error isolation: a throwing source is skipped and named, the others still run', async () => {
  const boom = combinedPage({ priorStats: () => { throw new Error('signals engine broken'); } });
  const out = await load(boom.globals).build();
  const c = assertContract(out);
  assert.deepEqual(J(out.stats.failed), ['signal']);
  assert.equal(out.stats.counts.signal, 0);
  assert.equal(bySource(c, 'finding').length, 4);
  assert.equal(bySource(c, 'event').length, 7);

  const noEngine = combinedPage({ window: { innerHeight: 800 } });
  const out2 = await load(noEngine.globals).build();
  assert.deepEqual(J(out2.stats.failed), ['finding']);
  assert.equal(out2.stats.counts.signal, 2);

  const rejecting = combinedPage();
  rejecting.globals.window = { innerHeight: 800, Noteworthy: nwEngine([], { reject: true }).engine };
  const out3 = await load(rejecting.globals).build();
  assert.deepEqual(J(out3.stats.failed), ['finding']);
  assert.ok(assertContract(out3).items.length > 0);
});

test('read-only: no fetches, no console output, no page mutation', async () => {
  const h = combinedPage();
  const consoleCalls = [];
  const fetchCalls = [];
  const globals = Object.assign({}, h.globals, {
    console: { log: () => consoleCalls.push('log'), warn: () => consoleCalls.push('warn'), error: () => consoleCalls.push('error'), info: () => consoleCalls.push('info'), debug: () => consoleCalls.push('debug') },
    fetch: () => { fetchCalls.push(1); return Promise.reject(new Error('no')); }
  });
  const snap = g => JSON.stringify({ DATA: g.DATA, DX: g.DX, DEFS: g.DEFS, events: g.events, NW: { result: g.NW.result, selected: g.NW.selected, annotations: g.NW.annotations }, state: g.state, nightsByDate: g.nightsByDate });
  const before = snap(globals);
  const out = await load(globals).build();
  assertContract(out);
  assert.equal(snap(globals), before, 'the page is unchanged');
  assert.equal(fetchCalls.length, 0);
  assert.equal(consoleCalls.length, 0, 'no console output');
  assert.equal(h.calls.generate, 1, 'generate ran (read-only engine call)');
});

test('temperature findings and signals emit °F display values/units while stored DX stays °C', async () => {
  const h = combinedPage();
  const tempDefs = [
    { id: 'tmax_c', label: 'Outdoor max temp', unit: '°C', grain: 'day', digits: 1, group: 'Environment', coverage: { n: 30 } },
    { id: 't_range_c', label: 'Temperature swing (day)', unit: '°C', grain: 'day', digits: 1, group: 'Environment', coverage: { n: 30 } },
    { id: 'night_temp_c', label: 'Bedroom night temp', unit: '°C', grain: 'night', digits: 1, group: 'Environment', coverage: { n: 30 } },
  ];
  h.defs.push(...tempDefs);
  tempDefs.forEach(d => { h.globals.DEF[d.id] = d; });
  h.daily.night_temp_c = {};
  NIGHTS.forEach((d, i) => { h.daily.night_temp_c[d] = i >= 27 ? 26.0 : (i % 2 ? 20.5 : 19.5); });

  const tempCands = [
    { id: 'c-t-abs', rule_version: 'nw1', category: 'unusual', metric: 'tmax_c', label: 'Outdoor max temp', title: 'Outdoor max temp · unusual',
      start: LATEST, end: LATEST, evidence_key: 'ek-ta', source: { unit: '°C' }, reason: 'r', limitations: [], finding: null,
      evidence: { value: 30.0, z: 3.5, baseline: { n: 28, median: 20.0, mad: 2.0, status: 'ok', scale: 2.9652 } } },
    { id: 'c-t-dlt', rule_version: 'nw1', category: 'unusual', metric: 't_range_c', label: 'Temperature swing (day)', title: 'Temperature swing (day) · unusual',
      start: LATEST, end: LATEST, evidence_key: 'ek-td', source: { unit: '°C' }, reason: 'r', limitations: [], finding: null,
      evidence: { value: 15.0, z: 3.1, baseline: { n: 28, median: 10.0, mad: 1.0, status: 'ok', scale: 1.4826 } } },
  ];
  const { engine } = nwEngine(tempCands);
  h.globals.window = { innerHeight: 800, Noteworthy: engine };

  const out = await load(h.globals).build();
  const c = assertContract(out);

  // Signal item for night-grain °C metric
  const nSig = bySource(c, 'signal').find(it => it.data.metric === 'night_temp_c');
  assert.ok(nSig, 'night temperature signal included');
  assert.equal(nSig.data.unit, '°F');
  assert.equal(nSig.data.value, 78.8);
  assert.equal(nSig.data.baseline_median, 68.9);

  // Finding items for absolute and delta °C metrics
  const fAbs = bySource(c, 'finding').find(it => it.data.metric === 'tmax_c');
  const fDlt = bySource(c, 'finding').find(it => it.data.metric === 't_range_c');
  assert.equal(fAbs.data.unit, '°F');
  assert.equal(fAbs.data.value, 86);
  assert.equal(fAbs.data.baseline_median, 68);
  assert.match(fAbs.title, /86 °F vs 28d median 68/);
  assert.equal(fDlt.data.unit, '°F');
  assert.equal(fDlt.data.value, 27, 'delta finding value scaled without +32');
  assert.equal(fDlt.data.baseline_median, 18, 'delta finding median scaled without +32');
  assert.match(fDlt.title, /27 °F vs 28d median 18/);

  // Stored °C data untouched
  assert.equal(h.daily.night_temp_c[LATEST], 26.0);
  assert.equal(tempDefs[0].unit, '°C');
});
