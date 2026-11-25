// Headless checks for the diagnostic flags on the chart page: a flag level about the data,
// with its own toggle, on by default. The night is picked from the snapshot; without one the steps
// pass as "ok", nothing to show.
const NIGHT = `(() => { const fl = DX.flags || {}, days = Object.keys(fl).filter(d => fl[d].some(f => f.level === "diag")).sort(); return days.length ? days[days.length - 1] : null; })()`;
// Every marker on the chart: date markers sit on the host line where it has a point, else on the bottom lane.
const MARKS = `(() => [...new Set([...Object.values(seriesMap), ...studySeries, markerLane].filter(Boolean))].flatMap(s => { try { return s.markers(); } catch { return []; } }))()`;
const DIAG = `${MARKS}.filter(m => m.shape === "square" && m.color === "#6f93ad")`;
const SAVED = `JSON.parse(localStorage.getItem("constellation.chart.ui.v1") || "{}")`;
const BTN = `document.querySelector('[data-tg="showDiag"]')`;

export default [
  { label: "boot", until: () => typeof chart !== "undefined" && !!chart && Object.keys(seriesMap).length > 0, timeout: 20000 },
  {
    label: "diagnostic: the toggle is on by default, after Flags and Context",
    eval: `(() => { const b = ${BTN}; return { savedOff: ${SAVED}.showDiag === false, state: state.showDiag, on: !!b && b.classList.contains("on"), label: b && b.textContent, toggles: [...document.querySelectorAll("[data-tg]")].map(x => x.dataset.tg) }; })()`,
    expect: { savedOff: false, state: true, on: true, label: "Diagnostic", toggles: ["showFlags", "showCtx", "showDiag"] },
  },
  {
    label: "diagnostic: a night with a gap before sleep carries a square marker named after its flag",
    eval: `(() => {
      const night = ${NIGHT};
      if (!night) return "ok";
      window.__diag = { range: state.range, active: [...state.active], source: state.source, flags: state.showFlags, ctx: state.showCtx };
      state.view = null; state.selDate = null; state.navDate = night; state.range = "1M"; state.active = new Set(["hrv"]); state.source = "hrv";
      state.showFlags = true; state.showCtx = false; state.showDiag = true; render();
      // markers are drawn for the window and one span beyond it on each side, like the lines
      const w = loadWindow(), fl = DX.flags;
      const want = Object.keys(fl).filter(d => dayUnix(d) >= w.from && dayUnix(d) <= w.to).flatMap(d => fl[d].filter(f => f.level === "diag").map(f => [dayUnix(d), f.id])).sort();
      const got = ${DIAG}.map(m => [m.time, m.text]).sort();
      window.__diag.others = ${MARKS}.length - got.length;
      return want.length >= 1 && JSON.stringify(got) === JSON.stringify(want) && got.some(m => m[0] === dayUnix(night) && m[1] === "no_stress")
        ? "ok" : JSON.stringify({ night, want, got });
    })()`,
    expect: "ok",
    after: 400,
  },
  { shot: "diag-on", w: 1440, h: 900 },
  {
    label: "diagnostic: the card of that night lists the flag in the diagnostic style",
    eval: `(() => {
      const night = ${NIGHT};
      if (!night) return "ok";
      state.selDate = night; renderOps();
      const want = DX.flags[night].filter(f => f.level === "diag").map(f => f.text);
      const got = [...document.querySelectorAll("#defslot .flag.diag")].map(e => e.textContent);
      return JSON.stringify(got) === JSON.stringify(want) ? "ok" : JSON.stringify({ night, want, got });
    })()`,
    expect: "ok",
  },
  {
    label: "diagnostic: switching it off removes these markers, leaves the others, and is remembered",
    eval: `(() => {
      if (!${NIGHT}) return "ok";
      ${BTN}.click();
      const facts = { state: state.showDiag, on: ${BTN}.classList.contains("on"), saved: ${SAVED}.showDiag, diag: ${DIAG}.length, othersKept: ${MARKS}.length === window.__diag.others };
      return facts.state === false && !facts.on && facts.saved === false && facts.diag === 0 && facts.othersKept ? "ok" : JSON.stringify(facts);
    })()`,
    expect: "ok",
    after: 300,
  },
  {
    label: "diagnostic: Context and Flags do not bring them back",
    eval: `(() => {
      if (!${NIGHT}) return "ok";
      state.showCtx = true; render(); const withCtx = ${DIAG}.length;
      state.showCtx = false; state.showFlags = false; render(); const noFlags = ${MARKS}.filter(m => m.shape !== "square" || m.color === "#6f93ad").length;
      state.showFlags = true; render();
      return withCtx === 0 && ${DIAG}.length === 0 ? "ok" : JSON.stringify({ withCtx, noFlags });
    })()`,
    expect: "ok",
  },
  {
    label: "diagnostic: switching it on brings the markers back",
    eval: `(() => {
      if (!${NIGHT}) return "ok";
      ${BTN}.click();
      const facts = { state: state.showDiag, on: ${BTN}.classList.contains("on"), saved: ${SAVED}.showDiag, diag: ${DIAG}.length, total: ${MARKS}.length - window.__diag.others };
      return facts.state === true && facts.on && facts.saved === true && facts.diag >= 1 && facts.total === facts.diag ? "ok" : JSON.stringify(facts);
    })()`,
    expect: "ok",
    after: 300,
  },
  {
    label: "diagnostic: with Flags off there are none, whatever the diagnostic toggle says",
    eval: `(() => {
      if (!${NIGHT}) return "ok";
      state.showFlags = false; render(); const off = ${DIAG}.length;
      state.showFlags = true; render();
      return off === 0 && ${DIAG}.length >= 1 ? "ok" : JSON.stringify({ off, on: ${DIAG}.length });
    })()`,
    expect: "ok",
  },
  {
    label: "diagnostic: on a multi-year window they are left out, as warn flags are",
    eval: `(() => {
      if (!${NIGHT}) return "ok";
      state.navDate = null; state.range = "ALL"; render();
      const w = visibleWindow(), long = w.to - w.from > 400 * 86400, n = ${DIAG}.length;
      return !long || n === 0 ? "ok" : JSON.stringify({ long, n });
    })()`,
    expect: "ok",
    after: 300,
  },
  {
    label: "diagnostic: zoomed in, a pre-sleep gap draws as a bar covering its stretch of the evening",
    eval: `(() => {
      const night = ${NIGHT};
      if (!night) return "ok";
      const n = nightByDate[night] || null, fl = (DX.flags[night] || []).filter(f => f.gaps && f.gaps.length);
      if (!n || !fl.length) return "ok";
      state.view = null; state.selDate = null; state.navDate = night; state.range = "7D";
      state.showFlags = true; state.showDiag = true; render();
      const eve = ChartMarkers.eveningYmd(n.start_ts, n.timezone_offset_hours);
      const bar = (f, g) => [f.level, f.id, ChartMarkers.wallUnix(eve, g.from), ChartMarkers.wallUnix(eve, g.to)];
      const wantNight = fl.filter(f => !(f.level === "diag" && !state.showDiag)).flatMap(f => f.gaps.map(g => bar(f, g))).sort();
      const spans = window.__spans || [];
      const gotNight = spans.filter(s => s.night === night).map(s => [s.level, s.id, s.from, s.to]).sort();
      // every bar on the chart belongs to a real gap of its own night, wherever the window ends
      const eveOf = d => { const x = nightByDate[d]; return x ? ChartMarkers.eveningYmd(x.start_ts, x.timezone_offset_hours) : null; };
      const real = s => (DX.flags[s.night] || []).some(f => f.level === s.level && f.id === s.id
        && f.gaps.some(g => s.from === ChartMarkers.wallUnix(eveOf(s.night), g.from) && s.to === ChartMarkers.wallUnix(eveOf(s.night), g.to)));
      window.__zoom = { night, bars: spans.length };
      return wantNight.length >= 1 && JSON.stringify(gotNight) === JSON.stringify(wantNight) && spans.every(real)
        ? "ok" : JSON.stringify({ night, wantNight, gotNight, bars: spans.filter(s => !real(s)) });
    })()`,
    expect: "ok",
    after: 600,
  },
  { shot: "diag-zoom", w: 1440, h: 900 },
  {
    label: "diagnostic: zoomed in, a day-level flag keeps its marker on the night's day bucket",
    eval: `(() => {
      const night = ${NIGHT};
      if (!night || !window.__zoom) return "ok";
      const want = (DX.flags[night] || []).filter(f => !f.gaps && f.level !== "ctx").map(f => f.id).sort();
      if (!want.length) return "ok";
      const got = ${MARKS}.filter(m => m.time === dayUnix(night)).map(m => m.text).sort();
      return JSON.stringify(got) === JSON.stringify(want) ? "ok" : JSON.stringify({ night, want, got, at: dayUnix(night), all: ${MARKS}.length });
    })()`,
    expect: "ok",
  },
  {
    label: "diagnostic: switching it off takes the bars away and leaves the day-level markers",
    eval: `(() => {
      const night = ${NIGHT};
      if (!night || !window.__zoom) return "ok";
      const dayLevel = (DX.flags[night] || []).some(f => !f.gaps && f.level !== "ctx");
      ${BTN}.click();
      const bars = (window.__spans || []).filter(s => s.night === night).length;
      const kept = ${MARKS}.filter(m => m.time === dayUnix(night)).map(m => m.text);
      const back = (${BTN}.click(), (window.__spans || []).filter(s => s.night === night).length);
      window.__zoom = null;
      return bars === 0 && (!dayLevel || kept.length >= 1) && back >= 1 ? "ok" : JSON.stringify({ night, bars, kept, back });
    })()`,
    expect: "ok",
    after: 300,
  },
  {
    label: "diagnostic: put the page back as the steps found it",
    eval: `(() => {
      const k = window.__diag;
      if (k) { state.range = k.range; state.active = new Set(k.active); state.source = k.source; state.showFlags = k.flags; state.showCtx = k.ctx; }
      state.showDiag = true; state.navDate = null; state.selDate = null; state.view = null; persist(); render();
      return { diag: state.showDiag, saved: ${SAVED}.showDiag };
    })()`,
    expect: { diag: true, saved: true },
  },
];
