    function renderStage() {
      if (typeof clearLaneHover === "function") clearLaneHover();
      const date = state.selected;
      const night = nightsByDate[date];
      const h = agent[date] || {};
      const st = daily.stress && daily.stress[date];
      const steps = daily.steps && daily.steps[date];
      const hr = daily.hr && daily.hr[date];
      const bb = daily.body_battery && daily.body_battery[date];
      const acts = (DATA.activities || []).filter(a => a.local_date === date);
      const dt = parseYMD(date);
      const title = dt.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", year: "numeric" });
      const when = night
        ? `Bed ${hourMin(night.local_bed)} → wake ${hourMin(night.local_wake)} · night label ${date} · UTC ${String(night.start_ts).slice(0, 16)}`
        : `Local day ${date} · no sleep row`;
      const chrono = dateRange(lastNight, state.range);


      syncViewToggle();
      if (state.view === "fullday") {
        const dPrev = shiftYMD(date, -1);
        const spanText = formatCycleSpan(dPrev, date);
        const { t0, t1, spanSec } = cycleUtcWindow(dPrev, date);
        const sleep = cycleSleepWindow(date, night);
        const rawHr = (DATA.intra && DATA.intra.heart_rate) || [];
        const hrPts = rawHr.filter(p => p && p.v != null && p.t >= t0 && p.t <= t1);
        const hasIntra = hrPts.length > 0;
        const fullWhen = `12:00 ${dPrev} → 12:00 ${date} ET · Wake date ${date}${sleep && sleep.wakeHM ? " · Wake " + sleep.wakeHM : ""}`;
        document.getElementById("stage").innerHTML = `
          ${noteworthyPanel()}
          <div class="kicker">24h unified cycle · Full-day view</div>
          <h1>Full day · ${esc(spanText)}</h1>
          <div class="when">${esc(fullWhen)}</div>
          ${fullDayTruth(date, night)}
          <div class="chips">${fullDayChipsFor(night, date)}</div>
          ${fullDayCanvasPanel(date, night, dPrev, spanText, t0, t1, spanSec, sleep, hasIntra)}
          ${nightFamiliesPanel(date, chrono)}
          ${signalsPanel(date)}
          <div class="lanes">
            <div class="panel">
              <h2>Cycle context &amp; daytime telemetry</h2>
              ${dayContextRows(date, night, acts)}
            </div>
            <div class="panel">
              <div class="outdoor-wx" id="outdoorWx"><h2>Outdoor · Open-Meteo</h2>
              ${outdoorRows(date)}</div>
              <div class="agent-load" id="agentLoad"><h2 style="margin-top:12px">Agent load</h2>
              <div class="row-kv"><span>Sessions started</span><b>${h.sessions_started ?? h.sessions ?? "—"}</b></div>
              <div class="row-kv"><span>API calls</span><b>${h.calls ?? "—"}</b></div>
              <div class="row-kv"><span>Messages</span><b>${h.messages ?? "—"}</b></div>
              <div class="row-kv"><span>Input tokens</span><b>${h.input_tok != null ? Math.round(h.input_tok) : "—"}</b></div>
              <div class="row-kv"><span>Output tokens</span><b>${h.output_tok != null ? Math.round(h.output_tok) : "—"}</b></div>
              <div class="row-kv"><span>Local-model rows</span><b>${h.local_rows ?? "—"}</b></div>
              ${sparkline(chrono, "agent_msgs", "#8b9bb8")}</div>
            </div>
          </div>
          ${daytimeLabPanel(date)}
          ${correlatePanel()}
        `;
        wireCorrelate();
        wireSignals();
        wireDaytimeLab();
        wireNoteworthy(document.getElementById("stage"));
        if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(document.getElementById("stage"));
        return;
      }
      if (state.view === "day") {
        const hrPts = (INTRA_BY_DAY.heart_rate && INTRA_BY_DAY.heart_rate[date]) || [];
        const covWhen = hrPts.length
          ? `Intraday ${minToHM(hrPts[0].m)}–${minToHM(hrPts[hrPts.length - 1].m)} ET`
          : `Summary-only day (${intraGapText([date], true) || "outside 7d intraday window"})`;
        const dayWhen = night && night.local_wake
          ? `Wake ${hourMin(night.local_wake)} · ${covWhen} · local date ${date}`
          : `${covWhen} · local date ${date}`;
        document.getElementById("stage").innerHTML = `
          ${noteworthyPanel()}
          <div class="kicker">Selected local day · Day view</div>
          <h1>${esc(title)}</h1>
          <div class="when">${esc(dayWhen)}</div>
          ${dayTruth(date, night)}
          <div class="chips">${dayChipsFor(night, date)}</div>
          ${daySoFarPanel(date, night)}
          ${dayFamiliesPanel(date, chrono)}
          ${signalsPanel(date)}
          <div class="lanes">
            <div class="panel">
              <h2>Daytime context &amp; activities</h2>
              ${dayContextRows(date, night, acts)}
            </div>
            <div class="panel">
              <div class="outdoor-wx" id="outdoorWx"><h2>Outdoor · Open-Meteo</h2>
              ${outdoorRows(date)}</div>
              <div class="agent-load" id="agentLoad"><h2 style="margin-top:12px">Agent load</h2>
              <div class="row-kv"><span>Sessions started</span><b>${h.sessions_started ?? h.sessions ?? "—"}</b></div>
              <div class="row-kv"><span>API calls</span><b>${h.calls ?? "—"}</b></div>
              <div class="row-kv"><span>Messages</span><b>${h.messages ?? "—"}</b></div>
              <div class="row-kv"><span>Input tokens</span><b>${h.input_tok != null ? Math.round(h.input_tok) : "—"}</b></div>
              <div class="row-kv"><span>Output tokens</span><b>${h.output_tok != null ? Math.round(h.output_tok) : "—"}</b></div>
              <div class="row-kv"><span>Local-model rows</span><b>${h.local_rows ?? "—"}</b></div>
              ${sparkline(chrono, "agent_msgs", "#8b9bb8")}</div>
            </div>
          </div>
          ${daytimeLabPanel(date)}
          ${correlatePanel()}
        `;
        wireCorrelate();
        wireSignals();
        wireDaytimeLab();
        wireNoteworthy(document.getElementById("stage"));
        if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(document.getElementById("stage"));
        return;
      }
      document.getElementById("stage").innerHTML = `
        ${noteworthyPanel()}
        <div class="kicker">Selected local day</div>
        <h1>${esc(title)}</h1>
        <div class="when">${esc(when)}</div>
        <div class="truth">
          <figure>
            <figcaption>Overnight HRV</figcaption>
            <strong>${night && night.hrv_ms != null ? Math.round(night.hrv_ms) : "—"}</strong>
            <em>ms${night && night.hrv_baseline_21d != null ? " · baseline " + night.hrv_baseline_21d : ""} · truth</em>
          </figure>
          <figure>
            <figcaption>Deep</figcaption>
            <strong>${night ? num(night.deep_min, 0) : "—"}</strong>
            <em>minutes · architecture</em>
          </figure>
          <figure>
            <figcaption>REM</figcaption>
            <strong>${night ? num(night.rem_min, 0) : "—"}</strong>
            <em>minutes · architecture</em>
          </figure>
          <figure>
            <figcaption>Resting HR</figcaption>
            <strong>${night && night.rhr != null ? night.rhr : "—"}</strong>
            <em>bpm · truth</em>
          </figure>
        </div>
        <div class="chips">${chipsFor(night, date)}</div>
        <div class="panel">
          <h2>Hypnogram</h2>
          ${hypnoSVG(night)}
        </div>
        ${nightLanesPanel(night)}
        ${nightFamiliesPanel(date, chrono)}
        ${signalsPanel(date)}
        <div class="lanes">
          <div class="panel">
            <h2>Context</h2>
            <div class="row-kv"><span>Sleep duration</span><b>${night ? night.sleep_h + " h" : "—"}</b></div>
            <div class="row-kv"><span>Overnight stress</span><b>${night && night.avg_sleep_stress != null ? night.avg_sleep_stress : "—"}</b></div>
            <div class="row-kv"><span>Day stress avg</span><b>${st ? st.avg : "—"}</b></div>
            <div class="row-kv"><span>Day HR avg</span><b>${hr ? hr.avg : "—"}</b></div>
            <div class="row-kv"><span>Body battery avg</span><b>${bb ? bb.avg : "—"}</b></div>
            <div class="row-kv"><span>Steps</span><b>${steps != null ? Math.round(steps) : "—"}</b></div>
            <div class="row-kv"><span>Activities</span><b>${acts.length ? acts.map(a => a.activity_type_key).join(", ") : "—"}</b></div>
            <div class="row-kv"><span>SpO2 avg / low</span><b>${night ? (night.average_spo2 ?? "—") + " / " + (night.lowest_spo2 ?? "—") : "—"}</b></div>
          </div>
          <div class="panel">
            <div class="outdoor-wx" id="outdoorWx"><h2>Outdoor · Open-Meteo</h2>
            ${outdoorRows(date)}</div>
            <div class="agent-load" id="agentLoad"><h2 style="margin-top:12px">Agent load</h2>
            <div class="row-kv"><span>Sessions started</span><b>${h.sessions_started ?? h.sessions ?? "—"}</b></div>
            <div class="row-kv"><span>API calls</span><b>${h.calls ?? "—"}</b></div>
            <div class="row-kv"><span>Messages</span><b>${h.messages ?? "—"}</b></div>
            <div class="row-kv"><span>Input tokens</span><b>${h.input_tok != null ? Math.round(h.input_tok) : "—"}</b></div>
            <div class="row-kv"><span>Output tokens</span><b>${h.output_tok != null ? Math.round(h.output_tok) : "—"}</b></div>
            <div class="row-kv"><span>Local-model rows</span><b>${h.local_rows ?? "—"}</b></div>
            ${sparkline(chrono, "agent_msgs", "#8b9bb8")}</div>
          </div>
        </div>
        ${correlatePanel()}
      `;
      wireCorrelate();
      wireSignals();
      wireNoteworthy(document.getElementById("stage"));
      if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(document.getElementById("stage"));
    }
