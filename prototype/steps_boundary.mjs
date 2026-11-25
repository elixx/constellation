// Headless checks for the Day↔Night null reasons and the diagnostic flag on the review page.
// Each step runs in the page. Nights are picked from the snapshot, so the checks hold on any data:
// with no such night in the snapshot a step passes as "ok", nothing to show.
//
//   reasoned  the newest night whose pre-sleep stress has no value and a reason, with lanes to draw
//   flagged   the newest night with a "no_stress" flag, with lanes to draw
//   clean     the newest night with a pre-sleep stress value, no reason and no diagnostic flag
const PICK = `(() => {
  const nr = DERIVED.null_reasons || {}, fl = DERIVED.flags || {}, ps = DERIVED.daily.presleep_stress_3h || {};
  const lanes = d => INTRA_DAYS.has(d) && INTRA_DAYS.has(shiftYMD(d, -1));
  const last = a => a.length ? a.sort()[a.length - 1] : null;
  return {
    reasoned: last(Object.keys(nr).filter(d => lanes(d) && nr[d].presleep_stress_3h)),
    flagged: last(Object.keys(fl).filter(d => lanes(d) && fl[d].some(f => f.id === "no_stress"))),
    clean: last(Object.keys(ps).filter(d => lanes(d) && !nr[d] && !(fl[d] || []).some(f => f.level === "diag"))),
  };
})()`;
const FULL = day => `state.selected = ${day}; document.getElementById("btnViewFull").click(); render();`;
// The M and L commands a lane must have: a new subpath where two points are more than \`limit\` seconds apart.
const LANE = `(key, day, limit) => {
  const w = cycleUtcWindow(shiftYMD(day, -1), day);
  const pts = ((DATA.intra && DATA.intra[key]) || []).filter(p => p && p.v != null && p.t >= w.t0 && p.t <= w.t1);
  const path = document.querySelector('#fullDayLanes .intra-lane[data-intra="' + key + '"] path.intra-line');
  const want = pts.map((p, i) => i === 0 || p.t - pts[i - 1].t > limit ? "M" : "L").join("");
  const pairs = pts.map((p, i) => i ? [pts[i - 1], p] : null).filter(q => q && q[1].t - q[0].t > limit);
  return { pts, pairs, want, drawn: path ? path.getAttribute("d").match(/[ML]/g).join("") : "", breaks: path ? Number(path.dataset.breaks) : -1 };
}`;

export default [
  { label: "boot", until: () => typeof state !== "undefined" && typeof DERIVED !== "undefined" && !!document.querySelector("#stage .panel"), timeout: 20000 },
  {
    label: "the export says why a boundary metric has no value, and flags gaps at a level of their own",
    eval: `(() => {
      const nr = DERIVED.null_reasons, flags = Object.values(DERIVED.flags || {}).flat().filter(f => f.id === "no_stress");
      const ids = ["presleep_stress_3h", "presleep_hr_3h", "presleep_bb", "morn_eve_stress_gap", "morn_eve_hr_gap", "wake_stress_slope"];
      const all = Object.entries(nr || {}).flatMap(([d, m]) => Object.entries(m).map(([id, r]) => ({ d, id, r })));
      return {
        reasons: !!nr && typeof nr === "object",
        onlyBoundaryMetrics: all.every(x => ids.includes(x.id)),
        everyReasonHasTextAndGuards: all.every(x => x.r.text && x.r.parts.length && x.r.parts.every(p => p.guard && p.window)),
        aValueAndAReasonTogether: all.filter(x => (DERIVED.daily[x.id] || {})[x.d] != null).length,
        flagsAreDiagnostic: flags.every(f => f.level === "diag"),
        flagsCarryTheirGaps: flags.every(f => f.gaps && f.gaps.length && f.text.startsWith("No stress value")),
      };
    })()`,
    expect: { reasons: true, onlyBoundaryMetrics: true, everyReasonHasTextAndGuards: true, aValueAndAReasonTogether: 0,
      flagsAreDiagnostic: true, flagsCarryTheirGaps: true },
  },
  {
    label: "Full day view: a metric without a value says which guard failed, with its numbers",
    eval: `(() => {
      const day = ${PICK}.reasoned;
      if (!day) return "ok";
      ${FULL("day")}
      const why = DERIVED.null_reasons[day].presleep_stress_3h;
      const chip = document.querySelector('#fullDayBoundaryChips [data-boundary-metric="presleep_stress_3h"]');
      if (!chip) return "no chip on " + day;
      const facts = { value: chip.textContent, saysWhy: chip.title.endsWith("No value: " + why.text + "."),
        guard: chip.dataset.nullGuard === why.parts.map(p => p.guard).join(" "), generic: chip.title.includes("Coverage guard abort") };
      return facts.value === "\\u2014" && facts.saysWhy && facts.guard && !facts.generic ? "ok" : JSON.stringify({ day, ...facts });
    })()`,
    expect: "ok",
  },
  { shot: "boundary-reason", w: 1440, h: 1400 },
  {
    label: "Full day view: the boundary table shows the reason in place of the baseline, and only there",
    eval: `(() => {
      const pick = ${PICK};
      const row = day => { ${FULL("day")} const r = document.querySelector('#nightFamilies [data-day-sig="presleep_stress_3h"]'); return r ? { small: r.querySelector("small").textContent, guard: r.dataset.nullGuard || "" } : null; };
      const out = {};
      if (pick.reasoned) { const why = DERIVED.null_reasons[pick.reasoned].presleep_stress_3h, r = row(pick.reasoned); out.reasoned = !!r && r.small === "no value: " + why.text && r.guard === why.parts.map(p => p.guard).join(" "); }
      if (pick.clean) { const r = row(pick.clean); out.clean = !!r && r.small.startsWith("28d med ") && r.guard === ""; }
      return Object.values(out).every(Boolean) ? "ok" : JSON.stringify({ pick, out });
    })()`,
    expect: "ok",
  },
  {
    label: "Full day view: a night with its values has no reason and no diagnostic chip",
    eval: `(() => {
      const day = ${PICK}.clean;
      if (!day) return "ok";
      ${FULL("day")}
      const chips = [...document.querySelectorAll("#fullDayBoundaryChips [data-boundary-metric]")];
      const withReason = chips.filter(c => c.dataset.nullGuard || c.title.includes("No value")).map(c => c.dataset.boundaryMetric);
      const diag = document.querySelectorAll("#stage .chip.diag").length;
      const stress = chips.find(c => c.dataset.boundaryMetric === "presleep_stress_3h");
      return chips.length === 6 && !withReason.length && !diag && stress.textContent !== "\\u2014" ? "ok"
        : JSON.stringify({ day, chips: chips.length, withReason, diag, stress: stress && stress.textContent });
    })()`,
    expect: "ok",
  },
  {
    label: "Full day view: a gap before sleep is a chip of the diagnostic kind, with Garmin's reason in its text",
    eval: `(() => {
      const day = ${PICK}.flagged;
      if (!day) return "ok";
      ${FULL("day")}
      const f = DERIVED.flags[day].find(x => x.id === "no_stress");
      const chips = [...document.querySelectorAll('#stage .chip.diag[data-flag="no_stress"]')];
      const others = [...document.querySelectorAll("#stage .chip.diag")].length - chips.length;
      return chips.length >= 1 && !others && chips.every(c => c.textContent === f.text && c.title === "diagnostic flag \\u00b7 no_stress")
        ? "ok" : JSON.stringify({ day, chips: chips.map(c => [c.textContent, c.title]), others, want: f.text });
    })()`,
    expect: "ok",
  },
  {
    label: "Full day view: the stress lane is not drawn across a gap, and the break is where the flag says",
    eval: `(() => {
      const day = ${PICK}.flagged;
      if (!day) return "ok";
      ${FULL("day")}
      const lane = (${LANE})("stress", day, 900), gap = DERIVED.flags[day].find(x => x.id === "no_stress").gaps[0];
      const atTheGap = lane.pairs.some(([a, b]) => etHM(a.t) <= gap.from && etHM(b.t) > gap.from);
      return lane.drawn === lane.want && lane.pairs.length >= 1 && lane.breaks === lane.pairs.length && atTheGap
        ? "ok" : JSON.stringify({ day, same: lane.drawn === lane.want, pairs: lane.pairs.map(q => [etHM(q[0].t), etHM(q[1].t)]), breaks: lane.breaks, gap: [gap.from, gap.to] });
    })()`,
    expect: "ok",
  },
  {
    label: "Full day view: heart rate breaks at the same limit, the other lanes at an hour as before",
    eval: `(() => {
      const day = ${PICK}.flagged || ${PICK}.clean;
      if (!day) return "ok";
      ${FULL("day")}
      const bad = [["heart_rate", 900], ["body_battery", 3600], ["steps", 3600]]
        .map(([key, limit]) => [key, (${LANE})(key, day, limit)])
        .filter(([, lane]) => lane.drawn !== lane.want || lane.breaks !== lane.pairs.length).map(([key]) => key);
      return bad.length ? JSON.stringify({ day, bad }) : "ok";
    })()`,
    expect: "ok",
  },
  { shot: "boundary-gap", w: 1440, h: 1400 },
  {
    // A week's data need not hold a gap of this size in every lane, so one is cut, in memory: 25 minutes
    // out of a stretch that stress, heart rate and Body Battery all sample, the same minutes in each.
    label: "Full day view: with 25 minutes cut out, stress and heart rate are open there and Body Battery is drawn across",
    eval: `(() => {
      const pick = ${PICK}, day = pick.clean || pick.flagged;
      if (!day) return "ok";
      const keys = ["stress", "heart_rate", "body_battery"], keep = {};
      const w = cycleUtcWindow(shiftYMD(day, -1), day);
      const points = (key, from, to) => DATA.intra[key].filter(p => p.v != null && p.t >= from && p.t <= to).length;
      let a = null;
      for (let t = Math.ceil((w.t0 + 4 * 3600) / 300) * 300; a == null && t < w.t1 - 4 * 3600; t += 1800) {
        if (keys.every(k => points(k, t - 1800, t + 3300) >= 16)) a = t;        // 18 five-minute points when complete
      }
      if (a == null) return "no stretch that all three lanes sample on " + day;
      const b = a + 1500;
      try {
        keys.forEach(k => { keep[k] = DATA.intra[k]; DATA.intra[k] = keep[k].filter(p => !(p.t > a && p.t < b)); });
        ${FULL("day")}
        const got = Object.fromEntries(keys.map(k => {
          const lane = (${LANE})(k, day, k === "body_battery" ? 3600 : 900);
          return [k, { same: lane.drawn === lane.want, counted: lane.breaks === lane.pairs.length, openAtTheCut: lane.pairs.some(([p, q]) => p.t <= a && q.t >= b) }];
        }));
        return keys.every(k => got[k].same && got[k].counted) && got.stress.openAtTheCut && got.heart_rate.openAtTheCut && !got.body_battery.openAtTheCut
          ? "ok" : JSON.stringify({ day, cut: [etHM(a), etHM(b)], got });
      } finally {
        keys.forEach(k => { if (keep[k]) DATA.intra[k] = keep[k]; });
        ${FULL("day")}
      }
    })()`,
    expect: "ok",
  },
  {
    label: "day list: a night with a gap has a tick of the diagnostic kind, a night without has none",
    eval: `(() => {
      const pick = ${PICK};
      const ticks = d => { const row = document.querySelector('.day-row[data-date="' + d + '"]'); return row ? row.querySelectorAll(".ticks b.diag").length : null; };
      const out = { flagged: pick.flagged ? ticks(pick.flagged) : 1, clean: pick.clean ? ticks(pick.clean) : 0 };
      return out.flagged === 1 && out.clean === 0 ? "ok" : JSON.stringify({ pick, out });
    })()`,
    expect: "ok",
  },
  {
    label: "Day view: the same chip shows with the day's other flags",
    eval: `(() => {
      const day = ${PICK}.flagged;
      if (!day) return "ok";
      state.selected = day; document.getElementById("btnViewDay").click(); render();
      const f = DERIVED.flags[day].find(x => x.id === "no_stress");
      const chips = [...document.querySelectorAll('#stage .chip.diag[data-flag="no_stress"]')];
      const out = chips.length >= 1 && chips.every(c => c.textContent === f.text) ? "ok" : JSON.stringify({ day, chips: chips.map(c => c.textContent) });
      document.getElementById("btnViewNight").click(); render();
      return out;
    })()`,
    expect: "ok",
  },
];
