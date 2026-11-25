// Metric & Finding Inspector: consistent, accessible modal inspector openable from
// representative signals and correlation findings in review and selected metrics in chart.
// Supports mouse, touch, keyboard, focus trap, screen-reader semantics, and focus restore.
(function (global) {
  let _lastTrigger = null;
  let _inspectorEl = null;
  let _windowListenerAdded = false;
  const _wiredElements = new WeakSet();

  function _esc(s) {
    if (typeof esc === "function") return esc(s);
    return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function _fmt(v, d = 1) {
    if (typeof fmt === "function") return fmt(v, d);
    return v == null || Number.isNaN(Number(v)) ? "—" : Number(v).toFixed(d);
  }
  function _sgn(v, d = 1) {
    if (typeof sgn === "function") return sgn(v, d);
    if (v == null || Number.isNaN(Number(v))) return "—";
    const num = Number(v);
    return (num > 0 ? "+" : num < 0 ? "−" : "") + Math.abs(num).toFixed(d);
  }
  function _fmtP(p) {
    if (typeof fmtP === "function") return fmtP(p);
    if (p == null || Number.isNaN(Number(p))) return "—";
    const num = Number(p);
    return num < 0.001 ? num.toExponential(1) : num.toFixed(3);
  }
  function _tempKind(d) { return typeof tempKind === "function" ? tempKind(d) : null; }
  function _dispVal(d, v) { return typeof displayValue === "function" ? displayValue(d, v) : v; }
  function _dispSpread(d, v) { return typeof displaySpread === "function" ? displaySpread(d, v) : v; }
  function _dispUnit(d) { return typeof displayUnit === "function" ? displayUnit(d) : (d && d.unit ? d.unit : ""); }
  function _addDays(ymd, n) {
    if (!ymd || typeof ymd !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return "";
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    dt.setUTCDate(dt.getUTCDate() + n);
    const z = num => String(num).padStart(2, "0");
    return `${dt.getUTCFullYear()}-${z(dt.getUTCMonth() + 1)}-${z(dt.getUTCDate())}`;
  }

  // Chart, Review and Correlate each name their series differently. These tables are the only
  // mapping between them; a series missing here has no counterpart and its link is disabled.
  // Chart id -> review key, for series with the same daily aggregation on both pages
  // (chart indoor_c / symptom_spasm keep the day's last entry while review averages, so they are left out).
  const CHART_TO_REVIEW = {
    hrv: "hrv_ms", deep: "deep_min", rem: "rem_min", rhr: "rhr", sleep_h: "sleep_h", score: "sleep_score",
    day_stress: "day_stress", day_hr: "day_hr", bb: "body_battery", steps: "steps",
    agent_tok: "agent_tokens", agent_msg: "agent_msgs", caffeine: "caffeine_mg", hydration: "hydration_ml"
  };
  const REVIEW_TO_CHART = Object.fromEntries(Object.entries(CHART_TO_REVIEW).map(([c, r]) => [r, c]));
  // Chart id -> correlate SERIES key. The chart's rhr/steps carry the derived definitions.
  const CHART_TO_CORRELATE = {
    deep: "deep_min", rem: "rem_min", day_stress: "day_stress", bb: "body_battery",
    agent_tok: "agent_tokens", agent_msg: "agent_msgs", caffeine: "caffeine_mg", hydration: "hydration_ml",
    rhr: "x_rhr", steps: "x_steps"
  };
  // Review raw summary keys with no derived definition or SERIES entry: label, unit and grain only.
  const REVIEW_RAW_META = {
    hrv_ms: { label: "Overnight HRV", unit: "ms", grain: "night" },
    sleep_h: { label: "Sleep duration", unit: "h", grain: "night" },
    sleep_score: { label: "Sleep score (vendor)", unit: "", grain: "night" },
    day_hr: { label: "Day HR avg", unit: "bpm", grain: "day" }
  };

  function ensureInspectorEl() {
    if (_inspectorEl && document.body && (typeof document.body.contains === "function" ? document.body.contains(_inspectorEl) : true)) return _inspectorEl;
    let el = document.getElementById("metricInspector");
    if (!el) {
      el = document.createElement("div");
      el.id = "metricInspector";
      el.className = "inspector-overlay";
      el.setAttribute("role", "dialog");
      el.setAttribute("aria-modal", "true");
      el.setAttribute("aria-labelledby", "inspectorTitle");
      el.setAttribute("hidden", "true");
      document.body.appendChild(el);
    }
    _inspectorEl = el;

    // Close on backdrop click (bind once per element)
    el.addEventListener("click", e => {
      if (e.target === el) closeInspector();
    });

    // Close on Escape & trap focus (bind ONCE on window)
    if (!_windowListenerAdded) {
      _windowListenerAdded = true;
      window.addEventListener("keydown", e => {
        if (!_inspectorEl || _inspectorEl.hasAttribute("hidden")) return;
        if (e.key === "Escape") {
          e.preventDefault();
          closeInspector();
          return;
        }
        if (e.key === "Tab") {
          const focusable = Array.from(
            _inspectorEl.querySelectorAll('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])')
          ).filter(node => node.offsetParent !== null || node.tagName === "SUMMARY" || (node.style && node.style.display !== "none"));
          if (!focusable.length) return;
          const first = focusable[0], last = focusable[focusable.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }
      });
    }

    return el;
  }

  function setBackgroundInert(inert) {
    if (typeof document === "undefined" || !document.body) return;
    const kids = document.body.children;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      if (child === _inspectorEl) continue;
      if (inert) {
        try { child.setAttribute("inert", ""); child.inert = true; } catch {}
      } else {
        try { child.removeAttribute("inert"); child.inert = false; } catch {}
      }
    }
  }

  function closeInspector() {
    if (!_inspectorEl) return;
    _inspectorEl.setAttribute("hidden", "true");
    _inspectorEl.innerHTML = "";
    setBackgroundInert(false);
    if (_lastTrigger) {
      const isConnected = (typeof _lastTrigger.isConnected === "boolean")
        ? _lastTrigger.isConnected
        : (document.body && document.body.contains ? document.body.contains(_lastTrigger) : true);
      if (isConnected && typeof _lastTrigger.focus === "function") {
        try { _lastTrigger.focus(); } catch {}
      }
    }
    _lastTrigger = null;
  }

  function getMetricMeta(metricId) {
    if (!metricId) return { id: "", label: "Unknown", unit: "", group: "Unknown", grain: null, method: null, tip: null, better: null, sourceText: "Explicitly unknown source" };
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;

    let d = null;
    let fromDerivedRegistry = false; // def resolved from a derived-metric registry (review DEFS/DEF)
    // Check chart registries
    if (typeof DEF_BY !== "undefined" && DEF_BY[metricId]) d = DEF_BY[metricId];
    if (!d && typeof DEF_BY !== "undefined" && DEF_BY[rawId]) d = DEF_BY[rawId];
    if (!d && typeof METRICS !== "undefined") {
      const m = METRICS.find(x => x.id === metricId || x.id === rawId || x.key === rawId);
      if (m) d = { id: m.id, label: m.label, unit: m.unit, group: m.group, method: m.method || "", tip: m.tip || "", better: null, src: m.src };
    }
    // Check review registries
    if (!d && typeof DEF !== "undefined" && DEF[rawId]) { d = DEF[rawId]; fromDerivedRegistry = true; }
    if (!d && typeof DEFS !== "undefined") {
      const found = DEFS.find(x => x.id === rawId);
      if (found) { d = found; fromDerivedRegistry = true; }
    }
    if (!d && typeof SER !== "undefined" && SER[metricId]) {
      const s = SER[metricId];
      d = { id: rawId, label: s.label, unit: s.unit || "", group: s.group, method: s.method || "", tip: s.tip || "", grain: s.grain, src: s.src };
    }
    if (!d && typeof SER !== "undefined" && SER[rawId]) {
      const s = SER[rawId];
      d = { id: rawId, label: s.label, unit: s.unit || "", group: s.group, method: s.method || "", tip: s.tip || "", grain: s.grain, src: s.src };
    }
    if (!d && REVIEW_RAW_META[metricId]) d = Object.assign({ id: metricId, group: "Raw review extract" }, REVIEW_RAW_META[metricId]);

    const id = d?.id || rawId;
    const label = d?.label || id;
    const unit = d?.unit || "";
    const group = d?.group || null;
    const grain = d?.grain || null;
    const better = d?.better ?? null;
    const tip = d?.tip || (typeof RAW_NOTES !== "undefined" && (RAW_NOTES[id] || RAW_NOTES[metricId])) || null;
    const method = d?.method || null;
    const cite = d?.cite || null;
    const coverage = d?.coverage || null;

    // Provenance / source determination strictly from actual metadata
    let sourceText = null;
    const rawNotes = typeof RAW_NOTES !== "undefined" ? (RAW_NOTES[id] || RAW_NOTES[metricId] || "") : "";
    const isServed = (typeof window !== "undefined" && window.CONSTELLATION_SERVED === true) ||
                     (typeof CONSTELLATION_SERVED !== "undefined" && CONSTELLATION_SERVED === true);

    const isEvent = group === "Events" || group === "Logged" || d?.src === "event" || d?.src === "logbook" || id.startsWith("symptom.") || id.startsWith("gi.") || (d?.group && d.group.toLowerCase().includes("event"));

    if (isEvent) {
      sourceText = isServed
        ? "Confirmed logged events from server pool (read-only)"
        : "Confirmed logged events from browser storage (read-only)";
    } else if (d?.source) {
      sourceText = d.source;
    } else if (group === "Agent" || d?.src === "agent" || /agent/i.test(rawNotes) || /state\.db/i.test(rawNotes) || (method && /agent/i.test(method)) || (tip && /agent/i.test(tip))) {
      sourceText = "Agent state.db local compute metrics";
    } else if (d?.src === "era5" || /era5/i.test(rawNotes) || (method && /era5/i.test(method)) || (tip && /era5/i.test(tip))) {
      sourceText = "Open-Meteo ERA5 historical weather reanalysis";
    } else if (d?.src === "garmin" || /garmin/i.test(rawNotes) || (method && /garmin/i.test(method)) || (tip && /garmin/i.test(tip))) {
      sourceText = "Garmin wearable sensor telemetry (read-only)";
    } else if (d?.src === "intra") {
      sourceText = "Intraday high-resolution sensor telemetry";
    } else if (d && !d.source && (fromDerivedRegistry || d?.src === "derived")) {
      // Derived-metric def from a snapshot made before per-metric sources were recorded.
      sourceText = "Derived by Constellation; inputs not recorded in this snapshot";
    } else {
      sourceText = "Explicitly unknown (no source metadata provided)";
    }

    return { id, label, unit, group, grain, better, tip, method, cite, coverage, digits: d?.digits, sourceText };
  }

  function getMetricValue(metricId, date) {
    if (!date) return null;
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;
    if (typeof dval === "function") {
      const v = dval(rawId, date);
      if (v != null) return v;
    }
    if (typeof seriesValue === "function") {
      const v = seriesValue(date, metricId);
      if (v != null) return v;
      const v2 = seriesValue(date, rawId);
      if (v2 != null) return v2;
    }
    if (typeof dailyMaps !== "undefined") {
      const m = dailyMaps[metricId] || dailyMaps[rawId];
      if (m && m[date] != null) return m[date];
    }
    if (typeof DERIVED !== "undefined" && DERIVED.daily && DERIVED.daily[rawId] && DERIVED.daily[rawId][date] != null) {
      return DERIVED.daily[rawId][date];
    }
    // A missing observation stays missing: never substitute an unrelated daily series.
    return null;
  }

  function getMetricPriorStats(metricId, date, days = 28) {
    if (!date) return { status: "unavailable", reason: "No target date specified." };
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;

    // Check if mechanism / data store exists
    const hasDailyMaps = typeof dailyMaps !== "undefined" && (dailyMaps[metricId] || dailyMaps[rawId]);
    const hasDval = typeof dval === "function" && typeof DX !== "undefined" && DX.daily && DX.daily[rawId];
    const hasSeriesVal = typeof seriesValue === "function";
    const hasPriorFn = typeof priorStats === "function";

    if (!hasDailyMaps && !hasDval && !hasSeriesVal && !hasPriorFn) {
      return { status: "unavailable", reason: "Baseline calculation mechanism unavailable for this metric." };
    }

    // Collect trailing observations strictly prior to date (D-days through D-1)
    const vals = [];
    for (let k = 1; k <= days; k++) {
      const prevDate = _addDays(date, -k);
      const v = getMetricValue(metricId, prevDate);
      if (v != null && Number.isFinite(Number(v))) vals.push(Number(v));
    }

    const n = vals.length;
    if (n === 0) {
      return { status: "no_data", n: 0, days, reason: `No observations recorded in trailing ${days}-day baseline window (D−${days} to D−1).` };
    }
    if (n < 7) {
      return { status: "sparse", n, days, reason: `Sparse baseline: fewer than 7 valid days (${n} of ${days} days measured) in prior ${days}-day window as of ${date}. Baseline statistics and robust z-score withheld.` };
    }

    vals.sort((a, b) => a - b);
    const m = vals.length % 2 ? vals[Math.floor(vals.length / 2)] : (vals[vals.length / 2 - 1] + vals[vals.length / 2]) / 2;
    const devs = vals.map(v => Math.abs(v - m)).sort((a, b) => a - b);
    const mad = devs.length % 2 ? devs[Math.floor(devs.length / 2)] : (devs[devs.length / 2 - 1] + devs[devs.length / 2]) / 2;
    const s = 1.4826 * mad;

    if (mad === 0 || s < 1e-9) {
      return { status: "zero_mad", m, s: 0, mad: 0, n, days, reason: `Zero MAD: at least half observations at median in trailing ${days}-day window (${n} baseline days). Robust z-score is undefined.` };
    }

    return { status: "ok", m, s, mad, n, days };
  }

  function resolveChartTarget(metricId) {
    if (!metricId) return null;
    // On the chart page every registered metric, intraday series included, is its own target.
    if (typeof METRICS !== "undefined" && METRICS.some(m => m.id === metricId)) return metricId;
    if (REVIEW_TO_CHART[metricId]) return REVIEW_TO_CHART[metricId];
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;
    // The chart folds the derived rhr/steps definitions into its raw series of the same id.
    if (rawId === "rhr" || rawId === "steps") return rawId;
    if (typeof METRICS !== "undefined") return METRICS.some(m => m.id === "x_" + rawId) ? "x_" + rawId : null;
    if (typeof DEF !== "undefined" && DEF[rawId]) return "x_" + rawId;
    if (typeof DEFS !== "undefined" && DEFS.some(d => d.id === rawId)) return "x_" + rawId;
    return null;
  }

  function resolveReviewTarget(metricId) {
    if (!metricId) return null;
    if (CHART_TO_REVIEW[metricId]) return CHART_TO_REVIEW[metricId];
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;
    if (typeof DEF !== "undefined" && DEF[rawId]) return rawId;
    if (typeof DEFS !== "undefined" && DEFS.some(d => d.id === rawId)) return rawId;
    // On the chart page, derived metrics are registered from the same definitions
    // consumed by the review page, but the review-only DEFS/DEF globals do not exist.
    if (typeof METRICS !== "undefined" && METRICS.some(m => m.src === "derived" && m.id === "x_" + rawId)) return rawId;
    if (typeof SER !== "undefined" && SER[metricId]) return metricId;
    if (REVIEW_RAW_META[metricId]) return metricId;
    return null;
  }

  // The key the Correlate panel knows this series by, or null when it has no such series.
  function resolveCorrelateKey(metricId) {
    if (!metricId) return null;
    const rawId = metricId.startsWith("x_") ? metricId.slice(2) : metricId;
    if (typeof SER !== "undefined") {
      if (SER[metricId]) return metricId;
      if (SER["x_" + rawId]) return "x_" + rawId;
      const mapped = CHART_TO_CORRELATE[metricId];
      return mapped && SER[mapped] ? mapped : null;
    }
    if (CHART_TO_CORRELATE[metricId]) return CHART_TO_CORRELATE[metricId];
    if (metricId.startsWith("x_") && typeof METRICS !== "undefined" && METRICS.some(m => m.src === "derived" && m.id === metricId)) return metricId;
    return null;
  }

  function openMetricInspector(metricId, date, options = {}) {
    _lastTrigger = options.triggerEl || document.activeElement;
    const el = ensureInspectorEl();
    setBackgroundInert(true);

    const d = getMetricMeta(metricId);
    const chartMetric = typeof METRICS !== "undefined" ? METRICS.find(m => m.id === metricId) : null;
    const isIntraday = !!(chartMetric && chartMetric.src === "intra");
    const selDate = (date && /^\d{4}-\d{2}-\d{2}$/.test(date))
      ? date
      : (typeof state !== "undefined" && /^\d{4}-\d{2}-\d{2}$/.test(state.selected || state.selDate || ""))
      ? (state.selected || state.selDate)
      : (typeof lastNight !== "undefined" && /^\d{4}-\d{2}-\d{2}$/.test(lastNight) ? lastNight : "");

    const v = selDate && !isIntraday ? getMetricValue(metricId, selDate) : null;
    const st = isIntraday
      ? { status: "unavailable", reason: "Intraday series: the 28-day daily baseline does not apply to individual samples. Use the chart's Base study for a personal range on this series." }
      : selDate ? getMetricPriorStats(metricId, selDate, 28) : { status: "unavailable", reason: "No selected date." };
    const z = st && st.status === "ok" && st.s > 1e-9 && v != null ? (v - st.m) / st.s : null;

    let zClass = "";
    if (z != null && Math.abs(z) >= 1.5) {
      if (!d.better) zClass = "odd";
      else zClass = (z > 0) === (d.better === "up") ? "good" : "bad";
    }

    const dirText = d.better === "up" ? "Higher values are favorable"
      : d.better === "down" ? "Lower values are favorable"
      : "Neutral / descriptive (no normative direction specified)";

    const grainText = d.grain ? `${d.grain} grain (America/New_York DST-aware)` : "unspecified temporal grain";

    const meaning = d.tip || d.method || "Definition unavailable (no description provided in metadata).";
    const unit = _dispUnit(d);
    const vDisp = v == null ? null : (_tempKind(d) ? _dispVal(d, v) : v);
    // "Raw unrounded" is the converted value at full precision. toPrecision(12) only strips the float
    // noise of the conversion (95.53999999999999 for 95.54); no stored reading carries that many digits.
    const vRawDisp = v == null ? null : (_tempKind(d) && vDisp != null ? Number(vDisp.toPrecision(12)) : v);

    // Baseline section
    let baselineHtml = "";
    if (st.status === "ok") {
      baselineHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Comparison Baseline (Prior 28 days through D−1)</h3>
          <dl class="inspector-dl">
            <dt>Baseline window</dt><dd>Trailing 28 calendar days (current day excluded)</dd>
            <dt>Valid days</dt><dd>${st.n} of 28 days measured</dd>
            <dt>Rolling median</dt><dd>${_fmt(_dispVal(d, st.m), d.digits ?? 1)}${unit ? " " + _esc(unit) : ""}</dd>
            <dt>Robust SD (1.4826·MAD)</dt><dd>${_fmt(_dispSpread(d, st.s), d.digits ?? 1)}</dd>
            <dt>Baseline type</dt><dd>Measured personal rolling baseline</dd>
            <dt>Robust z-score</dt><dd>${z == null ? "—" : _sgn(z, 2) + " (threshold |z| ≥ 1.5)"}</dd>
          </dl>
        </div>
      `;
    } else if (st.status === "zero_mad") {
      baselineHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Comparison Baseline</h3>
          <p class="inspector-notice warn">
            <b>Zero MAD baseline</b>: Median absolute deviation is 0 across all ${st.n} measured days in the prior 28-day window as of ${_esc(selDate)} (at least half observations at median).
            Robust z-score is undefined.
          </p>
        </div>
      `;
    } else if (st.status === "sparse") {
      baselineHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Comparison Baseline</h3>
          <p class="inspector-notice warn">
            <b>Sparse baseline</b>: Fewer than 7 valid days (${st.n} of 28 measured) in the prior 28-day window as of ${_esc(selDate)}.
            Baseline statistics and robust z-score are withheld to avoid manufacturing misleading comparisons.
          </p>
        </div>
      `;
    } else if (st.status === "no_data") {
      baselineHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Comparison Baseline</h3>
          <p class="inspector-notice warn">
            <b>No baseline data</b>: 0 of 28 trailing calendar days recorded prior to ${_esc(selDate)}.
          </p>
        </div>
      `;
    } else {
      baselineHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Comparison Baseline</h3>
          <p class="inspector-notice warn">
            <b>Baseline unavailable</b>: ${_esc(st.reason || "Baseline calculation mechanism unavailable for this metric.")}
          </p>
        </div>
      `;
    }

    // Chart range stats if available in chart page
    let chartStatsHtml = "";
    if (typeof lastStats !== "undefined" && lastStats && typeof state !== "undefined" && state.source === metricId) {
      const s = lastStats;
      const sl = s.slope == null ? null : _dispSpread(d, s.slope);
      chartStatsHtml = `
        <div class="inspector-section">
          <h3 class="inspector-section-title">Chart Range Statistics (${_esc(state.range || "")})</h3>
          <dl class="inspector-dl">
            <dt>Range samples</dt><dd>${s.n} ${s.cov != null ? " (" + s.cov + "% coverage)" : ""}</dd>
            <dt>Median [IQR]</dt><dd>${_fmt(_dispVal(d, s.med), 1)} [${_fmt(_dispVal(d, s.q1), 1)}–${_fmt(_dispVal(d, s.q3), 1)}]</dd>
            <dt>Robust SD</dt><dd>${_fmt(_dispSpread(d, s.rsd), 1)}</dd>
            <dt>Theil-Sen trend</dt><dd>${sl == null ? "—" : (sl >= 0 ? "+" : "") + Number(sl).toPrecision(2) + (s.slopeUnit || "")} · Kendall τ ${_fmt(s.tau, 2)}</dd>
          </dl>
        </div>
      `;
    }

    // Navigation links
    const chartTarget = resolveChartTarget(metricId);
    const reviewTarget = resolveReviewTarget(metricId);
    const correlateKey = resolveCorrelateKey(metricId);

    const chartBtn = chartTarget
      ? `<a href="constellation-chart.html?source=${encodeURIComponent(chartTarget)}${selDate ? '&date=' + encodeURIComponent(selDate) : ''}" class="inspector-btn primary">View in Chart &rarr;</a>`
      : `<button type="button" class="inspector-btn disabled" disabled title="This metric is not plottable in Chart">Not plotted in Chart</button>`;

    const reviewBtn = reviewTarget
      ? `<a href="constellation-review.html?selected=${encodeURIComponent(selDate || '')}&metric=${encodeURIComponent(reviewTarget)}" class="inspector-btn">View in Review &rarr;</a>`
      : `<button type="button" class="inspector-btn disabled" disabled title="This metric is not available in Review">Not available in Review</button>`;

    el.innerHTML = `
      <div class="inspector-card">
        <div class="inspector-head">
          <div class="inspector-title-wrap">
            <span class="inspector-badge ${zClass}">${_esc(d.group || "Metric")} · ${_esc(d.grain || "unspecified")}</span>
            <h2 class="inspector-title" id="inspectorTitle" tabindex="0">${_esc(d.label || d.id)}</h2>
            <p class="inspector-sub">Key: ${_esc(d.id || metricId)}${unit ? " · Units: " + _esc(unit) : ""}</p>
          </div>
          <button type="button" class="inspector-close" id="inspectorCloseBtn" aria-label="Close inspector">&times;</button>
        </div>

        <div class="inspector-meaning">
          <p>${_esc(meaning)}</p>
        </div>

        <div class="inspector-value-box">
          <div class="inspector-stat">
            <span class="inspector-stat-label">Observation on ${_esc(selDate || "selected date")}</span>
            <span class="inspector-stat-val ${zClass}">${v == null ? "—" : _fmt(vDisp, d.digits ?? 1)}${v != null && unit ? " " + _esc(unit) : ""}</span>
            <span class="inspector-stat-sub">${v == null ? (isIntraday ? "Intraday series: samples have no single daily value; read them in the chart" : "Not recorded or missing") : (z != null ? "Robust z: " + _sgn(z, 2) : "Observed value")}</span>
          </div>
          <div class="inspector-stat">
            <span class="inspector-stat-label">Directional interpretation</span>
            <span class="inspector-stat-val" style="font-size:13px">${_esc(dirText)}</span>
          </div>
        </div>

        ${baselineHtml}
        ${chartStatsHtml}

        <div class="inspector-section">
          <h3 class="inspector-section-title">Source, Method & Scientific Citations</h3>
          <dl class="inspector-dl">
            <dt>Data source</dt><dd>${_esc(d.sourceText)}</dd>
            <dt>Calculation method</dt><dd>${_esc(d.method || "Unknown")}</dd>
            ${d.cite ? `<dt>Citation</dt><dd>${_esc(d.cite)}</dd>` : ""}
            ${d.coverage && d.coverage.n ? `<dt>History coverage</dt><dd>${d.coverage.n} days (${_esc(d.coverage.min)} → ${_esc(d.coverage.max)})</dd>` : ""}
          </dl>
        </div>

        <div class="inspector-notice limit">
          <b>Appropriate limitations & boundary semantics:</b>
          Wrist-worn sensor telemetry provides screening and trend-tracking proxies, not clinical diagnostic measurements.
          Observations reflect confirmed records only; unconfirmed assistant drafts are never included.
          Missing values represent unobserved data and are never imputed as zero.
          No diagnosis or causality is claimed.
        </div>

        <details class="inspector-tech">
          <summary>Expand technical details</summary>
          <div class="inspector-tech-body">
            <dl class="inspector-dl">
              <dt>Internal key</dt><dd>${_esc(metricId)}</dd>
              <dt>Temporal grain</dt><dd>${_esc(grainText)}</dd>
              <dt>Raw unrounded</dt><dd>${v == null ? "unavailable" : _esc(String(vRawDisp)) + (unit ? " " + _esc(unit) : "")}</dd>
              <dt>Coverage bounds</dt><dd>${d.coverage ? _esc(d.coverage.min) + " to " + _esc(d.coverage.max) + " (n=" + d.coverage.n + ")" : "unknown"}</dd>
            </dl>
          </div>
        </details>

        <div class="inspector-actions">
          ${chartBtn}
          ${reviewBtn}
          ${correlateKey
            ? `<button type="button" class="inspector-btn" id="btnInspectCorrelate">Examine in Correlate</button>`
            : `<button type="button" class="inspector-btn disabled" id="btnInspectCorrelate" disabled title="The Correlate panel has no matching series">Not in Correlate</button>`}
        </div>
      </div>
    `;

    el.removeAttribute("hidden");
    const closeBtn = el.querySelector("#inspectorCloseBtn");
    if (closeBtn) {
      closeBtn.addEventListener("click", closeInspector);
      closeBtn.focus();
    }

    const btnCorr = el.querySelector("#btnInspectCorrelate");
    if (btnCorr && correlateKey) {
      btnCorr.addEventListener("click", () => {
        closeInspector();
        if (typeof state !== "undefined" && state.cx) {
          state.cx.x = correlateKey;
          if (typeof renderStage === "function") renderStage();
          const target = document.getElementById("correlate");
          if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: "smooth" });
        } else {
          window.location.href = `constellation-review.html?selected=${encodeURIComponent(selDate)}&cx_x=${encodeURIComponent(correlateKey)}`;
        }
      });
    }
  }

  function openFindingInspector(finding, options = {}) {
    _lastTrigger = options.triggerEl || document.activeElement;
    const el = ensureInspectorEl();
    setBackgroundInert(true);

    const xMeta = getMetricMeta(finding.x || "");
    const yMeta = getMetricMeta(finding.y || "");
    const sx = finding.sx || (typeof SER !== "undefined" && SER[finding.x]) || { label: xMeta.label, grain: xMeta.grain || "day" };
    const sy = finding.sy || (typeof SER !== "undefined" && SER[finding.y]) || { label: yMeta.label, grain: yMeta.grain || "day" };

    const lag = finding.lag ?? 0;
    const o = typeof order === "function" ? order(sx, sy, lag) : (lag > 0 ? 1 : lag < 0 ? -1 : 0);
    const oTxt = typeof orderText === "function" ? orderText(o) : (o > 0 ? "exposure x precedes outcome y" : o < 0 ? "outcome y precedes exposure x (reverse direction)" : "concurrent");
    const pShort = typeof pairShort === "function" ? pairShort(sx, sy, lag) : `lag ${lag}`;
    const lagText = `${pShort} · ${oTxt} (lag ${lag >= 0 ? "+" + lag : lag})`;

    const rhoStr = finding.rho === 0 ? "0.00" : (finding.rho != null ? _sgn(finding.rho, 2) : "—");
    const nStr = finding.n != null ? String(finding.n) : "—";
    const neffStr = finding.neff != null ? Number(finding.neff).toFixed(0) : "unavailable";
    const isUntestable = Boolean(finding.status && finding.status !== "ok");
    const qStr = (finding.q == null) ? "unavailable" : (isUntestable ? "Withheld" : (finding.q === 0 ? "0.000" : _fmtP(finding.q)));
    const pStr = finding.p === 0 ? "0.000" : (finding.p != null ? _fmtP(finding.p) : "unavailable");

    const hasQ = finding.q != null && !isUntestable;
    const pass = hasQ && finding.q < 0.10;
    const badgeClass = isUntestable ? "warn" : pass ? "good" : "odd";
    const discoveryLabel = (finding.q == null)
      ? "q unavailable"
      : (isUntestable ? `Inference withheld (${finding.status})` : (pass ? "Discovery bar met (q < 0.10)" : "q ≥ 0.10"));

    let statusNote = "";
    if (finding.status === "autocorr_unavailable") {
      statusNote = "Lag-1 autocorrelation could not be computed due to calendar gaps or constant subsets; inferential p-values are withheld (untestable; p = 1 in FDR pool).";
    } else if (finding.status === "constant") {
      statusNote = "Constant series (insufficient variability); correlation is undefined.";
    } else if (finding.status === "insufficient") {
      statusNote = "Fewer than 8 paired days in window; correlation is withheld.";
    } else if (finding.status === "low_neff") {
      statusNote = "Effective sample size after autocorrelation discounting is too low for reliable inference.";
    } else {
      statusNote = "Standard lag-aware Spearman ranking with FDR adjustment.";
    }

    const selDate = (finding.date && _addDays(finding.date, 0) === finding.date ? finding.date : "") ||
      (typeof state !== "undefined" && (state.selected || state.selDate)) || (typeof lastNight !== "undefined" ? lastNight : "");
    const xChart = resolveChartTarget(finding.x);
    const yChart = resolveChartTarget(finding.y);

    const xChartBtn = xChart
      ? `<a href="constellation-chart.html?source=${encodeURIComponent(xChart)}${selDate ? '&date=' + encodeURIComponent(selDate) : ''}" class="inspector-btn">View Exposure in Chart</a>`
      : `<button type="button" class="inspector-btn disabled" disabled title="Exposure not plottable in Chart">Exposure not in Chart</button>`;

    const yChartBtn = yChart
      ? `<a href="constellation-chart.html?source=${encodeURIComponent(yChart)}${selDate ? '&date=' + encodeURIComponent(selDate) : ''}" class="inspector-btn">View Outcome in Chart</a>`
      : `<button type="button" class="inspector-btn disabled" disabled title="Outcome not plottable in Chart">Outcome not in Chart</button>`;

    const mode = finding.mode || (typeof state !== "undefined" && state.cx && state.cx.mode) || "raw";
    let modeDescription = "";
    if (mode === "raw") {
      modeDescription = "Raw mode: plain values without anomaly baseline or detrending. Susceptible to seasonal drift and instrument shifts.";
    } else if (mode === "prior") {
      modeDescription = finding.baselineDays
        ? `Prior baseline mode: deviations from a strictly trailing ${finding.baselineDays}-day prior median (no future data lookahead).`
        : "Prior baseline mode: strictly trailing prior reference window (no future data lookahead).";
    } else if (mode === "anom" || mode === "centered") {
      modeDescription = "Centered anomaly mode: day-to-day deviations from retrospective centered ±14-day running median.";
    } else {
      modeDescription = `Mode: ${mode}.`;
    }

    el.innerHTML = `
      <div class="inspector-card">
        <div class="inspector-head">
          <div class="inspector-title-wrap">
            <span class="inspector-badge ${badgeClass}">Correlation finding · Spearman + BH</span>
            <h2 class="inspector-title" id="inspectorTitle" tabindex="0">${_esc(xMeta.label)} &rarr; ${_esc(yMeta.label)}</h2>
            <p class="inspector-sub">${_esc(lagText)}</p>
          </div>
          <button type="button" class="inspector-close" id="inspectorCloseBtn" aria-label="Close inspector">&times;</button>
        </div>

        <div class="inspector-meaning">
          <p>
            Statistical association between <b>${_esc(xMeta.label)}</b> and <b>${_esc(yMeta.label)}</b>.
            Spearman rank correlation evaluates whether higher values in the exposure correspond monotonically to higher (or lower) values in the outcome, robust to outliers and nonlinear shifts.
          </p>
        </div>

        <div class="inspector-value-box">
          <div class="inspector-stat">
            <span class="inspector-stat-label">Spearman &rho;</span>
            <span class="inspector-stat-val ${pass ? "good" : ""}">${rhoStr}</span>
            <span class="inspector-stat-sub">Rank correlation</span>
          </div>
          <div class="inspector-stat">
            <span class="inspector-stat-label">FDR q (BH)</span>
            <span class="inspector-stat-val ${pass ? "good" : ""}">${qStr}</span>
            <span class="inspector-stat-sub">${_esc(discoveryLabel)}</span>
          </div>
          <div class="inspector-stat">
            <span class="inspector-stat-label">Paired days (n)</span>
            <span class="inspector-stat-val">${nStr}</span>
            <span class="inspector-stat-sub">Unadjusted days</span>
          </div>
          <div class="inspector-stat">
            <span class="inspector-stat-label">Effective N (n_eff)</span>
            <span class="inspector-stat-val">${neffStr}</span>
            <span class="inspector-stat-sub">${finding.neff == null ? "Autocorr unavailable" : "Autocorr adjusted"}</span>
          </div>
        </div>

        <div class="inspector-section">
          <h3 class="inspector-section-title">Pairing & Window Evaluation</h3>
          <dl class="inspector-dl">
            <dt>Exposure series (x)</dt><dd>${_esc(xMeta.label)} (group: ${_esc(xMeta.group || "Metric")})</dd>
            <dt>Outcome series (y)</dt><dd>${_esc(yMeta.label)} (group: ${_esc(yMeta.group || "Metric")})</dd>
            <dt>Lag offset</dt><dd>${_esc(lagText)}</dd>
            ${finding.period ? `<dt>Observed paired period</dt><dd>${_esc(finding.period.start)} → ${_esc(finding.period.end)}</dd>` : ""}
            ${finding.win ? `<dt>Scan window</dt><dd>${_esc(finding.win === "all" ? "All history" : finding.win + " calendar days")}</dd>` : ""}
            <dt>Unadjusted p</dt><dd>${pStr}</dd>
            <dt>Autocorrelation status</dt><dd>${_esc(statusNote)}</dd>
          </dl>
        </div>

        <div class="inspector-section">
          <h3 class="inspector-section-title">Statistical Semantics & Methodology</h3>
          <dl class="inspector-dl">
            ${finding.method ? `<dt>Scan method</dt><dd>${_esc(finding.method)}</dd>` : ""}
            <dt>Analysis mode</dt><dd>${_esc(modeDescription)}</dd>
            <dt>Autocorrelation</dt>
            <dd>
              Calculated only from actual consecutive calendar-day pairs (D and D+1). Multi-day calendar gaps are never compressed to lag 1.
            </dd>
            <dt>Multiple testing</dt>
            <dd>
              Benjamini–Hochberg False Discovery Rate correction across non-mechanical test pairings in this family (${finding.m ? finding.m + " tests" : "scanned family"}). Discovery bar is q &lt; 0.10.
            </dd>
          </dl>
        </div>

        <div class="inspector-notice limit">
          <b>Association, not causation:</b>
          Correlation findings surface observational patterns across personal wearable data.
          They do not prove biological cause, clinical efficacy, disease progression, or symptom causation.
          Repeat scanning across multiple combinations or exploratory outcome hunting increases risk of false positive discovery; Benjamini-Hochberg FDR controls error rate only within the single scanned family.
          Treat significant findings (q &lt; 0.10) as exploratory hypotheses for disciplined self-investigation.
        </div>

        <details class="inspector-tech">
          <summary>Expand technical details</summary>
          <div class="inspector-tech-body">
            <dl class="inspector-dl">
              <dt>Exposure key</dt><dd>${_esc(finding.x)}</dd>
              <dt>Outcome key</dt><dd>${_esc(finding.y)}</dd>
              <dt>Lag</dt><dd>${lag}</dd>
              <dt>Status</dt><dd>${_esc(finding.status || "ok")}</dd>
              <dt>Degrees of freedom</dt><dd>${finding.neff != null ? (Number(finding.neff) - 3).toFixed(1) : "undefined"}</dd>
            </dl>
          </div>
        </details>

        <div class="inspector-actions">
          <button type="button" class="inspector-btn primary" id="btnFindingApply">Examine in Correlate &rarr;</button>
          ${xChartBtn}
          ${yChartBtn}
        </div>
      </div>
    `;

    el.removeAttribute("hidden");
    const closeBtn = el.querySelector("#inspectorCloseBtn");
    if (closeBtn) {
      closeBtn.addEventListener("click", closeInspector);
      closeBtn.focus();
    }

    const btnApply = el.querySelector("#btnFindingApply");
    if (btnApply) {
      btnApply.addEventListener("click", () => {
        closeInspector();
        if (typeof state !== "undefined" && state.cx) {
          state.cx.x = finding.x;
          state.cx.y = finding.y;
          state.cx.lag = finding.lag ?? 0;
          if (["raw", "anom"].includes(finding.mode)) state.cx.mode = finding.mode;
          if (["90", "365", "all"].includes(String(finding.win))) state.cx.win = String(finding.win);
          if (["x", "y"].includes(finding.dir)) state.cx.dir = finding.dir;
          state.selected = selDate;
          if (typeof renderStage === "function") renderStage();
          const target = document.getElementById("correlate");
          if (target && typeof target.scrollIntoView === "function") target.scrollIntoView({ behavior: "smooth" });
        } else {
          window.location.href = `constellation-review.html?cx_x=${encodeURIComponent(finding.x)}&cx_y=${encodeURIComponent(finding.y)}&cx_lag=${finding.lag ?? 0}&selected=${encodeURIComponent(selDate)}` +
            (["raw", "anom"].includes(finding.mode) ? "&cx_mode=" + finding.mode : "") +
            (["90", "365", "all"].includes(String(finding.win)) ? "&cx_win=" + encodeURIComponent(finding.win) : "") +
            (["x", "y"].includes(finding.dir) ? "&cx_dir=" + finding.dir : "");
        }
      });
    }
  }

  function wireInspectorTriggers(root = document) {
    if (!root) return;

    // Signals panel rows
    root.querySelectorAll(".row-kv[data-sig]").forEach(row => {
      if (_wiredElements.has(row)) return;
      _wiredElements.add(row);
      row.setAttribute("tabindex", "0");
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", `Inspect signal ${row.dataset.sig}`);
      const handler = () => {
        const id = row.dataset.sig;
        const date = (typeof state !== "undefined" && state.selected) || "";
        openMetricInspector(id, date, { triggerEl: row });
      };
      row.addEventListener("click", handler);
      row.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handler(); }
      });
    });

    // Day family rows
    root.querySelectorAll(".row-kv[data-day-sig]").forEach(row => {
      if (_wiredElements.has(row)) return;
      _wiredElements.add(row);
      row.setAttribute("tabindex", "0");
      row.setAttribute("role", "button");
      row.setAttribute("aria-label", `Inspect daytime metric ${row.dataset.daySig}`);
      const handler = () => {
        const id = row.dataset.daySig;
        const date = (typeof state !== "undefined" && state.selected) || "";
        openMetricInspector(id, date, { triggerEl: row });
      };
      row.addEventListener("click", handler);
      row.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handler(); }
      });
    });

    // Correlation scan inspect buttons (preserves semantic table row role)
    root.querySelectorAll(".btn-inspect-scan").forEach(btn => {
      if (_wiredElements.has(btn)) return;
      _wiredElements.add(btn);
      const handler = (e) => {
        e.stopPropagation();
        const x = btn.dataset.scanX;
        const y = btn.dataset.scanY;
        const lag = Number(btn.dataset.scanLag ?? 0);
        const idx = Number(btn.dataset.scanIdx ?? -1);

        let rowObj = null;
        let mode = (typeof state !== "undefined" && state.cx && state.cx.mode) || "raw";
        let win = (typeof state !== "undefined" && state.cx && state.cx.win) || "all";
        let dir = (typeof state !== "undefined" && state.cx && state.cx.dir) || "y";
        let m = null;

        if (typeof window !== "undefined" && window.__lastCorrelateScan) {
          const lcs = window.__lastCorrelateScan;
          mode = lcs.mode || mode; win = lcs.win || win; dir = lcs.dir || dir; m = lcs.sc ? lcs.sc.m : null;
          if (lcs.sc && lcs.sc.rows) {
            if (idx >= 0 && idx < lcs.sc.rows.length) {
              const candidate = lcs.sc.rows[idx];
              const matchX = !candidate.x || candidate.x === x;
              const matchY = !candidate.y || candidate.y === y;
              const matchLag = candidate.lag == null || Number(candidate.lag) === lag;
              if (matchX && matchY && matchLag) {
                rowObj = candidate;
              }
            }
            if (!rowObj) {
              rowObj = lcs.sc.rows.find(r => (!r.x || r.x === x) && (!r.y || r.y === y) && Number(r.lag) === lag);
            }
          }
        }

        const finding = Object.assign(
          { x, y, lag, rho: null, n: null, neff: null, q: null, status: "autocorr_unavailable" },
          rowObj || {},
          { x, y, lag, mode, win, dir, m }
        );
        openFindingInspector(finding, { triggerEl: btn });
      };
      btn.addEventListener("click", handler);
      btn.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handler(e); }
      });
    });

    // Daytime Lab findings table inspect buttons
    root.querySelectorAll(".btn-inspect-lab").forEach(btn => {
      if (_wiredElements.has(btn)) return;
      _wiredElements.add(btn);
      const handler = (e) => {
        e.stopPropagation();
        const cand = btn.dataset.cand;
        const lag = Number(btn.dataset.lag ?? 0);
        const idx = Number(btn.dataset.idx ?? -1);

        let rowObj = null;
        let outcome = (typeof state !== "undefined" && state.lab && state.lab.outcome) || "";
        let mode = (typeof state !== "undefined" && state.lab && state.lab.mode) || "prior";
        let baselineDays = (typeof state !== "undefined" && state.lab && state.lab.baselineDays) || 28;
        let historyDays = 180;
        let m = null;

        if (typeof window !== "undefined" && window.__lastLabScan) {
          const lls = window.__lastLabScan;
          outcome = lls.selectedOutcome || outcome;
          mode = lls.mode || mode;
          baselineDays = lls.baselineDays || baselineDays;
          historyDays = lls.historyDays || historyDays;
          if (lls.scanResult && lls.scanResult.rows && idx >= 0 && idx < lls.scanResult.rows.length) {
            rowObj = lls.scanResult.rows[idx];
            m = lls.scanResult.m;
          }
        }

        const method = mode === "raw"
          ? "DaytimeAnalysis raw-value lag scan (no baseline transform)"
          : `DaytimeAnalysis prior ${baselineDays}d baseline deviation scan`;
        const finding = Object.assign(
          { x: cand, y: outcome, lag, rho: null, n: null, neff: null, q: null, status: "autocorr_unavailable" },
          rowObj || {},
          { x: cand, y: outcome, lag, mode, baselineDays, historyDays, m, method }
        );
        openFindingInspector(finding, { triggerEl: btn });
      };
      btn.addEventListener("click", handler);
      btn.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); handler(e); }
      });
    });

    // Chart Defcard button or defcard click
    const defBtn = root.querySelector("#btnInspectDef");
    if (defBtn && !_wiredElements.has(defBtn)) {
      _wiredElements.add(defBtn);
      defBtn.addEventListener("click", () => {
        const id = typeof state !== "undefined" ? state.source : "hrv";
        const d = typeof selectedDate === "function" ? selectedDate() : (typeof state !== "undefined" ? state.selDate : "");
        openMetricInspector(id, d, { triggerEl: defBtn, from: "chart" });
      });
    }
  }

  // Export functions globally
  const root = typeof window !== "undefined" ? window : globalThis;
  root.initInspector = ensureInspectorEl;
  root.openMetricInspector = openMetricInspector;
  root.openFindingInspector = openFindingInspector;
  root.closeInspector = closeInspector;
  root.wireInspectorTriggers = wireInspectorTriggers;
  if (typeof global !== "undefined") {
    global.initInspector = ensureInspectorEl;
    global.openMetricInspector = openMetricInspector;
    global.openFindingInspector = openFindingInspector;
    global.closeInspector = closeInspector;
    global.wireInspectorTriggers = wireInspectorTriggers;
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", () => ensureInspectorEl());
    } else {
      ensureInspectorEl();
    }
  }
})(typeof window !== "undefined" ? window : globalThis);
