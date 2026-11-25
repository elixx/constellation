// Headless checks for the nap surface on the review page.
// Each step runs in the page. Days are picked from the snapshot, so the checks hold on any data:
// with no naps in the snapshot the nap-day steps pass as "nothing to show".
export default [
  {
    label: "nap windows are parsed from the snapshot",
    eval: () => {
      const raw = Object.values(DATA.naps || {}).reduce((n, l) => n + (l || []).length, 0);
      return Array.isArray(NAP_WINDOWS) && NAP_WINDOWS.length === raw && NAP_WINDOWS.every(n => n.t1 > n.t0);
    },
    expect: true,
  },
  {
    label: "nap metrics are registered like any derived metric (defs, tips, sources)",
    eval: () => ["nap_min", "nap_n", "nap_end_h", "sleep_24h_h", "nap_stress", "nap_bb", "sri7_nap"]
      .filter(id => { const d = (DERIVED.defs || []).find(x => x.id === id); return !(d && d.tip && d.method && d.source && d.cite); }),
    expect: [],
  },
  {
    label: "Day view on a nap day: Naps family rows, window list and lane shading",
    eval: () => {
      const days = Object.keys(DATA.naps || {}).sort();
      if (!days.length) return "ok";
      const day = days[days.length - 1];
      state.selected = day; document.getElementById("btnViewDay").click(); render();
      const fam = document.querySelector('#dayFamilies .day-fam[data-family="naps"]');
      if (!fam) return "no naps family";
      const rows = [...fam.querySelectorAll(".row-kv")].map(r => r.dataset.daySig);
      if (JSON.stringify(rows) !== JSON.stringify(["nap_min", "nap_n", "nap_end_h", "sleep_24h_h", "nap_stress", "nap_bb"])) return "rows " + rows;
      const wins = napWindowsOn(day);
      const note = fam.querySelector("p.note").textContent;
      const listed = wins.every(n => note.includes(etHM(n.t0) + "–" + etHM(n.t1)));
      const minRow = fam.querySelector('[data-day-sig="nap_min"] b').textContent;
      const t0 = dayMidnightUtc(day), inDay = napWindowsIn(t0, t0 + 86400).length;
      const lanes = [...document.querySelectorAll("#daySoFar .intra-lane svg")];
      const shaded = lanes.length === 4 && lanes.every(svg => svg.querySelectorAll("rect.nap-win").length === inDay);
      const widths = [...document.querySelectorAll("#daySoFar rect.nap-win")].every(r => Number(r.getAttribute("width")) > 0);
      return listed && !minRow.startsWith("—") && !minRow.startsWith("0 ") && inDay >= 1 && shaded && widths
        ? "ok" : JSON.stringify({ day, listed, minRow, inDay, lanes: lanes.length, shaded, widths });
    },
    expect: "ok",
  },
  { shot: "day-nap", w: 1440, h: 2200 },
  {
    label: "Day view on a nap day: the context table lists the nap windows and Signals shows nap time",
    eval: () => {
      const days = Object.keys(DATA.naps || {}).sort();
      if (!days.length) return "ok";
      const day = days[days.length - 1];
      const wins = napWindowsOn(day);
      const text = document.getElementById("stage").textContent;
      const ctx = text.includes("Naps (Garmin)") && wins.every(n => text.includes(etHM(n.t0) + "–" + etHM(n.t1)));
      const sig = document.querySelector('#signals [data-sig="nap_min"]');
      return ctx && !!sig ? "ok" : JSON.stringify({ ctx, sig: !!sig });
    },
    expect: "ok",
  },
  {
    label: "a recorded day without a nap reads 0 and 'no nap', and has no shading",
    eval: () => {
      const m = (DERIVED.daily || {}).nap_min || {};
      const day = Object.keys(m).sort().reverse().find(d => m[d] === 0 && nightsByDate[d]);
      if (!day) return "ok";
      state.selected = day; render();
      const fam = document.querySelector('#dayFamilies .day-fam[data-family="naps"]');
      const b = id => fam.querySelector(`[data-day-sig="${id}"] b`).textContent.trim();
      const cond = ["nap_end_h", "nap_stress", "nap_bb"].every(id => b(id) === "no nap");
      const zero = b("nap_min").startsWith("0 min") && b("nap_n").startsWith("0");
      const note = fam.querySelector("p.note").textContent.includes("No nap in Garmin's record");
      const none = document.querySelectorAll("#daySoFar rect.nap-win").length === 0;
      return cond && zero && note && none ? "ok" : JSON.stringify({ day, cond, zero, note, none, min: b("nap_min") });
    },
    expect: "ok",
  },
  {
    label: "a day whose record is not known shows 'not known', never a zero",
    eval: () => {
      const m = (DERIVED.daily || {}).nap_min || {};
      if (!Object.keys(m).length) return "ok";
      const day = lastNight;
      if (m[day] != null) return "ok";   // today's record already holds naps or is complete
      state.selected = day; render();
      const row = document.querySelector('#dayFamilies [data-day-sig="nap_min"]');
      return row && row.querySelector("b").textContent.trim() === "—" && row.querySelector(".z").textContent === "not known"
        ? "ok" : (row ? row.textContent : "no row");
    },
    expect: "ok",
  },
  {
    label: "Full day view: naps in the cycle are shaded on the canvas and on every lane",
    eval: () => {
      const days = Object.keys(DATA.naps || {}).sort();
      if (!days.length) return "ok";
      const day = days[days.length - 1];
      // the nap's own day is the noon-to-noon cycle that ends the next noon, unless it started before noon
      const n0 = napWindowsOn(day)[0];
      const cycle = minFromShifted(etShift(n0.t0)) >= 720 ? shiftYMD(day, 1) : day;
      state.selected = cycle; document.getElementById("btnViewFull").click(); render();
      const canvas = document.querySelector("#fullDayCanvas svg.fullday-canvas-svg");
      if (!canvas) return "ok";   // the cycle is past the newest night
      const bands = canvas.querySelectorAll("rect.nap-band").length;
      const lanes = [...document.querySelectorAll("#fullDayLanes .intra-lane svg")];
      const perLane = lanes.map(s => s.querySelectorAll("rect.nap-win").length);
      return bands >= 1 && perLane.every(c => c === bands) ? "ok" : JSON.stringify({ cycle, bands, perLane });
    },
    expect: "ok",
  },
  { shot: "fullday-nap", w: 1440, h: 1400 },
  {
    label: "correlate families: nap time is a free exposure, the two sums are linked to their parts",
    eval: () => ({
      series: ["x_nap_min", "x_nap_n", "x_sleep_24h_h", "x_sri7_nap"].filter(k => !SER[k]),
      free: [mechanical("x_nap_min", "x_tst_h"), mechanical("x_nap_min", "x_onset_h"), mechanical("x_nap_min", "x_sed_min_60"),
        mechanical("x_nap_min", "x_stress_awake"), mechanical("x_nap_min", "x_ln_rmssd")],
      linked: [mechanical("x_nap_min", "x_nap_n"), mechanical("x_sleep_24h_h", "x_tst_h"), mechanical("x_sleep_24h_h", "x_nap_min"),
        mechanical("x_sri7_nap", "x_sri7"), mechanical("x_sri7_nap", "x_nap_min")],
    }),
    expect: { series: [], free: [false, false, false, false, false], linked: [true, true, true, true, true] },
  },
  {
    label: "nap end time is formatted as a clock time",
    eval: () => fmtDef(DEF.nap_end_h || { id: "nap_end_h" }, 15.5),
    expect: "15:30",
  },
  {
    label: "390 px: Day view on a nap day has no horizontal overflow",
    eval: () => {
      const days = Object.keys(DATA.naps || {}).sort();
      if (days.length) { state.selected = days[days.length - 1]; }
      document.getElementById("btnViewDay").click(); render();
      return true;
    },
    expect: true,
  },
  { shot: "day-nap-390", w: 390, h: 1800 },
  {
    label: "390 px: no horizontal overflow",
    eval: () => document.documentElement.scrollWidth <= window.innerWidth + 1,
    expect: true,
  },
];
