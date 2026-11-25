import { markupScan } from "./step_fns.mjs";

export default [
  {
    label: "boot",
    eval: () => (({nights: DATA.nights.length, defs: DEFS.length, series: SERIES.length, days: ALL_DATES.length, first: FIRST, last: lastNight, panels: [...document.querySelectorAll('#stage .panel h2')].map(h => h.textContent), wx: document.getElementById('srcWeather').textContent, dv: document.getElementById('srcDerived').textContent})),
    truthy: true,
  },
  {
    label: "refresh controls + built stamp",
    eval: () => {const b=document.getElementById('btnRefresh'),t=document.getElementById('rfBuilt').textContent,a=document.querySelector('#rf a.rf-nav');return [!!b, /^built \d\d-\d\d \d\d:\d\d$/.test(t), a&&a.getAttribute('href')]},
    expect: [true,true,"constellation-chart.html"],
  },
  {
    label: "refresh on file:// explains launch.cmd",
    eval: () => {document.getElementById('btnRefresh').click();const m=document.getElementById('rfMsg');const r=[!m.hidden,m.textContent.includes('launch.cmd')];m.hidden=true;return r},
    expect: [true,true],
  },
  {
    label: "signals rows today",
    eval: () => (({rows: document.querySelectorAll('#signals .row-kv').length, z: [...document.querySelectorAll('#signals .z.good, #signals .z.bad, #signals .z.odd')].map(n => n.closest('.row-kv').dataset.sig + ' ' + n.textContent), more: (document.getElementById('sigAll')||{}).textContent, adi: (document.querySelector('#signals .note')||{}).textContent, regimes: document.querySelectorAll('#signals h3.sub + .sig .row-kv').length})),
    truthy: true,
  },
  {
    label: "outdoor today",
    eval: () => ([...document.querySelectorAll('.lanes .panel:last-child .row-kv')].slice(0,5).map(r => r.textContent.replace(/\s+/g,' ').trim())),
    truthy: true,
  },
  {
    label: "toolbar: no range switch, no Garmin-scores checkbox, no Schema button; the rail lists the whole raw extract",
    eval: () => {
      render();
      const rows = [...document.querySelectorAll("#rail .day-row")].map(r => r.dataset.date);
      let span = 0; // dates from the oldest raw night to the newest night, counted without the rail code (91 today)
      for (let d = DATA.nights[0].calendar_date; d <= lastNight; d = addDays(d, 1)) span++;
      return {
        rangeButtons: document.querySelectorAll("[data-range]").length, showNoise: !!document.getElementById("showNoise"),
        schemaButton: !!document.getElementById("btnSchema"), schemaPanel: !!document.querySelector("#stage .schema"),
        toolbarLabels: document.querySelectorAll(".toolbar label").length, range: state.range,
        newestFirst: rows[0] === lastNight, oldestLast: rows[rows.length - 1] === DATA.nights[0].calendar_date,
        everyDate: rows.length === span,
      };
    },
    expect: { rangeButtons: 0, showNoise: false, schemaButton: false, schemaPanel: false, toolbarLabels: 0, range: 90, newestFirst: true, oldestLast: true, everyDate: true },
  },
  {
    label: "Night view: Garmin's two vendor chips are quiet context: both present and visible, never struck through",
    eval: () => {
      const v0 = state.view, s0 = state.selected;
      state.selected = lastNight; setView("night");
      const chips = [...document.querySelectorAll("#stage .chips .chip.vendor")], n = nightsByDate[lastNight] || {};
      const sleep = chips[0] ? chips[0].textContent : null, hrv = chips[1] ? chips[1].textContent : "";
      const out = {
        count: chips.length,
        sleepOK: sleep === `Sleep score ${n.sleep_score ?? "—"} (vendor)`,
        hrvOK: hrv.startsWith("Garmin HRV status: ") && hrv.includes(String(n.hrv_status || "—")) && hrv.endsWith("(vendor)"),
        struck: chips.filter(c => getComputedStyle(c).textDecorationLine !== "none").length,
        visible: chips.length > 0 && chips.every(c => c.getClientRects().length > 0),
      };
      state.selected = s0; setView(v0);
      return out;
    },
    expect: { count: 2, sleepOK: true, hrvOK: true, struck: 0, visible: true },
  },
  {
    label: "the rail follows the selection when stepping back; a re-render with the same selection leaves its scroll alone",
    eval: () => {
      const rail = document.getElementById("rail"), s0 = state.selected;
      const inView = () => { const r = rail.querySelector(".day-row.sel"); if (!r) return false; const a = r.getBoundingClientRect(), b = rail.getBoundingClientRect(); return a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5; };
      state.selected = lastNight; render(); rail.scrollTop = 0;
      const startInView = inView();
      for (let i = 0; i < 40; i++) document.getElementById("btnPrevDay").click();
      const stepped = { is40Back: state.selected === addDays(lastNight, -40), movedDown: rail.scrollTop > 0, inView: inView() };
      const t1 = rail.scrollTop; render();
      const afterRerender = { stayed: rail.scrollTop === t1, inView: inView() };
      rail.scrollTop = 0; render();
      const afterOwnerScroll = { stayed: rail.scrollTop === 0, inView: inView() };
      state.selected = lastNight; render();
      const backTop = { inView: inView(), top: rail.scrollTop };
      state.selected = s0; render();
      return { startInView, stepped, afterRerender, afterOwnerScroll, backTop };
    },
    expect: { startInView: true, stepped: { is40Back: true, movedDown: true, inView: true }, afterRerender: { stayed: true, inView: true }, afterOwnerScroll: { stayed: true, inView: false }, backTop: { inView: true, top: 0 } },
  },
  {
    label: "flagged day chips 2024-12-12",
    eval: () => ((state.selected='2024-12-12', render(), [...document.querySelectorAll('#stage .chips .chip')].map(c => c.className.replace('chip ','') + ': ' + c.textContent))),
    truthy: true,
  },
  {
    label: "rail ticks on flagged days: the whole-extract rail marks every day whose flags are not ctx/diag",
    eval: () => {
      render();
      const want = visibleDates().filter(d => ((DX.flags || {})[d] || []).some(f => f.level !== "ctx" && f.level !== "diag")).length;
      const got = [...document.querySelectorAll('.day-row')].filter(b => b.querySelector('.ticks b.warn, .ticks b.flag-bad')).length;
      const rows = document.querySelectorAll('.day-row').length;
      let span = 0; for (let d = DATA.nights[0].calendar_date; d <= lastNight; d = addDays(d, 1)) span++;
      // flag ticks are unshifted to the front, so the rail's 6-tick cap never drops one
      return want > 0 && want === got && rows === span && state.range === 90 ? "ok" : JSON.stringify({ want, got, rows, span, range: state.range });
    },
    expect: "ok",
  },
  {
    label: "pre-watch day 2022-05-20 (heat ctx, no hrv)",
    eval: () => ((state.selected='2022-05-20', render(), {chips: [...document.querySelectorAll('#stage .chips .chip')].map(c => c.textContent), sig: document.querySelectorAll('#signals .row-kv').length})),
    truthy: true,
  },
  {
    label: "default pair lag1 anom all",
    eval: () => ((state.selected=lastNight, render(), document.getElementById('cxSummary').textContent)),
    truthy: true,
  },
  {
    label: "lag strip",
    eval: () => ([...document.querySelectorAll('#correlate .lagstrip button')].map(b => b.dataset.lag + ':' + b.querySelector('.lv').textContent)),
    truthy: true,
  },
  {
    label: "scan summary + top rows",
    eval: () => (({s: document.getElementById('scanSummary').textContent, top: [...document.querySelectorAll('#correlate .scan tbody tr')].slice(0,8).map(r => [...r.cells].map(c => c.textContent.trim()).join(' | '))})),
    truthy: true,
  },
  {
    label: "dump pair for python crosscheck",
    eval: () => { const r = spearLag('x_stress_awake','x_ln_rmssd',1,'anom','all'); const q = spearLag('x_tst_h','x_stress_awake',0,'raw','365'); return {a: {xs: r.xs, ys: r.ys, rho: r.rho, p: r.p, neff: r.neff, n: r.n}, b: {xs: q.xs, ys: q.ys, rho: q.rho, n: q.n}}; },
    truthy: true,
    dump: "pair",
  },
  {
    label: "dump scan for BH crosscheck",
    eval: () => { const s = scan('x_ln_rmssd','anom','all'); return {m: s.m, rows: s.rows.map(r => [r.x, r.lag, r.p, r.q])}; },
    truthy: true,
    dump: "scan",
  },
  {
    label: "no mechanical pairs in scan",
    eval: () => (scan('x_ln_rmssd','anom','all').rows.filter(r => mechanical(r.x, 'x_ln_rmssd') || ['hrv','adi','bb_night'].includes(famOf(r.x))).length),
    expect: 0,
  },
  {
    label: "daytime families in scan candidates + family exclusions",
    eval: () => { const s1 = scan('x_longest_sed_h','anom','all').rows.some(r => r.x.startsWith('x_sed_')); const s2 = scan('x_hr_rec_med','anom','all').rows.some(r => r.x.startsWith('x_hr_rec_')); const s3 = scan('x_hr_wake','anom','all').rows.some(r => r.x.startsWith('x_hr_morn_') || r.x === 'x_hr_dip'); const s4 = scan('x_tst_h','anom','all').rows.filter(r => r.x === 'x_sed_min_60' || r.x === 'x_hr_rec_med' || r.x === 'x_hr_wake').length; return !s1 && !s2 && !s3 && s4 === 9; },
    expect: true,
  },
  {
    label: "click scan row 2 -> inspect",
    eval: () => { const tr = document.querySelectorAll('#correlate .scan tbody tr')[1]; const want = tr.dataset.x + '@' + tr.dataset.lag; tr.click(); return {want, got: state.cx.x + '@' + state.cx.lag, sel: !!document.querySelector('#correlate .scan tr.on')}; },
    truthy: true,
  },
  {
    label: "change outcome to symptom spasticity (no events) -> empty, no throw",
    eval: () => { const s = document.getElementById('cy'); s.value = 'symptom.spasticity'; s.dispatchEvent(new Event('change')); return document.getElementById('scanSummary').textContent + ' || ' + (document.querySelector('#correlate .scan') ? 'table' : document.querySelector('#correlate .empty:last-of-type, #correlate p.empty') && 'empty'); },
    truthy: true,
  },
  {
    label: "scan cost, fresh outcome, all history",
    eval: () => { invalidate(); const t = performance.now(); scan('x_tst_h','anom','all'); const a = performance.now() - t; const t2 = performance.now(); scan('x_steps','raw','365'); return {anom_all_ms: Math.round(a), raw365_ms: Math.round(performance.now() - t2)}; },
    truthy: true,
  },
  {
    label: "log an event -> invalidates + series visible",
    eval: () => { state.cx.y = 'x_ln_rmssd'; state.cx.x = 'x_stress_awake'; state.cx.lag = 1; logForm.kind = 'caffeine'; renderOps(); document.getElementById('logform').requestSubmit(); return {events: events.length, vecCleared: !VEC['caffeine_mg'] || VEC['caffeine_mg'].filter(v => v != null).length}; },
    truthy: true,
  },
  {
    label: "logbook: drawer has no horizontal overflow",
    eval: () => { const o = document.getElementById('ops'); return o.scrollWidth <= o.clientWidth; },
    expect: true,
  },
  {
    label: "logbook: review save keeps bowel ease + complete",
    eval: () => {
      logForm.kind = 'bowel_movement'; renderOps();
      document.querySelector('#ease [data-v="5"]').click();
      document.getElementById('complete').value = 'false';
      const n = events.length;
      document.getElementById('logform').requestSubmit();
      const e = events[events.length - 1];
      const out = { added: events.length - n, kind: e.kind, ease: e.payload.ease, complete: e.payload.complete, day: e.local_date === state.selected };
      events.length = n; saveJSON(LS_EVENTS, events); logForm.kind = 'note'; invalidate(); render();
      return out;
    },
    expect: { added: 1, kind: "bowel_movement", ease: 5, complete: false, day: true },
  },
  {
    label: "markup integrity: no attribute text leaked into the rendered page",
    eval: markupScan,
    expect: { selfTest: true, leaks: {} },
  },
  {
    label: "reset storage",
    eval: () => ((localStorage.clear(), events.length = 0, invalidate(), render(), events.length)),
    expect: 0,
  },
  {
    label: "scroll signals",
    eval: () => ((document.getElementById('signals').scrollIntoView({block:'start'}), 1)),
    after: 300,
  },
  {
    shot: "signals",
    w: 1440,
    h: 900,
  },
  {
    label: "scroll correlate",
    eval: () => ((document.getElementById('correlate').scrollIntoView({block:'start'}), 1)),
    after: 300,
  },
  {
    shot: "correlate",
    w: 1440,
    h: 900,
  },
  {
    label: "scroll scan",
    eval: () => ((document.querySelector('#correlate .scan').scrollIntoView({block:'center'}), 1)),
    after: 300,
  },
  {
    shot: "scan",
    w: 1440,
    h: 900,
  },
  {
    label: "top",
    eval: () => ((window.scrollTo(0,0), document.querySelectorAll('*').forEach(n => { if (n.scrollTop) n.scrollTop = 0; }), 1)),
    after: 300,
  },
  {
    shot: "mobile",
    w: 390,
    h: 844,
    mobile: true,
    settle: 1200,
  },
  {
    label: "mobile overflow",
    eval: () => { const out = []; document.querySelectorAll('body *').forEach(n => { const r = n.getBoundingClientRect(); if (r.width && r.right > innerWidth + 2 && !n.closest('.scanwrap')) out.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + '.' + String(n.className).split(' ')[0] + ' ' + Math.round(r.right)); }); return {innerW: innerWidth, docSW: document.documentElement.scrollWidth, over: out.length, first: out.slice(0, 10)}; },
    truthy: true,
  },
  {
    label: "mobile no overflow",
    eval: () => (document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth <= 400),
    expect: true,
  },
  {
    label: "scroll mobile correlate",
    eval: () => ((document.getElementById('correlate').scrollIntoView({block:'start'}), 1)),
    after: 300,
  },
  {
    shot: "mobile-correlate",
    w: 390,
    h: 844,
    mobile: true,
  },
  {
    label: "day/night toggle renders in header and defaults to night view",
    eval: () => { const tg = document.getElementById('viewToggle'); const bN = document.getElementById('btnViewNight'); const bD = document.getElementById('btnViewDay'); return !!(tg && bN && bD && state.view === 'night' && document.body.dataset.view === 'night' && bN.classList.contains('active') && !bD.classList.contains('active') && bN.getAttribute('aria-pressed') === 'true' && !document.getElementById('daySoFar') && document.querySelector('svg.hypno')); },
    expect: true,
  },
  {
    label: "switch to Day view via toggle button",
    eval: () => { document.getElementById('btnViewDay').click(); const bN = document.getElementById('btnViewNight'); const bD = document.getElementById('btnViewDay'); return state.view === 'day' && document.body.dataset.view === 'day' && bD.classList.contains('active') && !bN.classList.contains('active') && bD.getAttribute('aria-pressed') === 'true' && !!document.getElementById('dayTruth') && !!document.getElementById('daySoFar') && !!document.getElementById('dayFamilies') && !document.querySelector('svg.hypno'); },
    expect: true,
  },
  {
    label: "day so far panel renders intraday series + baseline bands for current local day",
    eval: () => { state.selected = lastNight; render(); const p = document.getElementById('daySoFar'); if (!p || p.dataset.date !== lastNight) return { ok: false, reason: 'panel' }; const keys = ['heart_rate', 'stress', 'body_battery', 'steps']; const lanes = keys.map(k => { const el = p.querySelector(`.intra-lane[data-intra="${k}"]`); if (!el) return { k, ok: false }; const line = el.querySelector('path.intra-line'); const band = el.querySelector('path.band-area'); const mid = el.querySelector('path.band-mid'); const meta = el.querySelector('.intra-meta'); return { k, pts: Number(el.dataset.pts), bandDays: Number(el.dataset.bandDays), tipLen: (el.title || '').length, hasLine: !!(line && (line.getAttribute('d') || '').length > 20), hasBand: !!(band && (band.getAttribute('d') || '').length > 20), hasMid: !!(mid && (mid.getAttribute('d') || '').length > 20), hasMeta: !!(meta && meta.textContent.includes('vs 28d median')) }; }); const ok = lanes.every(l => l.pts > 0 && l.bandDays >= 5 && l.tipLen > 15 && l.hasLine && l.hasBand && l.hasMid && l.hasMeta); return { ok, date: lastNight, lanes }; },
    truthy: true,
  },
  {
    label: "assert day so far intraday + baseline bands all valid",
    eval: () => { const p = document.getElementById('daySoFar'); return ['heart_rate', 'stress', 'body_battery', 'steps'].every(k => { const el = p && p.querySelector(`.intra-lane[data-intra="${k}"]`); return el && Number(el.dataset.pts) > 0 && Number(el.dataset.bandDays) >= 5 && (el.title || '').length > 15 && (el.querySelector('path.intra-line')?.getAttribute('d') || '').length > 20 && (el.querySelector('path.band-area')?.getAttribute('d') || '').length > 20 && (el.querySelector('path.band-mid')?.getAttribute('d') || '').length > 20; }); },
    expect: true,
  },
  {
    label: "day view renders all 6 daytime metric families with values, 28d baselines, z badges, and tooltips",
    eval: () => { state.selected = '2026-11-03'; render(); const fams = [...document.querySelectorAll('#dayFamilies .day-fam')].map(s => s.dataset.family); const wantFams = ['morning_hr', 'hr_recovery', 'sedentary', 'day_stress', 'energy_envelope', 'naps', 'movement']; const famOk = JSON.stringify(fams) === JSON.stringify(wantFams); const ids = ['hr_wake', 'hr_morn_pk_m', 'hr_morn_rng', 'hr_morn_sd', 'rhr', 'hr_dip', 'hr_rec_n', 'hr_rec_med', 'hr_rec_p90', 'hr_rec_max', 'sed_bouts_60', 'sed_min_60', 'sed_bouts_120', 'sed_min_120', 'sed_bouts_180', 'sed_min_180', 'longest_sed_h', 'stress_awake', 'stress_hi_min', 'stress_rest_pct', 'bb_peak', 'bb_drain', 'bb_charge', 'bb_charge_rate', 'steps', 'active_bins', 'train_load', 'activity_min', 'intensity_min']; const missing = ids.filter(id => { const el = document.querySelector(`#dayFamilies .row-kv[data-day-sig="${id}"]`); if (!el) return true; const b = el.querySelector('b'); const z = el.querySelector('.z'); return !(b && !b.textContent.trim().startsWith('—') && b.textContent.includes('28d med') && z && (el.title || '').length > 15); }); const aliasOk = !!document.querySelector('#dayFamilies .row-kv[data-alias="intensity_minutes"]'); const envBarOk = !!document.querySelector('#dayFamilies .env-bar'); return famOk && missing.length === 0 && aliasOk && envBarOk; },
    expect: true,
  },
  {
    label: "select current day in Day view and scroll top for desktop screenshot",
    eval: () => ((state.selected = lastNight, render(), window.scrollTo(0,0), document.querySelectorAll('*').forEach(n => { if (n.scrollTop) n.scrollTop = 0; }), 1)),
    after: 300,
  },
  {
    shot: "day",
    w: 1440,
    h: 900,
    settle: 800,
  },
  {
    label: "scroll to daytime families on populated day for desktop screenshot",
    eval: () => ((state.selected = '2026-11-03', render(), document.getElementById('dayFamilies').scrollIntoView({block:'start'}), 1)),
    after: 300,
  },
  {
    shot: "day-families",
    w: 1440,
    h: 900,
    settle: 600,
  },
  {
    label: "mobile Day view on current local day",
    eval: () => ((state.selected = lastNight, render(), window.scrollTo(0,0), document.querySelectorAll('*').forEach(n => { if (n.scrollTop) n.scrollTop = 0; }), 1)),
    after: 300,
  },
  {
    shot: "mobile-day",
    w: 390,
    h: 844,
    mobile: true,
    settle: 900,
  },
  {
    label: "mobile Day view overflow check (current day + populated day)",
    eval: () => { const check = () => { const out = []; document.querySelectorAll('body *').forEach(n => { const r = n.getBoundingClientRect(); if (r.width && r.right > innerWidth + 2 && !n.closest('.scanwrap')) out.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + '.' + String(n.className).split(' ')[0] + ' ' + Math.round(r.right)); }); return { innerW: innerWidth, docSW: document.documentElement.scrollWidth, over: out.length, first: out.slice(0, 10) }; }; const cur = check(); state.selected = '2026-11-03'; render(); const pop = check(); state.selected = lastNight; render(); return { cur, pop }; },
    truthy: true,
  },
  {
    label: "mobile Day view no horizontal overflow",
    eval: () => { const okCur = document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth <= 400; state.selected = '2026-11-03'; render(); const okPop = document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth <= 400; state.selected = lastNight; render(); return okCur && okPop; },
    expect: true,
  },
  {
    label: "trigger reload to test Day view localStorage persistence",
    eval: () => ((setTimeout(() => location.reload(), 50), JSON.parse(localStorage.getItem('constellation.review.ui.v1') || '{}').view)),
    expect: "day",
    after: 800,
  },
  {
    label: "toggle state persists across reload (localStorage)",
    until: () => (typeof state !== 'undefined' && state.view === 'day' && document.body.dataset.view === 'day' && document.getElementById('btnViewDay')?.classList.contains('active') && !!document.getElementById('daySoFar') && !!document.getElementById('dayFamilies')),
    timeout: 15000,
  },
  {
    label: "switch back to Night view and clean localStorage",
    eval: () => { document.getElementById('btnViewNight').click(); localStorage.clear(); return state.view === 'night' && document.body.dataset.view === 'night' && !!document.querySelector('svg.hypno') && !document.getElementById('daySoFar'); },
    expect: true,
  },
  {
    label: "night view renders day-night boundary contrast family with tooltips",
    eval: () => { state.selected = '2026-11-03'; render(); const p = document.getElementById('nightFamilies'); const ids = ['presleep_stress_3h','presleep_hr_3h','presleep_bb','morn_eve_stress_gap','morn_eve_hr_gap','wake_stress_slope']; const rows = ids.map(id => p.querySelector(`[data-metric="${id}"]`)); const hasRows = rows.every(r => !!r); const hasTips = rows.every(r => r && r.title && r.title.length > 15); return hasRows && hasTips; },
    expect: true,
  },
  {
    label: "tri-state toggle renders in header with night, full day, and day buttons",
    eval: () => { const tg = document.getElementById('viewToggle'); const bN = document.getElementById('btnViewNight'); const bF = document.getElementById('btnViewFull'); const bD = document.getElementById('btnViewDay'); return !!(tg && bN && bF && bD && bN.dataset.view === 'night' && bF.dataset.view === 'fullday' && bD.dataset.view === 'day' && bF.textContent.includes('Full day')); },
    expect: true,
  },
  {
    label: "switch to Full day view via toggle button",
    eval: () => { document.getElementById('btnViewFull').click(); const bN = document.getElementById('btnViewNight'); const bF = document.getElementById('btnViewFull'); const bD = document.getElementById('btnViewDay'); return state.view === 'fullday' && document.body.dataset.view === 'fullday' && bF.classList.contains('active') && !bN.classList.contains('active') && !bD.classList.contains('active') && bF.getAttribute('aria-pressed') === 'true' && !!document.getElementById('fullDayCanvas') && !document.querySelector('svg.hypno'); },
    expect: true,
  },
  {
    label: "Full-day canvas spans 24h with the night band whole",
    eval: () => { state.selected = '2026-11-03'; render(); const canvas = document.getElementById('fullDayCanvas'); const svg = canvas && canvas.querySelector('svg.fullday-canvas-svg'); const nightBand = svg && svg.querySelector('.night-band'); const onsetMarker = svg && svg.querySelector('.onset-marker'); const wakeMarker = svg && svg.querySelector('.wake-marker'); const rollover = svg && svg.querySelector('.rollover-line'); const h1 = document.querySelector('#stage h1'); return { hasCanvas: !!canvas, hasSvg: !!svg, hasNightBand: !!nightBand, hasOnset: !!onsetMarker, hasWake: !!wakeMarker, hasRollover: !!rollover, title: h1 ? h1.textContent : '' }; },
    expect: {"hasCanvas":true,"hasSvg":true,"hasNightBand":true,"hasOnset":true,"hasWake":true,"hasRollover":true,"title":"Full day · Nov 2–3"},
  },
  {
    label: "chips render with values + tooltips on a populated night",
    eval: () => { state.selected = '2026-11-03'; render(); const ids = ['presleep_stress_3h', 'presleep_hr_3h', 'presleep_bb', 'morn_eve_stress_gap', 'morn_eve_hr_gap', 'wake_stress_slope']; return ids.every(id => { const el = document.querySelector(`#fullDayBoundaryChips .chip[data-boundary-metric="${id}"]`); return el && el.textContent.trim() !== '—' && el.title && el.title.length > 20; }); },
    expect: true,
  },
  {
    label: "full day canvas renders 4 continuous intraday lanes with baseline bands",
    eval: () => { state.selected = shiftYMD(lastNight, -1); render(); const p = document.getElementById('fullDayCanvas'); return ['heart_rate', 'stress', 'body_battery', 'steps'].every(k => { const el = p && p.querySelector(`.intra-lane[data-intra="${k}"]`); return el && Number(el.dataset.pts) > 0 && Number(el.dataset.bandDays) >= 5 && (el.title || '').length > 15 && (el.querySelector('path.intra-line')?.getAttribute('d') || '').length > 20 && (el.querySelector('path.band-area')?.getAttribute('d') || '').length > 20 && (el.querySelector('path.band-mid')?.getAttribute('d') || '').length > 20; }); },
    expect: true,
  },
  {
    label: "null-era date shows — chips",
    eval: () => { state.selected = '2022-05-20'; render(); const ids = ['presleep_stress_3h', 'presleep_hr_3h', 'presleep_bb', 'morn_eve_stress_gap', 'morn_eve_hr_gap', 'wake_stress_slope']; const chips = ids.map(id => { const el = document.querySelector(`#fullDayBoundaryChips .chip[data-boundary-metric="${id}"]`); return el && el.textContent.trim() === '—' && el.title.includes('2026-07+'); }); return chips.every(Boolean); },
    expect: true,
  },
  {
    label: "older-date lane empty-state",
    eval: () => { state.selected = '2024-12-12'; render(); const p = document.getElementById('fullDayCanvas'); const lanes = ['heart_rate', 'stress', 'body_battery', 'steps'].map(k => { const el = p.querySelector(`.intra-lane[data-intra="${k}"]`); const empty = el && el.querySelector('.intra-empty'); return !!(el && Number(el.dataset.pts) === 0 && empty && !el.querySelector('path.intra-line')); }); return lanes.every(Boolean); },
    expect: true,
  },
  {
    label: "select populated night in Full day view and scroll top for desktop screenshot",
    eval: () => ((state.selected = '2026-11-03', render(), window.scrollTo(0,0), document.querySelectorAll('*').forEach(n => { if (n.scrollTop) n.scrollTop = 0; }), 1)),
    after: 300,
  },
  {
    shot: "fullday",
    w: 1440,
    h: 900,
    settle: 800,
  },
  {
    label: "mobile Full day view on populated night",
    eval: () => ((state.selected = '2026-11-03', render(), window.scrollTo(0,0), document.querySelectorAll('*').forEach(n => { if (n.scrollTop) n.scrollTop = 0; }), 1)),
    after: 300,
  },
  {
    shot: "mobile-fullday",
    w: 390,
    h: 844,
    mobile: true,
    settle: 900,
  },
  {
    label: "mobile Full day view overflow check (current day + populated day)",
    eval: () => { const check = () => { const out = []; document.querySelectorAll('body *').forEach(n => { const r = n.getBoundingClientRect(); if (r.width && r.right > innerWidth + 2 && !n.closest('.scanwrap')) out.push(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + '.' + String(n.className).split(' ')[0] + ' ' + Math.round(r.right)); }); return { innerW: innerWidth, docSW: document.documentElement.scrollWidth, over: out.length, first: out.slice(0, 10) }; }; const pop = (state.selected = '2026-11-03', render(), check()); const cur = (state.selected = lastNight, render(), check()); return { pop, cur }; },
    truthy: true,
  },
  {
    label: "mobile Full day view no horizontal overflow",
    eval: () => { const okPop = (state.selected = '2026-11-03', render(), document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth <= 400); const okCur = (state.selected = lastNight, render(), document.documentElement.scrollWidth <= innerWidth + 1 && innerWidth <= 400); return okPop && okCur; },
    expect: true,
  },
  {
    label: "trigger reload to test Full day view localStorage persistence",
    eval: () => ((setView('fullday'), setTimeout(() => location.reload(), 50), JSON.parse(localStorage.getItem('constellation.review.ui.v1') || '{}').view)),
    expect: "fullday",
    after: 800,
  },
  {
    label: "mode persistence across reload",
    until: () => (typeof state !== 'undefined' && state.view === 'fullday' && document.body.dataset.view === 'fullday' && document.getElementById('btnViewFull')?.classList.contains('active') && !!document.getElementById('fullDayCanvas')),
    timeout: 15000,
  },
  {
    label: "switch back to Night view and clean localStorage after Full day test",
    eval: () => { document.getElementById('btnViewNight').click(); localStorage.clear(); return state.view === 'night' && document.body.dataset.view === 'night' && !!document.querySelector('svg.hypno') && !document.getElementById('fullDayCanvas'); },
    expect: true,
  },
  {
    label: "day nav chevrons step prev/next within range bounds",
    eval: () => { const prev = document.getElementById('btnPrevDay'), next = document.getElementById('btnNextDay'); const dates = visibleDates(); if (!prev || !next) return 'nav buttons missing'; const vt = document.getElementById('viewToggle'); if (!vt || !vt.getAttribute('aria-label') || !vt.getAttribute('title')) return 'viewToggle lost its attributes (leaked tag text)'; if (document.body.innerText.includes('role="group"')) return 'leaked attribute text in page body'; if (next.disabled !== true) return 'next should start disabled at newest'; prev.click(); if (state.selected !== dates[1]) return 'prev should select 2nd-newest'; if (next.disabled !== false) return 'next should enable after stepping back'; next.click(); if (state.selected !== dates[0]) return 'next should return to newest'; if (next.disabled !== true || prev.disabled !== false) return 'bounds wrong after return'; return true; },
    expect: true,
  },
  {
    label: "ops drawer collapse/expand with localStorage persistence",
    eval: () => { const b = document.getElementById('btnOps'), app = document.querySelector('.app'), ops = document.getElementById('ops'); if (!b || !app || !ops) return 'ops toggle missing'; b.click(); const hidden = app.classList.contains('ops-hidden') && getComputedStyle(ops).display === 'none' && b.getAttribute('aria-expanded') === 'false'; const saved = JSON.parse(localStorage.getItem('constellation.ops.v1') || '{}'); if (!hidden || saved.opsHidden !== true) return 'collapse failed: ' + hidden + ' ' + JSON.stringify(saved); if (window.innerWidth > 1100) { const cols = getComputedStyle(app).gridTemplateColumns; if (cols.split(' ').length !== 2) return 'collapsed desktop grid should have 2 column tracks, got ' + JSON.stringify(cols); } b.click(); const shown = !app.classList.contains('ops-hidden') && getComputedStyle(ops).display !== 'none' && b.getAttribute('aria-expanded') === 'true'; if (!shown) return 'expand failed'; localStorage.removeItem('constellation.ops.v1'); return true; },
    expect: true,
  },
  {
    label: "lane hover: Full day and Day lanes show value + ET time at the nearest sample",
    eval: () => {
      const prev = state.view;
      const probe = sel => {
        const svg = document.querySelector(sel);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        if (!reg || !reg.samples.length) return false;
        const s = reg.samples[Math.floor(reg.samples.length / 2)];
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent('pointermove', { clientX: r.left + s.x * r.width / 240, clientY: r.top + 8, bubbles: true }));
        const t = document.getElementById('laneTip');
        const text = t ? t.innerText.replace(/\s+/g, ' ').trim() : '';
        return !!t && t.classList.contains('on') && text.includes(s.value) && /, \d{2}:\d{2} ET/.test(text);
      };
      setView('fullday');
      const full = ['heart_rate', 'stress', 'body_battery', 'steps'].map(k => probe(`#fullDayLanes .intra-lane[data-intra="${k}"] svg.intra-svg`));
      setView('day');
      const day = ['heart_rate', 'steps'].map(k => probe(`#daySoFar .intra-lane[data-intra="${k}"] svg.intra-svg`));
      clearLaneHover();
      setView(prev);
      return full.every(Boolean) && day.every(Boolean);
    },
    expect: true,
  },
  {
    label: "linked crosshairs + tooltips across Day, Night + Hypnogram, and Full day",
    eval: () => {
      const prevView = state.view, prevSel = state.selected;
      const evMove = (el, cx, cy, type = 'pointermove') => el.dispatchEvent(new PointerEvent(type, { clientX: cx, clientY: cy, pointerType: type === 'pointerdown' ? 'touch' : 'mouse', bubbles: true }));
      const tipsOn = () => [...document.querySelectorAll('.lane-tip.on')];
      const crossOn = () => [...document.querySelectorAll('svg[data-hover] line.crosshair-line.on')];

      // 1. Day view: hover stress -> all 4 lanes get crosshairs + tips; pointerdown works; background clears
      const dayDate = shiftYMD(lastNight, -1);
      state.selected = dayDate;
      setView('day');
      document.getElementById('daySoFar')?.scrollIntoView({ block: 'start' });
      const stressSvg = document.querySelector('#daySoFar .intra-lane[data-intra="stress"] svg.intra-svg');
      const stressReg = stressSvg && LANE_HOVER[stressSvg.dataset.hover];
      if (!stressReg || !stressReg.samples.length) return 'missing day stress samples';
      const ds = stressReg.samples[Math.floor(stressReg.samples.length / 2)];
      const sr = stressSvg.getBoundingClientRect();
      evMove(stressSvg, sr.left + (ds.x / stressReg.viewW) * sr.width, sr.top + sr.height / 2);
      const dayCross = ['heart_rate', 'stress', 'body_battery', 'steps'].map(k => {
        const svg = document.querySelector(`#daySoFar .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        const ln = svg && svg.querySelector('line.crosshair-line.on');
        if (!reg || !ln) return null;
        const expX = reg.padX + ((ds.t - reg.t0) / (reg.t1 - reg.t0)) * reg.plotW;
        return Math.abs(Number(ln.getAttribute('x1')) - expX) < 0.15;
      });
      if (!dayCross.every(Boolean)) return 'day crosshairs mismatch: ' + JSON.stringify(dayCross);
      const dayTips = tipsOn();
      if (dayTips.length !== 4 || !dayTips.every(t => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })) {
        return 'day tips count/bounds: ' + dayTips.length + ' w=' + innerWidth;
      }
      if (document.documentElement.scrollWidth > innerWidth + 1) return 'mobile overflow during day hover';

      const hrSvg = document.querySelector('#daySoFar .intra-lane[data-intra="heart_rate"] svg.intra-svg');
      const hrReg = hrSvg && LANE_HOVER[hrSvg.dataset.hover];
      const hrs = hrReg.samples[Math.floor(hrReg.samples.length / 3)];
      const hrr = hrSvg.getBoundingClientRect();
      evMove(hrSvg, hrr.left + (hrs.x / hrReg.viewW) * hrr.width, hrr.top + hrr.height / 2, 'pointerdown');
      if (document.getElementById('laneTip')?.dataset.tipFor !== `day:heart_rate:${dayDate}`) return 'pointerdown primary switch failed';
      evMove(document.body, 4, 4, 'pointerdown');
      if (tipsOn().length || crossOn().length) return 'background pointerdown did not clear';

      // 2. Night view: hypnogram stage classes + true timestamp sync + padding omission + align reset
      state.selected = lastNight;
      setView('night');
      const hSvg = document.querySelector('svg.hypno');
      const hReg = hSvg && LANE_HOVER[hSvg.dataset.hover];
      const hRects = hSvg ? [...hSvg.querySelectorAll('rect')] : [];
      const nightObj = nightsByDate[lastNight];
      const rawStages = (DATA.stages && DATA.stages[String(nightObj && nightObj.sleep_id)]) || [];
      if (!hReg || hRects.length !== rawStages.length || !hRects.every(rc => rc.classList.contains('hypno-stage') && /stage-(deep|light|rem|awake)/.test(rc.className.baseVal))) {
        return 'hypno rect classes/count invalid';
      }
      const offSeg = hReg.segments.find(sg => {
        const frac = ((sg.t0 + sg.t1) / 2 - hReg.t0) / (hReg.t1 - hReg.t0);
        return Math.abs(frac - 0.5) > 0.15 && sg.durSec >= 120;
      }) || hReg.segments[0];
      const tMid = (offSeg.t0 + offSeg.t1) / 2;
      hSvg.scrollIntoView({ block: 'center' });
      const hrRect = hSvg.getBoundingClientRect();
      const hypXFrac = (tMid - hReg.t0) / (hReg.t1 - hReg.t0);
      evMove(hSvg, hrRect.left + hypXFrac * hrRect.width, hrRect.top + hrRect.height / 2);
      const hTip = document.getElementById('laneTip');
      const hTipText = hTip ? hTip.innerText.replace(/\s+/g, ' ').trim() : '';
      const stageName = NIGHT_STAGE_NAMES[offSeg.stage] || offSeg.stage;
      const stageDur = stageDurationText(offSeg.durSec);
      if (!hTip?.classList.contains('on') || hTip.dataset.tipFor !== `hypno:${lastNight}` || !hTipText.includes(stageName) || !hTipText.includes(stageDur) || !/, \d{2}:\d{2} ET/.test(hTipText)) {
        return 'hypno tip mismatch: ' + hTipText;
      }
      const nLanes = [...document.querySelectorAll('#nightLanes svg.intra-svg')];
      if (!nLanes.length) return 'no night lanes rendered';
      const nAligned = nLanes.every(ns => {
        const nr = LANE_HOVER[ns.dataset.hover];
        const ln = ns.querySelector('line.crosshair-line.on');
        if (!nr || !ln) return false;
        const expX = nr.padX + ((tMid - nr.t0) / (nr.t1 - nr.t0)) * nr.plotW;
        const naiveX = nr.padX + hypXFrac * nr.plotW;
        return Math.abs(Number(ln.getAttribute('x1')) - expX) < 0.2 && (nr.t0 >= hReg.t0 || Math.abs(hypXFrac - 0.5) <= 0.15 || Math.abs(expX - naiveX) > 1.0);
      });
      if (!nAligned) return 'night lane crosshairs did not align via true UTC timestamp';

      // Hover night HR sample before onset / after wake (outside hypno window): hypno crosshair/tip stay hidden
      const nhSvg = document.querySelector('#nightLanes .intra-lane[data-night="heart_rate"] svg.intra-svg');
      const nhReg = nhSvg && LANE_HOVER[nhSvg.dataset.hover];
      const padSample = nhReg && nhReg.samples.find(s => s.t < hReg.t0 - 60 || s.t > hReg.t1 + 60);
      if (padSample) {
        nhSvg.scrollIntoView({ block: 'center' });
        const nhRect = nhSvg.getBoundingClientRect();
        evMove(nhSvg, nhRect.left + (padSample.x / nhReg.viewW) * nhRect.width, nhRect.top + nhRect.height / 2);
        if (hSvg.querySelector('line.crosshair-line.on') || document.querySelector(`.lane-tip.on[data-tip-for="hypno:${lastNight}"]`)) {
          return 'hypno crosshair/tip should stay hidden in pre/post padding';
        }
      }
      const inSample = nhReg && nhReg.samples.find(s => s.t >= hReg.t0 + 60 && s.t <= hReg.t1 - 60);
      if (!inSample) return 'no in-sleep HR sample';
      nhSvg.scrollIntoView({ block: 'center' });
      const nhRect2 = nhSvg.getBoundingClientRect();
      evMove(nhSvg, nhRect2.left + (inSample.x / nhReg.viewW) * nhRect2.width, nhRect2.top + nhRect2.height / 2);
      if (!hSvg.querySelector('line.crosshair-line.on')) return 'night lane hover should activate hypno crosshair inside sleep window';

      // Toggling nightAlign resets hover state
      document.querySelector('#nightLanes [data-night-align="clock"]')?.click();
      const alignResetOk = tipsOn().length === 0 && crossOn().length === 0;
      document.querySelector('#nightLanes [data-night-align="onset"]')?.click();
      localStorage.removeItem('constellation.review.nightAlign.v1');
      if (!alignResetOk) return 'nightAlign toggle did not clear hover';

      // 3. Full day view: hover night band on canvas track -> stage/duration/ET tip + anchors all 4 lanes
      state.selected = dayDate;
      setView('fullday');
      const fSvg = document.querySelector('#fullDayCanvas svg.fullday-canvas-svg');
      const fReg = fSvg && LANE_HOVER[fSvg.dataset.hover];
      if (!fReg || !fReg.segments.length) return 'missing fullday stage segments';
      const fSeg = fReg.segments.filter(sg => sg.durSec >= 600).reduce((a, b) => (!a || b.durSec > a.durSec ? b : a), null) || fReg.segments.reduce((a, b) => (!a || b.durSec > a.durSec ? b : a));
      const ftMid = (fSeg.t0 + fSeg.t1) / 2;
      fSvg.scrollIntoView({ block: 'start' });
      const fRect = fSvg.getBoundingClientRect();
      const fViewX = fReg.padX + ((ftMid - fReg.t0) / (fReg.t1 - fReg.t0)) * fReg.plotW;
      evMove(fSvg, fRect.left + (fViewX / fReg.viewW) * fRect.width, fRect.top + fRect.height / 2);
      const fTip = document.getElementById('laneTip');
      const fTipText = fTip ? fTip.innerText.replace(/\s+/g, ' ').trim() : '';
      if (!fTip?.classList.contains('on') || !fTipText.includes(NIGHT_STAGE_NAMES[fSeg.stage] || fSeg.stage) || !fTipText.includes(stageDurationText(fSeg.durSec)) || !/, \d{2}:\d{2} ET/.test(fTipText)) {
        return 'fullday band tip mismatch: ' + fTipText;
      }
      const fAligned = ['heart_rate', 'stress', 'body_battery', 'steps'].every(k => {
        const ls = document.querySelector(`#fullDayLanes .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const lr = ls && LANE_HOVER[ls.dataset.hover];
        const ln = ls && ls.querySelector('line.crosshair-line.on');
        if (!lr || !ln) return false;
        const expX = lr.padX + ((ftMid - lr.t0) / (lr.t1 - lr.t0)) * lr.plotW;
        return Math.abs(Number(ln.getAttribute('x1')) - expX) < 0.7;
      });
      if (!fAligned) return 'fullday band hover did not anchor all 4 lanes at true timestamp';

      // View switch resets hover state
      setView('day');
      const switchResetOk = tipsOn().length === 0 && crossOn().length === 0;
      state.selected = prevSel;
      setView(prevView);
      clearLaneHover();
      return switchResetOk ? true : 'view switch did not clear hover';
    },
    expect: true,
  },
  // Arrow keys step the day. The key steps send real key events; each is followed by a step that
  // reads what the key did. Rules: one direction per key, nothing at either end, a field keeps its
  // caret, a modified arrow is left alone, an open modal keeps its keys, a handled key is left alone.
  {
    label: "the Previous/Next tooltips name their arrow keys",
    eval: () => ({ prev: /Key: Left arrow\.$/.test(document.getElementById("btnPrevDay").title), next: /Key: Right arrow\.$/.test(document.getElementById("btnNextDay").title) }),
    expect: { prev: true, next: true },
  },
  {
    label: "setup: newest night selected, nothing focused (the battery's day and view are saved)",
    eval: () => {
      window.__s59 = { sel: state.selected, view: state.view };
      state.selected = lastNight; render();
      document.activeElement.blur();
      return { atNewest: state.selected === lastNight, focusOnBody: document.activeElement === document.body, nextDisabled: document.getElementById("btnNextDay").disabled, prevEnabled: !document.getElementById("btnPrevDay").disabled };
    },
    expect: { atNewest: true, focusOnBody: true, nextDisabled: true, prevEnabled: true },
  },
  { key: "ArrowRight", label: "key: ArrowRight at the newest night" },
  {
    label: "at the newest night ArrowRight does nothing, like the disabled Next button",
    eval: () => ({ stayedAtNewest: state.selected === lastNight, nextDisabled: document.getElementById("btnNextDay").disabled }),
    expect: { stayedAtNewest: true, nextDisabled: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft" },
  {
    label: "ArrowLeft steps to the previous (older) date: that date's row is the selected one and Next is enabled again",
    eval: () => ({ oneBack: state.selected === addDays(lastNight, -1), selectedRow: !!document.querySelector('#rail .day-row.sel[data-date="' + addDays(lastNight, -1) + '"]'), nextEnabled: !document.getElementById("btnNextDay").disabled }),
    expect: { oneBack: true, selectedRow: true, nextEnabled: true },
  },
  { key: "ArrowRight", label: "key: ArrowRight" },
  {
    label: "ArrowRight steps to the next (newer) date: back at the newest night after a redraw",
    eval: () => ({ backAtNewest: state.selected === lastNight }),
    expect: { backAtNewest: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft (first of two)" },
  { key: "ArrowLeft", label: "key: ArrowLeft (second of two)" },
  {
    label: "two ArrowLeft presses step two dates back, one per press",
    eval: () => ({ twoBack: state.selected === addDays(lastNight, -2) }),
    expect: { twoBack: true },
  },
  {
    label: "setup: oldest raw night selected, nothing focused",
    eval: () => { state.selected = DATA.nights[0].calendar_date; render(); document.activeElement.blur(); return { atOldest: state.selected === visibleDates()[visibleDates().length - 1], prevDisabled: document.getElementById("btnPrevDay").disabled, focusOnBody: document.activeElement === document.body }; },
    expect: { atOldest: true, prevDisabled: true, focusOnBody: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft at the oldest night" },
  {
    label: "at the oldest night ArrowLeft does nothing, like the disabled Previous button",
    eval: () => ({ stayedAtOldest: state.selected === DATA.nights[0].calendar_date, prevDisabled: document.getElementById("btnPrevDay").disabled }),
    expect: { stayedAtOldest: true, prevDisabled: true },
  },
  {
    label: "setup: three fields with the caret two characters in (text input, textarea, editable div)",
    eval: () => {
      state.selected = lastNight; render();
      const mk = (tag, id, attrs) => { const el = document.createElement(tag); el.id = id; for (const k in attrs) el.setAttribute(k, attrs[k]); document.body.appendChild(el); return el; };
      const i = mk("input", "probe59i", { type: "text" }), t = mk("textarea", "probe59t", { rows: "1" }), c = mk("div", "probe59c", { contenteditable: "true" });
      i.value = "abcd"; t.value = "abcd"; c.textContent = "abcd";
      window.__caret59 = () => { const a = document.activeElement; return a.isContentEditable ? window.getSelection().anchorOffset : a.selectionStart; };
      i.focus(); i.setSelectionRange(2, 2);
      return { focused: document.activeElement === i, caret: window.__caret59(), day: state.selected === lastNight };
    },
    expect: { focused: true, caret: 2, day: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft in the text input" },
  {
    label: "a text input keeps its arrow: the caret moved left and the selected day did not change",
    eval: () => ({ caret: window.__caret59(), dayStayed: state.selected === lastNight, stillFocused: document.activeElement.id === "probe59i" }),
    expect: { caret: 1, dayStayed: true, stillFocused: true },
  },
  {
    label: "setup: caret in the textarea",
    eval: () => { const t = document.getElementById("probe59t"); t.focus(); t.setSelectionRange(2, 2); return { focused: document.activeElement === t, caret: window.__caret59() }; },
    expect: { focused: true, caret: 2 },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft in the textarea" },
  {
    label: "a textarea keeps its arrow: the caret moved left and the selected day did not change",
    eval: () => ({ caret: window.__caret59(), dayStayed: state.selected === lastNight, stillFocused: document.activeElement.id === "probe59t" }),
    expect: { caret: 1, dayStayed: true, stillFocused: true },
  },
  {
    label: "setup: caret in the editable div",
    eval: () => { const c = document.getElementById("probe59c"); c.focus(); const r = document.createRange(); r.setStart(c.firstChild, 2); r.collapse(true); const s = window.getSelection(); s.removeAllRanges(); s.addRange(r); return { focused: document.activeElement === c, caret: window.__caret59() }; },
    expect: { focused: true, caret: 2 },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft in the editable div" },
  {
    label: "an editable div keeps its arrow: the caret moved left and the selected day did not change",
    eval: () => ({ caret: window.__caret59(), dayStayed: state.selected === lastNight, stillFocused: document.activeElement.id === "probe59c" }),
    expect: { caret: 1, dayStayed: true, stillFocused: true },
  },
  {
    label: "setup: probes removed, nothing focused",
    eval: () => { ["probe59i", "probe59t", "probe59c"].forEach(id => document.getElementById(id).remove()); document.activeElement.blur(); return { probesGone: !document.querySelector("[id^='probe59']"), focusOnBody: document.activeElement === document.body }; },
    expect: { probesGone: true, focusOnBody: true },
  },
  { key: "ArrowLeft", alt: true, label: "key: Alt+ArrowLeft" },
  {
    label: "Alt+ArrowLeft is left to the browser (it is history back): the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowLeft", ctrl: true, label: "key: Ctrl+ArrowLeft" },
  {
    label: "Ctrl+ArrowLeft is left to the browser: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowLeft", meta: true, label: "key: Meta+ArrowLeft" },
  {
    label: "Meta+ArrowLeft is left to the OS: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowLeft", shift: true, label: "key: Shift+ArrowLeft" },
  {
    label: "Shift+ArrowLeft is left to the browser: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowRight", alt: true, label: "key: Alt+ArrowRight" },
  {
    label: "Alt+ArrowRight is left to the browser (it is history forward): the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  {
    label: "setup: two nights back, nothing focused (both directions can move from here)",
    eval: () => { state.selected = addDays(lastNight, -2); render(); document.activeElement.blur(); return { twoBack: state.selected === addDays(lastNight, -2), focusOnBody: document.activeElement === document.body }; },
    expect: { twoBack: true, focusOnBody: true },
  },
  { key: "ArrowUp", label: "key: ArrowUp" },
  { key: "ArrowDown", label: "key: ArrowDown" },
  {
    label: "ArrowUp and ArrowDown are not day keys: the selection stayed on the day the setup chose",
    eval: () => ({ dayStayed: state.selected === addDays(lastNight, -2) }),
    expect: { dayStayed: true },
  },
  {
    label: "setup: two nights back with focus on the Previous button, as after clicking it",
    eval: () => { state.selected = addDays(lastNight, -2); render(); document.getElementById("btnPrevDay").focus(); return { focusOnPrev: document.activeElement === document.getElementById("btnPrevDay") }; },
    expect: { focusOnPrev: true },
  },
  { key: "ArrowRight", label: "key: ArrowRight with focus on a button" },
  {
    label: "ArrowRight also steps from a focused control (a button is not a field)",
    eval: () => ({ oneBack: state.selected === addDays(lastNight, -1) }),
    expect: { oneBack: true },
  },
  {
    label: "setup: the metric inspector, the page's one modal, is open",
    eval: () => { state.selected = lastNight; render(); openMetricInspector("rhr", lastNight); const ov = document.getElementById("metricInspector"); return { open: !!ov && !ov.hidden, modal: !!ov && ov.getAttribute("aria-modal") === "true", focusInside: !!ov && ov.contains(document.activeElement) }; },
    expect: { open: true, modal: true, focusInside: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft with the inspector open" },
  {
    label: "while the inspector is open the arrow does not step the day behind it",
    eval: () => { const ov = document.getElementById("metricInspector"); return { dayStayed: state.selected === lastNight, inspectorStillOpen: !!ov && !ov.hidden }; },
    expect: { dayStayed: true, inspectorStillOpen: true },
  },
  {
    label: "setup: inspector closed; a recorder for a handled key and one for a swallowed key",
    eval: () => {
      closeInspector();
      window.__claim59 = { swallowed: null };
      document.addEventListener("keydown", (ev) => { if (ev.key === "ArrowLeft") ev.preventDefault(); }, { capture: true, once: true });
      window.addEventListener("keydown", (ev) => { window.__claim59.swallowed = ev.defaultPrevented; });
      document.activeElement.blur();
      return { day: state.selected === lastNight, focusOnBody: document.activeElement === document.body };
    },
    expect: { day: true, focusOnBody: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft that another listener handled first" },
  {
    label: "a key another control already handled is left alone: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowLeft", label: "key: ArrowLeft" },
  {
    label: "a key that stepped the day is swallowed (its default is prevented)",
    eval: () => ({ oneBack: state.selected === addDays(lastNight, -1), swallowed: window.__claim59.swallowed }),
    expect: { oneBack: true, swallowed: true },
  },
  {
    label: "setup: newest night again, nothing focused",
    eval: () => { state.selected = lastNight; render(); document.activeElement.blur(); return { day: state.selected === lastNight, focusOnBody: document.activeElement === document.body }; },
    expect: { day: true, focusOnBody: true },
  },
  { key: "ArrowRight", label: "key: ArrowRight at the newest night" },
  {
    label: "a key that did not step (end of the rail) is not swallowed: it keeps its usual meaning",
    eval: () => ({ dayStayed: state.selected === lastNight, swallowed: window.__claim59.swallowed }),
    expect: { dayStayed: true, swallowed: false },
  },
  {
    label: "clean-up: the battery's day and view are restored",
    eval: () => { const s = window.__s59; state.selected = s.sel; state.view = s.view; render(); delete window.__s59; delete window.__caret59; delete window.__claim59; return { day: state.selected === s.sel, view: state.view === s.view, inspectorClosed: document.getElementById("metricInspector").hidden }; },
    expect: { day: true, view: true, inspectorClosed: true },
  },
];
