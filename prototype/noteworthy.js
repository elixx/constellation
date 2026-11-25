// Deterministic evidence selection; no DOM, storage, models or source mutations.
(function (root) {
  'use strict';
  const VERSION = 'noteworthy-v1';
  const CATEGORIES = ['unusual', 'sustained', 'association', 'coverage'];
  const POLICY = 'Grouped by observation type; newest first, then deviation magnitude or association strength. Not clinical importance. At most one variant per metric in the initial view; Show more reveals others.';
  const finite = v => typeof v === 'number' && Number.isFinite(v);
  const shift = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * 86400000).toISOString().slice(0, 10);
  const range = (end, n) => Array.from({ length: n }, (_, i) => shift(end, i - n + 1));
  const canonical = v => JSON.stringify(sortObject(v));
  function sortObject(v) {
    if (Array.isArray(v)) return v.map(sortObject);
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, sortObject(v[k])]));
    return v;
  }
  function baseline(points, current) {
    // Reuse the independently tested Lab math, not a competing baseline implementation.
    const maths = root.DaytimeAnalysis || globalThis.DaytimeAnalysis;
    if (!maths) throw new Error('DaytimeAnalysis must be loaded before generating findings.');
    const asOf = shift(points[points.length - 1][0], 1);
    const values = Object.fromEntries([...points, [asOf, current]]);
    const b = maths.baseline(values, asOf, points.length);
    return { start: b.from, end: b.to, n: b.n, days: b.days, median: b.median,
      mad: b.rsd == null ? null : b.rsd / 1.4826, scale: b.rsd,
      status: b.status === 'insufficient' ? 'sparse' : b.status };
  }
  // SHA-256 over UTF-8 input, usable on the trusted-LAN HTTP origin where SubtleCrypto
  // is unavailable. Constants are the FIPS 180-4 fractional square/cube roots of primes.
  const primes = [];
  for (let n = 2; primes.length < 64; n++) if (!primes.some(p => p * p <= n && n % p === 0)) primes.push(n);
  const H0 = primes.slice(0, 8).map(p => (Math.sqrt(p) % 1 * 4294967296) | 0);
  const K = primes.map(p => (Math.cbrt(p) % 1 * 4294967296) | 0);
  const rotr = (n, b) => (n >>> b) | (n << (32 - b));
  function inputDigest(text) {
    const bytes = Array.from(unescape(encodeURIComponent(text)), c => c.charCodeAt(0));
    const bitLength = bytes.length * 8;
    bytes.push(128);
    while (bytes.length % 64 !== 56) bytes.push(0);
    const high = Math.floor(bitLength / 4294967296), low = bitLength >>> 0;
    for (const v of [high, low]) for (let b = 3; b >= 0; b--) bytes.push((v >>> (b * 8)) & 255);
    const h = H0.slice();
    for (let pos = 0; pos < bytes.length; pos += 64) {
      const w = new Array(64);
      for (let i = 0; i < 16; i++) w[i] = (bytes[pos + i * 4] << 24) | (bytes[pos + i * 4 + 1] << 16) | (bytes[pos + i * 4 + 2] << 8) | bytes[pos + i * 4 + 3];
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        w[i] = (w[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) | 0;
      }
      let [a, b, c, d, e, f, g, z] = h;
      for (let i = 0; i < 64; i++) {
        const t1 = (z + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        z = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      [a, b, c, d, e, f, g, z].forEach((v, i) => { h[i] = (h[i] + v) | 0; });
    }
    return h.map(n => (n >>> 0).toString(16).padStart(8, '0')).join('');
  }
  const DERIVED_SOURCE_FALLBACK = 'Derived by Constellation; inputs not recorded in this snapshot';
  function make(category, d, start, end, evidence, reason, extra = {}, inputs = evidence) {
    const context = extra.context || '';
    const id = [VERSION, category, d.id, start, end, context].map(encodeURIComponent).join('|');
    const source = { source: d.source || null, method: d.method || null, cite: d.cite || null, group: d.group || null, grain: d.grain || null, unit: d.unit || '', outcome: d.outcome || null };
    return Object.assign({ id, rule_version: VERSION, category, metric: d.id, label: d.label || d.id,
      title: (d.label || d.id) + ' · ' + category, start, end, reason, evidence, source,
      evidence_key: canonical({ rule_version: VERSION, metric: d.id, label: d.label || d.id, source,
        evidence, input_digest: inputDigest(canonical(inputs)) }),
      limitations: ['Personal wearable and derived estimates, not diagnoses or clinical alerts. Missing observations are unknown.'],
      finding: null }, extra);
  }
  function generate(input) {
    const { end, daily = {} } = input;
    // defs come from the derived-metric registry; a def without a recorded source (older
    // snapshot) still must disclose that it is derived, never a silent null.
    const defs = (input.defs || []).map(d => (d.source || !d.id) ? d : Object.assign({}, d, { source: DERIVED_SOURCE_FALLBACK }));
    if (!/^\d{4}-\d{2}-\d{2}$/.test(end || '') || !Number.isFinite(Date.parse(end + 'T00:00:00Z')) || shift(end, 0) !== end) throw new Error('A real snapshot end date is required.');
    const start = shift(end, -29), candidates = [];
    const exclusions = { sparse: 0, zero_mad: 0, missing: 0, unsupported: 0 };
    for (const d of defs) {
      // nap_end_h, nap_stress and nap_bb exist only on days with a nap: their gaps are "no nap", not missing
      // data, so the coverage and baseline rules would misread them. nap_min and nap_n carry the nap signal.
      if (!d.id || d.unit === '0/1' || ['onset_h', 'midpoint_h', 'hr_acro_h', 'hrv_band_lo', 'hrv_band_hi',
        'nap_end_h', 'nap_stress', 'nap_bb'].includes(d.id)) { exclusions.unsupported++; continue; }
      const values = daily[d.id] || {}, observations = [];
      const measured = (dates) => ({ start: dates[0], end: dates[dates.length - 1], days: dates.length, n: dates.filter(t => finite(values[t])).length });
      const recent = measured(range(end, 7)), previous = measured(range(shift(end, -7), 28));
      const change = recent.n <= 3 && previous.n >= 14 ? 'decreased' : recent.n >= 6 && previous.n <= 3 ? 'increased' : null;
      if (change) candidates.push(make('coverage', d, recent.start, end, { recent, previous, change },
        'Recorded coverage ' + change + ': compare the newest 7 calendar days to the preceding 28. A decrease needs ≤3/7 vs ≥14/28 days; an increase needs ≥6/7 vs ≤3/28. Missing data is unknown, not recovery or absence of symptoms.', {},
        range(end, 35).map(t => [t, finite(values[t])])));
      for (const date of range(end, 30)) {
        const value = values[date];
        if (!finite(value)) { exclusions.missing++; continue; }
        const points = range(shift(date, -1), 28).map(t => [t, finite(values[t]) ? values[t] : null]);
        const base = baseline(points, value);
        if (base.status !== 'ok') { exclusions[base.status]++; continue; }
        const z = (value - base.median) / base.scale;
        observations.push({ date, value, baseline: base, z, points });
      }
      let run = [];
      const absorbed = new Set();
      const flush = () => {
        if (run.length >= 3) {
          const days = run.map(({ date, value, baseline, z }) => ({ date, value, baseline, z }));
          candidates.push(make('sustained', d, run[0].date, run[run.length - 1].date,
            { days, direction: run[0].z > 0 ? 'above' : 'below', length: run.length, window_limited: run[0].date === start },
            'At least 3 consecutive measured days in the same direction with |robust z| ≥ 2 against each day’s strictly prior 28-day median (at least 14 measured). This is a descriptive sustained deviation, not a diagnosed regime change.',
            { limitations: ['Personal wearable and derived estimates, not diagnoses or clinical alerts. Missing observations are unknown.',
              ...(run[0].date === start ? ['This run starts at the 30-day scan boundary and may start earlier; duration counts only days within the scanned window.'] : [])] }, run));
          run.forEach(r => absorbed.add(r.date));
        }
        run = [];
      };
      for (const row of observations) {
        if (Math.abs(row.z) < 2) { flush(); continue; }
        if (run.length && (shift(run[run.length - 1].date, 1) !== row.date || Math.sign(run[0].z) !== Math.sign(row.z))) flush();
        run.push(row);
      }
      flush();
      for (const row of observations) if (Math.abs(row.z) >= 3 && !absorbed.has(row.date)) {
        candidates.push(make('unusual', d, row.date, row.date,
          { value: row.value, baseline: row.baseline, z: row.z },
          '|robust z| ≥ 3 against the strictly prior 28 calendar days (at least 14 measured).', {}, row));
      }
    }
    const sc = input.scan;
    let associationExcluded = 0;
    if (sc && ['raw', 'anom'].includes(sc.mode) && Number.isInteger(sc.m) && sc.m > 0) {
      const family = (sc.rows || []).map(r => ({ x: r.x, y: r.y, lag: r.lag, status: r.status, n: r.n, neff: r.neff, rho: r.rho, p: r.p, q: r.q }));
      const familyDigest = inputDigest(canonical({ outcome: sc.outcome, mode: sc.mode, win: sc.win, m: sc.m, family }));
      for (const row of sc.rows || []) {
        if (row.y !== sc.outcome || row.status !== 'ok' || !Number.isInteger(row.n) || row.n < 20 || !finite(row.neff) || row.neff < 8 || row.neff > row.n ||
            !finite(row.rho) || Math.abs(row.rho) > 1 || !finite(row.p) || row.p < 0 || row.p > 1 || !finite(row.q) || row.q < 0 || row.q >= 0.10 || ![0, 1, 2].includes(row.lag)) { associationExcluded++; continue; }
        const pair = (sc.pairs || []).find(p => p.x === row.x && p.y === row.y && p.lag === row.lag);
        if (!pair || !Array.isArray(pair.idx) || !Array.isArray(pair.xs) || !Array.isArray(pair.ys) || pair.idx.length !== row.n || pair.xs.length !== row.n || pair.ys.length !== row.n ||
            !pair.xs.every(finite) || !pair.ys.every(finite) || !pair.idx.every((i, k) => Number.isInteger(i) && (k === 0 || i > pair.idx[k - 1]) && sc.dates && sc.dates[i] && sc.dates[i + row.lag])) { associationExcluded++; continue; }
        const first = sc.dates[pair.idx[0]], last = sc.dates[pair.idx[pair.idx.length - 1] + row.lag];
        const baseDef = defs.find(d => d.id === row.x.replace(/^x_/, ''));
        const d = Object.assign({}, baseDef || {}, (sc.series || {})[row.x] || {}, { id: row.x, outcome: (sc.series || {})[row.y] || null });
        const logged = [row.x, row.y].some(key => /^(ms\.|gi\.)/.test(key) || /event|logged/i.test(((sc.series || {})[key] || {}).group || ''));
        const outcomeLabel = ((sc.series || {})[row.y] || {}).label || row.y;
        const evidence = { x: row.x, y: row.y, lag: row.lag, rho: row.rho, n: row.n, neff: row.neff, p: row.p, q: row.q,
          m: sc.m, mode: sc.mode, win: sc.win, outcome: sc.outcome, skipped: sc.skipped || 0, excluded: sc.excluded || 0,
          sample_period: { start: first, end: last }, family_digest: familyDigest };
        candidates.push(make('association', d, first, last, evidence,
          'Existing Correlate scan: n ≥ 20, computable calendar-adjacent inference and BH q < 0.10 across the original full scan family. Feed adds n_eff ≥ 8; filtering never recomputes q.',
          { title: (d.label || row.x) + ' ↔ ' + outcomeLabel,
            context: [row.y, row.lag, sc.mode, sc.win].join(':'),
            limitations: ['Association, not causation or clinical importance.', 'Repeated scans and outcome hunting are not controlled by a single family’s BH adjustment.',
              ...(logged ? ['Optional confirmed-only logging creates selection bias; unlogged days are unknown, not symptom-free. A numeric association on these selected days is not a complete daily survey.'] : []),
              sc.mode === 'anom' ? 'Retrospective centered ±14-day median deviations; includes future observations relative to each day. Not a prior-only forecast.' : 'Raw values can share seasonal drift or device-era changes.'],
            finding: Object.assign({}, row, { mode: sc.mode, win: sc.win, date: last, m: sc.m, dir: 'y',
              method: 'Correlate Spearman, calendar-adjacent n_eff, BH across one selected outcome × exposures × lags 0,1,2',
              period: { start: first, end: last } }) }, { evidence, pairs: pair, familyDigest }));
      }
    }
    const reasons = {
      unusual: 'No eligible unusual values: requires finite data, at least 14 of 28 prior days and nonzero MAD.',
      sustained: 'No sustained deviation: requires 3 consecutive measured days in one direction with |robust z| ≥ 2 and usable prior baselines.',
      association: !sc ? 'Not scanned: choose an outcome and generate findings to run one Correlate family.' : 'No eligible associations: requires scan status ok, n ≥ 20, n_eff ≥ 8, q < 0.10 and complete paired evidence. The original BH family is unchanged.',
      coverage: 'No large coverage change: compare newest 7 vs previous 28 days; ≤3/7 vs ≥14/28 or ≥6/7 vs ≤3/28 measured.'
    };
    return { rule_version: VERSION, start, end, candidates, policy: POLICY,
      categories: CATEGORIES.map(category => ({ category, count: candidates.filter(c => c.category === category).length,
        reason: reasons[category], excluded: category === 'unusual' || category === 'sustained' ? exclusions : category === 'association' ? { ineligible: associationExcluded, mechanical: sc && sc.excluded || 0, skipped: sc && sc.skipped || 0 } : {} })) };
  }
  function select(candidates, { perMetric = 1, limit = 12 } = {}) {
    const magnitude = c => Math.abs(c.evidence.z || c.evidence.rho || 0);
    const counts = new Map(), identities = new Set(), out = [];
    const rows = candidates.slice().sort((a, b) => CATEGORIES.indexOf(a.category) - CATEGORIES.indexOf(b.category) || b.end.localeCompare(a.end) || magnitude(b) - magnitude(a) || a.id.localeCompare(b.id));
    for (const c of rows) {
      const key = c.category + '|' + c.metric;
      if ((counts.get(key) || 0) >= perMetric || identities.has(c.id)) continue;
      if (out.length >= limit) break;
      counts.set(key, (counts.get(key) || 0) + 1);
      identities.add(c.id);
      out.push(c);
    }
    return out;
  }
  function sameEvidence(candidate, annotation) {
    return !!annotation && candidate.id === annotation.id && candidate.rule_version === annotation.rule_version && candidate.evidence_key === annotation.evidence_key;
  }
  function reconcile(candidates, annotations) {
    const used = new Set();
    const current = candidates.map(candidate => {
      const i = annotations.findIndex(a => sameEvidence(candidate, a));
      if (i >= 0) used.add(i);
      return { candidate, annotation: i < 0 ? null : annotations[i] };
    });
    const stale = annotations.filter((_, i) => !used.has(i)).map(a => Object.assign({}, a, {
      stale_reason: candidates.some(c => c.id === a.id) ? 'Evidence or rule version changed; annotation not transferred.' : 'Not in this generated snapshot: evidence, window or rule may have changed. Annotation retained.'
    }));
    return { current, stale };
  }
  function annotationBody(candidate, previous, changes = {}) {
    const old = sameEvidence(candidate, previous) ? previous : null;
    const body = {};
    for (const k of ['id', 'evidence_key', 'rule_version', 'category', 'metric', 'start', 'end', 'title']) body[k] = candidate[k];
    body.bookmarked = old ? old.bookmarked : false;
    body.dismissed = old ? old.dismissed : false;
    body.note = old ? old.note : '';
    body.revision = old ? old.revision : 0;
    for (const k of ['bookmarked', 'dismissed', 'note']) if (Object.prototype.hasOwnProperty.call(changes, k)) body[k] = changes[k];
    return body;
  }
  root.Noteworthy = { generate, inputDigest, select, reconcile, annotationBody };
})(typeof window !== 'undefined' ? window : globalThis);
