// Headless checks & parity dump for temperature display:
// Stored state and page statistics stay in °C; °F appears only at display.
// Runs against either constellation-review.html or constellation-chart.html via verify_page.mjs.
export default [
  {
    label: "wait for page boot",
    until: () => (typeof renderStage === "function"
      ? (document.getElementById("correlate") !== null && typeof openMetricInspector === "function")
      : (typeof seriesMap !== "undefined" && Object.keys(seriesMap).length > 0 && typeof openMetricInspector === "function")),
    timeout: 60000,
  },
  {
    label: "review: Day view outdoor rows for three fixed past dates (+ logged indoor)",
    eval: () => {
      if (typeof renderStage !== "function") return { skipped: "chart" };
      const prevView = state.view, prevSel = state.selected, prevEvents = events.slice();
      try {
        events.push({
          id: "__tp_env_1", kind: "environment", local_date: "2026-10-15",
          ts_local: "2026-10-15T14:00", ts_utc: "2026-10-15T18:00:00Z",
          source: "manual", status: "confirmed", tags: ["environment"],
          payload: { temp_c: 21.5, humidity: 48, notes: "" }, extra: {}
        });
        setView("day");
        const dates = ["2026-07-15", "2026-09-15", "2026-10-15"];
        const lines = [];
        let outdoorSection = null;
        for (const dt of dates) {
          state.selected = dt;
          invalidate();
          render();
          const rows = [...document.querySelectorAll("#outdoorWx .row-kv")].map(r => {
            const k = (r.querySelector("span")?.textContent || "").replace(/\s+/g, " ").trim();
            const v = (r.querySelector("b")?.textContent || "").replace(/\s+/g, " ").trim();
            return `outdoor:${dt}:${k} => ${v}`;
          });
          lines.push(...rows);
          if (dt === "2026-07-15" && window.AnalystSections) {
            const cap = window.AnalystSections.capture("outdoor");
            outdoorSection = cap && cap.selection && cap.selection.shown ? cap.selection.shown.rows : null;
          }
        }
        return { lines, outdoorSection };
      } finally {
        events.length = 0; events.push(...prevEvents);
        state.selected = prevSel; setView(prevView); invalidate(); render();
      }
    },
    dump: "outdoor",
    truthy: true,
  },
  {
    label: "review: inspector on absolute (tmax_c), delta (t_range_c), and logged indoor_c",
    eval: () => {
      if (typeof renderStage !== "function") return { skipped: "chart" };
      const prevEvents = events.slice();
      const grab = (id, dt) => {
        openMetricInspector(id, dt);
        const root = document.getElementById("metricInspector");
        const lines = [];
        const title = (root.querySelector("#inspectorTitle")?.textContent || "").replace(/\s+/g, " ").trim();
        const sub = (root.querySelector(".inspector-sub")?.textContent || "").replace(/\s+/g, " ").trim();
        lines.push(`title => ${title}`, `sub => ${sub}`);
        root.querySelectorAll(".inspector-stat").forEach(st => {
          const l = (st.querySelector(".inspector-stat-label")?.textContent || "").replace(/\s+/g, " ").trim();
          const v = (st.querySelector(".inspector-stat-val")?.textContent || "").replace(/\s+/g, " ").trim();
          const s = (st.querySelector(".inspector-stat-sub")?.textContent || "").replace(/\s+/g, " ").trim();
          lines.push(`stat:${l} => ${v} (${s})`);
        });
        root.querySelectorAll(".inspector-section").forEach(sec => {
          const h = (sec.querySelector(".inspector-section-title")?.textContent || "").replace(/\s+/g, " ").trim();
          const dts = sec.querySelectorAll("dt"), dds = sec.querySelectorAll("dd");
          for (let i = 0; i < dts.length && i < dds.length; i++) {
            const k = dts[i].textContent.replace(/\s+/g, " ").trim();
            const v = dds[i].textContent.replace(/\s+/g, " ").trim();
            if (/median|SD|z-score|Range|Theil-Sen|Valid/i.test(k)) lines.push(`sec:${h}:${k} => ${v}`);
          }
        });
        const tech = {};
        const tdts = root.querySelectorAll(".inspector-tech dt"), tdds = root.querySelectorAll(".inspector-tech dd");
        for (let i = 0; i < tdts.length && i < tdds.length; i++) {
          tech[tdts[i].textContent.trim()] = tdds[i].textContent.trim();
        }
        const cap = window.AnalystSections ? window.AnalystSections.capture("inspector") : null;
        closeInspector();
        return { lines, rawUnrounded: tech["Raw unrounded"], sectionShown: cap && cap.selection ? cap.selection.shown : null };
      };
      try {
        const tmax_c = grab("tmax_c", "2026-07-15");
        const t_range_c = grab("t_range_c", "2026-09-15");
        // Seed 10 fixed past days of logged indoor temperature so indoor_c has a 28d baseline.
        for (let i = 0; i < 10; i++) {
          const dt = addDays("2026-10-06", i);
          const tc = i === 9 ? 21.5 : 20.0 + (i % 4) * 0.5;
          events.push({
            id: "__tp_env_b" + i, kind: "environment", local_date: dt,
            ts_local: dt + "T12:00", ts_utc: dt + "T16:00:00Z",
            source: "manual", status: "confirmed", tags: ["environment"],
            payload: { temp_c: tc, humidity: 45, notes: "" }, extra: {}
          });
        }
        invalidate();
        const indoor_c = grab("indoor_c", "2026-10-15");
        return { tmax_c, t_range_c, indoor_c };
      } finally {
        events.length = 0; events.push(...prevEvents);
        invalidate();
      }
    },
    dump: "review-inspector",
    truthy: true,
  },
  {
    label: "review: Noteworthy cards for temperature metrics (absolute, delta, sustained)",
    eval: async () => {
      if (typeof renderStage !== "function") return { skipped: "chart" };
      const saved = {
        result: NW.result, config: NW.config, selected: NW.selected,
        reconciled: NW.reconciled, expanded: NW.expanded, filter: NW.filter,
        status: NW.status, error: NW.error
      };
      try {
        const rJul = await window.Noteworthy.generate({ end: "2026-07-31", defs: DEFS, daily: DX.daily });
        const rSep = await window.Noteworthy.generate({ end: "2026-09-30", defs: DEFS, daily: DX.daily });
        const tminU = rJul.candidates.find(c => c.category === "unusual" && c.metric === "tmin_c" && c.end === "2026-07-24");
        const trangeU = rSep.candidates.find(c => c.category === "unusual" && c.metric === "t_range_c" && c.end === "2026-09-22");
        const tmaxS = rSep.candidates.find(c => c.category === "sustained" && c.metric === "tmax_c");
        const picked = [tminU, trangeU, tmaxS].filter(Boolean);
        NW.result = { rule_version: "noteworthy-v1", start: "2026-07-02", end: "2026-09-30", candidates: picked, policy: "parity", categories: [] };
        NW.selected = picked;
        NW.reconciled = window.Noteworthy.reconcile(picked, []);
        NW.config = { outcome: state.cx.y, mode: state.cx.mode, win: state.cx.win, end: "2026-09-30", generatedAt: "fixed" };
        NW.expanded = true;
        NW.filter = "active";
        nwRefresh();
        const lines = [];
        document.querySelectorAll("#nwList article.nw-item").forEach(art => {
          const det = art.querySelector("details.nw-details");
          if (det) det.setAttribute("open", "");
          const head = (art.querySelector("h3")?.textContent || "").replace(/\s+/g, " ").trim();
          const sum = (art.querySelector(".nw-card-summary")?.textContent || "").replace(/\s+/g, " ").trim();
          lines.push(`nw:${head}:summary => ${sum}`);
          const dts = art.querySelectorAll(".nw-ev dt"), dds = art.querySelectorAll(".nw-ev dd");
          for (let i = 0; i < dts.length && i < dds.length; i++) {
            const k = dts[i].textContent.replace(/\s+/g, " ").trim();
            const v = dds[i].textContent.replace(/\s+/g, " ").trim();
            if (/Value|Prior baseline|Measured dates|Deviation/i.test(k)) lines.push(`nw:${head}:${k} => ${v}`);
          }
        });
        const cap = window.AnalystSections ? window.AnalystSections.capture("noteworthy") : null;
        window.__tpSavedNW = saved; // keep NW populated for the AnalystInsights step
        return {
          pickedIds: picked.map(c => c.id),
          lines,
          sectionFindings: cap && cap.selection && cap.selection.shown ? cap.selection.shown.findings : null,
          sectionUnderlying: cap && cap.selection && cap.selection.underlying ? cap.selection.underlying.default_view : null,
        };
      } catch (e) {
        Object.assign(NW, saved); nwRefresh();
        throw e;
      }
    },
    dump: "noteworthy",
    truthy: true,
  },
  {
    label: "review: AnalystInsights bundle lines carrying a temperature",
    eval: async () => {
      if (typeof renderStage !== "function") return { skipped: "chart" };
      const prevEvents = events.slice();
      try {
        const evDate = addDays(lastNight, -2);
        events.push({
          id: "__tp_env_ai", kind: "environment", local_date: evDate,
          ts_local: evDate + "T15:00", ts_utc: evDate + "T19:00:00Z",
          source: "manual", status: "confirmed", tags: ["environment"],
          payload: { temp_c: 21.5, humidity: 45, notes: "" }, extra: {}
        });
        const built = await window.AnalystInsights.build();
        const tempMetrics = new Set(["tmax_c", "tmin_c", "t_range_c", "tmax_d24", "app_tmax_c", "dew_c"]);
        const items = built.context.items
          .filter(it => (it.data && tempMetrics.has(it.data.metric)) || (it.source === "event" && it.data && it.data.kind === "environment"))
          .map(it => ({
            source: it.source,
            title: it.title,
            data: it.source === "event"
              ? Object.assign({}, it.data, { day: "<fixed>" })
              : it.data
          }));
        const lines = items.map(it => `insights:${it.source}:${it.data.metric || it.data.kind} => ${it.title} | val=${it.data.value ?? ""} med=${it.data.baseline_median ?? ""} unit=${it.data.unit ?? ""}`);
        return { lines, items };
      } finally {
        events.length = 0; events.push(...prevEvents);
        if (window.__tpSavedNW) { Object.assign(NW, window.__tpSavedNW); delete window.__tpSavedNW; nwRefresh(); }
        invalidate();
      }
    },
    dump: "insights",
    truthy: true,
  },
  {
    label: "review: Correlate pair with temperature series (raw + anom) & symptom context",
    eval: () => {
      if (typeof renderStage !== "function") return { skipped: "chart" };
      const prevCx = Object.assign({}, state.cx), prevSel = state.selected, prevEvents = events.slice();
      try {
        // Seed 2 confirmed symptom flags on fixed past dates + 6 logged indoor temps for scatter/context parity
        for (const dt of ["2026-07-15", "2026-09-15"]) {
          events.push({
            id: "__tp_ms_" + dt, kind: "symptom", local_date: dt,
            ts_local: dt + "T10:00", ts_utc: dt + "T14:00:00Z",
            source: "manual", status: "confirmed", tags: ["symptom"],
            payload: { changes: { fog: { overall: "worse" } }, notes: "" }, extra: {}
          });
        }
        for (let i = 0; i < 6; i++) {
          const dt = addDays("2026-10-10", i);
          events.push({
            id: "__tp_env_c" + i, kind: "environment", local_date: dt,
            ts_local: dt + "T12:00", ts_utc: dt + "T16:00:00Z",
            source: "manual", status: "confirmed", tags: ["environment"],
            payload: { temp_c: 20.0 + i * 0.5, humidity: 45, notes: "" }, extra: {}
          });
        }
        const tempKeys = ["x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24", "x_app_tmax_c", "x_dew_c", "indoor_c"];
        const runPair = (x, y, mode) => {
          state.selected = "2026-09-15";
          state.cx = { x, y, lag: 0, mode, win: "all", dir: "y", marker: "fog:worse" };
          invalidate();
          renderStage();
          const summary = (document.getElementById("cxSummary")?.textContent || "").replace(/\s+/g, " ").trim();
          const legend = [...document.querySelectorAll("#correlate .legend span")].map(s => s.textContent.replace(/\s+/g, " ").trim());
          const ctxNote = [...document.querySelectorAll("#eventContext p.note")].map(p => p.textContent.replace(/\s+/g, " ").trim());
          const ctxRows = [...document.querySelectorAll("#eventContext table.scan tbody tr")].map(tr =>
            [...tr.cells].map(td => td.textContent.trim()).join(" | "));
          const cap = window.AnalystSections ? window.AnalystSections.capture("correlate") : null;
          return { summary, legend, ctxNote: ctxNote[1] || "", ctxRows, scatterLegendSection: cap && cap.selection && cap.selection.underlying ? cap.selection.underlying.scatter_legend : null };
        };
        const rawDelta = runPair("x_tmax_c", "x_t_range_c", "raw");
        const options = tempKeys.map(k => {
          const opt = document.querySelector(`#cxk option[value="${k}"]`);
          return `${k} => ${opt ? opt.textContent.trim() : "MISSING"}`;
        });
        const anomDelta = runPair("x_tmax_c", "x_t_range_c", "anom");
        const rawAbsY = runPair("indoor_c", "x_tmax_c", "raw");
        const anomAbsY = runPair("indoor_c", "x_tmax_c", "anom");
        return { options, rawDelta, anomDelta, rawAbsY, anomAbsY };
      } finally {
        events.length = 0; events.push(...prevEvents);
        state.cx = prevCx; state.selected = prevSel;
        invalidate(); renderStage();
      }
    },
    dump: "correlate",
    truthy: true,
  },
  {
    label: "chart: fixed 3M window @ 2026-09-15 with Source=x_tmax_c, overlay=x_t_range_c, studies, defcards & inspectors",
    eval: () => {
      if (typeof rebuildChart !== "function") return { skipped: "review" };
      const prevEvents = events.slice();
      window.__tpPrevChartEvents = prevEvents;
      // Seed 10 fixed past days of logged indoor temperature around 2026-09-15
      for (let i = 0; i < 10; i++) {
        const dt = ymdFromUnix(dayUnix("2026-09-06") + i * 86400);
        const tc = i === 9 ? 21.5 : 20.0 + (i % 4) * 0.5;
        events.push({
          id: "__tp_cenv_" + i, kind: "environment", local_date: dt,
          ts_local: dt + "T12:00", ts_utc: dt + "T16:00:00Z",
          source: "manual", status: "confirmed", tags: ["environment"],
          payload: { temp_c: tc, humidity: 48, notes: "" }, extra: {}
        });
      }
      rebuildEventMaps();
      state.range = "3M";
      state.navDate = "2026-09-15";
      state.selDate = "2026-09-15";
      state.scale = "raw";
      state.active = new Set(["x_tmax_c", "x_t_range_c", "indoor_c"]);
      state.source = "x_tmax_c";
      Object.keys(state.studies).forEach(k => { state.studies[k] = false; });
      state.studies.sma = true;
      state.studies.ema = true;
      state.studies.bb = true;
      state.studies.minmax = true;
      state.studies.median = true;
      state.studies.base = true;
      state.studies.cp = true;
      render();

      const tempIds = ["x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24", "x_app_tmax_c", "x_dew_c", "indoor_c"];
      const rail = tempIds.map(id => {
        const b = document.querySelector(`#rail .mrow[data-m="${id}"]`);
        return b ? `${id} => ${b.textContent.replace(/\s+/g, " ").trim()}` : `${id} => MISSING`;
      });
      const grabDef = () => {
        const card = document.querySelector("#defslot .defcard");
        if (!card) return [];
        const lines = ["title => " + (card.querySelector(".t")?.textContent || "").replace(/\s+/g, " ").trim()];
        const dts = card.querySelectorAll("dl dt"), dds = card.querySelectorAll("dl dd");
        for (let i = 0; i < dts.length && i < dds.length; i++) {
          lines.push(`dl:${dts[i].textContent.trim()} => ${dds[i].textContent.replace(/\s+/g, " ").trim()}`);
        }
        return lines;
      };
      const grabInsp = (id) => {
        openMetricInspector(id, "2026-09-15");
        const root = document.getElementById("metricInspector");
        const lines = [
          "title => " + (root.querySelector("#inspectorTitle")?.textContent || "").replace(/\s+/g, " ").trim(),
          "sub => " + (root.querySelector(".inspector-sub")?.textContent || "").replace(/\s+/g, " ").trim()
        ];
        root.querySelectorAll(".inspector-stat").forEach(st => {
          const l = (st.querySelector(".inspector-stat-label")?.textContent || "").replace(/\s+/g, " ").trim();
          const v = (st.querySelector(".inspector-stat-val")?.textContent || "").replace(/\s+/g, " ").trim();
          const s = (st.querySelector(".inspector-stat-sub")?.textContent || "").replace(/\s+/g, " ").trim();
          lines.push(`stat:${l} => ${v} (${s})`);
        });
        root.querySelectorAll(".inspector-section").forEach(sec => {
          const h = (sec.querySelector(".inspector-section-title")?.textContent || "").replace(/\s+/g, " ").trim();
          const dts = sec.querySelectorAll("dt"), dds = sec.querySelectorAll("dd");
          for (let i = 0; i < dts.length && i < dds.length; i++) {
            const k = dts[i].textContent.replace(/\s+/g, " ").trim();
            const v = dds[i].textContent.replace(/\s+/g, " ").trim();
            if (/median|SD|z-score|Range|Theil-Sen|Valid/i.test(k)) lines.push(`sec:${h}:${k} => ${v}`);
          }
        });
        const tech = {};
        const tdts = root.querySelectorAll(".inspector-tech dt"), tdds = root.querySelectorAll(".inspector-tech dd");
        for (let i = 0; i < tdts.length && i < tdds.length; i++) tech[tdts[i].textContent.trim()] = tdds[i].textContent.trim();
        closeInspector();
        return { lines, rawUnrounded: tech["Raw unrounded"] };
      };

      const tSep = dayUnix("2026-09-15");
      const valAt = s => {
        if (!s || typeof s.data !== "function") return null;
        const p = s.data().find(q => q.time === tSep);
        return p ? Number(p.value).toFixed(1) : null;
      };
      const plottedAtSep15 = [
        `series:x_tmax_c => ${valAt(seriesMap.x_tmax_c)}`,
        `series:x_t_range_c => ${valAt(seriesMap.x_t_range_c)}`,
        `series:indoor_c => ${valAt(seriesMap.indoor_c)}`,
        ...studySeries.map(s => {
          const meta = seriesLabel.get(s) || { label: "study", unit: "" };
          return `study:${meta.label} (${meta.unit}) => ${valAt(s)}`;
        })
      ];
      const cpMarkers = seriesMap.x_tmax_c && typeof seriesMap.x_tmax_c.markers === "function"
        ? seriesMap.x_tmax_c.markers().filter(m => m.text && m.text.startsWith("Δ")).map(m => `${ymdFromUnix(m.time)}:${m.text}`)
        : [];
      const defTmax = grabDef();
      const inspTmax = grabInsp("x_tmax_c");

      // Switch Source to delta metric x_t_range_c
      state.source = "x_t_range_c";
      render();
      const defTrange = grabDef();
      const inspTrange = grabInsp("x_t_range_c");

      // Check z scale (must be dimensionless, no °C->°F shift)
      state.source = "x_tmax_c";
      state.scale = "z";
      render();
      const zAtSep15 = valAt(seriesMap.x_tmax_c);

      // Prepare clean state for hover tooltip steps: raw scale, x_tmax_c + x_t_range_c + SMA 21
      state.scale = "raw";
      state.active = new Set(["x_tmax_c", "x_t_range_c"]);
      state.source = "x_tmax_c";
      Object.keys(state.studies).forEach(k => { state.studies[k] = false; });
      state.studies.sma = true;
      render();

      return { rail, defTmax, defTrange, plottedAtSep15, cpMarkers, zAtSep15, inspTmax, inspTrange };
    },
    dump: "chart-state",
    truthy: true,
    after: 700,
  },
  {
    label: "chart: hover on x_tmax_c source line",
    hover: () => {
      if (typeof rebuildChart !== "function") return { x: 0, y: 0 };
      const s = seriesMap.x_tmax_c, sm = studySeries[0];
      // The line is drawn beyond the window on both sides: hover a point that is on screen.
      const w = visibleWindow();
      const pts = s.data().filter(q => q.time >= w.from && q.time <= w.to), smMap = Object.fromEntries(sm.data().map(q => [q.time, q.value]));
      let p = pts.find(q => q.time === dayUnix("2026-09-15")) || pts[Math.floor(pts.length / 2)];
      // Prefer a point where x_tmax_c is well separated from SMA 21 so hover picks the metric line
      let bestGap = -1;
      pts.forEach(q => {
        const sv = smMap[q.time];
        if (sv == null) return;
        const g = Math.abs(q.value - sv);
        if (g > bestGap) { bestGap = g; p = q; }
      });
      const r = document.getElementById("chart").getBoundingClientRect();
      let leftW = 0; try { leftW = chart.priceScale("left").width(); } catch {}
      window.__tpHover = { p, leftW, rl: r.left, rt: r.top };
      return { x: r.left + leftW + chart.timeScale().timeToCoordinate(p.time), y: r.top + s.priceToCoordinate(p.value) };
    },
  },
  {
    label: "chart: tooltip & readout on x_tmax_c",
    eval: () => {
      if (typeof rebuildChart !== "function") return { skipped: "review" };
      const tip = document.getElementById("hoverTip");
      return {
        tipOn: tip.classList.contains("on"),
        tip: tip.textContent.replace(/\s+/g, " ").trim(),
        readout: document.getElementById("readout").textContent.replace(/\s+/g, " ").trim()
      };
    },
    dump: "chart-tip-tmax",
    truthy: true,
  },
  {
    label: "chart: hover on x_t_range_c overlay line",
    hover: () => {
      if (typeof rebuildChart !== "function") return { x: 0, y: 0 };
      const s = seriesMap.x_t_range_c;
      const pts = s.data();
      const p = pts.find(q => q.time === dayUnix("2026-09-15")) || pts[Math.floor(pts.length / 2)];
      const { leftW, rl, rt } = window.__tpHover;
      return { x: rl + leftW + chart.timeScale().timeToCoordinate(p.time), y: rt + s.priceToCoordinate(p.value) };
    },
  },
  {
    label: "chart: tooltip on x_t_range_c overlay",
    eval: () => {
      if (typeof rebuildChart !== "function") return { skipped: "review" };
      const tip = document.getElementById("hoverTip");
      return {
        tipOn: tip.classList.contains("on"),
        tip: tip.textContent.replace(/\s+/g, " ").trim(),
        readout: document.getElementById("readout").textContent.replace(/\s+/g, " ").trim()
      };
    },
    dump: "chart-tip-trange",
    truthy: true,
  },
  {
    label: "chart: hover on SMA study line (Outdoor max temp)",
    hover: () => {
      if (typeof rebuildChart !== "function") return { x: 0, y: 0 };
      const sm = studySeries[0], { p, leftW, rl, rt } = window.__tpHover;
      const q = sm.data().find(z => z.time === p.time) || sm.data()[Math.floor(sm.data().length / 2)];
      return { x: rl + leftW + chart.timeScale().timeToCoordinate(q.time), y: rt + sm.priceToCoordinate(q.value) };
    },
  },
  {
    label: "chart: tooltip on SMA study line",
    eval: () => {
      if (typeof rebuildChart !== "function") return { skipped: "review" };
      const tip = document.getElementById("hoverTip");
      return {
        tipOn: tip.classList.contains("on"),
        tip: tip.textContent.replace(/\s+/g, " ").trim()
      };
    },
    dump: "chart-tip-sma",
    truthy: true,
  },
  {
    label: "display invariants: units read °F, delta has no +32, spread stats have no +32",
    eval: () => {
      const errs = [];
      if (typeof renderStage === "function") {
        // Review invariants (independent of any baseline dump)
        const prevView = state.view, prevSel = state.selected, prevCx = Object.assign({}, state.cx);
        try {
          state.selected = "2026-07-15"; setView("day"); render();
          const wxRows = [...document.querySelectorAll("#outdoorWx .row-kv")].map(r => r.textContent);
          if (!wxRows.some(t => t.includes("Max / feels-like") && t.includes("°F"))) errs.push("outdoor Max row missing °F");
          if (!wxRows.some(t => t.includes("dew point") && t.includes("°F"))) errs.push("outdoor dew point missing °F");
          if (wxRows.some(t => t.includes("°C"))) errs.push("outdoor rows leaked °C");

          // Inspector on delta metric t_range_c: unit is °F, value & median have no +32, Robust SD has no +32
          openMetricInspector("t_range_c", "2026-09-15");
          const root = document.getElementById("metricInspector");
          const sub = root.querySelector(".inspector-sub")?.textContent || "";
          const obs = root.querySelector(".inspector-stat-val")?.textContent || "";
          if (!sub.includes("Units: °F")) errs.push("t_range_c inspector sub not °F: " + sub);
          if (!obs.includes("°F")) errs.push("t_range_c inspector obs not °F: " + obs);
          const obsN = parseFloat(obs);
          if (!Number.isFinite(obsN) || obsN > 40) errs.push("t_range_c obs looks like +32 bug: " + obs);
          const dts = [...root.querySelectorAll(".inspector-section dt")];
          const dds = [...root.querySelectorAll(".inspector-section dd")];
          const getDD = pat => { const i = dts.findIndex(x => pat.test(x.textContent)); return i >= 0 ? dds[i].textContent.trim() : ""; };
          const medStr = getDD(/Rolling median/i), rsdStr = getDD(/Robust SD/i);
          if (!medStr.includes("°F") || !Number.isFinite(parseFloat(medStr)) || parseFloat(medStr) > 40) errs.push("t_range_c median bad: " + medStr);
          if (!Number.isFinite(parseFloat(rsdStr)) || parseFloat(rsdStr) > 25) errs.push("t_range_c rsd looks like +32 bug: " + rsdStr);
          closeInspector();

          // Inspector on absolute metric tmax_c: unit is °F, Robust SD has no +32
          openMetricInspector("tmax_c", "2026-07-15");
          const root2 = document.getElementById("metricInspector");
          const dts2 = [...root2.querySelectorAll(".inspector-section dt")];
          const dds2 = [...root2.querySelectorAll(".inspector-section dd")];
          const rsd2 = dds2[dts2.findIndex(x => /Robust SD/i.test(x.textContent))]?.textContent.trim() || "";
          const obs2 = root2.querySelector(".inspector-stat-val")?.textContent || "";
          if (!obs2.includes("°F") || !Number.isFinite(parseFloat(obs2)) || parseFloat(obs2) < 60) errs.push("tmax_c July obs not °F: " + obs2);
          if (!Number.isFinite(parseFloat(rsd2)) || parseFloat(rsd2) > 25) errs.push("tmax_c rsd looks like +32 bug: " + rsd2);
          closeInspector();

          // Correlate select options show (°F) for all temp metrics, never (°C)
          for (const k of ["x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24", "x_app_tmax_c", "x_dew_c", "indoor_c"]) {
            const opt = document.querySelector(`#cxk option[value="${k}"]`);
            if (!opt || !opt.textContent.includes("(°F)") || opt.textContent.includes("°C")) {
              errs.push(`correlate option ${k} bad: ${opt && opt.textContent}`);
            }
          }
          // Correlate anomaly mode scatter legend for absolute temp has no +32
          state.cx = { x: "x_tmax_c", y: "x_t_range_c", lag: 0, mode: "anom", win: "all", dir: "y" };
          renderStage();
          const leg = document.querySelector("#correlate .legend span")?.textContent || "";
          const m = leg.match(/([-\d.]+)…([-\d.]+)/);
          if (!m || Number(m[1]) >= 0 || Number(m[2]) > 45) errs.push("correlate anom legend looks shifted: " + leg);
        } finally {
          state.cx = prevCx; state.selected = prevSel; setView(prevView); render();
        }
      } else {
        // Chart invariants (independent of any baseline dump)
        for (const id of ["x_tmax_c", "x_tmin_c", "x_t_range_c", "x_tmax_d24", "x_app_tmax_c", "x_dew_c", "indoor_c"]) {
          const u = document.querySelector(`#rail .mrow[data-m="${id}"] .unit`)?.textContent.trim();
          if (u !== "°F") errs.push(`chart rail ${id} unit=${u}`);
        }
        const tip = document.getElementById("hoverTip").textContent;
        if (!tip.includes("°F") || tip.includes("°C")) errs.push("chart SMA tooltip unit bad: " + tip);
        // Check defcard for x_tmax_c (absolute): robust SD has no +32
        state.source = "x_tmax_c"; state.scale = "raw"; render();
        const defText = document.querySelector("#defslot .defcard").innerText;
        if (!defText.includes("°F") || defText.includes("°C")) errs.push("x_tmax_c defcard unit bad");
        const rsdTmax = parseFloat([...document.querySelectorAll("#defslot dl dt")].reduce((acc, dt, i, arr) =>
          dt.textContent.trim() === "robust SD" ? document.querySelectorAll("#defslot dl dd")[i].textContent : acc, ""));
        if (!Number.isFinite(rsdTmax) || rsdTmax > 25) errs.push("x_tmax_c defcard rsd looks like +32 bug: " + rsdTmax);
        // Check defcard for x_t_range_c (delta): median & value have no +32
        state.source = "x_t_range_c"; render();
        const ddMap = {};
        const dts = document.querySelectorAll("#defslot dl dt"), dds = document.querySelectorAll("#defslot dl dd");
        for (let i = 0; i < dts.length && i < dds.length; i++) ddMap[dts[i].textContent.trim()] = dds[i].textContent.trim();
        const medDelta = parseFloat(ddMap["median [IQR]"]), rsdDelta = parseFloat(ddMap["robust SD"]);
        if (!Number.isFinite(medDelta) || medDelta > 40) errs.push("x_t_range_c defcard median looks like +32 bug: " + ddMap["median [IQR]"]);
        if (!Number.isFinite(rsdDelta) || rsdDelta > 25) errs.push("x_t_range_c defcard rsd looks like +32 bug: " + ddMap["robust SD"]);
      }
      return errs.length ? errs.join(" | ") : true;
    },
    expect: true,
  },
  {
    label: "stored unit invariant: DX.daily, DX.defs and indoor_c series stay in °C after render",
    eval: () => {
      const errs = [];
      // A missing value must fail: NaN compares false against any tolerance.
      const off = (got, want, tol) => !(Number.isFinite(got) && Number.isFinite(want)) || Math.abs(got - want) > tol;
      const tempIds = ["tmax_c", "tmin_c", "app_tmax_c", "dew_c", "t_range_c", "tmax_d24"];
      if (DX.temps_display !== undefined) errs.push("DX.temps_display flag still set: " + DX.temps_display);
      for (const id of tempIds) {
        const d = (DX.defs || []).find(x => x.id === id);
        if (!d || d.unit !== "°C") errs.push(`DX.defs[${id}].unit=${d && d.unit}`);
      }
      // Compare stored °C in DX.daily against rendered °F
      const rawJul = DX.daily.tmax_c && DX.daily.tmax_c["2026-07-15"];
      const rawRng = DX.daily.t_range_c && DX.daily.t_range_c["2026-09-15"];
      if (rawJul == null || rawJul > 50) errs.push("DX.daily.tmax_c[2026-07-15] does not look like °C: " + rawJul);
      if (typeof renderStage === "function") {
        const prevView = state.view, prevSel = state.selected, prevEvents = events.slice();
        try {
          events.push({
            id: "__tp_env_inv", kind: "environment", local_date: "2026-10-15",
            ts_local: "2026-10-15T14:00", ts_utc: "2026-10-15T18:00:00Z",
            source: "manual", status: "confirmed", tags: ["environment"],
            payload: { temp_c: 21.5, humidity: 48, notes: "" }, extra: {}
          });
          invalidate();
          if (seriesValue("2026-10-15", "indoor_c") !== 21.5) errs.push("review seriesValue indoor_c not °C: " + seriesValue("2026-10-15", "indoor_c"));
          state.selected = "2026-07-15"; setView("day"); render();
          const maxRow = [...document.querySelectorAll("#outdoorWx .row-kv")].find(r => r.textContent.includes("Max / feels-like"));
          const shownF = parseFloat(maxRow?.querySelector("b")?.textContent || "");
          if (off(shownF, rawJul * 9 / 5 + 32, 0.11)) errs.push(`review outdoor shown=${shownF} vs expected=${(rawJul * 9 / 5 + 32).toFixed(1)}`);
          if (Math.abs(shownF - rawJul) < 10) errs.push("review shown and DX.daily appear to be same unit");
          openMetricInspector("t_range_c", "2026-09-15");
          const shownDeltaF = parseFloat(document.querySelector("#metricInspector .inspector-stat-val")?.textContent || "");
          closeInspector();
          if (off(shownDeltaF, rawRng * 9 / 5, 0.11)) errs.push(`review t_range_c shown=${shownDeltaF} vs expected=${(rawRng * 9 / 5).toFixed(1)}`);
        } finally {
          events.length = 0; events.push(...prevEvents);
          state.selected = prevSel; setView(prevView); invalidate(); render();
        }
      } else {
        try {
          if (dailyMaps.x_tmax_c["2026-07-15"] !== rawJul) errs.push("chart dailyMaps.x_tmax_c not °C: " + dailyMaps.x_tmax_c["2026-07-15"]);
          if (dailyMaps.x_t_range_c["2026-09-15"] !== rawRng) errs.push("chart dailyMaps.x_t_range_c not °C: " + dailyMaps.x_t_range_c["2026-09-15"]);
          if (dailyMaps.indoor_c["2026-09-15"] !== 21.5) errs.push("chart dailyMaps.indoor_c not °C: " + dailyMaps.indoor_c["2026-09-15"]);
          // Plotted chart series point on raw scale MUST be °F while dailyMaps stays °C
          state.range = "3M"; state.navDate = "2026-09-15"; state.selDate = "2026-09-15"; state.scale = "raw";
          state.active = new Set(["x_tmax_c", "x_t_range_c", "indoor_c"]); state.source = "x_tmax_c"; render();
          const tSep = dayUnix("2026-09-15");
          const rawSep = DX.daily.tmax_c["2026-09-15"];
          const plottedTmax = seriesMap.x_tmax_c.data().find(p => p.time === tSep)?.value;
          const plottedTrange = seriesMap.x_t_range_c.data().find(p => p.time === tSep)?.value;
          const plottedIndoor = seriesMap.indoor_c.data().find(p => p.time === tSep)?.value;
          if (off(plottedTmax, rawSep * 9 / 5 + 32, 0.05)) errs.push(`chart plotted x_tmax_c=${plottedTmax} vs expected=${rawSep * 9 / 5 + 32}`);
          if (off(plottedTrange, rawRng * 9 / 5, 0.05)) errs.push(`chart plotted x_t_range_c=${plottedTrange} vs expected=${rawRng * 9 / 5}`);
          if (off(plottedIndoor, 70.7, 0.05)) errs.push(`chart plotted indoor_c=${plottedIndoor} vs 70.7`);
        } finally {
          if (window.__tpPrevChartEvents) {
            events.length = 0; events.push(...window.__tpPrevChartEvents);
            delete window.__tpPrevChartEvents;
            rebuildEventMaps();
            render();
          }
        }
      }
      return errs.length ? errs.join(" | ") : true;
    },
    expect: true,
  },
  {
    label: "chart: a single reading is not normalized, a flat window has zero spread, the raw value keeps its precision",
    eval: () => {
      if (typeof rebuildChart !== "function") return true;
      const errs = [];
      const prevEvents = events.slice();
      const prev = { range: state.range, navDate: state.navDate, selDate: state.selDate, scale: state.scale,
        active: new Set(state.active), source: state.source, studies: Object.assign({}, state.studies) };
      const reading = (id, dt) => ({
        id, kind: "environment", local_date: dt, ts_local: dt + "T12:00", ts_utc: dt + "T16:00:00Z",
        source: "manual", status: "confirmed", tags: ["environment"], payload: { temp_c: 20.01, humidity: 45, notes: "" }, extra: {}
      });
      const seed = dates => {
        events.length = 0;
        events.push(...prevEvents.filter(e => e.kind !== "environment"), ...dates.map((dt, i) => reading("__tp_edge_" + i, dt)));
        rebuildEventMaps();
      };
      const defRows = () => {
        const out = {};
        const dts = document.querySelectorAll("#defslot dl dt"), dds = document.querySelectorAll("#defslot dl dd");
        for (let i = 0; i < dts.length && i < dds.length; i++) out[dts[i].textContent.trim()] = dds[i].textContent.replace(/\s+/g, " ").trim();
        return out;
      };
      const inspRows = () => {
        openMetricInspector("indoor_c", "2026-09-15");
        const root = document.getElementById("metricInspector"), out = {};
        const dts = root.querySelectorAll("dt"), dds = root.querySelectorAll("dd");
        for (let i = 0; i < dts.length && i < dds.length; i++) out[dts[i].textContent.trim()] = dds[i].textContent.replace(/\s+/g, " ").trim();
        closeInspector();
        return out;
      };
      try {
        const t = dayUnix("2026-09-15");
        state.range = "3M"; state.navDate = "2026-09-15"; state.selDate = "2026-09-15";
        state.active = new Set(["indoor_c", "x_tmax_c"]); state.source = "indoor_c";
        Object.keys(state.studies).forEach(k => { state.studies[k] = true; });

        // One reading in the window.
        seed(["2026-09-15"]);
        state.scale = "raw"; render();
        const p = seriesMap.indoor_c ? seriesMap.indoor_c.data().find(q => q.time === t) : null;
        if (!p || !Number.isFinite(p.value) || Math.abs(p.value - 68.018) > 1e-9) errs.push("raw: single 20.01 °C reading not plotted as 68.018 °F: " + (p ? p.value : "no point"));
        const raw1 = inspRows()["Raw unrounded"];
        if (raw1 !== "68.018 °F") errs.push("inspector Raw unrounded for 20.01 °C: " + raw1);
        for (const sc of ["z", "pct"]) {
          state.scale = sc; render();
          if (seriesMap.indoor_c) errs.push(sc + ": a single reading was drawn at " + JSON.stringify(seriesMap.indoor_c.data().map(q => q.value)));
          if (studySeries.length) errs.push(sc + ": " + studySeries.length + " study lines drawn for a single reading");
          if (!seriesMap.x_tmax_c || seriesMap.x_tmax_c.data().length < 2) errs.push(sc + ": the overlay with many readings is missing");
        }

        // Three identical readings: the measured spread is zero and z is undefined.
        seed(["2026-09-13", "2026-09-14", "2026-09-15"]);
        state.scale = "raw"; render();
        const rows = defRows();
        if (rows["robust SD"] !== "0.0") errs.push("defcard robust SD for a flat window: " + rows["robust SD"]);
        if (rows["2026-09-15"] == null || /z/.test(rows["2026-09-15"])) errs.push("defcard shows a z for a flat window: " + rows["2026-09-15"]);
        if (rows["median [IQR]"] !== "68.0 [68.0–68.0]") errs.push("defcard median for the flat window: " + rows["median [IQR]"]);
        const insp = inspRows();
        if (insp["Robust SD"] !== "0.0") errs.push("inspector chart-range Robust SD for a flat window: " + insp["Robust SD"]);
      } finally {
        events.length = 0; events.push(...prevEvents);
        Object.assign(state, prev);
        rebuildEventMaps(); render();
      }
      return errs.length ? errs.join(" | ") : true;
    },
    expect: true,
  },
];
