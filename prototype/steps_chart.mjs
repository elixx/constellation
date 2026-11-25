import { markupScan } from "./step_fns.mjs";

export default [
  {
    label: "LWC loaded",
    eval: () => (typeof LightweightCharts),
    expect: "object",
  },
  {
    label: "refresh controls + built stamp",
    eval: () => {const b=document.getElementById('btnRefresh'),t=document.getElementById('rfBuilt').textContent,a=document.querySelector('#rf a.rf-nav');return [!!b, /^built \d\d-\d\d \d\d:\d\d$/.test(t), a&&a.getAttribute('href')]},
    expect: [true,true,"constellation-review.html"],
  },
  {
    label: "refresh on file:// explains launch.cmd",
    eval: () => {document.getElementById('btnRefresh').click();const m=document.getElementById('rfMsg');const r=[!m.hidden,m.textContent.includes('launch.cmd')];m.hidden=true;return r},
    expect: [true,true],
  },
  {
    label: "metrics registered",
    eval: () => (({total: METRICS.length, derived: METRICS.filter(m=>m.src==='derived').length})),
  },
  {
    label: "intraday shifted to ET (last HR sample wall clock)",
    eval: () => {const a=DATA.intra.heart_rate;return new Date(a[a.length-1].t*1000).toISOString()},
  },
  {
    label: "rail groups (dump: order + headers + counts)",
    eval: () => ([...document.querySelectorAll('#rail .group h2')].map(h=>h.textContent.replace(/\s+/g,' ').trim())),
  },
  {
    label: "rail: Plotted group pinned first and holds exactly the active set",
    eval: () => {
      const gs=[...document.querySelectorAll('#rail .group')].map(g=>({key:g.querySelector('h2').dataset.g,ids:[...g.querySelectorAll('[data-m]')].map(x=>x.dataset.m)}));
      const pge=document.querySelector('#rail .group h2[data-g="__plotted"]');
      const pg=gs.find(r=>r.key==='__plotted');
      const act=[...state.active].sort();
      return {first:gs[0]&&gs[0].key,exact:!!pg&&JSON.stringify(pg.ids.slice().sort())===JSON.stringify(act),noneActiveInNaturalGroups:gs.slice(1).every(r=>r.ids.every(id=>!state.active.has(id))),labelOK:!!pge&&pge.textContent.includes('Plotted')};
    },
    expect: {first:"__plotted",exact:true,noneActiveInNaturalGroups:true,labelOK:true},
  },
  {
    label: "era clock glyph derived from ln_rmssd coverage; hint names the boundary; Intraday group holds only native intraday series",
    eval: () => {const era=window.__era||{};const d=(DX.defs||[]).find(x=>x.id==='ln_rmssd');const row=document.querySelector('#rail .mrow[data-m="x_ln_rmssd"]');const g=row&&row.querySelector('.era');const grp=[...document.querySelectorAll('#rail .group')].find(x=>{const h=x.querySelector('h2');return h&&h.dataset.g==='Intraday'});const native=!grp||[...grp.querySelectorAll('[data-m]')].every(x=>(METRICS.find(m=>m.id===x.dataset.m)||{}).group==='Intraday');return [!!era.boundaryYmd&&!!d&&era.boundaryYmd===d.coverage.min, !!g&&!!(g.title||'').includes(d.coverage.min), native]},
    expect: [true,true,true],
  },
  {
    label: "era clock glyph matches the era rule for every metric; active metrics sit in Plotted, the rest in their natural group",
    eval: () => {
      const era=window.__era;const nonG=new Set(era.nonGarminGroups);
      const rows=[...document.querySelectorAll('#rail .group')].map(g=>({key:g.querySelector('h2').dataset.g,ids:[...g.querySelectorAll('[data-m]')].map(x=>x.dataset.m)}));
      const bad=[];
      METRICS.forEach(m=>{
        const row=rows.find(r=>r.ids.includes(m.id));
        if(!row){bad.push(['no-row',m.id]);return}
        const want=state.active.has(m.id)?'__plotted':m.group;
        if(row.key!==want)bad.push(['wrong-group',m.id,row.key,want]);
        const glyph=!!document.querySelector(`#rail .mrow[data-m="${m.id}"] .era`);
        let first=null;const dm=dailyMaps[m.id];
        if(dm){const k=Object.keys(dm).sort()[0];if(k)first=k}
        if(first==null&&m.src==='intra'){const a=(DATA.intra||{})[m.key];if(a&&a.length)first=new Date(a[0].t*1000).toISOString().slice(0,10)}
        const d=DEF_BY[m.id]||{};if(d.coverage&&d.coverage.min)first=d.coverage.min;
        const should=era.boundaryYmd!=null&&first!=null&&first>=era.boundaryYmd&&m.group!=='Intraday'&&!nonG.has(m.group);
        if(should!==glyph)bad.push([m.id,m.group,first,glyph,should]);
      });
      return bad.length?JSON.stringify(bad.slice(0,5)):'ok';
    },
    expect: "ok",
  },
  {
    label: "semantic anchors: watch-era series carry the clock, complete series don't",
    eval: () => {
      const rows=[...document.querySelectorAll('#rail .group')].map(g=>({key:g.querySelector('h2').dataset.g,ids:[...g.querySelectorAll('[data-m]')].map(x=>x.dataset.m)}));
      const at=id=>{const r=rows.find(r=>r.ids.includes(id));return r?r.key:'absent'};
      const clock=id=>!!document.querySelector(`#rail .mrow[data-m="${id}"] .era`);
      return {hrv:[at('hrv'),clock('hrv')],lnRMSSD:[at('x_ln_rmssd'),clock('x_ln_rmssd')],deepPct:[at('x_deep_pct'),clock('x_deep_pct')],tst:[at('x_tst_h'),clock('x_tst_h')],agent:[at('x_h_user_msgs'),clock('x_h_user_msgs')],emptyGroups:rows.every(r=>r.ids.length>0)};
    },
    expect: {hrv:["__plotted",true],lnRMSSD:["Autonomic",true],deepPct:["Sleep architecture",false],tst:["Sleep architecture",false],agent:["Agent",false],emptyGroups:true},
  },
  {
    label: "rail: toggling moves a row between Plotted and its natural group; focus follows the row",
    eval: () => {
      const key=id=>{const g=[...document.querySelectorAll('#rail .group')].find(x=>x.querySelector(`[data-m="${id}"]`));return g?g.querySelector('h2').dataset.g:'absent'};
      const before={hrv:key('hrv'),lnRMSSD:key('x_ln_rmssd')};
      document.querySelector('#rail .mrow[data-m="hrv"]').click();
      const afterUnplot={hrv:key('hrv'),activeLacks:!state.active.has('hrv'),focus:document.activeElement&&document.activeElement.dataset.m||null};
      document.querySelector('#rail .mrow[data-m="x_ln_rmssd"]').click();
      const afterPlot={lnRMSSD:key('x_ln_rmssd'),focus:document.activeElement&&document.activeElement.dataset.m||null};
      document.querySelector('#rail .mrow[data-m="x_ln_rmssd"]').click();
      document.querySelector('#rail .mrow[data-m="hrv"]').click();
      state.source='hrv';render();
      const restored={hrv:key('hrv'),lnRMSSD:key('x_ln_rmssd'),active:[...state.active].sort(),source:state.source};
      return {before,afterUnplot,afterPlot,restored};
    },
    expect: {
      before:{hrv:"__plotted",lnRMSSD:"Autonomic"},
      afterUnplot:{hrv:"Truth",activeLacks:true,focus:"hrv"},
      afterPlot:{lnRMSSD:"__plotted",focus:"x_ln_rmssd"},
      restored:{hrv:"__plotted",lnRMSSD:"Autonomic",active:["deep","hrv","rem"],source:"hrv"},
    },
  },
  {
    label: "rail: filter matches natural-group words; Plotted stays first while filtering",
    eval: () => {
      const f=document.getElementById('mfilter');
      f.value='truth';f.dispatchEvent(new Event('input'));
      const gs=[...document.querySelectorAll('#rail .group')].map(g=>({key:g.querySelector('h2').dataset.g,ids:[...g.querySelectorAll('[data-m]')].map(x=>x.dataset.m)}));
      f.value='';f.dispatchEvent(new Event('input'));
      const matching=METRICS.filter(m=>(m.label+' '+m.group+' '+m.id).toLowerCase().includes('truth')).map(m=>m.id).sort();
      const shown=gs.flatMap(r=>r.ids).sort();
      const actMatch=[...state.active].filter(id=>matching.includes(id)).sort();
      const pg=gs.find(r=>r.key==='__plotted')||{ids:[]};
      return {firstWhileFiltered:gs[0]&&gs[0].key,exactlyMatching:JSON.stringify(shown)===JSON.stringify(matching),plottedHoldsActiveMatches:JSON.stringify(pg.ids.slice().sort())===JSON.stringify(actMatch),restoredFirst:(()=>{const h=document.querySelector('#rail .group h2');return h&&h.dataset.g})()};
    },
    expect: {firstWhileFiltered:"__plotted",exactlyMatching:true,plottedHoldsActiveMatches:true,restoredFirst:"__plotted"},
  },
  {
    label: "series on chart (3M default)",
    eval: () => (Object.keys(seriesMap)),
  },
  {
    label: "def card renders",
    eval: () => (document.querySelector('#defslot .defcard .t')?.textContent.trim()),
    truthy: true,
  },
  {
    shot: "3m-default",
  },
  {
    label: "ALL + derived lnRMSSD? use rhr source, base+cp on, z scale",
    eval: () => {state.range='ALL';state.active=new Set(['rhr','x_resp_rate','x_sri7']);state.source='rhr';state.studies.base=true;state.studies.cp=true;state.studies.sma=true;state.scale='raw';render();return {series:Object.keys(seriesMap),studies:studySeries.length,stats:lastStats}},
    after: 600,
  },
  {
    label: "def card has era note + stats",
    eval: () => (document.querySelector('#defslot').innerText.slice(0,900)),
  },
  {
    label: "ALL marker count (should be modest)",
    eval: () => (window.__markCount),
  },
  {
    label: "1Y marker count",
    eval: () => {state.range='1Y';render();const n=window.__markCount;state.range='ALL';render();return n},
    after: 400,
  },
  {
    shot: "all-rhr-base-cp",
  },
  {
    label: "z scale mixes units",
    eval: () => {state.range='1Y';state.active=new Set(['x_hrv7','x_resp_rate','x_bb_charge','x_tmax_c']);state.source='x_hrv7';state.scale='z';state.studies.cp=false;render();return Object.keys(seriesMap)},
    after: 600,
  },
  {
    shot: "1y-z",
  },
  {
    label: "7D intraday HR + stress with flags",
    eval: () => {state.range='7D';state.active=new Set(['hr','stress']);state.source='hr';state.scale='raw';state.studies.base=false;render();return {series:Object.keys(seriesMap),stats:lastStats}},
    after: 600,
  },
  {
    label: "sleep trough hour (ET) on last night",
    eval: () => {const a=pointsFor(METRICS.find(m=>m.id==='hr'),...Object.values(visibleWindow()));const last=a.slice(-288);const lo=last.reduce((x,y)=>y.value<x.value?y:x);return new Date(lo.time*1000).toISOString()},
  },
  {
    shot: "7d-intraday",
  },
  {
    label: "filter rail",
    eval: () => {const f=document.getElementById('mfilter');f.value='resp';f.dispatchEvent(new Event('input'));return [...document.querySelectorAll('#rail .mrow')].map(b=>b.dataset.m)},
  },
  {
    label: "click select date",
    eval: () => {state.selDate='2026-10-20';renderOps();return document.querySelector('#defslot dl').innerText.split('\n').slice(-2)},
  },
  {
    label: "logbook: chart drawer is the shared one (8 kinds; bowel has ease + complete)",
    eval: () => { logForm.kind = 'bowel_movement'; renderOps(); return !!document.querySelector('#ops #ease') && !!document.querySelector('#ops #complete') && document.querySelectorAll('#ops #kinds [data-kind]').length; },
    expect: 8,
  },
  {
    label: "logbook: drawer has no horizontal overflow",
    eval: () => { const o = document.getElementById('ops'); return o.scrollWidth <= o.clientWidth; },
    expect: true,
  },
  {
    label: "logbook: chart save keeps the full payload, dated by its timestamp",
    eval: () => {
      logForm.kind = 'hydration'; renderOps();
      document.getElementById('ml').value = '300'; // no prefilled default anymore: blank means unknown
      document.getElementById('hkind').value = 'electrolyte';
      document.getElementById('when').value = '2026-10-21T07:30';
      const n = events.length;
      document.getElementById('logform').requestSubmit();
      const e = events[events.length - 1];
      return { added: events.length - n, kind: e.payload.kind, ml: e.payload.ml, day: e.local_date, stored: JSON.parse(localStorage.getItem('constellation.events.v1')).length === events.length };
    },
    expect: { added: 1, kind: "electrolyte", ml: 300, day: "2026-10-21", stored: true },
  },
  {
    label: "logbook: apostrophes render on the chart (esc maps ')",
    eval: () => {
      events.push({ id: 'e_apos', kind: 'note', local_date: selectedDate(), ts_local: selectedDate() + 'T09:00', payload: { notes: "don't" } });
      renderOps();
      const t = document.querySelector('#ops .event-list').innerText;
      return t.includes("don't") && !t.includes('undefined');
    },
    expect: true,
  },
  {
    label: "logbook: remove the test events",
    eval: () => {
      events = events.filter(e => e.id !== 'e_apos' && !(e.kind === 'hydration' && e.payload.kind === 'electrolyte'));
      saveJSON(LS_EVENTS, events); logForm.kind = 'note'; rebuildEventMaps(); render();
      return JSON.parse(localStorage.getItem('constellation.events.v1')).some(e => e.id === 'e_apos' || e.kind === 'hydration');
    },
    expect: false,
  },
  {
    label: "markup integrity: no attribute text leaked into the rendered page",
    eval: markupScan,
    expect: { selfTest: true, leaks: {} },
  },
  {
    label: "daytime derived families registered in rail groups",
    eval: () => {const f=document.getElementById('mfilter');f.value='';f.dispatchEvent(new Event('input'));const ids=['x_sed_bouts_60','x_sed_min_60','x_sed_bouts_120','x_sed_min_120','x_sed_bouts_180','x_sed_min_180','x_hr_rec_n','x_hr_rec_med','x_hr_rec_p90','x_hr_rec_max','x_hr_wake','x_hr_morn_pk_m','x_hr_morn_rng','x_hr_morn_sd'];return ids.every(id=>document.querySelector(`#rail .mrow[data-m="${id}"]`)&&DEF_BY[id]&&DEF_BY[id].tip.length>15)},
    expect: true,
  },
  {
    label: "toolbar: every range button works via click",
    eval: () => { const ids = [...document.querySelectorAll('[data-range]')].map(b => b.dataset.range); if (ids.join() !== '4H,1D,7D,1M,3M,1Y,ALL') return 'unexpected ranges ' + ids.join(); state.active = new Set(['rhr', 'hr']); state.source = 'rhr'; const bad = []; ids.forEach(r => { document.querySelector(`[data-range="${r}"]`).click(); const w0 = visibleWindow(); const intra = useIntra(); const have = pointsFor(METRICS.find(m => m.id === (intra ? 'hr' : 'rhr')), w0.from, w0.to).length; const on = document.querySelector(`[data-range="${r}"]`).classList.contains('on'); const n = Object.keys(seriesMap).length; const w = visibleWindow(); const spanOk = r === 'ALL' ? w.from < w.to : Math.abs((w.to - w.from) - RANGES.find(x => x.id === r).sec) < 1; if (state.range !== r || !on || (have > 0 && n < 1) || !spanOk) bad.push(r + ':' + state.range + '/' + on + '/' + n + '(have ' + have + ')/' + spanOk); }); return bad.length ? 'range failures ' + bad.join(' ') : true; },
    expect: true,
    after: 300,
  },
  {
    label: "toolbar: every interval button works via click (7D intraday)",
    eval: () => { document.querySelector('[data-range="7D"]').click(); const ivs = [...document.querySelectorAll('[data-iv]')].map(b => Number(b.dataset.iv)); if (ivs.join() !== '300,900,3600,86400') return 'unexpected intervals ' + ivs.join(); const bad = []; ivs.forEach(iv => { document.querySelector(`[data-iv="${iv}"]`).click(); const on = document.querySelector(`[data-iv="${iv}"]`).classList.contains('on'); const n = Object.keys(seriesMap).length; if (state.interval !== iv || !on || n < 1 || stepSec() !== iv) bad.push(iv + ':' + state.interval + '/' + on + '/' + n + '/' + stepSec()); }); document.querySelector('[data-iv="900"]').click(); return bad.length ? 'interval failures ' + bad.join(' ') : true; },
    expect: true,
    after: 300,
  },
  {
    label: "toolbar: every study toggle, N/k input, source and scale control works (3M rhr)",
    eval: () => { state.active = new Set(['rhr', 'sleep_h']); state.source = 'rhr'; state.scale = 'raw'; Object.keys(state.studies).forEach(k => state.studies[k] = false); document.querySelector('[data-range="3M"]').click(); const sts = [...document.querySelectorAll('[data-st]')].map(b => b.dataset.st); if (sts.join() !== 'sma,ema,bb,minmax,median,base,cp') return 'unexpected studies ' + sts.join(); const bad = []; sts.forEach(st => { document.querySelector(`[data-st="${st}"]`).click(); const on = document.querySelector(`[data-st="${st}"]`).classList.contains('on'); const n = studySeries.length; const labelled = studySeries.every(s => seriesLabel.has(s)); if (state.studies[st] !== true || !on || n < 1 || !labelled) bad.push(st + ':on ' + state.studies[st] + '/' + on + '/' + n + '/' + labelled); document.querySelector(`[data-st="${st}"]`).click(); if (state.studies[st] !== false || studySeries.length !== 0) bad.push(st + ':off ' + state.studies[st] + '/' + studySeries.length); }); const setNum = (id, v) => { const el = document.getElementById(id); el.value = String(v); el.dispatchEvent(new Event('change')); }; document.querySelector('[data-st="sma"]').click(); setNum('smaN', 7); if (state.smaN !== 7) bad.push('smaN ' + state.smaN); const smaLabel = [...seriesLabel.values()][0]; if (!smaLabel || smaLabel.label !== 'SMA 7 \u00b7 Resting HR') bad.push('sma label ' + JSON.stringify(smaLabel)); setNum('bbK', 1.5); if (state.bbK !== 1.5) bad.push('bbK ' + state.bbK); const sel = (id, v) => { const el = document.getElementById(id); el.value = v; el.dispatchEvent(new Event('change')); }; sel('scale', 'z'); if (state.scale !== 'z' || document.getElementById('scale').value !== 'z' || Object.keys(seriesMap).length < 2) bad.push('scale z ' + state.scale + ' ' + Object.keys(seriesMap).length); sel('scale', 'raw'); if (state.scale !== 'raw') bad.push('scale raw ' + state.scale); sel('source', 'sleep_h'); if (state.source !== 'sleep_h' || [...seriesLabel.values()][0].label !== 'SMA 7 \u00b7 ' + METRICS.find(m => m.id === 'sleep_h').label) bad.push('source ' + state.source + ' ' + JSON.stringify([...seriesLabel.values()][0])); sel('source', 'rhr'); setNum('smaN', 21); setNum('bbK', 2); document.querySelector('[data-st="sma"]').click(); return bad.length ? 'control failures: ' + bad.join(' | ') : true; },
    expect: true,
    after: 300,
  },
  {
    label: "ops drawer collapse/expand with localStorage persistence",
    eval: () => { const b = document.getElementById('btnOps'), app = document.querySelector('.app'), ops = document.getElementById('ops'); if (!b || !app || !ops) return 'ops toggle missing'; if (b.closest('header') == null) return 'toggle must live in the static header'; b.click(); const hidden = app.classList.contains('ops-hidden') && getComputedStyle(ops).display === 'none' && b.getAttribute('aria-expanded') === 'false'; const saved = JSON.parse(localStorage.getItem('constellation.chart.ops.v1') || '{}'); if (!hidden || saved.opsHidden !== true) return 'collapse failed: ' + hidden + ' ' + JSON.stringify(saved); if (window.innerWidth > 1100) { const cols = getComputedStyle(app).gridTemplateColumns; if (cols.split(' ').length !== 2) return 'collapsed desktop grid should have 2 column tracks, got ' + JSON.stringify(cols) + ' @' + window.innerWidth; } b.click(); const shown = !app.classList.contains('ops-hidden') && getComputedStyle(ops).display !== 'none' && b.getAttribute('aria-expanded') === 'true'; if (!shown) return 'expand failed'; localStorage.removeItem('constellation.chart.ops.v1'); return true; },
    expect: true,
  },
  {
    label: "hover setup: 3M rhr + SMA 21",
    eval: () => { state.range = '3M'; state.active = new Set(['rhr']); state.source = 'rhr'; state.scale = 'raw'; Object.keys(state.studies).forEach(k => state.studies[k] = false); state.studies.sma = true; render(); return Object.keys(seriesMap).concat(['studies=' + studySeries.length]); },
    expect: ["rhr","studies=1"],
    after: 700,
  },
  {
    label: "hover: metric line",
    hover: () => { const s = seriesMap.rhr, { from, to } = visibleWindow(); const pts = pointsFor(METRICS.find(m => m.id === 'rhr'), from, to); const sm = sma(pointsFor(METRICS.find(m => m.id === 'rhr'), from - 21 * stepSec(), to), 21).filter(p => p.time >= from); const smAt = Object.fromEntries(sm.map(p => [p.time, p.value])); let p = pts[0], gap = -1; pts.forEach(q => { const g = smAt[q.time] == null ? -1 : Math.abs(q.value - smAt[q.time]); if (g > gap) { gap = g; p = q; } }); const r = document.getElementById('chart').getBoundingClientRect(); let leftW = 0; try { leftW = chart.priceScale('left').width(); } catch {} window.__hp = { p, sm, leftW, rl: r.left, rt: r.top }; return { x: r.left + leftW + chart.timeScale().timeToCoordinate(p.time), y: r.top + s.priceToCoordinate(p.value) }; },
  },
  {
    label: "tooltip names the metric line with value + unit",
    eval: () => { const t = document.getElementById('hoverTip'); return t.classList.contains('on') && /^Resting HR: \d+ bpm · [A-Z][a-z]{2} \d{1,2}(, \d{2}:\d{2} ET)?$/.test(t.textContent) ? true : 'tip=' + t.className + ' ' + JSON.stringify(t.textContent); },
    expect: true,
  },
  {
    shot: "hover-tip",
    w: 1440,
    h: 900,
    settle: 300,
  },
  {
    label: "hover: study line (SMA)",
    hover: () => { const { p, sm, leftW, rl, rt } = window.__hp; const s = studySeries[0]; const { from, to } = visibleWindow(); const raw = Object.fromEntries(pointsFor(METRICS.find(m => m.id === 'rhr'), from, to).map(q => [q.time, q.value])); let q = sm[0], gap = -1; sm.forEach(z => { const g = raw[z.time] == null ? -1 : Math.abs(z.value - raw[z.time]); if (g > gap) { gap = g; q = z; } }); return { x: rl + leftW + chart.timeScale().timeToCoordinate(q.time), y: rt + s.priceToCoordinate(q.value) }; },
  },
  {
    label: "tooltip names the study line",
    eval: () => { const t = document.getElementById('hoverTip'); return t.classList.contains('on') && /^SMA 21 \u00b7 Resting HR: \d+ bpm \u00b7 [A-Z][a-z]{2} \d{1,2}(, \d{2}:\d{2} ET)?$/.test(t.textContent) ? true : 'tip=' + t.className + ' ' + JSON.stringify(t.textContent); },
    expect: true,
  },
  {
    label: "hover: empty area (80px above the top of the drawn range)",
    hover: () => { const { leftW, rl, rt } = window.__hp; const s = seriesMap.rhr, { from, to } = visibleWindow(); const pts = pointsFor(METRICS.find(m => m.id === 'rhr'), from, to); const hi = pts.reduce((a, q) => Math.max(a, q.value), -Infinity); const p = pts[Math.floor(pts.length / 2)]; return { x: rl + leftW + chart.timeScale().timeToCoordinate(p.time), y: rt + Math.max(2, s.priceToCoordinate(hi) - 80) }; },
  },
  {
    label: "tooltip hides off-line",
    eval: () => { const t = document.getElementById('hoverTip'); return t.classList.contains('on') ? 'still on: ' + t.textContent : true; },
    expect: true,
  },
  {
    label: "hover cleanup: studies off",
    eval: () => { state.studies.sma = false; render(); return studySeries.length; },
    expect: 0,
  },
  {
    label: "source select: lists every metric, grouped Plotted / Not plotted; off-range intraday tagged",
    eval: () => { state.range = '3M'; state.active = new Set(['rhr']); state.source = 'rhr'; render(); const sel = document.getElementById('source'); const ids = [...sel.options].map(o => o.value); if (ids.length !== METRICS.length || METRICS.some(m => !ids.includes(m.id))) return 'options should list every metric: ' + ids.join(); const groups = [...sel.querySelectorAll('optgroup')].map(g => g.label); if (groups.length !== 2 || groups[0] !== 'Plotted' || !groups[1].startsWith('Not plotted')) return 'groups ' + groups.join('|'); const rhr = sel.querySelector('option[value="rhr"]'), stress = sel.querySelector('option[value="stress"]'); if (rhr.parentElement.label !== 'Plotted') return 'rhr should be in Plotted'; if (!stress.parentElement.label.startsWith('Not plotted')) return 'stress should be in Not plotted'; if (!stress.text.endsWith('(not shown on this range)') || !stress.classList.contains('muted') || !stress.title) return 'stress on 3M should carry off-range tag/class/title: ' + stress.outerHTML; if (rhr.text.includes('(not shown')) return 'rhr should not carry tag'; return true; },
    expect: true,
  },
  {
    label: "source select: 7D clears off-range tag; picking a non-plotted metric (bb_i) turns it on in the rail and plots it",
    eval: () => { document.querySelector('[data-range="7D"]').click(); let stress = document.querySelector('#source option[value="stress"]'); if (stress.text.includes('(not shown') || stress.classList.contains('muted')) return 'tag should clear on 7D: ' + stress.outerHTML; if (state.active.has('bb_i')) return 'precondition: bb_i inactive'; const sel = document.getElementById('source'); sel.value = 'bb_i'; sel.dispatchEvent(new Event('change')); if (!state.active.has('bb_i')) return 'picking bb_i as source should activate it'; if (!document.querySelector('.mrow[data-m="bb_i"]').classList.contains('on')) return 'rail row should show bb_i on'; if (!seriesMap.bb_i) return 'bb_i should now be plotted'; const bb = document.querySelector('#source option[value="bb_i"]'); if (bb.parentElement.label !== 'Plotted' || !bb.selected) return 'bb_i should be selected under Plotted: ' + bb.outerHTML; const saved = JSON.parse(localStorage.getItem('constellation.chart.ui.v1') || '{}'); if (saved.source !== 'bb_i') return 'source not persisted: ' + JSON.stringify(saved).slice(0, 120); return true; },
    expect: true,
    after: 300,
  },
  {
    label: "readout: notice when the Source has no points on this range (stress on 3M), clears on rhr",
    eval: () => { const s0 = document.getElementById('source'); s0.value = 'stress'; s0.dispatchEvent(new Event('change')); document.querySelector('[data-range="3M"]').click(); const ro = document.getElementById('readout'); if (!ro.textContent.includes('has no points in this window')) return 'expected notice for stress on 3M: ' + ro.textContent; if (studySeries.length) return 'studies should be off'; const sel = document.getElementById('source'); sel.value = 'rhr'; sel.dispatchEvent(new Event('change')); if (ro.textContent.includes('has no points in this window')) return 'notice should clear on rhr: ' + ro.textContent; state.active = new Set(['rhr']); state.source = 'rhr'; render(); return true; },
    expect: true,
  },
  {
    // The legend bar names everything on the chart, whichever rail group it lives in.
    label: "legend: plotted lines in selection order, the Source marked, one entry per study",
    eval: () => { localStorage.removeItem('constellation.chart.styles.v1'); state.styles = {}; state.range = '3M'; state.scale = 'raw'; state.active = new Set(['hrv', 'deep', 'rem']); state.source = 'hrv'; Object.keys(state.studies).forEach(k => state.studies[k] = false); state.studies.sma = true; state.studies.bb = true; state.smaN = 21; state.bbN = 20; render(); const lg = document.getElementById('legend'); return { lines: [...lg.querySelectorAll('.lg-item')].map(e => e.dataset.row + ':' + e.querySelector('.lg-name').textContent), src: [...lg.querySelectorAll('.lg-item.src')].map(e => e.dataset.row), studies: [...lg.querySelectorAll('.lg-study')].map(e => e.textContent + '/' + e.querySelectorAll('svg').length), cap: lg.querySelector('.lg-cap').textContent, tips: [...lg.querySelectorAll('.lg-name')].every(e => e.title.length > 10) }; },
    expect: { lines: ["hrv:Overnight HRV", "deep:Deep", "rem:REM"], src: ["hrv"], studies: ["SMA 21/1", "BB 20/2"], cap: "Studies of Overnight HRV:", tips: true },
    after: 400,
  },
  {
    label: "looks: REM's default is HRV's orange, so REM moves to the palette; chart, legend and rail agree",
    eval: () => { const col = id => seriesMap[id].options().color; const sample = sel => document.querySelector(sel + ' svg line').getAttribute('stroke'); const def = id => METRICS.find(m => m.id === id).color; return { defaultsCollide: colorDistance(def('hrv'), def('rem')) < COLOR_NEAR, hrvKept: col('hrv') === def('hrv'), deepKept: col('deep') === def('deep'), remMoved: col('rem') !== def('rem') && SERIES_PALETTE.includes(col('rem')), apart: colorDistance(col('hrv'), col('rem')) >= COLOR_NEAR && colorDistance(col('deep'), col('rem')) >= COLOR_NEAR, legend: sample('#legend [data-sty="rem"]') === col('rem'), rail: sample('#rail [data-sty="rem"]') === col('rem'), widths: [seriesMap.hrv.options().lineWidth, seriesMap.rem.options().lineWidth], unselectedIsADot: !!document.querySelector('#rail [data-sty="rhr"] i') && !document.querySelector('#rail [data-sty="rhr"] svg') }; },
    expect: { defaultsCollide: true, hrvKept: true, deepKept: true, remMoved: true, apart: true, legend: true, rail: true, widths: [2, 1], unselectedIsADot: true },
  },
  {
    label: "looks: zoom in before editing (the edit must not reset it)",
    eval: () => { chart.timeScale().setVisibleLogicalRange({ from: 10, to: 40 }); return true; },
    expect: true,
    after: 400,
  },
  {
    label: "editor: opens from the rail swatch; colour, dash and width apply to the line at once and are saved",
    eval: () => { const z = chart.timeScale().getVisibleLogicalRange(); window.__zoom51 = [Math.round(z.from), Math.round(z.to)]; document.querySelector('#rail [data-sty="rem"]').click(); const pop = document.getElementById('stylePop'); if (!pop || pop.hidden) return 'editor did not open'; const opened = { label: pop.getAttribute('aria-label'), autoNote: !!pop.querySelector('.sp-note'), focusInside: pop.contains(document.activeElement), resetOff: pop.querySelector('[data-reset]').disabled }; pop.querySelector('[data-c="#e7b4fe"]').click(); pop.querySelector('[data-ls="2"]').click(); pop.querySelector('[data-w="3"]').click(); const o = seriesMap.rem.options(); return { opened, line: [o.color, o.lineStyle, o.lineWidth], saved: JSON.parse(localStorage.getItem('constellation.chart.styles.v1')), stillOpen: !pop.hidden, pressed: [...pop.querySelectorAll('[aria-pressed="true"]')].map(b => b.dataset.c || b.dataset.ls || b.dataset.w), autoNote: !!pop.querySelector('.sp-note'), resetOff: pop.querySelector('[data-reset]').disabled, legendDash: document.querySelector('#legend [data-sty="rem"] line').getAttribute('stroke-dasharray'), railStroke: document.querySelector('#rail [data-sty="rem"] line').getAttribute('stroke'), focusKept: document.activeElement === pop.querySelector('[data-w="3"]'), othersUntouched: [seriesMap.hrv.options().color, seriesMap.deep.options().color].join() === [METRICS.find(m => m.id === 'hrv').color, METRICS.find(m => m.id === 'deep').color].join() }; },
    expect: { opened: { label: "Colour and line style of REM", autoNote: true, focusInside: true, resetOff: true }, line: ["#e7b4fe", 2, 3], saved: { rem: { color: "#e7b4fe", style: 2, width: 3 } }, stillOpen: true, pressed: ["#e7b4fe", "2", "3"], autoNote: false, resetOff: false, legendDash: "4 3", railStroke: "#e7b4fe", focusKept: true, othersUntouched: true },
    after: 400,
  },
  {
    label: "editor: the zoom set before editing is still in place",
    eval: () => { const z = chart.timeScale().getVisibleLogicalRange(); return { zoomed: window.__zoom51, now: [Math.round(z.from), Math.round(z.to)] }; },
    expect: { zoomed: [10, 40], now: [10, 40] },
  },
  {
    key: "Escape",
    label: "editor: native Escape",
  },
  {
    label: "editor: Escape closes it and returns focus to the swatch it was opened from",
    eval: () => ({ hidden: document.getElementById('stylePop').hidden, focusBack: document.activeElement === document.querySelector('#rail [data-sty="rem"]') }),
    expect: { hidden: true, focusBack: true },
  },
  {
    label: "spotlight: point at Deep in the legend",
    hover: () => { const r = document.querySelector('#legend [data-row="deep"] .lg-name').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; },
    after: 500,
  },
  {
    label: "spotlight: Deep stays solid and thickens; every other line and the studies of another Source dim",
    eval: () => { const o = id => seriesMap[id].options(); return { deep: [o('deep').color, o('deep').lineWidth], hrv: o('hrv').color, rem: [o('rem').color, o('rem').lineStyle, o('rem').lineWidth], studies: [...new Set(studySeries.map(s => /^rgba\(.*, 0\.2\)$/.test(s.options().color)))] }; },
    expect: { deep: ["#6d7a9a", 2], hrv: "rgba(208, 138, 58, 0.2)", rem: ["rgba(231, 180, 254, 0.2)", 2, 3], studies: [true] },
  },
  {
    label: "spotlight: move off the legend (page header)",
    hover: () => { const r = document.querySelector('.brand').getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; },
    after: 500,
  },
  {
    label: "spotlight: every line is back to its own look",
    eval: () => { const o = id => seriesMap[id].options(); return { deep: [o('deep').color, o('deep').lineWidth], hrv: [o('hrv').color, o('hrv').lineWidth], rem: [o('rem').color, o('rem').lineStyle, o('rem').lineWidth], studiesSolid: studySeries.every(s => /^#[0-9a-f]{6}$/.test(s.options().color)) }; },
    expect: { deep: ["#6d7a9a", 1], hrv: ["#d08a3a", 2], rem: ["#e7b4fe", 2, 3], studiesSolid: true },
  },
  {
    label: "chart hover: zoom back out to the whole window",
    eval: () => { chart.timeScale().setVisibleRange(visibleWindow()); return true; },
    expect: true,
    after: 400,
  },
  {
    label: "chart hover: point at REM where it is furthest from every other line",
    hover: () => { const r = document.getElementById('chart').getBoundingClientRect(); let leftW = 0; try { leftW = chart.priceScale('left').width(); } catch {} const s = seriesMap.rem, all = Object.values(seriesMap).concat(studySeries); let best = null; s.data().forEach(p => { const x = chart.timeScale().timeToCoordinate(p.time), y = s.priceToCoordinate(p.value); if (x == null || y == null || x < 30 || y < 30 || x > chart.timeScale().width() - 30) return; let gap = Infinity; all.forEach(o => { if (o === s) return; const q = o.data().find(z => z.time === p.time); const oy = q ? o.priceToCoordinate(q.value) : null; if (oy != null) gap = Math.min(gap, Math.abs(oy - y)); }); if (!best || gap > best.gap) best = { gap, x, y }; }); return { x: r.left + leftW + best.x, y: r.top + best.y }; },
    after: 500,
  },
  {
    label: "chart hover: the tooltip carries REM's own line sample; REM is one step thicker and marked in legend and rail",
    eval: () => { const t = document.getElementById('hoverTip'), ln = t.querySelector('svg line'); const hot = sel => [...document.querySelectorAll(sel)].map(e => e.dataset.row); return { tip: t.classList.contains('on') && /^REM: [\d.]+ min · /.test(t.textContent) ? true : t.className + ' ' + t.textContent, sample: ln ? [ln.getAttribute('stroke'), ln.getAttribute('stroke-dasharray')] : null, widths: ['rem', 'hrv', 'deep'].map(id => seriesMap[id].options().lineWidth), hotLegend: hot('#legend .lg-item.hot'), hotRail: hot('#rail .mline.hot'), readoutSwatch: [...document.querySelectorAll('#readout i')].some(i => i.style.backgroundColor === 'rgb(231, 180, 254)') }; },
    expect: { tip: true, sample: ["#e7b4fe", "4 3"], widths: [4, 2, 1], hotLegend: ["rem"], hotRail: ["rem"], readoutSwatch: true },
  },
  {
    label: "chart hover: move off the chart (page header)",
    hover: () => { const r = document.querySelector('.brand').getBoundingClientRect(); return { x: r.left + 10, y: r.top + r.height / 2 }; },
    after: 500,
  },
  {
    label: "chart hover: off the chart nothing stays thick or marked",
    eval: () => ({ widths: ['rem', 'hrv', 'deep'].map(id => seriesMap[id].options().lineWidth), hot: document.querySelectorAll('[data-row].hot').length, tipOn: document.getElementById('hoverTip').classList.contains('on') }),
    expect: { widths: [3, 2, 1], hot: 0, tipOn: false },
  },
  {
    label: "editor: opens from the legend swatch too; Reset drops the saved look and the line is auto-coloured again",
    eval: () => { const sw = () => document.querySelector('#legend [data-sty="rem"]'); sw().click(); const pop = document.getElementById('stylePop'); if (pop.hidden) return 'editor did not open from the legend'; pop.querySelector('[data-reset]').click(); const o = seriesMap.rem.options(), def = METRICS.find(m => m.id === 'rem').color; const r = { line: [SERIES_PALETTE.includes(o.color) && o.color !== def, o.lineStyle, o.lineWidth], saved: localStorage.getItem('constellation.chart.styles.v1'), resetOff: pop.querySelector('[data-reset]').disabled, autoNote: !!pop.querySelector('.sp-note'), stillOpen: !pop.hidden }; pop.querySelector('[data-close]').click(); r.closed = pop.hidden; r.focusBack = document.activeElement === sw(); return r; },
    expect: { line: [true, 0, 1], saved: "{}", resetOff: true, autoNote: true, stillOpen: true, closed: true, focusBack: true },
  },
  {
    label: "editor: a new dash on an auto-coloured line keeps its colour",
    eval: () => { const before = seriesMap.rem.options().color; document.querySelector('#legend [data-sty="rem"]').click(); const pop = document.getElementById('stylePop'); pop.querySelector('[data-ls="1"]').click(); const o = seriesMap.rem.options(); const r = { sameColour: o.color === before, dash: o.lineStyle, stillAuto: !!pop.querySelector('.sp-note'), saved: JSON.parse(localStorage.getItem('constellation.chart.styles.v1')) }; pop.querySelector('[data-reset]').click(); pop.querySelector('[data-close]').click(); return r; },
    expect: { sameColour: true, dash: 1, stillAuto: true, saved: { rem: { style: 1 } } },
  },
  {
    label: "editor: picking the default colour pins it, and the line that held it by default moves instead",
    eval: () => { const def = id => METRICS.find(m => m.id === id).color; document.querySelector('#legend [data-sty="rem"]').click(); const pop = document.getElementById('stylePop'); pop.querySelector('.sp-c.def').click(); const r = { rem: seriesMap.rem.options().color === def('rem'), hrvMoved: seriesMap.hrv.options().color !== def('hrv') && colorDistance(seriesMap.hrv.options().color, def('rem')) >= COLOR_NEAR, saved: JSON.parse(localStorage.getItem('constellation.chart.styles.v1')) }; pop.querySelector('[data-reset]').click(); pop.querySelector('[data-close]').click(); r.backToAuto = seriesMap.hrv.options().color === def('hrv') && seriesMap.rem.options().color !== def('rem'); return r; },
    expect: { rem: true, hrvMoved: true, saved: { rem: { color: "#c9843a" } }, backToAuto: true },
  },
  {
    label: "legend: × removes a line from the chart and keeps the keyboard in the legend",
    eval: () => { document.querySelector('#legend [data-off="deep"]').click(); return { active: [...state.active], series: Object.keys(seriesMap), legend: [...document.querySelectorAll('#legend .lg-item')].map(e => e.dataset.row), railRowOff: !document.querySelector('#rail .mrow[data-m="deep"]').classList.contains('on'), focus: document.activeElement.dataset.off || null }; },
    expect: { active: ["hrv", "rem"], series: ["hrv", "rem"], legend: ["hrv", "rem"], railRowOff: true, focus: "rem" },
  },
  {
    label: "rail: the dot of an unselected row selects it; toggling a row keeps focus on that row",
    eval: () => { document.querySelector('#rail [data-sty="deep"]').click(); const viaDot = { on: state.active.has('deep'), drawn: !!seriesMap.deep, editorClosed: !document.getElementById('stylePop') || document.getElementById('stylePop').hidden, nowASample: !!document.querySelector('#rail [data-sty="deep"] svg') }; document.querySelector('#rail .mrow[data-m="deep"]').click(); const off = { on: state.active.has('deep'), pressed: document.querySelector('#rail .mrow[data-m="deep"]').getAttribute('aria-pressed'), focus: document.activeElement.dataset.m || null }; document.querySelector('#rail .mrow[data-m="deep"]').click(); return { viaDot, off, backOn: state.active.has('deep') && document.querySelector('#rail .mrow[data-m="deep"]').getAttribute('aria-pressed') === 'true' }; },
    expect: { viaDot: { on: true, drawn: true, editorClosed: true, nowASample: true }, off: { on: false, pressed: "false", focus: "deep" }, backOn: true },
  },
  {
    label: "rail: the none glyph clears every line in one click and brings them back with the next",
    eval: () => { const b = () => document.getElementById('btnNone'); const before = { active: [...state.active], source: state.source, label: b().getAttribute('aria-label'), disabled: b().disabled }; b().click(); const cleared = { active: state.active.size, series: Object.keys(seriesMap).length, legendLines: document.querySelectorAll('#legend .lg-item').length, railOn: document.querySelectorAll('#rail .mline.on').length, saved: JSON.parse(localStorage.getItem('constellation.chart.ui.v1')).active.length, readout: document.getElementById('readout').textContent, label: b().getAttribute('aria-label'), title: b().title, focus: document.activeElement === b() }; b().click(); const restored = { active: [...state.active], source: state.source, series: Object.keys(seriesMap).sort(), label: b().getAttribute('aria-label'), saved: JSON.parse(localStorage.getItem('constellation.chart.ui.v1')).active }; const keep = new Set(state.active); state.active = new Set(); render(); const nothing = { disabled: b().disabled, legend: document.getElementById('legend').textContent.includes('SMA 21') }; Object.keys(state.studies).forEach(k => state.studies[k] = false); render(); nothing.emptyLegend = document.getElementById('legend').textContent; nothing.readout = document.getElementById('readout').textContent; state.active = keep; render(); return { before, cleared, restored, nothing }; },
    expect: { before: { active: ["hrv", "rem", "deep"], source: "hrv", label: "Deselect all metrics", disabled: false }, cleared: { active: 0, series: 0, legendLines: 0, railOn: 0, saved: 0, readout: "No metrics selected. The studies still follow the Source (Overnight HRV).", label: "Bring back the cleared metrics", title: "Bring back the 3 metrics just cleared", focus: true }, restored: { active: ["hrv", "rem", "deep"], source: "hrv", series: ["deep", "hrv", "rem"], label: "Deselect all metrics", saved: ["hrv", "rem", "deep"] }, nothing: { disabled: true, legend: true, emptyLegend: "Nothing plotted.", readout: "No metrics selected. Pick metrics in the left rail." } },
  },
  {
    label: "looks survive a reload: save one, persist the selection, reload the page",
    eval: () => { setLook('rem', { color: '#e7b4fe', style: 2, width: 3 }, null); persist(); window.__before51 = true; setTimeout(() => location.reload(), 100); return localStorage.getItem('constellation.chart.styles.v1'); },
    expect: "{\"rem\":{\"color\":\"#e7b4fe\",\"style\":2,\"width\":3}}",
  },
  { wait: 1500 },
  {
    // window.__before51 was set on the page that was left: it must be gone, or this is not a new page.
    label: "looks survive a reload: the reloaded page draws REM with the saved look",
    until: () => window.__before51 === undefined && typeof seriesMap === "object" && !!seriesMap.rem && JSON.stringify([seriesMap.rem.options().color, seriesMap.rem.options().lineStyle, seriesMap.rem.options().lineWidth, document.querySelector('#legend [data-sty="rem"] line').getAttribute('stroke')]) === '["#e7b4fe",2,3,"#e7b4fe"]',
    timeout: 30000,
  },
  {
    label: "looks: clean up (saved looks removed, rhr only)",
    eval: () => { localStorage.removeItem('constellation.chart.styles.v1'); state.styles = {}; state.active = new Set(['rhr']); state.source = 'rhr'; state.range = '3M'; render(); return { series: Object.keys(seriesMap), color: seriesMap.rhr.options().color, legend: [...document.querySelectorAll('#legend .lg-item')].map(e => e.dataset.row) }; },
    expect: { series: ["rhr"], color: "#c45c52", legend: ["rhr"] },
  },
  {
    // The chart library joins any two consecutive values of a line, so a hole has to be marked.
    // A two-hour hole is cut into a fully sampled stretch of Stress (in memory), the chart is zoomed onto
    // it, and the picture is read back: no line colour inside the hole, the line drawn on both sides, and
    // the hole as wide on the axis as the time it lasted although no other line is plotted.
    label: "intraday: a hole in the samples is left open on the chart, at its real width",
    eval: async () => { const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); const keep = { range: state.range, interval: state.interval, active: new Set(state.active), source: state.source, studies: Object.assign({}, state.studies), showFlags: state.showFlags }; const all = DATA.intra.stress; try { state.range = '7D'; state.interval = 300; state.active = new Set(['stress']); state.source = 'stress'; state.showFlags = false; Object.keys(state.studies).forEach(k => state.studies[k] = false); const t = all.map(p => p.t); let at = -1; for (let i = t.length - 40; i >= 0 && at < 0; i--) if (t[i + 35] - t[i] === 35 * 300) at = i; if (at < 0) return 'no fully sampled 3-hour stretch of stress in the snapshot'; const last = t[at + 5], h0 = t[at + 6], h1 = t[at + 30]; DATA.intra.stress = all.filter(p => p.t < h0 || p.t >= h1); rebuildChart(); chart.timeScale().setVisibleRange({ from: t[at], to: t[at + 35] }); await frames(); const s = seriesMap.stress, d = s.data(), ts = chart.timeScale(); const x = v => ts.timeToCoordinate(v); let leftW = 0; try { leftW = chart.priceScale('left').width(); } catch {} const cv = chart.takeScreenshot(), ctx = cv.getContext('2d'), r = cv.width / document.getElementById('chart').clientWidth; const n = parseInt(lineLooks.stress.color.slice(1), 16), rgb = [n >> 16 & 255, n >> 8 & 255, n & 255]; const drawn = (xa, xb) => { const a = Math.round((leftW + xa) * r), w = Math.round((xb - xa) * r); const img = ctx.getImageData(a, 0, w, cv.height).data, cols = new Set(); for (let i = 0; i < img.length; i += 4) if (Math.abs(img[i] - rgb[0]) + Math.abs(img[i + 1] - rgb[1]) + Math.abs(img[i + 2] - rgb[2]) < 60) cols.add((i / 4) % w); return Math.round(100 * cols.size / w); }; const before = d.find(p => p.time === last); return { cleared: before.color === CLEAR, valueKept: before.value === all.find(p => p.t === last).v, valuedPointsInHole: d.filter(p => p.time >= h0 && p.time < h1).length, slotsAcrossHole: Math.round((x(h1) - x(last)) / (x(t[at + 1]) - x(t[at]))), drawnInHole: drawn(x(last) + 4, x(h1) - 4), drawnBefore: drawn(x(t[at]) + 2, x(last) - 2) > 60, drawnAfter: drawn(x(h1) + 2, x(t[at + 35]) - 2) > 60 }; } finally { DATA.intra.stress = all; Object.assign(state, keep); render(); } },
    expect: { cleared: true, valueKept: true, valuedPointsInHole: 0, slotsAcrossHole: 25, drawnInHole: 0, drawnBefore: true, drawnAfter: true },
    after: 300,
  },
  {
    label: "intraday on the static page: no store to ask, so on 1M the line stays undrawn and the legend says why",
    eval: () => { state.range = '1M'; state.active = new Set(['rhr', 'hr']); state.source = 'rhr'; render(); const it = document.querySelector('#legend [data-row="hr"]'); const r = { served: INTRA_SERVED, drawn: Object.keys(seriesMap), idle: it.classList.contains('idle'), tip: it.querySelector('.lg-name').title, asked: performance.getEntriesByType('resource').some(e => e.name.includes('/api/intraday')), state: longState() }; state.range = '3M'; state.active = new Set(['rhr']); render(); return r; },
    expect: { served: false, drawn: ["rhr"], idle: true, tip: "Intraday series only draw on 4H / 1D / 7D on this static page.", asked: false, state: null },
  },
  {
    // The window is the user's to move. Real pointer and wheel input from here on.
    label: "browse: 3M preset, drawn a span beyond the window on both sides",
    eval: () => { window.__c = { interval: state.interval }; state.view = null; state.navDate = null; state.range = '3M'; state.scale = 'raw'; state.interval = 300; state.active = new Set(['rhr', 'hrv']); state.source = 'rhr'; Object.keys(state.studies).forEach(k => state.studies[k] = false); render(); const w = visibleWindow(); Object.assign(window.__c, { w, redraws: viewRedraws, first: seriesMap.rhr.data()[0].time }); return { lit: [...document.querySelectorAll('[data-range].on')].map(b => b.dataset.range), latestOff: document.getElementById('btnLatest').disabled, view: state.view, bufferDrawn: window.__c.first < w.from - 30 * 86400, short: useIntra() }; },
    expect: { lit: ["3M"], latestOff: true, view: null, bufferDrawn: true, short: false },
    after: 500,
  },
  {
    label: "browse: drag the chart to the right (back in time)",
    drag: () => { const r = document.getElementById('chart').getBoundingClientRect(); let leftW = 0; try { leftW = chart.priceScale('left').width(); } catch {} const y = r.top + r.height / 2, x = r.left + leftW + 150; return { from: { x, y }, to: { x: x + 330, y } }; },
    after: 900,
  },
  {
    label: "browse: the window moved back with its span, the page redrew once for it, and the chart shows that window",
    eval: () => { const c = window.__c, w = visibleWindow(), r = chart.timeScale().getVisibleRange(); const span0 = c.w.to - c.w.from, span = w.to - w.from, d = seriesMap.rhr.data(); c.w1 = w; return { movedBack: c.w.to - w.to >= 10 * 86400 && c.w.from - w.from >= 10 * 86400, spanKept: Math.abs(span - span0) <= span0 * 0.05, redraws: viewRedraws - c.redraws, chartAgrees: Math.abs(r.from - w.from) <= 3 * 86400 && Math.abs(r.to - w.to) <= 3 * 86400, olderDrawn: d[0].time < c.first, bufferBothSides: d[0].time < w.from - 30 * 86400 && d[d.length - 1].time > w.to + 5 * 86400, view: !!state.view && state.view.range === '3M', latestOff: document.getElementById('btnLatest').disabled, range: state.range }; },
    expect: { movedBack: true, spanKept: true, redraws: 1, chartAgrees: true, olderDrawn: true, bufferBothSides: true, view: true, latestOff: false, range: "3M" },
  },
  { wait: 900 },
  {
    label: "browse: it stays there (no second redraw, no drift)",
    eval: () => ({ redraws: viewRedraws - window.__c.redraws, same: JSON.stringify(visibleWindow()) === JSON.stringify(window.__c.w1) }),
    expect: { redraws: 1, same: true },
  },
  {
    label: "browse: a range chosen now is a span at this place (right edge kept); Latest goes back to the newest data",
    eval: () => { const w1 = window.__c.w1; document.querySelector('[data-range="1M"]').click(); const w = visibleWindow(); const here = { range: state.range, rightEdgeKept: Math.abs(w.to - w1.to) <= 60, spanDays: Math.round((w.to - w.from) / 86400), lit: [...document.querySelectorAll('[data-range].on')].map(b => b.dataset.range), latestOff: document.getElementById('btnLatest').disabled }; document.getElementById('btnLatest').click(); const n = visibleWindow(); return { here, latest: { view: state.view, endsAtNewest: n.to === dataEnd(), spanDays: Math.round((n.to - n.from) / 86400), latestOff: document.getElementById('btnLatest').disabled, lit: [...document.querySelectorAll('[data-range].on')].map(b => b.dataset.range) } }; },
    expect: { here: { range: "1M", rightEdgeKept: true, spanDays: 30, lit: ["1M"], latestOff: false }, latest: { view: null, endsAtNewest: true, spanDays: 30, latestOff: true, lit: ["1M"] } },
    after: 400,
  },
  {
    label: "browse: 1M with an intraday line selected (static page: not drawn on a month)",
    eval: () => { state.active = new Set(['rhr', 'hr']); state.source = 'rhr'; render(); window.__c.redraws = viewRedraws; return { short: useIntra(), hrDrawn: !!seriesMap.hr }; },
    expect: { short: false, hrDrawn: false },
    after: 400,
  },
  {
    label: "browse: zoom in with the wheel at the right edge",
    wheel: () => { const r = document.getElementById('chart').getBoundingClientRect(); let rightW = 0; try { rightW = chart.priceScale('right').width(); } catch {} return { x: r.right - rightW - 6, y: r.top + r.height / 2, deltaY: -120 }; },
    times: 24,
    after: 1000,
  },
  {
    label: "browse: zoomed in to a few days the page is in short mode: the intraday line draws from the embedded week, no range is lit",
    eval: () => { const w = visibleWindow(); return { short: useIntra(), spanUnder8Days: w.to - w.from <= 8 * 86400, atNewest: dataEnd() - w.to <= 86400, hrDrawn: !!seriesMap.hr, tag: (document.querySelector('#legend [data-row="hr"] .lg-res') || {}).textContent || null, lit: [...document.querySelectorAll('[data-range].on')].map(b => b.dataset.range), latestOff: document.getElementById('btnLatest').disabled, endsWithPresets: w.to === dataEnd(), redrawn: viewRedraws - window.__c.redraws >= 1, asked: performance.getEntriesByType('resource').some(e => e.name.includes('/api/intraday')) }; },
    expect: { short: true, spanUnder8Days: true, atNewest: true, hrDrawn: true, tag: "5m", lit: [], latestOff: true, endsWithPresets: true, redrawn: true, asked: false },
  },
  {
    label: "browse: a new chart size keeps the window",
    eval: async () => { const frames = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); const w = visibleWindow(), el = document.getElementById('chart'), before = el.clientWidth, r0 = chart.timeScale().getVisibleRange(); document.getElementById('btnOps').click(); await frames(); await new Promise(r => setTimeout(r, 400)); const r1 = chart.timeScale().getVisibleRange(), after = el.clientWidth; const tol = Math.max(1800, (w.to - w.from) * 0.03); const res = { widthChanged: after !== before, viewKept: JSON.stringify(visibleWindow()) === JSON.stringify(w), chartKept: Math.abs(r1.from - r0.from) <= tol && Math.abs(r1.to - r0.to) <= tol }; document.getElementById('btnOps').click(); localStorage.removeItem('constellation.chart.ops.v1'); await frames(); return res; },
    expect: { widthChanged: true, viewKept: true, chartKept: true },
  },
  {
    label: "browse: clean up (preset 3M, rhr only)",
    eval: () => { state.view = null; state.interval = window.__c.interval; state.range = '3M'; state.active = new Set(['rhr']); state.source = 'rhr'; render(); return { view: state.view, lit: [...document.querySelectorAll('[data-range].on')].map(b => b.dataset.range), series: Object.keys(seriesMap) }; },
    expect: { view: null, lit: ["3M"], series: ["rhr"] },
    after: 300,
  },
  {
    shot: "mobile",
    w: 390,
    h: 844,
    mobile: true,
  },
  {
    label: "time labels: ET wall clock, date-only at midnight (shared helpers)",
    eval: () => [etStamp(Date.UTC(2026, 10, 9, 13, 2) / 1000), etStamp(Date.UTC(2026, 10, 9, 5, 0) / 1000), etLabelYMD('2026-11-09', 485), wallStamp(etShift(Date.UTC(2026, 6, 1, 16, 0) / 1000), true), wallStamp(etShift(Date.UTC(2026, 10, 9, 5, 0) / 1000), true)],
    expect: ['Nov 9, 08:02 ET', 'Nov 9, 00:00 ET', 'Nov 9, 08:05 ET', 'Jul 1, 12:00 ET', 'Nov 9'],
  },
];
