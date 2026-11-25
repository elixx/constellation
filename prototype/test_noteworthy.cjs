const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ctx = { window: { DaytimeAnalysis: require('./daytime_analysis.js') } };
vm.createContext(ctx);
const file = require('node:path').join(__dirname, 'noteworthy.js');
if (fs.existsSync(file)) vm.runInContext(fs.readFileSync(file, 'utf8'), ctx);
const engine = () => { assert.ok(ctx.window.Noteworthy, 'noteworthy candidate engine is available'); return ctx.window.Noteworthy; };
const plain = x => JSON.parse(JSON.stringify(x));
const day = n => new Date(Date.UTC(2026, 0, n)).toISOString().slice(0, 10);
const def = (id = 'rhr') => ({ id, label: id.toUpperCase(), unit: 'bpm', group: 'Autonomic', grain: 'night', method: 'synthetic fixture', coverage: { n: 60 } });
function fixture() {
  const daily = { rhr: {} };
  for (let n = 1; n <= 60; n++) daily.rhr[day(n)] = 50 + n % 5;
  daily.rhr[day(60)] = 70;
  return { end: day(60), defs: [def()], daily };
}
test('unusual value carries its exact strictly prior baseline and evidence', () => {
  const result = engine().generate(fixture());
  const row = result.candidates.find(c => c.category === 'unusual' && c.end === day(60));
  assert.ok(row);
  assert.equal(row.metric, 'rhr');
  assert.equal(row.rule_version, 'noteworthy-v1');
  assert.equal(row.evidence.value, 70);
  assert.equal(row.source.method, 'synthetic fixture');
  // A derived def without a recorded source gets the explicit derived fallback, never a silent null.
  assert.equal(row.source.source, 'Derived by Constellation; inputs not recorded in this snapshot');
  assert.equal(row.evidence.baseline.n, 28);
  assert.equal(row.evidence.baseline.median, 52);
  assert.equal(row.evidence.baseline.mad, 1);
  assert.equal(row.evidence.baseline.start, day(32));
  assert.equal(row.evidence.baseline.end, day(59));
  assert.ok(Math.abs(row.evidence.z - 18 / 1.4826) < 1e-12);
  assert.match(row.reason, /prior 28/);
  assert.equal(result.categories.length, 4);
  assert.ok(JSON.parse(row.evidence_key).evidence);
  assert.deepEqual(plain(result), plain(engine().generate(fixture())));
});
test('sparse, zero-MAD, missing, circular and binary data are withheld with counted reasons', () => {
  const f = fixture();
  f.defs = [def('sparse'), def('constant'), def('missing'), def('onset_h'), { ...def('binary'), unit: '0/1' }];
  f.daily = { sparse: {}, constant: {}, missing: {}, onset_h: {}, binary: {} };
  for (let n = 1; n <= 60; n++) {
    if (n > 54) f.daily.sparse[day(n)] = n;
    f.daily.constant[day(n)] = n === 60 ? 99 : 50;
    f.daily.onset_h[day(n)] = n % 2 ? 23 : 1;
    f.daily.binary[day(n)] = n % 2;
  }
  f.daily.missing[day(60)] = '99';
  const result = engine().generate(f);
  assert.equal(result.candidates.filter(c => c.category === 'unusual').length, 0);
  const reasons = result.categories.find(c => c.category === 'unusual').excluded;
  assert.ok(reasons.sparse > 0);
  assert.ok(reasons.zero_mad > 0);
  assert.ok(reasons.missing > 0);
  assert.equal(reasons.unsupported, 2);
  assert.match(result.categories.find(c => c.category === 'unusual').reason, /14 of 28/);
});
test('sustained shifts need three consecutive same-direction deviations and absorb single-night variants', () => {
  const f = fixture();
  for (let n = 58; n <= 60; n++) f.daily.rhr[day(n)] = 70;
  const result = engine().generate(f);
  const rows = result.candidates.filter(c => c.category === 'sustained');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].start, day(58));
  assert.equal(rows[0].end, day(60));
  assert.equal(rows[0].evidence.days.length, 3);
  assert.ok(rows[0].evidence.days.every(d => d.z >= 2 && d.baseline.n >= 14));
  assert.equal(result.candidates.filter(c => c.category === 'unusual').length, 0);
  delete f.daily.rhr[day(59)];
  assert.equal(engine().generate(f).candidates.filter(c => c.category === 'sustained').length, 0);
  f.daily.rhr[day(59)] = 30;
  assert.equal(engine().generate(f).candidates.filter(c => c.category === 'sustained').length, 0);
});
test('evidence input digests agree with the independent Node SHA-256 implementation', () => {
  const crypto = require('node:crypto');
  for (const text of ['', 'abc', 'Grüße 🐾', 'a'.repeat(1000)]) {
    assert.equal(engine().inputDigest(text), crypto.createHash('sha256').update(text).digest('hex'));
  }
});
test('coverage compares measured counts, not zeros or absence of symptoms', () => {
  const f = fixture();
  for (let n = 54; n <= 60; n++) delete f.daily.rhr[day(n)];
  const row = engine().generate(f).candidates.find(c => c.category === 'coverage');
  assert.ok(row);
  assert.equal(row.evidence.recent.n, 0);
  assert.equal(row.evidence.recent.start, day(54));
  assert.equal(row.evidence.previous.n, 28);
  assert.equal(row.evidence.previous.start, day(26));
  assert.equal(row.evidence.previous.end, day(53));
  assert.equal(row.evidence.change, 'decreased');
  assert.match(row.reason, /recorded|coverage/);
  assert.ok(row.limitations.some(t => /unknown/.test(t)));
  // A recorded zero is a measurement, never missing.
  for (let n = 54; n <= 60; n++) f.daily.rhr[day(n)] = 0;
  assert.equal(engine().generate(f).candidates.filter(c => c.category === 'coverage').length, 0);
  for (let n = 26; n <= 53; n++) delete f.daily.rhr[day(n)];
  const regained = engine().generate(f).candidates.find(c => c.category === 'coverage');
  assert.equal(regained.evidence.change, 'increased');
});
function scanFixture() {
  const f = fixture();
  const dates = Array.from({ length: 60 }, (_, i) => day(i + 1));
  const row = { x: 'x_rhr', y: 'x_steps', lag: 1, rho: 0.75, n: 20, neff: 12.4, p: 0.001, q: 0.012, status: 'ok' };
  f.scan = { outcome: row.y, mode: 'anom', win: '90', m: 12, excluded: 3, skipped: 8, dates,
    rows: [row], pairs: [{ x: row.x, y: row.y, lag: 1, idx: Array.from({ length: 20 }, (_, i) => i + 30), xs: Array.from({ length: 20 }, (_, i) => i), ys: Array.from({ length: 20 }, (_, i) => i * 2) }] };
  return f;
}
test('associations preserve original scan family, actual paired period, lag and inference', () => {
  const f = scanFixture();
  const row = engine().generate(f).candidates.find(c => c.category === 'association');
  assert.ok(row);
  assert.equal(row.start, day(31));
  assert.equal(row.end, day(51));
  assert.equal(row.evidence.m, 12);
  assert.equal(row.evidence.q, 0.012);
  assert.equal(row.evidence.neff, 12.4);
  assert.equal(row.finding.mode, 'anom');
  assert.equal(row.finding.win, '90');
  assert.equal(row.finding.lag, 1);
  assert.equal(row.finding.date, day(51));
  assert.ok(row.limitations.some(t => /centered|retrospective/.test(t)));
  assert.ok(row.limitations.some(t => /Repeated|repeated/.test(t)));
  const prior = row.evidence_key;
  f.scan.pairs[0].xs[0] = 0.1;
  const changed = engine().generate(f).candidates.find(c => c.category === 'association');
  assert.equal(changed.id, row.id);
  assert.notEqual(changed.evidence_key, prior);
});
test('untestable or ineligible associations never expose p/q as a finding', () => {
  const changes = [{ status: 'autocorr_unavailable', p: 1, q: 0 }, { neff: null }, { neff: 4 }, { n: 19 }, { q: 0.10 }, { p: null }, { rho: NaN }, { lag: -1 }];
  for (const change of changes) {
    const f = scanFixture();
    Object.assign(f.scan.rows[0], change);
    assert.equal(engine().generate(f).candidates.filter(c => c.category === 'association').length, 0);
  }
  const f = scanFixture();
  f.scan.pairs[0].idx[1] = f.scan.pairs[0].idx[0];
  assert.equal(engine().generate(f).candidates.filter(c => c.category === 'association').length, 0);
});
test('initial selection is grouped, newest-first and caps repeated metrics without losing expanded results', () => {
  const rows = [
    { id: 'a', category: 'unusual', metric: 'rhr', end: day(50), evidence: { z: 20 } },
    { id: 'b', category: 'unusual', metric: 'rhr', end: day(60), evidence: { z: 3.1 } },
    { id: 'c', category: 'coverage', metric: 'hrv', end: day(60), evidence: {} },
    { id: 'd', category: 'association', metric: 'rhr', end: day(60), evidence: { rho: 0.5 } },
    { id: 'e', category: 'unusual', metric: 'steps', end: day(60), evidence: { z: 4 } }
  ];
  assert.deepEqual(plain(engine().select(rows, { perMetric: 1, limit: 12 })).map(r => r.id), ['e', 'b', 'd', 'c']);
  assert.equal(engine().select(rows, { perMetric: Infinity, limit: Infinity }).length, 5);
  assert.deepEqual(rows.map(r => r.id), ['a', 'b', 'c', 'd', 'e']);
});
test('annotations follow identical evidence only; changed data, rules and absent evidence remain stale', () => {
  const f = fixture();
  const row = engine().generate(f).candidates.find(c => c.category === 'unusual');
  const annotation = { ...engine().annotationBody(row, null, { bookmarked: true, note: '$literal user note' }), revision: 1, key: 'synthetic' };
  assert.equal(annotation.revision, 1);
  assert.equal(annotation.dismissed, false);
  const same = engine().reconcile([row], [annotation]);
  assert.equal(same.current[0].annotation.note, '$literal user note');
  assert.equal(same.stale.length, 0);
  // Baseline points change without changing median or MAD: still a different evidence revision.
  f.daily.rhr[day(32)] += 0.1;
  const changed = engine().generate(f).candidates.find(c => c.id === row.id);
  assert.notEqual(changed.evidence_key, row.evidence_key);
  for (const candidates of [[changed], [{ ...row, rule_version: 'noteworthy-v2' }], []]) {
    const result = engine().reconcile(candidates, [annotation]);
    assert.ok(result.current.every(c => c.annotation == null));
    assert.equal(result.stale[0].note, '$literal user note');
    assert.ok(result.stale[0].stale_reason);
  }
  const newBody = engine().annotationBody(changed, annotation, { dismissed: true });
  assert.equal(newBody.note, '');
  assert.equal(newBody.revision, 0);
  assert.equal(newBody.bookmarked, false);
  assert.equal(newBody.dismissed, true);
  assert.equal(newBody.evidence_key, changed.evidence_key);
  const update = engine().annotationBody(row, annotation, { note: 'edited', id: 'cannot override identity' });
  assert.equal(update.id, row.id);
  assert.equal(update.revision, 1);
  assert.equal(update.bookmarked, true);
});
test('optionally logged associations disclose selection bias and unknown unlogged days', () => {
  const f = scanFixture();
  f.scan.outcome = 'symptom.fog';
  f.scan.rows[0].y = 'symptom.fog';
  f.scan.pairs[0].y = 'symptom.fog';
  f.scan.series = { 'symptom.fog': { group: 'Logged events', label: 'Fog', grain: 'day' } };
  const row = engine().generate(f).candidates.find(c => c.category === 'association');
  assert.ok(row);
  assert.ok(row.limitations.some(s => /selection bias/.test(s)));
  assert.ok(row.limitations.some(s => /unlogged.*unknown|Missing logs.*unknown/.test(s)));
  assert.match(row.source.outcome.label, /Fog/);
});
test('unchanged association evidence keeps its bookmark when the snapshot day advances', () => {
  const f = scanFixture();
  const before = engine().generate(f).candidates.find(c => c.category === 'association');
  const annotation = { ...engine().annotationBody(before, null, { bookmarked: true, note: 'keep across refresh' }), revision: 1 };
  f.end = day(61);
  const after = engine().generate(f).candidates.find(c => c.category === 'association');
  assert.equal(after.evidence_key, before.evidence_key);
  assert.equal(after.id, before.id);
  const reconciled = engine().reconcile([after], [annotation]);
  assert.equal(reconciled.current[0].annotation.note, 'keep across refresh');
  assert.equal(reconciled.stale.length, 0);
});
test('a sustained run at the scan boundary is explicitly a window-limited duration', () => {
  const f = fixture();
  f.daily.rhr[day(60)] = 52;
  for (let n = 29; n <= 33; n++) f.daily.rhr[day(n)] = 70;
  const clipped = engine().generate(f).candidates.find(c => c.category === 'sustained');
  assert.equal(clipped.start, day(31));
  assert.equal(clipped.evidence.length, 3);
  assert.equal(clipped.evidence.window_limited, true);
  assert.ok(clipped.limitations.some(s => /may start earlier/.test(s)));
  f.end = day(40);
  const full = engine().generate(f).candidates.find(c => c.category === 'sustained');
  assert.equal(full.start, day(29));
  assert.equal(full.evidence.length, 5);
  assert.equal(full.evidence.window_limited, false);
});
test('source provenance: explicit def source wins verbatim; source-less derived defs get the fallback; raw association x stays unknown', () => {
  // 1. A def with an explicit traced source carries it verbatim into the candidate.
  const f = fixture();
  f.defs = [{ ...def(), source: 'Derived by Constellation from Garmin sleep summaries (resting heart rate)' }];
  const row = engine().generate(f).candidates.find(c => c.category === 'unusual');
  assert.equal(row.source.source, 'Derived by Constellation from Garmin sleep summaries (resting heart rate)');

  // 2. Association on a derived x: baseDef comes from defs, so the fallback fills a missing source.
  const s = scanFixture(); // x = x_rhr, defs = [def('rhr')] without source
  const assoc = engine().generate(s).candidates.find(c => c.category === 'association');
  assert.equal(assoc.source.source, 'Derived by Constellation; inputs not recorded in this snapshot');

  // 3. Association on a raw series (no derived def, series metadata only): source stays null -> "unknown" in the panel.
  const r = scanFixture();
  r.scan.rows[0].x = 'day_stress';
  r.scan.pairs[0].x = 'day_stress';
  r.scan.series = { day_stress: { label: 'Daytime stress', group: 'Raw review extract', grain: 'day' } };
  const raw = engine().generate(r).candidates.find(c => c.category === 'association');
  assert.equal(raw.source.source, null);
  // and an explicit source still wins for associations when the derived def has one
  const e = scanFixture();
  e.defs = [{ ...def(), source: 'Derived by Constellation from Garmin sleep summaries (resting heart rate)' }];
  const explicit = engine().generate(e).candidates.find(c => c.category === 'association');
  assert.equal(explicit.source.source, 'Derived by Constellation from Garmin sleep summaries (resting heart rate)');
});
test('temperature finding evidence_key is computed from stored °C inputs and is invariant to display formatting', () => {
  const tempDef = {
    id: 'tmax_c', label: 'Outdoor max temp', unit: '°C', group: 'Environment', grain: 'day',
    method: 'Open-Meteo ERA5 daily max 2 m temperature.', source: 'Derived by Constellation from Open-Meteo ERA5 daily weather',
    coverage: { n: 60 }
  };
  const dailyC = { tmax_c: {} };
  for (let n = 1; n <= 60; n++) dailyC.tmax_c[day(n)] = 20 + (n % 5) * 0.5;
  dailyC.tmax_c[day(60)] = 35.0; // extreme hot day in °C

  const resC = engine().generate({ end: day(60), defs: [tempDef], daily: dailyC });
  const candC = resC.candidates.find(c => c.category === 'unusual' && c.metric === 'tmax_c' && c.end === day(60));
  assert.ok(candC, 'unusual finding generated for temperature metric');
  assert.equal(candC.source.unit, '°C', 'engine source metadata preserves stored °C');
  assert.equal(candC.evidence.value, 35.0, 'engine evidence holds stored °C value');

  const keyObj = JSON.parse(candC.evidence_key);
  assert.equal(keyObj.source.unit, '°C');
  assert.equal(keyObj.evidence.value, 35.0);

  // Passing the same °C daily snapshot through the page display helpers must not mutate inputs or change evidence_key.
  const coreCtx = vm.createContext({});
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, 'shared', 'core.js'), 'utf8'), coreCtx);
  assert.equal(coreCtx.displayValue(tempDef, candC.evidence.value), 95);
  assert.equal(coreCtx.displayUnit(tempDef), '°F');
  const resAfterDisplay = engine().generate({ end: day(60), defs: [tempDef], daily: dailyC });
  const candAfter = resAfterDisplay.candidates.find(c => c.id === candC.id);
  assert.equal(candAfter.evidence_key, candC.evidence_key, 'display conversion never changes evidence_key');

  // Contrast: if inputs were erroneously rewritten to °F before generate(), evidence_key would change.
  const dailyF = { tmax_c: Object.fromEntries(Object.entries(dailyC.tmax_c).map(([k, v]) => [k, coreCtx.cToF(v)])) };
  const resF = engine().generate({ end: day(60), defs: [{ ...tempDef, unit: '°F' }], daily: dailyF });
  const candF = resF.candidates.find(c => c.category === 'unusual' && c.metric === 'tmax_c' && c.end === day(60));
  assert.notEqual(candF.evidence_key, candC.evidence_key, '°F inputs would yield a different evidence_key, proving °C input dependence');
});
