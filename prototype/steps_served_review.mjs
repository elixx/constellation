// Served review page: run by verify_served.py against the API, not file://.
// Checks on-demand intraday: the latest day's 28-day baseline pool, a day 20 back in the Day and Full
// day views with ET hover labels, and stepping back through the whole rail without a reload.
const LANES = ["heart_rate", "stress", "body_battery", "steps"];

export default [
  {
    label: "page data came from the API and the page scripts ran",
    until: () => document.documentElement.dataset.ready === "1" && typeof render === "function" && !!document.querySelector("#rail *"),
    timeout: 30000,
  },
  {
    label: "served mode: intraday window from the store (8 days at first paint)",
    eval: () => { window.__noReload = 1; return window.CONSTELLATION_SERVED === true && DATA.intra_window.source === "store" && INTRA_LOADED.size >= 8; },
    expect: true,
  },
  {
    label: "the latest day's 28-day baseline pool is fetched in the background",
    until: () => INTRA_LOADED.has(shiftYMD(lastNight, -28)) && !intraPending,
    timeout: 30000,
  },
  {
    label: "Day view, 20 days back: select the day",
    eval: () => { setView("day"); const target = shiftYMD(lastNight, -20); const d = visibleDates().find(x => x <= target); state.selected = d; render(); return !!d; },
    expect: true,
  },
  {
    label: "Day view, 20 days back: all four lanes have samples and a 20+ day baseline pool",
    until: () => {
      const p = document.getElementById("daySoFar");
      if (!p || p.dataset.date !== state.selected) return false;
      return ["heart_rate", "stress", "body_battery", "steps"].every(k => {
        const el = p.querySelector(`.intra-lane[data-intra="${k}"]`);
        return el && Number(el.dataset.pts) > 0 && Number(el.dataset.bandDays) >= 20
          && (el.querySelector("path.intra-line")?.getAttribute("d") || "").length > 20
          && (el.querySelector("path.band-area")?.getAttribute("d") || "").length > 20;
      });
    },
    timeout: 30000,
  },
  {
    label: "Day view, 20 days back: no 7-day-window wording",
    eval: () => { const t = document.getElementById("stage").textContent; return !t.includes("7-day") && !t.includes("7d intraday") && !t.includes("Loading intraday"); },
    expect: true,
  },
  {
    label: "Day view, 20 days back: lane hover shows value and the day's ET time",
    eval: () => {
      const [, mo, d] = state.selected.split("-").map(Number);
      const dayLabel = `${MON_SHORT[mo - 1]} ${d},`;
      return ["heart_rate", "stress", "body_battery", "steps"].map(k => {
        const svg = document.querySelector(`#daySoFar .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        if (!reg || !reg.samples.length) return k + ": no samples";
        const s = reg.samples[Math.floor(reg.samples.length / 2)];
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + s.x * r.width / 240, clientY: r.top + 8, bubbles: true }));
        const t = document.getElementById("laneTip");
        const text = t ? t.innerText.replace(/\s+/g, " ").trim() : "";
        const linked = ["heart_rate", "stress", "body_battery", "steps"].every(ok => {
          const sSvg = document.querySelector(`#daySoFar .intra-lane[data-intra="${ok}"] svg.intra-svg`);
          const sReg = sSvg && LANE_HOVER[sSvg.dataset.hover];
          const ln = sSvg && sSvg.querySelector("line.crosshair-line.on");
          const tip = sSvg && document.querySelector(`.lane-tip.on[data-tip-for="${sSvg.dataset.hover}"]`);
          if (!sReg || !ln || !tip) return false;
          const expX = sReg.padX + ((s.t - sReg.t0) / (sReg.t1 - sReg.t0)) * sReg.plotW;
          return Math.abs(Number(ln.getAttribute("x1")) - expX) < 0.2;
        });
        const ok = t && t.classList.contains("on") && text.includes(s.value) && text.includes(dayLabel) && /, \d{2}:\d{2} ET/.test(text) && linked;
        return ok ? true : k + ": " + text + " linked=" + linked;
      }).every(x => x === true) && (clearLaneHover(), true);
    },
    expect: true,
  },
  { shot: "day-20-back" },
  {
    label: "Full day view, 20 days back: all four noon-to-noon lanes have samples",
    eval: () => { setView("fullday"); return state.view; },
    expect: "fullday",
  },
  {
    label: "Full day lanes populated",
    until: () => ["heart_rate", "stress", "body_battery", "steps"].every(k => {
      const el = document.querySelector(`#fullDayLanes .intra-lane[data-intra="${k}"]`);
      return el && Number(el.dataset.pts) > 0 && Number(el.dataset.bandDays) >= 20 && !!el.querySelector("svg.intra-svg");
    }),
    timeout: 30000,
  },
  {
    label: "Full day lane hover shows value and ET time",
    eval: () => {
      const lanesOk = ["heart_rate", "stress", "body_battery", "steps"].every(k => {
        const svg = document.querySelector(`#fullDayLanes .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        if (!reg || !reg.samples.length) return false;
        const s = reg.samples[Math.floor(reg.samples.length / 2)];
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + s.x * r.width / 240, clientY: r.top + 8, bubbles: true }));
        const t = document.getElementById("laneTip");
        const text = t ? t.innerText.replace(/\s+/g, " ").trim() : "";
        const cSvg = document.querySelector("#fullDayCanvas svg.fullday-canvas-svg");
        const cCross = cSvg && cSvg.querySelector("line.crosshair-line.on");
        return t.classList.contains("on") && text.includes(s.value) && /, \d{2}:\d{2} ET/.test(text) && !!cCross;
      });
      const cSvg = document.querySelector("#fullDayCanvas svg.fullday-canvas-svg");
      const cReg = cSvg && LANE_HOVER[cSvg.dataset.hover];
      const segs = (cReg && cReg.segments) || [];
      const seg = segs.filter(sg => sg.durSec >= 600).sort((a, b) => b.durSec - a.durSec)[0] || segs.reduce((a, b) => (!a || b.durSec > a.durSec ? b : a), null);
      if (!seg) return "no fullday segment";
      document.getElementById("fullDayCanvas")?.scrollIntoView({ block: "start" });
      const ft = (seg.t0 + seg.t1) / 2;
      const cr = cSvg.getBoundingClientRect();
      const fx = cReg.padX + ((ft - cReg.t0) / (cReg.t1 - cReg.t0)) * cReg.plotW;
      cSvg.dispatchEvent(new PointerEvent("pointermove", { clientX: cr.left + (fx / cReg.viewW) * cr.width, clientY: cr.top + cr.height / 2, bubbles: true }));
      const ct = document.getElementById("laneTip");
      const ctText = ct ? ct.innerText.replace(/\s+/g, " ").trim() : "";
      const bandChecks = ["heart_rate", "stress", "body_battery", "steps"].map(k => {
        const ls = document.querySelector(`#fullDayLanes .intra-lane[data-intra="${k}"] svg.intra-svg`);
        const lr = ls && LANE_HOVER[ls.dataset.hover];
        const ln = ls && ls.querySelector("line.crosshair-line.on");
        const tip = ls && document.querySelector(`.lane-tip.on[data-tip-for="${ls.dataset.hover}"]`);
        if (!lr || !ln || !tip) return `${k}:missing(lr=${!!lr},ln=${!!ln},tip=${!!tip})`;
        const expX = lr.padX + ((ft - lr.t0) / (lr.t1 - lr.t0)) * lr.plotW;
        const dx = Math.abs(Number(ln.getAttribute("x1")) - expX);
        return dx < 0.4 ? true : `${k}:dx=${dx.toFixed(2)}`;
      });
      const bandOk = !!ct && ct.classList.contains("on") && ctText.includes(NIGHT_STAGE_NAMES[seg.stage] || seg.stage) && ctText.includes(stageDurationText(seg.durSec)) && /, \d{2}:\d{2} ET/.test(ctText) && bandChecks.every(x => x === true);
      const err = bandOk ? true : { lanesOk, ctText, wantStage: NIGHT_STAGE_NAMES[seg.stage] || seg.stage, wantDur: stageDurationText(seg.durSec), bandChecks };
      clearLaneHover();
      return lanesOk && bandOk ? true : err;
    },
    expect: true,
  },
  {
    label: "Full day, 20 days back: the night band shows sleep stages",
    eval: () => document.querySelectorAll("#fullDayCanvas .night-band.stages rect.hypno-stage").length > 5,
    expect: true,
  },
  { shot: "fullday-20-back" },
  {
    label: "Night view, 20 days back: the hypnogram is drawn from store stages",
    eval: () => {
      setView("night");
      const night = nightsByDate[state.selected];
      const stages = (DATA.stages || {})[String(night && night.sleep_id)] || [];
      const svg = document.querySelector("svg.hypno");
      return { source: DATA.stages_source, stages: stages.length > 5, bars: !!svg && svg.querySelectorAll("rect").length === stages.length,
               noOldNote: !document.getElementById("stage").textContent.includes("only last 14 nights") };
    },
    expect: { source: "store", stages: true, bars: true, noOldNote: true },
  },
  {
    label: "Night view: every night in the 90-night range has a stage timeline",
    eval: () => (DATA.nights || []).filter(n => !((DATA.stages || {})[String(n.sleep_id)] || []).length).map(n => n.calendar_date),
    expect: [],
  },
  { shot: "night-20-back" },
  {
    label: "Night view, 20 days back: overnight lanes have samples, bands from 3+ prior nights, and the stage strip",
    until: () => {
      const p = document.getElementById("nightLanes");
      if (!p || p.dataset.date !== state.selected || intraPending) return false;
      return ["heart_rate", "stress", "hrv", "respiration"].every(k => {
        const el = p.querySelector(`.intra-lane[data-night="${k}"]`);
        return el && Number(el.dataset.pts) > 0 && Number(el.dataset.bandNights) >= 3 && Number(el.dataset.bandSlots) > 0
          && (el.querySelector("path.intra-line")?.getAttribute("d") || "").length > 20
          && (el.querySelector("path.band-area")?.getAttribute("d") || "").length > 20
          && el.querySelectorAll("rect.night-stage").length > 3;
      });
    },
    timeout: 30000,
  },
  {
    label: "Night lane hover shows value, ET time and the sleep stage",
    eval: () => {
      const lanesOk = ["heart_rate", "stress", "hrv", "respiration"].map(k => {
        const svg = document.querySelector(`#nightLanes .intra-lane[data-night="${k}"] svg.intra-svg`);
        const reg = svg && LANE_HOVER[svg.dataset.hover];
        if (!reg || !reg.samples.length) return k + ": no samples";
        const s = reg.samples[Math.floor(reg.samples.length / 2)];
        const r = svg.getBoundingClientRect();
        svg.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + s.x * r.width / 240, clientY: r.top + 8, bubbles: true }));
        const t = document.getElementById("laneTip");
        const text = t ? t.innerText.replace(/\s+/g, " ").trim() : "";
        return t.classList.contains("on") && text.includes(s.value) && /, \d{2}:\d{2} ET/.test(text) && /(Deep|Light|REM) sleep|Awake|asleep|before onset|after wake/.test(text) ? true : k + ": " + text;
      }).every(x => x === true);

      const hSvg = document.querySelector("svg.hypno");
      const hReg = hSvg && LANE_HOVER[hSvg.dataset.hover];
      const hClassesOk = !!hSvg && [...hSvg.querySelectorAll("rect")].every(rc => rc.classList.contains("hypno-stage") && /stage-(deep|light|rem|awake)/.test(rc.className.baseVal));
      const offSeg = hReg && (hReg.segments.find(sg => Math.abs(((sg.t0 + sg.t1) / 2 - hReg.t0) / (hReg.t1 - hReg.t0) - 0.5) > 0.15) || hReg.segments[0]);
      if (!hReg || !offSeg) return false;
      const tMid = (offSeg.t0 + offSeg.t1) / 2;
      const hr = hSvg.getBoundingClientRect();
      const hFrac = (tMid - hReg.t0) / (hReg.t1 - hReg.t0);
      hSvg.dispatchEvent(new PointerEvent("pointermove", { clientX: hr.left + hFrac * hr.width, clientY: hr.top + hr.height / 2, bubbles: true }));
      const ht = document.getElementById("laneTip");
      const htText = ht ? ht.innerText.replace(/\s+/g, " ").trim() : "";
      const hypnoOk = hClassesOk && !!ht && ht.classList.contains("on") && htText.includes(NIGHT_STAGE_NAMES[offSeg.stage] || offSeg.stage) && htText.includes(stageDurationText(offSeg.durSec)) && /, \d{2}:\d{2} ET/.test(htText)
        && ["heart_rate", "stress", "hrv", "respiration"].every(k => {
          const ns = document.querySelector(`#nightLanes .intra-lane[data-night="${k}"] svg.intra-svg`);
          const nr = ns && LANE_HOVER[ns.dataset.hover];
          const ln = ns && ns.querySelector("line.crosshair-line.on");
          if (!nr || !ln) return false;
          const expX = nr.padX + ((tMid - nr.t0) / (nr.t1 - nr.t0)) * nr.plotW;
          const naiveX = nr.padX + hFrac * nr.plotW;
          return Math.abs(Number(ln.getAttribute("x1")) - expX) < 0.25 && (nr.t0 >= hReg.t0 || Math.abs(hFrac - 0.5) <= 0.15 || Math.abs(expX - naiveX) > 1.0);
        });
      clearLaneHover();
      return lanesOk && hypnoOk;
    },
    expect: true,
  },
  { shot: "night-lanes-20-back", h: 1400 },
  {
    label: "band alignment toggle: clock time changes the bands, is saved, and onset restores them",
    eval: () => {
      const bandD = () => document.querySelector('#nightLanes .intra-lane[data-night="heart_rate"] path.band-area')?.getAttribute("d") || "";
      const btn = a => document.querySelector(`#nightLanes [data-night-align="${a}"]`);
      if (document.getElementById("nightLanes").dataset.align !== "onset") return "default should be onset";
      const onsetD = bandD();
      btn("clock").click();
      const p = document.getElementById("nightLanes");
      const clock = { align: p.dataset.align, saved: localStorage.getItem("constellation.review.nightAlign.v1"),
                      active: btn("clock").classList.contains("active") && btn("clock").getAttribute("aria-pressed") === "true",
                      note: p.querySelector(".note").textContent.includes("same clock time"),
                      tip: p.querySelector('.intra-lane[data-night="heart_rate"]').title.includes("same clock time"),
                      slots: Number(p.querySelector('.intra-lane[data-night="heart_rate"]').dataset.bandSlots) > 0,
                      differs: bandD() !== onsetD };
      btn("onset").click();
      const back = { align: document.getElementById("nightLanes").dataset.align, same: bandD() === onsetD,
                     saved: localStorage.getItem("constellation.review.nightAlign.v1") };
      return { clock, back };
    },
    expect: { clock: { align: "clock", saved: "\"clock\"", active: true, note: true, tip: true, slots: true, differs: true },
              back: { align: "onset", same: true, saved: "\"onset\"" } },
  },
  {
    label: "clock mode for the screenshot",
    eval: () => { document.querySelector('#nightLanes [data-night-align="clock"]').click(); return document.getElementById("nightLanes").dataset.align; },
    expect: "clock",
  },
  { shot: "night-lanes-clock", h: 1400 },
  {
    label: "back to onset alignment",
    eval: () => { document.querySelector('#nightLanes [data-night-align="onset"]').click(); localStorage.removeItem("constellation.review.nightAlign.v1"); return document.getElementById("nightLanes").dataset.align; },
    expect: "onset",
  },
  {
    label: "Night view, latest night: overnight lanes populated",
    eval: () => { state.selected = lastNight; render(); return state.view; },
    expect: "night",
  },
  {
    label: "Latest night lanes",
    until: () => {
      const p = document.getElementById("nightLanes");
      return p && p.dataset.date === lastNight && !intraPending
        && ["heart_rate", "stress", "respiration"].every(k => Number(p.querySelector(`.intra-lane[data-night="${k}"]`)?.dataset.pts) > 0);
    },
    timeout: 30000,
  },
  {
    label: "a night without HRV samples (2026-10-09) says so in the HRV lane",
    eval: () => {
      if (!nightsByDate["2026-10-09"]) return "night not in range";
      state.selected = "2026-10-09"; render();
      return true;
    },
    expect: true,
  },
  {
    label: "HRV lane empty state on 2026-10-09; the other lanes still drawn",
    until: () => {
      const p = document.getElementById("nightLanes");
      if (!p || p.dataset.date !== "2026-10-09" || intraPending) return false;
      const hrv = p.querySelector('.intra-lane[data-night="hrv"]');
      return Number(hrv.dataset.pts) === 0 && /No HRV samples recorded this night/.test(hrv.textContent)
        && Number(p.querySelector('.intra-lane[data-night="heart_rate"]').dataset.pts) > 0;
    },
    timeout: 30000,
  },
  {
    label: "back to the newest night",
    eval: () => { state.selected = lastNight; render(); return true; },
    expect: true,
  },
  { shot: "night-mobile", w: 390, h: 1600, mobile: true },
  {
    label: "Night view at phone width: overnight lanes stack and nothing scrolls sideways",
    eval: () => {
      const lanes = [...document.querySelectorAll("#nightLanes .intra-lane")];
      const oneColumn = lanes.length === 4 && new Set(lanes.map(l => Math.round(l.getBoundingClientRect().left))).size === 1;
      return { fits: document.documentElement.scrollWidth <= window.innerWidth, oneColumn };
    },
    expect: { fits: true, oneColumn: true },
  },
  { shot: "desktop-again", w: 1440, h: 900 },
  {
    label: "step back through the whole rail with the prev button: one step per date, stopping at the oldest raw night",
    eval: () => {
      setView("day");
      state.selected = lastNight;
      render();
      const prev = document.getElementById("btnPrevDay");
      let n = 0;
      while (!prev.disabled && n < 400) { prev.click(); n++; }
      const rows = document.querySelectorAll("#rail .day-row").length;
      return {
        reachedOldest: prev.disabled && state.selected === visibleDates()[visibleDates().length - 1],
        oneStepPerRow: n === rows - 1,
      };
    },
    expect: { reachedOldest: true, oneStepPerRow: true },
  },
  {
    label: "the oldest day in the range renders its lanes, still without a page reload",
    until: () => {
      const p = document.getElementById("daySoFar");
      return window.__noReload === 1 && p && p.dataset.date === state.selected && !intraPending
        && ["heart_rate", "stress", "body_battery", "steps"].every(k => Number(p.querySelector(`.intra-lane[data-intra="${k}"]`)?.dataset.pts) > 0);
    },
    timeout: 45000,
  },
  {
    label: "intraday requests went to the API (at least the pool fetch and one per step back)",
    eval: () => performance.getEntriesByType("resource").filter(e => e.name.includes("/api/intraday")).length >= 3,
    expect: true,
  },
  {
    label: "workbench: every weather series is an exposure option (Environment group)",
    eval: () => {
      const opts = [...document.querySelectorAll('#cxk optgroup[label="Environment"] option')].map(o => o.value);
      const want = ["x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24", "x_app_tmax_c", "x_rh_mean", "x_dew_c",
                    "x_pressure_hpa", "x_pressure_d24", "x_pressure_range", "x_pressure_tend3h"];
      return want.filter(k => !opts.includes(k));
    },
    expect: [],
  },
  {
    label: "workbench: outcome scan for a weather exposure (health outcomes only, BH-ordered, same math as the pair view)",
    eval: () => {
      Object.assign(state.cx, { x: "x_pressure_tend3h", dir: "x", mode: "anom", win: "all" });
      renderStage();
      const rows = [...document.querySelectorAll("#scanOutcomes tbody tr")];
      const sc = scanOutcomes("x_pressure_tend3h", "anom", "all");
      const top = sc.rows[0], direct = spearLag("x_pressure_tend3h", top.y, top.lag, "anom", "all");
      return { rows: rows.length > 0, noEnv: rows.every(r => famOf(r.dataset.y) !== "env"),
               heading: document.getElementById("correlate").textContent.includes("outcomes that move with"),
               same: Math.abs(direct.rho - top.rho) < 1e-12 && direct.n === top.n,
               ordered: sc.rows.every((r, i) => i === 0 || r.p >= sc.rows[i - 1].p),
               qBounded: sc.rows.every(r => r.q >= r.p - 1e-15 && r.q <= 1) };
    },
    expect: { rows: true, noEnv: true, heading: true, same: true, ordered: true, qBounded: true },
  },
  {
    label: "workbench: clicking an outcome row loads that pair",
    eval: () => {
      const tr = document.querySelector("#scanOutcomes tbody tr"), y = tr.dataset.y, lag = Number(tr.dataset.lag);
      tr.click();
      return state.cx.x === "x_pressure_tend3h" && state.cx.y === y && state.cx.lag === lag && state.cx.dir === "x";
    },
    expect: true,
  },
  { shot: "workbench-weather", h: 2400 },
  {
    label: "weather scan results (anomaly mode, all history): outcomes at q < 0.10 per weather exposure",
    eval: () => ["x_pressure_tend3h", "x_pressure_range", "x_pressure_d24", "x_pressure_hpa", "x_rh_mean", "x_dew_c",
                 "x_app_tmax_c", "x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24"].map(x => {
      const sc = scanOutcomes(x, "anom", "all");
      return { x: SER[x].label, tests: sc.m, pass: sc.rows.filter(r => r.q < 0.1).map(r => ({ y: SER[r.y].label, group: SER[r.y].group,
        pairing: pairShort(SER[x], SER[r.y], r.lag), order: orderText(order(SER[x], SER[r.y], r.lag)), rho: +r.rho.toFixed(3),
        n: r.n, neff: r.neff == null ? null : Math.round(r.neff), q: +r.q.toPrecision(2) })) };
    }),
    dump: "weather-scan",
  },
  {
    label: "workbench back to the outcome-first scan",
    eval: () => { state.cx.dir = "y"; renderStage(); return !!document.querySelector("#correlate .scan") && !document.getElementById("scanOutcomes"); },
    expect: true,
  },
  {
    label: "inspector: open from signals row via click",
    eval: () => {
      const row = document.querySelector("#signals .row-kv[data-sig]");
      if (!row) return "no sig row";
      row.click();
      const el = document.getElementById("metricInspector");
      const title = document.getElementById("inspectorTitle")?.textContent.trim();
      const open = el && !el.hasAttribute("hidden") && !!title;
      return open ? true : "not open";
    },
    expect: true,
  },
  {
    label: "inspector: contents include meaning, units, baseline, method, and limitations",
    eval: () => {
      const el = document.getElementById("metricInspector");
      if (!el || el.hasAttribute("hidden")) return "not open";
      const text = el.textContent;
      const hasMeaning = el.querySelector(".inspector-meaning")?.textContent.length > 5;
      const hasBaseline = text.includes("Comparison Baseline") && (text.includes("Prior 28 days") || text.includes("Insufficient baseline"));
      const hasMethod = text.includes("Calculation method") || text.includes("Data source");
      const hasLimitations = text.includes("screening and trend-tracking proxies") && text.includes("No diagnosis or causality");
      const hasTech = !!el.querySelector(".inspector-tech");
      return hasMeaning && hasBaseline && hasMethod && hasLimitations && hasTech;
    },
    expect: true,
  },
  {
    label: "inspector: technical detail expand and close button with focus restore",
    eval: () => {
      const row = document.querySelector("#signals .row-kv[data-sig]");
      const el = document.getElementById("metricInspector");
      const tech = el.querySelector(".inspector-tech");
      tech.open = true;
      const techOpen = tech.open && tech.textContent.includes("Internal key");
      const closeBtn = document.getElementById("inspectorCloseBtn");
      closeBtn.click();
      const closed = el.hasAttribute("hidden");
      const focusRestored = document.activeElement === row;
      return techOpen && closed && focusRestored;
    },
    expect: true,
  },
  {
    label: "inspector: keyboard Enter open and Escape close with focus restore",
    eval: () => {
      const row = document.querySelector("#signals .row-kv[data-sig]");
      row.focus();
      row.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      const el = document.getElementById("metricInspector");
      const opened = el && !el.hasAttribute("hidden");
      const focusInside = document.activeElement === document.getElementById("inspectorCloseBtn");
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      const closed = el.hasAttribute("hidden");
      const focusRestored = document.activeElement === row;
      return opened && focusInside && closed && focusRestored;
    },
    expect: true,
  },
  {
    label: "inspector: open correlation finding from scan table via explicit button",
    eval: () => {
      const btn = document.querySelector(".scan tbody tr[data-x] .btn-inspect-scan");
      if (!btn) return "no scan inspect button";
      const btnX = btn.dataset.scanX;
      const btnY = btn.dataset.scanY;
      const btnLag = Number(btn.dataset.scanLag ?? 0);
      btn.click();
      const el = document.getElementById("metricInspector");
      const title = document.getElementById("inspectorTitle")?.textContent.trim() || "";
      const hasLabels = !title.includes("Unknown") && title.includes("→");
      const isFinding = el && !el.hasAttribute("hidden") && el.textContent.includes("Correlation finding · Spearman + BH");
      const hasStats = el.textContent.includes("Spearman ρ") && el.textContent.includes("FDR q (BH)");
      const hasAssoc = el.textContent.includes("Association, not causation");
      const btnApply = document.getElementById("btnFindingApply");
      if (!btnApply) return false;
      btnApply.click();
      const applyPreserved = state.cx && state.cx.x === btnX && state.cx.y === btnY && state.cx.lag === btnLag;
      return isFinding && hasLabels && hasStats && hasAssoc && applyPreserved;
    },
    expect: true,
  },
  {
    label: "inspector: missing observation and sparse or no baseline data state",
    eval: () => {
      openMetricInspector("ln_rmssd", "2015-01-01");
      const el = document.getElementById("metricInspector");
      const missingTxt = el.textContent.includes("Not recorded or missing");
      const baselineTxt = el.textContent.includes("No baseline data") || el.textContent.includes("Sparse baseline") || el.textContent.includes("Baseline unavailable");
      closeInspector();
      return missingTxt && baselineTxt;
    },
    expect: true,
  },
  {
    label: "inspector: contextual navigation link to chart preserves metric and date",
    eval: () => {
      openMetricInspector("rhr", "2026-10-15");
      const el = document.getElementById("metricInspector");
      const chartLink = el.querySelector('a[href*="constellation-chart.html"]');
      const href = chartLink ? chartLink.getAttribute("href") : "";
      const ok = href.includes("source=rhr") && href.includes("date=2026-10-15") && !href.includes("undefined");
      closeInspector();
      return ok;
    },
    expect: true,
  },
  {
    label: "inspector: open for 390px responsive shot",
    eval: () => {
      openMetricInspector("ln_rmssd", state.selected);
      const el = document.getElementById("metricInspector");
      return el && !el.hasAttribute("hidden");
    },
    expect: true,
  },
  {
    shot: "served-review-390-inspector",
    w: 390,
    h: 844,
    mobile: true,
    settle: 800,
  },
  {
    label: "inspector: responsive 390px document width without overflow",
    eval: () => {
      const docSW = document.documentElement.scrollWidth;
      const w = window.innerWidth;
      const card = document.querySelector("#metricInspector .inspector-card");
      const cardWidth = card ? card.getBoundingClientRect().width : 0;
      const noOverflow = docSW <= w && cardWidth > 0 && cardWidth <= w;
      closeInspector();
      return noOverflow;
    },
    expect: true,
  },
  {
    // The "Or choose a section" label shared a flex row with the list and shrank to 0 px,
    // so it broke after every letter. It must sit on one line, with the list wide enough to read.
    label: "Ask panel: the keyboard section picker's label stays on one line",
    eval: () => {
      const btn = document.getElementById("btnAnalyst");
      if (!btn) return "no Ask button";
      const drawer = document.getElementById("analyst");
      if (!drawer || drawer.hidden) btn.click();
      const lab = document.querySelector("#analystPickKeyboard label");
      const sel = document.getElementById("analystSectionSelect");
      const go = document.getElementById("analystSectionSelectBtn");
      if (!lab || !sel || !go) return "picker missing";
      const lh = parseFloat(getComputedStyle(lab).lineHeight) || 18;
      const L = lab.getBoundingClientRect(), S = sel.getBoundingClientRect(), B = go.getBoundingClientRect();
      const ok = L.width >= 100 && L.height <= lh * 1.5 && S.width >= 150 && B.height <= S.height + 8 && Math.abs(B.top - S.top) < 12;
      btn.click();
      return ok || `label ${Math.round(L.width)}x${Math.round(L.height)}, list ${Math.round(S.width)}, button h ${Math.round(B.height)} vs ${Math.round(S.height)}`;
    },
    expect: true,
  },
  {
    // Picking Outdoor outlined the whole panel, Agent load included.
    label: "section picker: Outdoor has its own root, separate from Agent load",
    eval: () => {
      const S = window.AnalystSections;
      if (!S) return "no registry";
      const all = S.list();
      const out = all.find(x => x.id === "outdoor"), her = all.find(x => x.id === "agent-load");
      if (!out || !out.root || !her || !her.root) return "outdoor or agent-load not found";
      const row = out.root.querySelector(".row-kv");
      const ok = out.root.id === "outdoorWx" && !out.root.contains(her.root) && !her.root.contains(out.root)
        && (!row || S.fromElement(row).id === "outdoor");
      return ok || `outdoor root ${out.root.id || out.root.className}, contains agent ${out.root.contains(her.root)}`;
    },
    expect: true,
  },
  {
    // The insights bundle builds on the served page: the What stands out? button is there, build()
    // gives a valid bundle within budget with no failed source, and every item's Show me target resolves.
    // Counts and shape only; no values leave the page.
    label: "Ask panel: What stands out? builds a valid insights bundle",
    eval: async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms));
      const btn = document.getElementById("btnAnalyst");
      if (!btn || !window.AnalystInsights || !window.AnalystSections) return "panel, bundle or registry missing";
      const drawer = document.getElementById("analyst");
      if (!drawer || drawer.hidden) btn.click();
      for (let i = 0; i < 40 && !document.getElementById("analystInsights"); i++) await sleep(250);
      if (!document.getElementById("analystInsights")) return "no What stands out? button";
      const out = await window.AnalystInsights.build();
      const c = out && out.context;
      if (!c || !Array.isArray(c.items)) return "no bundle";
      const ids = new Set(window.AnalystSections.list().map(x => x.id));
      const unresolved = c.items.filter(it => !ids.has(it.target.section)).map(it => it.source + ":" + it.target.section);
      const size = JSON.stringify(c.items).length + JSON.stringify(c.notes).length;
      const failed = (out.stats && out.stats.failed) || [];
      btn.click();
      const ok = c.page === "review" && c.items.length > 0 && c.items.every((it, i) => it.id === "I-" + (i + 1))
        && !unresolved.length && size <= 18000 && !failed.length;
      return ok || JSON.stringify({ items: c.items.length, size, failed, unresolved });
    },
    expect: true,
  },
  // Arrow keys step the day (real key events). Read-only: days are selected and rendered, the
  // inspector is opened and closed, a throw-away text field is added and removed.
  {
    label: "served setup: newest night selected, nothing focused (the battery's day and view are saved)",
    eval: () => {
      window.__s59 = { sel: state.selected, view: state.view };
      state.selected = lastNight; render();
      document.activeElement.blur();
      return { atNewest: state.selected === lastNight, focusOnBody: document.activeElement === document.body, nextDisabled: document.getElementById("btnNextDay").disabled };
    },
    expect: { atNewest: true, focusOnBody: true, nextDisabled: true },
  },
  { key: "ArrowRight", label: "served key: ArrowRight at the newest night" },
  {
    label: "served: at the newest night ArrowRight does nothing",
    eval: () => ({ stayedAtNewest: state.selected === lastNight }),
    expect: { stayedAtNewest: true },
  },
  { key: "ArrowLeft", label: "served key: ArrowLeft" },
  {
    label: "served: ArrowLeft steps to the previous (older) date",
    eval: () => ({ oneBack: state.selected === shiftYMD(lastNight, -1), selectedRow: !!document.querySelector('#rail .day-row.sel[data-date="' + shiftYMD(lastNight, -1) + '"]') }),
    expect: { oneBack: true, selectedRow: true },
  },
  { key: "ArrowRight", label: "served key: ArrowRight" },
  {
    label: "served: ArrowRight steps back to the newest night",
    eval: () => ({ backAtNewest: state.selected === lastNight }),
    expect: { backAtNewest: true },
  },
  {
    label: "served setup: a text field has the caret two characters in",
    eval: () => {
      const i = document.createElement("input"); i.type = "text"; i.id = "probe59i"; i.value = "abcd"; document.body.appendChild(i);
      i.focus(); i.setSelectionRange(2, 2);
      return { focused: document.activeElement === i, caret: i.selectionStart };
    },
    expect: { focused: true, caret: 2 },
  },
  { key: "ArrowLeft", label: "served key: ArrowLeft in the text field" },
  {
    label: "served: a field keeps its arrow on the served page: the caret moved left and the day did not change",
    eval: () => { const i = document.getElementById("probe59i"); return { caret: i.selectionStart, dayStayed: state.selected === lastNight }; },
    expect: { caret: 1, dayStayed: true },
  },
  {
    label: "served setup: probe removed, nothing focused",
    eval: () => { document.getElementById("probe59i").remove(); document.activeElement.blur(); return { focusOnBody: document.activeElement === document.body }; },
    expect: { focusOnBody: true },
  },
  { key: "ArrowLeft", alt: true, label: "served key: Alt+ArrowLeft" },
  {
    label: "served: Alt+ArrowLeft is left to the browser: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  { key: "ArrowLeft", ctrl: true, label: "served key: Ctrl+ArrowLeft" },
  {
    label: "served: Ctrl+ArrowLeft is left to the browser: the day did not change",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  {
    label: "served setup: the metric inspector is open",
    eval: () => { openMetricInspector("rhr", lastNight); const ov = document.getElementById("metricInspector"); return { open: !!ov && !ov.hidden }; },
    expect: { open: true },
  },
  { key: "ArrowLeft", label: "served key: ArrowLeft with the inspector open" },
  {
    label: "served: while the inspector is open the arrow does not step the day behind it",
    eval: () => ({ dayStayed: state.selected === lastNight }),
    expect: { dayStayed: true },
  },
  {
    label: "served clean-up: inspector closed, the battery's day and view restored",
    eval: () => { closeInspector(); const s = window.__s59; state.selected = s.sel; state.view = s.view; render(); delete window.__s59; return { day: state.selected === s.sel, view: state.view === s.view, inspectorClosed: document.getElementById("metricInspector").hidden }; },
    expect: { day: true, view: true, inspectorClosed: true },
  },
];
