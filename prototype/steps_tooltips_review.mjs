export default [
  {
    label: "review tooltips",
    eval: () => { const sig=[...document.querySelectorAll('#signals .row-kv[title]')]; const scan=[...document.querySelectorAll('.scan th[title]')]; const rows=[...document.querySelectorAll('.scan td[title]')]; const sel=[...document.querySelectorAll('.ctl select[title]')]; const ctl=[...document.querySelectorAll('.toolbar [title], .toolbar label[title]')]; return { sigWithTip: sig.filter(e=>e.title.length>10).length, scanHeaders: scan.length, scanRowsTipped: rows.filter(e=>e.title.length>10).length, correlateSelects: sel.length, toolbarTitled: ctl.length, sampleSig: (document.querySelector('#signals .row-kv[title]')||{}).title, sampleTh: (document.querySelector('.scan th[title]')||{}).title }; },
    truthy: true,
  },
  {
    // The GI kind carries the Bristol scale. bowel_movement is a legacy kind: editable, not offered for new entries.
    label: "event form: GI kind",
    eval: () => ((document.querySelector('#kinds [data-kind="gi_symptom"]').click(), true)),
    expect: true,
    after: 300,
  },
  {
    label: "GI form tooltips: symptom chips and Bristol scale",
    eval: () => {
      const kick = [...document.querySelectorAll('.kicker[title]')].map(k => [k.textContent.trim(), k.title]);
      const has = (name, text) => kick.some(([n, t]) => n.startsWith(name) && t.includes(text));
      const seg = document.querySelector('#gbristol');
      return { symptoms: has('Symptoms', 'Presence chips'), bristol: has('Bristol', 'Bristol stool scale'),
        bristolButtons: seg ? seg.querySelectorAll('button').length : 0,
        bristolKicker: !!seg && !!seg.previousElementSibling && /Bristol stool scale/.test(seg.previousElementSibling.title || '') };
    },
    expect: { symptoms: true, bristol: true, bristolButtons: 7, bristolKicker: true },
  },
  {
    label: "symptom scale tooltips",
    eval: () => ((document.querySelector('[data-kind="symptom"]').click(), true)),
    expect: true,
    after: 300,
  },
  {
    label: "energy kicker title",
    eval: () => { const k=document.querySelector('[data-scale="energy"]'); return { title: k ? k.previousElementSibling.title : null, keys: [...document.querySelectorAll('.scale')].map(s=>s.dataset.scale) }; },
    truthy: true,
  },
  {
    label: "new daytime metrics tooltips + signals + scan exclusions",
    eval: () => { const ids=['sed_bouts_60','sed_min_60','sed_bouts_120','sed_min_120','sed_bouts_180','sed_min_180','hr_rec_n','hr_rec_med','hr_rec_p90','hr_rec_max','hr_wake','hr_morn_pk_m','hr_morn_rng','hr_morn_sd']; state.selected='2026-11-03'; state.sigAll=true; render(); const okSig = ids.every(id => { const el = document.querySelector(`#signals .row-kv[data-sig="${id}"]`); return el && el.title && el.title.length > 15 && el.textContent.includes('28d med'); }); const okSer = ids.every(id => SER['x_'+id] && SER['x_'+id].tip.length > 15); const sSed = scan('x_longest_sed_h','anom','all').rows.some(r => r.x.startsWith('x_sed_')); const sDip = scan('x_hr_dip','anom','all').rows.some(r => r.x.startsWith('x_hr_morn_') || r.x === 'x_hr_wake' || r.x.startsWith('x_hr_rec_')); state.sigAll=false; render(); return okSig && okSer && !sSed && !sDip; },
    expect: true,
  },
  {
    label: "prep Day view linked hover target",
    eval: () => { state.selected = shiftYMD(lastNight, -1); setView("day"); document.getElementById("daySoFar")?.scrollIntoView({ block: "center" }); return true; },
    expect: true,
  },
  {
    label: "real mouse hover Day heart_rate lane",
    hover: "(() => { const svg = document.querySelector('#daySoFar .intra-lane[data-intra=\"heart_rate\"] svg.intra-svg'); const reg = LANE_HOVER[svg.dataset.hover]; const s = reg.samples[Math.floor(reg.samples.length / 2)]; const r = svg.getBoundingClientRect(); window.__anchorT45 = s.t; return { x: r.left + (s.x / reg.viewW) * r.width, y: r.top + r.height / 2 }; })()",
    after: 150,
  },
  {
    label: "Day view desktop hover shows #laneTip + 3 sibling tips & aligned crosshairs",
    eval: () => {
      const t = window.__anchorT45;
      const tips = [...document.querySelectorAll(".lane-tip.on")];
      const lanesOk = ["heart_rate", "stress", "body_battery", "steps"].every(k => {
        const svg = document.querySelector(`#daySoFar .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        const ln = svg && svg.querySelector("line.crosshair-line.on");
        const tip = svg && document.querySelector(`.lane-tip.on[data-tip-for="${svg.dataset.hover}"]`);
        if (!reg || !ln || !tip) return false;
        const expX = reg.padX + ((t - reg.t0) / (reg.t1 - reg.t0)) * reg.plotW;
        return Math.abs(Number(ln.getAttribute("x1")) - expX) < 0.2 && /, \d{2}:\d{2} ET/.test(tip.innerText);
      });
      return { tipCount: tips.length, primaryOk: document.getElementById("laneTip")?.dataset.tipFor === `day:heart_rate:${state.selected}`, lanesOk, overflow: document.documentElement.scrollWidth > innerWidth };
    },
    expect: { tipCount: 4, primaryOk: true, lanesOk: true, overflow: false },
  },
  { shot: "hover-day", w: 1440, h: 900, settle: 200 },
  {
    label: "mouse off clears Day hover",
    hover: "({ x: 2, y: 2 })",
    after: 100,
  },
  {
    label: "verify hover cleared after moving off",
    eval: () => document.querySelectorAll(".lane-tip.on").length === 0 && document.querySelectorAll("line.crosshair-line.on").length === 0,
    expect: true,
  },
  {
    label: "prep Night view linked hover target",
    eval: () => { state.selected = lastNight; setView("night"); document.getElementById("stage")?.scrollIntoView({ block: "start" }); return true; },
    expect: true,
  },
  {
    label: "real mouse hover Night Hypnogram off-center segment",
    hover: "(() => { const svg = document.querySelector('svg.hypno'); const reg = LANE_HOVER[svg.dataset.hover]; const seg = reg.segments.find(sg => Math.abs(((sg.t0 + sg.t1) / 2 - reg.t0) / (reg.t1 - reg.t0) - 0.5) > 0.15) || reg.segments[0]; const tMid = (seg.t0 + seg.t1) / 2; window.__hypSeg45 = { tMid, stage: NIGHT_STAGE_NAMES[seg.stage] || seg.stage, dur: stageDurationText(seg.durSec), hFrac: (tMid - reg.t0) / (reg.t1 - reg.t0) }; const r = svg.getBoundingClientRect(); return { x: r.left + window.__hypSeg45.hFrac * r.width, y: r.top + r.height / 2 }; })()",
    after: 150,
  },
  {
    label: "Night view Hypnogram hover aligns lanes via true UTC timestamp & shows phase/duration/ET",
    eval: () => {
      const h = window.__hypSeg45;
      const pt = document.getElementById("laneTip");
      const ptText = pt ? pt.innerText.replace(/\s+/g, " ").trim() : "";
      const hypOk = !!pt && pt.classList.contains("on") && pt.dataset.tipFor === `hypno:${lastNight}` && ptText.includes(h.stage) && ptText.includes(h.dur) && /, \d{2}:\d{2} ET/.test(ptText);
      const hLn = document.querySelector("svg.hypno line.crosshair-line.on");
      const hCrossOk = !!hLn && Math.abs(Number(hLn.getAttribute("x1")) - h.hFrac * 100) < 0.25;
      const lanes = [...document.querySelectorAll("#nightLanes svg.intra-svg")];
      const lanesOk = lanes.length > 0 && lanes.every(ns => {
        const nr = LANE_HOVER[ns.dataset.hover];
        const ln = ns.querySelector("line.crosshair-line.on");
        const st = document.querySelector(`.lane-tip-sync.on[data-tip-for="${ns.dataset.hover}"]`);
        if (!nr || !ln || !st) return false;
        const expX = nr.padX + ((h.tMid - nr.t0) / (nr.t1 - nr.t0)) * nr.plotW;
        const naiveX = nr.padX + h.hFrac * nr.plotW;
        return Math.abs(Number(ln.getAttribute("x1")) - expX) < 0.25 && (nr.t0 >= LANE_HOVER[`hypno:${lastNight}`].t0 || Math.abs(h.hFrac - 0.5) <= 0.15 || Math.abs(expX - naiveX) > 1.0);
      });
      return hypOk && hCrossOk && lanesOk;
    },
    expect: true,
  },
  { shot: "hover-night-hypno", w: 1440, h: 900, settle: 200 },
  {
    label: "prep Full day view linked hover target",
    eval: () => { state.selected = shiftYMD(lastNight, -1); setView("fullday"); document.getElementById("fullDayCanvas")?.scrollIntoView({ block: "start" }); return true; },
    expect: true,
  },
  {
    label: "real mouse hover Full day night band",
    hover: "(() => { const svg = document.querySelector('#fullDayCanvas svg.fullday-canvas-svg'); const reg = LANE_HOVER[svg.dataset.hover]; const seg = reg.segments.filter(sg => sg.durSec >= 600).reduce((a, b) => (!a || b.durSec > a.durSec ? b : a), null) || reg.segments.reduce((a, b) => (!a || b.durSec > a.durSec ? b : a)); const ft = (seg.t0 + seg.t1) / 2; window.__fdSeg45 = { ft, stage: NIGHT_STAGE_NAMES[seg.stage] || seg.stage, dur: stageDurationText(seg.durSec) }; const fx = reg.padX + ((ft - reg.t0) / (reg.t1 - reg.t0)) * reg.plotW; const r = svg.getBoundingClientRect(); return { x: r.left + (fx / reg.viewW) * r.width, y: r.top + r.height / 2 }; })()",
    after: 150,
  },
  {
    label: "Full day night band hover shows phase/duration/ET & anchors all 4 lanes",
    eval: () => {
      const f = window.__fdSeg45;
      const pt = document.getElementById("laneTip");
      const ptText = pt ? pt.innerText.replace(/\s+/g, " ").trim() : "";
      const canvasOk = !!pt && pt.classList.contains("on") && ptText.includes(f.stage) && ptText.includes(f.dur) && /, \d{2}:\d{2} ET/.test(ptText);
      const lanesOk = ["heart_rate", "stress", "body_battery", "steps"].every(k => {
        const svg = document.querySelector(`#fullDayLanes .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        const ln = svg && svg.querySelector("line.crosshair-line.on");
        const st = svg && document.querySelector(`.lane-tip-sync.on[data-tip-for="${svg.dataset.hover}"]`);
        if (!reg || !ln || !st) return false;
        const expX = reg.padX + ((f.ft - reg.t0) / (reg.t1 - reg.t0)) * reg.plotW;
        return Math.abs(Number(ln.getAttribute("x1")) - expX) < 0.4;
      });
      return canvasOk && lanesOk;
    },
    expect: true,
  },
  { shot: "hover-fullday-band", w: 1440, h: 900, settle: 200 },
  {
    label: "real mouse hover Full day outside sleep window shows Daytime status + anchors lanes",
    hover: "(() => { const svg = document.querySelector('#fullDayCanvas svg.fullday-canvas-svg'); const reg = LANE_HOVER[svg.dataset.hover]; const dt = reg.t0 + 2 * 3600; window.__fdDayT45 = dt; const fx = reg.padX + ((dt - reg.t0) / (reg.t1 - reg.t0)) * reg.plotW; const r = svg.getBoundingClientRect(); return { x: r.left + (fx / reg.viewW) * r.width, y: r.top + r.height / 2 }; })()",
    after: 150,
  },
  {
    label: "Full day daytime hover anchors lanes cleanly",
    eval: () => {
      const dt = window.__fdDayT45;
      const pt = document.getElementById("laneTip");
      const txt = pt ? pt.innerText.replace(/\s+/g, " ").trim() : "";
      const ok = !!pt && pt.classList.contains("on") && /Daytime/.test(txt) && /, \d{2}:\d{2} ET/.test(txt) && document.querySelectorAll("#fullDayLanes line.crosshair-line.on").length === 4;
      clearLaneHover();
      return ok && Number.isFinite(dt);
    },
    expect: true,
  },
];
