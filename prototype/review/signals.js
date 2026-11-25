    // ---------------------------------------------------------------- signals panel
    const SIG_SKIP = new Set(["hrv_band_lo", "hrv_band_hi"]);
    const KEY_SIG = new Set(["adi", "ln_rmssd", "hrv7", "rhr", "rhr_dev", "resp_rate", "spo2_nadir", "tst_h", "sleep_eff",
      "deep_pct", "rem_pct", "waso_min", "midpoint_h", "sri7", "unrestored", "stress_awake", "bb_charge", "steps",
      "sed_min_60", "nap_min", "hr_rec_med", "hr_wake", "h_presleep_msgs"]);
    const GROUP_ORDER = ["Composite", "Autonomic", "Respiratory", "Sleep architecture", "Circadian", "Day↔Night boundary", "Day load", "Naps", "Movement", "Body", "Agent"];
    function priorStats(id, date, days) {
      const q = [];
      for (let k = 1; k <= days; k++) { const v = dval(id, addDays(date, -k)); if (v != null) q.push(v); }
      if (q.length < 7) return null;
      const m = median(q);
      return { m, s: 1.4826 * median(q.map(v => Math.abs(v - m))), n: q.length };
    }
    function zClass(z, better) {
      if (z == null || Math.abs(z) < 1.5) return "";
      if (!better) return "odd";
      return (z > 0) === (better === "up") ? "good" : "bad";
    }
    function sigRow(d, date) {
      const v = dval(d.id, date);
      if (v == null) return null;
      const st = priorStats(d.id, date, 28);
      const z = st && st.s > 1e-9 ? (v - st.m) / st.s : null;
      if (!state.sigAll && !KEY_SIG.has(d.id) && !(z != null && Math.abs(z) >= 1.5)) return { hidden: true };
      let baseTxt = st ? "28d med " + fmtDef(d, st.m) : "";
      if (d.id === "hrv7") {
        const lo = dval("hrv_band_lo", date), hi = dval("hrv_band_hi", date);
        if (lo != null && hi != null) baseTxt = "normal " + fmt(lo, 0) + "–" + fmt(hi, 0);
      }
      return { html: `<div class="row-kv" data-sig="${esc(d.id)}" title="${esc(d.tip || d.method)}"><span>${esc(d.label)}</span><b>${esc(fmtDef(d, v))}<small>${esc(baseTxt)}</small></b><span class="z ${zClass(z, d.better)}">${z == null ? "" : "z " + sgn(z, 1)}</span></div>` };
    }
    const ERA_DATES = [DEF.resp_rate && DEF.resp_rate.coverage.min, DEF.ln_rmssd && DEF.ln_rmssd.coverage.min].filter(Boolean);
    function nearEra(d) { return ERA_DATES.some(e => Math.abs((parseYMD(d) - parseYMD(e)) / 864e5) <= 7); }
    function regimes(date) {
      const rows = (DX.findings || []).map(f => {
        const segs = f.segments || [];
        if (segs.length < 2) return "";
        const i = segs.findIndex(s => s.from <= date && date <= s.to);
        if (i < 0) return "";
        const d = DEF[f.metric] || { id: f.metric, label: f.metric, unit: "", digits: 1 };
        const s = segs[i], p = segs[i - 1];
        const era = i > 0 && nearEra(s.from) ? '<em class="rev">device-era boundary</em>' : "";
        return `<div class="row-kv"><span>${esc(d.label)}</span><b>${esc(fmtDef(d, s.mean))} from ${s.from}<small>${p ? "prev " + esc(fmtDef(d, p.mean)) : "first regime"}</small>${era}</b></div>`;
      }).filter(Boolean);
      return rows.length ? `<h3 class="sub">Regime on this date · mean-shift change-points</h3><div class="sig">${rows.join("")}</div>` : "";
    }
    function signalsPanel(date) {
      if (!DEFS.length) return `<div class="panel"><h2>Signals</h2><p class="empty">Derived metrics not injected.</p></div>`;
      let hidden = 0;
      const sec = (title, grain) => {
        const rows = [];
        GROUP_ORDER.forEach(g => DEFS.filter(d => d.group === g && d.grain === grain && !SIG_SKIP.has(d.id)).forEach(d => {
          const r = sigRow(d, date);
          if (!r) return;
          if (r.hidden) hidden++; else rows.push(r.html);
        }));
        return `<h3>${title}</h3>` + (rows.length ? rows.join("") : `<p class="empty">No derived values.</p>`);
      };
      const body = state.view === "day"
        ? sec("Day " + date, "day") + sec("Night ending " + date, "night")
        : sec("Night ending " + date, "night") + sec("Day " + date, "day");
      const parts = (DX.adi_parts || {})[date];
      const NAMES = { rhr: "RHR", resp: "resp", hrv: "HRV", sleep_stress: "sleep stress" };
      const adi = parts ? `<p class="note">ADI parts (robust z vs prior 28 nights, + = strain): ${Object.entries(parts).map(([k, v]) => `${NAMES[k] || esc(k)} <b>${sgn(v, 2)}</b>`).join(" · ")}</p>` : "";
      return `<div class="panel" id="signals"><h2>Signals · derived, vs own prior 28 days</h2>
        <div class="sig">${body}</div>
        ${adi}
        ${hidden || state.sigAll ? `<button type="button" class="linkish" id="sigAll">${state.sigAll ? "Core + outliers only" : "Show " + hidden + " more in-range signals"}</button>` : ""}
        ${regimes(date)}
        <p class="note">z = (value − median) / (1.4826·MAD) over the prior 28 days. Green/red only where the metric has a better direction and |z| ≥ 1.5; amber = unusual on a metric with no better direction. Hover a row for its method.</p>
      </div>`;
    }
    function wireSignals() {
      const b = document.getElementById("sigAll");
      if (b) b.addEventListener("click", () => { state.sigAll = !state.sigAll; renderStage(); });
    }
    function derivedChips(date) {
      // "diag" flags describe the data, not the body: a stretch without a stress value before sleep.
      return ((DX.flags || {})[date] || []).map(f =>
        `<span class="chip ${f.level === "bad" ? "bad" : f.level === "warn" ? "warn" : f.level === "diag" ? "diag" : "ctx"}" data-flag="${esc(f.id)}" title="${f.level === "diag" ? "diagnostic flag" : "derived flag"} · ${esc(f.id)}">${esc(f.text)}</span>`);
    }
    function outdoorRows(date) {
      if (!DEF.tmax_c) return `<p class="empty">Weather not injected.</p>`;
      const w = k => dval(k, date);
      const ic = seriesValue(date, "indoor_c"), ih = seriesValue(date, "indoor_rh");
      const indoorDef = (typeof SER !== "undefined" && SER.indoor_c) || { id: "indoor_c", unit: "°C" };
      return [
        ["Max / feels-like", fmt(displayValue(DEF.tmax_c, w("tmax_c")), 1) + " / " + fmt(displayValue(DEF.app_tmax_c, w("app_tmax_c")), 1) + " " + displayUnit(DEF.tmax_c)],
        ["Humidity / dew point", fmt(w("rh_mean"), 0) + " % / " + fmt(displayValue(DEF.dew_c, w("dew_c")), 1) + " " + displayUnit(DEF.dew_c)],
        ["Pressure · Δ24h", fmt(w("pressure_hpa"), 0) + " hPa · " + sgn(w("pressure_d24"), 1)],
        ["Daylight / sunshine", fmt(w("daylight_h"), 1) + " / " + fmt(w("sunshine_h"), 1) + " h"],
        ["Indoor (logged)", ic == null && ih == null ? "—" : fmt(displayValue(indoorDef, ic), 1) + " " + displayUnit(indoorDef) + " / " + fmt(ih, 0) + " %"]
      ].map(([k, v]) => `<div class="row-kv"><span>${k}</span><b>${v}</b></div>`).join("");
    }
