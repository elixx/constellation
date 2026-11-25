    // ---------------------------------------------------------------- Day/Night view panels & families
    function nightMetricRow(id, date) {
      const d = DEF[id];
      if (!d) return "";
      const v = dval(id, date);
      const st = priorStats(id, date, 28);
      const z = v != null && st && st.s > 1e-9 ? (v - st.m) / st.s : null;
      const cls = zClass(z, d.better);
      // A boundary metric without a value shows the reason the export recorded in place of its baseline.
      const why = v == null ? ((DX.null_reasons || {})[date] || {})[id] : null;
      const baseTxt = why ? "no value: " + why.text : st ? "28d med " + fmtDef(d, st.m) : "no 28d base";
      const valTxt = v != null ? fmtDef(d, v) : "—";
      const zTxt = z != null ? "z " + sgn(z, 1) : "";
      return `<div class="row-kv day-kv" data-day-sig="${esc(id)}" data-metric="${esc(id)}"${why ? ` data-null-guard="${esc(why.parts.map(p => p.guard).join(" "))}"` : ""} title="${esc(d.tip || d.method || "")}"><span>${esc(d.label)}</span><b>${esc(valTxt)}<small>${esc(baseTxt)}</small></b><span class="z ${cls}">${esc(zTxt)}</span></div>`;
    }

    function dayMetricRow(id, date) {
      const d = DEF[id];
      if (!d) return "";
      const v = dval(id, date);
      const st = priorStats(id, date, 28);
      const z = v != null && st && st.s > 1e-9 ? (v - st.m) / st.s : null;
      const cls = zClass(z, d.better);
      const baseTxt = st ? "28d med " + fmtDef(d, st.m) : "no 28d base";
      const valTxt = v != null ? fmtDef(d, v) : "—";
      const zTxt = z != null ? "z " + sgn(z, 1) : (v == null ? "so far" : "");
      const alias = id === "intensity_min" ? ' data-alias="intensity_minutes"' : "";
      return `<div class="row-kv day-kv" data-day-sig="${esc(id)}" data-metric="${esc(id)}"${alias} title="${esc(d.tip || d.method || "")}"><span>${esc(d.label)}</span><b>${esc(valTxt)}<small>${esc(baseTxt)}</small></b><span class="z ${cls}">${esc(zTxt)}</span></div>`;
    }

    // Nap rows. A metric that exists only on nap days reads "no nap" on a day Garmin recorded none,
    // and "not known" when Garmin's record for the day is incomplete. Never "so far", never a made-up zero.
    function napMetricRow(id, date) {
      const d = DEF[id];
      if (!d) return "";
      if (dval(id, date) != null) return dayMetricRow(id, date);
      const none = dval("nap_min", date) === 0;
      return `<div class="row-kv day-kv" data-day-sig="${esc(id)}" data-metric="${esc(id)}" title="${esc(d.tip || d.method || "")}"><span>${esc(d.label)}</span><b>${none ? "no nap" : "—"}<small></small></b><span class="z">${none ? "" : "not known"}</span></div>`;
    }

    function napWindowText(n) {
      const src = NAP_SOURCES[n.source] || n.source;
      return `${etHM(n.t0)}–${etHM(n.t1)} (${stageDurationText(n.t1 - n.t0)}${src ? ", " + src : ""})`;
    }

    function napNote(date) {
      const wins = napWindowsOn(date), mins = dval("nap_min", date);
      let head;
      if (wins.length) {
        head = wins.map(n => `<b>${esc(napWindowText(n))}</b>${n.feedback ? " · Garmin: " + esc(napFeedbackText(n.feedback)) : ""}`).join("; ") + ".";
      } else if (mins === 0) {
        head = "No nap in Garmin's record for this day.";
      } else if (mins != null) {
        head = `${fmt(mins, 0)} min of naps. Nap windows are listed for the last 90 days only.`;
      } else {
        head = "Naps for this day are not known: Garmin's sleep record was last pulled before the day ended, and naps arrive with it.";
      }
      return head + " A nap is sleep, so its time is left out of the awake stress, stillness and HR-recovery metrics here.";
    }

    function dayTruth(date, night) {
      const hw = dval("hr_wake", date);
      const dhr = daily.hr && daily.hr[date] ? daily.hr[date].avg : null;
      const hwSt = priorStats("hr_wake", date, 28);
      const hwZ = hw != null && hwSt && hwSt.s > 1e-9 ? (hw - hwSt.m) / hwSt.s : null;

      const sa = dval("stress_awake", date);
      const dst = daily.stress && daily.stress[date] ? daily.stress[date].avg : null;
      const saSt = priorStats("stress_awake", date, 28);
      const saZ = sa != null && saSt && saSt.s > 1e-9 ? (sa - saSt.m) / saSt.s : null;
      const sRest = dval("stress_rest_pct", date);

      const bbp = dval("bb_peak", date), bbd = dval("bb_drain", date);
      const dbb = daily.body_battery && daily.body_battery[date];
      const bbpSt = priorStats("bb_peak", date, 28), bbdSt = priorStats("bb_drain", date, 28);

      const stp = dval("steps", date) ?? (daily.steps ? daily.steps[date] : null);
      const sed60 = dval("sed_min_60", date);
      const stpSt = priorStats("steps", date, 28);
      const stpZ = stp != null && stpSt && stpSt.s > 1e-9 ? (stp - stpSt.m) / stpSt.s : null;

      return `<div class="truth" id="dayTruth">
        <figure title="${esc((DEF.hr_wake && DEF.hr_wake.tip) || "")}">
          <figcaption>Waking HR (15m)</figcaption>
          <strong>${hw != null ? fmt(hw, 1) : dhr != null ? fmt(dhr, 0) : "—"}</strong>
          <em>bpm · ${hw != null ? (hwSt ? "28d med " + fmt(hwSt.m, 1) + (hwZ != null ? " · z " + sgn(hwZ, 1) : "") : "post-wake") : (dhr != null ? "day HR avg so far" + (hwSt ? " · 28d wake med " + fmt(hwSt.m, 1) : "") : "no HR")}</em>
        </figure>
        <figure title="${esc((DEF.stress_awake && DEF.stress_awake.tip) || "")}">
          <figcaption>Awake Stress</figcaption>
          <strong>${sa != null ? fmt(sa, 1) : dst != null ? fmt(dst, 1) : "—"}</strong>
          <em>${sa != null ? (saSt ? "28d med " + fmt(saSt.m, 1) : "") + (sRest != null ? " · rest " + fmt(sRest, 0) + "%" : "") + (saZ != null ? " · z " + sgn(saZ, 1) : "") : (dst != null ? "day avg so far" + (saSt ? " · 28d med " + fmt(saSt.m, 1) : "") : "HRV load")}</em>
        </figure>
        <figure title="${esc((DEF.bb_drain && DEF.bb_drain.tip) || "")}">
          <figcaption>Energy Envelope</figcaption>
          <strong>${bbp != null ? fmt(bbp, 0) + (bbd != null ? " → −" + fmt(bbd, 0) : "") : (dbb && dbb.max != null ? fmt(dbb.max, 0) + " → " + fmt(dbb.min, 0) : "—")}</strong>
          <em>${bbp != null ? "peak → drain" : "BB max → min so far"}${bbpSt && bbdSt ? " · 28d " + fmt(bbpSt.m, 0) + " / −" + fmt(bbdSt.m, 0) : ""}</em>
        </figure>
        <figure title="${esc((DEF.steps && DEF.steps.tip) || "")}">
          <figcaption>Movement &amp; Stillness</figcaption>
          <strong>${stp != null ? Math.round(stp) : "—"}</strong>
          <em>steps${sed60 != null ? " · still ≥60m " + fmt(sed60, 0) + "m" : ""}${stpSt ? " · 28d med " + fmt(stpSt.m, 0) + (stpZ != null ? " (z " + sgn(stpZ, 1) + ")" : "") : ""}</em>
        </figure>
      </div>`;
    }

    function dayChipsFor(night, date) {
      const chips = derivedChips(date);
      const dayIds = [
        "hr_wake", "hr_morn_rng", "hr_morn_sd", "hr_morn_pk_m",
        "hr_rec_med", "hr_rec_p90", "hr_rec_max", "hr_rec_n",
        "sed_min_60", "sed_bouts_60", "sed_min_120", "sed_min_180", "longest_sed_h",
        "stress_awake", "stress_hi_min", "stress_rest_pct", "nap_min", "sleep_24h_h",
        "bb_peak", "bb_drain", "steps", "active_bins", "train_load", "activity_min", "intensity_min"
      ];
      dayIds.forEach(id => {
        const d = DEF[id];
        const v = dval(id, date);
        if (!d || v == null) return;
        const st = priorStats(id, date, 28);
        const z = st && st.s > 1e-9 ? (v - st.m) / st.s : null;
        if (z == null || Math.abs(z) < 1.5) return;
        const cls = zClass(z, d.better);
        const badgeCls = cls === "bad" ? "bad" : cls === "good" ? "good" : "warn";
        chips.push(`<span class="chip ${badgeCls}" title="${esc(d.tip || d.method || "")}">${esc(d.label)} ${esc(fmtDef(d, v))} (z ${sgn(z, 1)})</span>`);
      });
      const hrPts = (INTRA_BY_DAY.heart_rate && INTRA_BY_DAY.heart_rate[date]) || [];
      if (date === lastNight && hrPts.length && hrPts[hrPts.length - 1].m < 1380) {
        chips.push(`<span class="chip ctx" title="Current local day in progress; intraday samples synced through ${minToHM(hrPts[hrPts.length - 1].m)} ET.">Day in progress · synced ${minToHM(hrPts[hrPts.length - 1].m)} ET</span>`);
      }
      const acts = (DATA.activities || []).filter(a => a.local_date === date);
      if (acts.length) {
        chips.push(`<span class="chip good" title="Recorded Garmin activities on ${esc(date)}.">${acts.map(a => esc(a.activity_type_key)).join(", ")} · ${fmt(dval("activity_min", date), 0)}m</span>`);
      }
      const h = agent[date];
      if (h && (h.messages || 0) > 80) chips.push(`<span class="chip warn">Agent primed · ${h.messages} msgs</span>`);
      else if (h && (h.calls || 0) > 0) chips.push(`<span class="chip">Agent ${h.calls} calls</span>`);
      if (!chips.length) chips.push(`<span class="chip">Daytime metrics within personal 28d band</span>`);
      return chips.join("");
    }

    function morningPatternNote(date) {
      const dip = dval("hr_dip", date), wake = dval("hr_wake", date), rng = dval("hr_morn_rng", date);
      const wakeSt = priorStats("hr_wake", date, 28), rngSt = priorStats("hr_morn_rng", date, 28);
      if (dip == null && wake == null) return "Pairs overnight hr_dip with post-wake HR (0–120m) to separate blunted nocturnal dipping from morning orthostatic surge.";
      if (dip != null && dip < 10) return `Blunted nocturnal dip (${fmt(dip, 1)}% &lt; 10%)${wake != null ? " with waking HR " + fmt(wake, 1) + " bpm" : ""} — overnight sympathetic withdrawal incomplete.`;
      if (rng != null && rngSt && rng > rngSt.m + 1.5 * rngSt.s) return `Intact nocturnal dip (${fmt(dip, 1)}%) with wide morning HR excursion (${fmt(rng, 0)} bpm vs 28d med ${fmt(rngSt.m, 0)}) — orthostatic/morning surge.`;
      return `Nocturnal dip ${dip != null ? fmt(dip, 1) + "%" : "—"} → waking HR ${wake != null ? fmt(wake, 1) + " bpm" : "—"}${wakeSt ? " (28d med " + fmt(wakeSt.m, 1) + ")" : ""}.`;
    }

    function energyEnvelopeBar(date) {
      const pk = dval("bb_peak", date) ?? (daily.body_battery && daily.body_battery[date] ? daily.body_battery[date].max : null);
      const dr = dval("bb_drain", date);
      if (pk == null) return "";
      const spend = dr != null ? Math.min(pk, Math.max(0, dr)) : 0;
      const rem = Math.max(0, pk - spend);
      return `<div class="env-bar" title="Energy envelope: morning peak ${fmt(pk, 0)} = ${fmt(rem, 0)} remaining reserve + ${fmt(spend, 0)} drained.">
        <i style="width:${rem}%;background:var(--env)"></i>
        <i style="width:${spend}%;background:var(--body-dim)"></i>
      </div>`;
    }

    function dayFamiliesPanel(date, chrono) {
      return `<div class="panel" id="dayFamilies">
        <h2>Daytime physiology · own-baseline comparison (prior 28 days)</h2>
        <p class="note">Every metric is compared against your own prior 28-day rolling median and MAD (z = (value − median) / (1.4826·MAD)). Green = deviation in the metric's <b>better</b> direction (|z| ≥ 1.5); red = against you; hover any metric for its definition and symptom use-case.</p>
        <div class="day-fam-grid">
          <section class="day-fam" data-family="morning_hr">
            <h3><span>Morning HR</span><small>first 2h after wake · orthostatic &amp; set-point</small></h3>
            ${["hr_wake", "hr_morn_pk_m", "hr_morn_rng", "hr_morn_sd", "rhr", "hr_dip"].map(id => dayMetricRow(id, date)).join("")}
            <p class="note">${morningPatternNote(date)}</p>
            ${sparkline(chrono, "x_hr_wake", "#c45c52")}
          </section>
          <section class="day-fam" data-family="hr_recovery">
            <h3><span>Post-spike HR recovery</span><small>awake excursions ≥ base + 2·MAD</small></h3>
            ${["hr_rec_n", "hr_rec_med", "hr_rec_p90", "hr_rec_max"].map(id => dayMetricRow(id, date)).join("")}
            <p class="note">Tracks how quickly HR returns to your 28d awake baseline after workouts or spontaneous daytime spikes (stairs, heat, stress).</p>
            ${sparkline(chrono, "x_hr_rec_med", "#d08a3a")}
          </section>
          <section class="day-fam" data-family="sedentary">
            <h3><span>Sedentary-bout profile</span><small>unbroken awake zero-step stretches</small></h3>
            ${["sed_bouts_60", "sed_min_60", "sed_bouts_120", "sed_min_120", "sed_bouts_180", "sed_min_180", "longest_sed_h"].map(id => dayMetricRow(id, date)).join("")}
            <p class="note">Partitions awake 15-min step bins on worn days into ≥1h, ≥2h, and ≥3h stillness runs (fatigue rest, desk lock-in, spasticity).</p>
            ${sparkline(chrono, "x_sed_min_60", "#c4a05a")}
          </section>
          <section class="day-fam" data-family="day_stress">
            <h3><span>Day stress</span><small>awake HRV-derived autonomic load</small></h3>
            ${["stress_awake", "stress_hi_min", "stress_rest_pct"].map(id => dayMetricRow(id, date)).join("")}
            <p class="note">Separates average awake load from high-stress volume (≥51) and daytime parasympathetic recovery capacity (0–25 rest share).</p>
            ${sparkline(chrono, "x_stress_awake", "#a67c52")}
          </section>
          <section class="day-fam" data-family="energy_envelope">
            <h3><span>Energy envelope</span><small>Body Battery budget vs spend</small></h3>
            ${["bb_peak", "bb_drain", "bb_charge", "bb_charge_rate"].map(id => dayMetricRow(id, date)).join("")}
            ${energyEnvelopeBar(date)}
            <p class="note">Envelope pair: morning peak (starting budget within 4h of wake) vs daily drain (points spent to the day's awake low). Body Battery is Garmin's proprietary composite energy model (HR/HRV/sleep/load inputs, 5–7d learning period) — interpret as a relative budget signal, not a measured quantity.</p>
            ${sparkline(chrono, "x_bb_drain", "#6aa89a")}
          </section>
          <section class="day-fam" data-family="naps">
            <h3><span>Naps</span><small>Garmin nap windows · sleep, not awake time</small></h3>
            ${["nap_min", "nap_n", "nap_end_h", "sleep_24h_h", "nap_stress", "nap_bb"].map(id => napMetricRow(id, date)).join("")}
            <p class="note">${napNote(date)}</p>
            ${sparkline(chrono, "x_nap_min", "#8b9bb8")}
          </section>
          <section class="day-fam" data-family="movement">
            <h3><span>Movement, training &amp; rhythm</span><small>volume, spread &amp; circadian</small></h3>
            ${["steps", "active_bins", "train_load", "activity_min", "intensity_min", "is7", "iv7", "hr_amp", "hr_acro_h", "hr_pr"].map(id => dayMetricRow(id, date)).join("")}
            <p class="note">Pairs daily step volume and active quarter-hours with recorded training load (intensity minutes are a Garmin score derived from HR) and 72h HR cosinor rhythm strength.</p>
            ${sparkline(chrono, "x_steps", "#7d9a64")}
          </section>
        </div>
      </div>`;
    }

    function nightFamiliesPanel(date, chrono) {
      return `<div class="panel" id="nightFamilies">
        <h2>Day↔Night boundary · evening-to-morning transitions</h2>
        <p class="note">Cross-boundary contrasts joining the waking evening to morning recovery (era 2026-07+). Evaluated against your own prior 28-day rolling median and MAD (z = (value − median) / (1.4826·MAD)). Hover any metric for its definition and caveats.</p>
        <div class="day-fam-grid">
          <section class="day-fam" data-family="contrast" style="grid-column: 1 / -1">
            <h3><span>Day↔Night boundary</span><small>wind-down &amp; morning recovery</small></h3>
            ${["presleep_stress_3h", "presleep_hr_3h", "presleep_bb", "morn_eve_stress_gap", "morn_eve_hr_gap", "wake_stress_slope"].map(id => nightMetricRow(id, date)).join("")}
            <p class="note">Pre-sleep load over [onset−3h, onset), bedtime Body Battery budget, evening (18:00→onset) minus morning (wake→wake+2h) contrast gaps, and post-wake stress slope.</p>
            ${sparkline(chrono, "x_presleep_stress_3h", "#c45c52")}
          </section>
        </div>
      </div>`;
    }

    function dayContextRows(date, night, acts) {
      const st = daily.stress && daily.stress[date];
      const hr = daily.hr && daily.hr[date];
      const bb = daily.body_battery && daily.body_battery[date];
      const steps = daily.steps && daily.steps[date];
      const wt = dval("weight_kg", date);
      const actStr = acts.length
        ? acts.map(a => `${a.activity_type_key} (${Math.round((a.duration || 0) / 60)}m${a.average_hr ? ", " + Math.round(a.average_hr) + " bpm" : ""})`).join(", ")
        : "—";
      return [
        ["Wake time (morning start)", night && night.local_wake ? hourMin(night.local_wake) + " (" + night.sleep_h + "h prior sleep)" : "—"],
        ["Day HR min / avg / max", hr ? `${fmt(hr.min, 0)} / ${fmt(hr.avg, 1)} / ${fmt(hr.max, 0)} bpm (n=${hr.n})` : "—"],
        ["Day stress min / avg / max", st ? `${fmt(st.min, 0)} / ${fmt(st.avg, 1)} / ${fmt(st.max, 0)} (n=${st.n})` : "—"],
        ["Body Battery min / avg / max", bb ? `${fmt(bb.min, 0)} / ${fmt(bb.avg, 1)} / ${fmt(bb.max, 0)} (n=${bb.n})` : "—"],
        ["Steps (worn day)", steps != null ? Math.round(steps) + " steps" : "—"],
        ["Naps (Garmin)", napWindowsOn(date).length ? napWindowsOn(date).map(napWindowText).join(", ")
          : dval("nap_min", date) === 0 ? "none recorded" : dval("nap_min", date) != null ? fmt(dval("nap_min", date), 0) + " min" : "—"],
        ["Recorded activities", actStr],
        ["Training load / intensity", `${fmt(dval("train_load", date), 0)} load · ${fmt(dval("intensity_min", date), 0)} intensity min`],
        ["Scale weight", wt != null ? fmt(wt, 1) + " kg" : "—"]
      ].map(([k, v]) => `<div class="row-kv"><span>${k}</span><b>${esc(v)}</b></div>`).join("");
    }
