// Analyst section describers, part B2. Covers the review-page sections that the first
// batch (analyst_sections.js: signals, correlate, …) did not: the daytime lab, the three
// intraday/cycle lane panels, the two physiology family panels, the hypnogram, Outdoor and
// Agent load, the three context panels, the rail and the ops logbook drawer.
//
// Contract: docs/analyst.md ("Page mode", "Section registry") and the header of
// review/analyst_sections.js. Every describer only READS the page: no fetches, no state
// changes, no console output. Page globals (state, DATA, agent, DX) are reached through
// typeof guards so a describe still works when a global is not loaded, and find() returns
// null (section hidden) when the stage has not rendered that panel.
//
// Roots, as stage.js renders them now:
//   daytime-lab          #daytimeLab
//   overnight            #nightLanes                       (night view; empty variant has no lanes)
//   day-so-far           #daySoFar                         (day view)
//   full-day             #fullDayCanvas                    (fullday view; includes boundary chips)
//   daytime-physiology   #dayFamilies
//   day-night-boundary   #nightFamilies                    (night + fullday views)
//   hypnogram            .panel with h2 "Hypnogram"        (no id)
//   outdoor              #outdoorWx wrapper (h2 "Outdoor · Open-Meteo" and its rows) inside the panel it shares with Agent load
//   agent-load          the h2 "Agent load" itself; describe walks the rows after it, so
//                         fromElement can tell the two blocks of that shared panel apart
//   cycle-context        .panel with h2 "Cycle context"    (fullday view)
//   daytime-context      .panel with h2 "Daytime context"  (day view)
//   symptom-context      #eventContext
//   context              .panel with h2 "Context"          (night view; prefix does not clash
//                         with "Cycle context" / "Daytime context")
//   rail                 #rail
//   ops                  #ops (shared/logbook.js renderLogbook markup)
(function () {
  "use strict";

  const R = typeof window !== "undefined" ? window.AnalystSections : null;
  if (!R || typeof R.register !== "function") return;

  const MAX_TEXT = 500;    // one text field
  const MAX_ROWS = 40;     // table rows / kv rows
  const MAX_LANES = 10;    // intraday lanes on screen
  const MAX_SEGMENTS = 60; // hypnogram segments passed through
  const MAX_EVENTS = 20;   // logbook events
  const MAX_KINDS = 12;    // logbook kind buttons
  const MAX_CTL_EXTRA = { sug: 10, inspect: 8, events: 3 };

  // ---------- small DOM readers (never throw) ----------
  function doc() { return typeof document !== "undefined" ? document : null; }
  function byId(id) {
    const d = doc();
    if (!d || typeof d.getElementById !== "function") return null;
    try { const el = d.getElementById(id); return el && el.isConnected !== false ? el : null; } catch (_) { return null; }
  }
  function qsa(root, sel) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    try { return Array.prototype.slice.call(root.querySelectorAll(sel)); } catch (_) { return []; }
  }
  function q1(root, sel) { const r = qsa(root, sel); return r.length ? r[0] : null; }
  function text(el) {
    if (!el) return "";
    try { return String(el.textContent == null ? "" : el.textContent).replace(/\s+/g, " ").trim(); } catch (_) { return ""; }
  }
  function clip(s, n) { s = String(s == null ? "" : s); return s.length > n ? s.slice(0, n) + "…" : s; }
  function attr(el, name) { try { return el && typeof el.getAttribute === "function" ? el.getAttribute(name) : null; } catch (_) { return null; } }
  function hasAttr(el, name) { return attr(el, name) != null; }
  function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
  function hasClass(el, cls) { return (" " + (attr(el, "class") || "") + " ").indexOf(" " + cls + " ") >= 0; }
  function tagName(el) { return el && el.tagName ? String(el.tagName).toLowerCase() : ""; }
  function childrenOf(el) {
    try { return el && el.children ? Array.prototype.slice.call(el.children) : []; } catch (_) { return []; }
  }
  function panelByHeading(prefix) {
    const d = doc();
    if (!d) return null;
    for (const p of qsa(d, ".panel")) {
      const h = q1(p, "h2");
      if (h && text(h).indexOf(prefix) === 0) return p;
    }
    return null;
  }
  function h2ByPrefix(prefix) {
    const d = doc();
    if (!d) return null;
    for (const h of qsa(d, "h2")) if (text(h).indexOf(prefix) === 0) return h;
    return null;
  }

  // ---------- guarded page globals ----------
  function stateG() { try { return typeof state !== "undefined" ? state : null; } catch (_) { return null; } }
  function dataG() { try { return typeof DATA !== "undefined" ? DATA : null; } catch (_) { return null; } }
  function agentG() { try { return typeof agent !== "undefined" ? agent : null; } catch (_) { return null; } }
  function dxG() { try { return typeof DX !== "undefined" ? DX : null; } catch (_) { return null; } }
  function lastLabScan() {
    try { return typeof window !== "undefined" && window.__lastLabScan ? window.__lastLabScan : null; } catch (_) { return null; }
  }
  function nightFor(day) {
    const d = dataG();
    if (!d || !Array.isArray(d.nights) || !day) return null;
    return d.nights.find(n => n && n.calendar_date === day) || null;
  }

  // ---------- shared shape builders ----------
  function ctl(id, label, value, selector) {
    return { id, label: clip(label, 120), value: value === undefined ? null : value, selector };
  }
  function refId(prefix, s) {
    s = String(s == null ? "" : s).replace(/[^A-Za-z0-9_-]/g, "_");
    return /^[A-Za-z]/.test(s) ? prefix + s : prefix + "x" + s;
  }
  function kvRow(r) {
    const spans = qsa(r, "span");
    return { label: clip(spans.length ? text(spans[0]) : text(r), MAX_TEXT), value: clip(text(q1(r, "b")), MAX_TEXT) };
  }
  function kvRows(scope) { return qsa(scope, ".row-kv").slice(0, MAX_ROWS).map(kvRow); }
  // .row-kv / p.empty elements between the h2 starting with `startPrefix` and the next h2.
  // The Outdoor panel hosts two sections; this keeps their rows apart.
  function blockBetween(root, startPrefix) {
    const rows = [], empties = [];
    let active = false;
    for (const child of childrenOf(root)) {
      if (tagName(child) === "h2") {
        if (active) break;
        active = text(child).indexOf(startPrefix) === 0;
        continue;
      }
      if (!active) continue;
      if (hasClass(child, "row-kv")) rows.push(kvRow(child));
      if (hasClass(child, "empty")) empties.push(clip(text(child), MAX_TEXT));
    }
    return { rows, empties };
  }
  function metricRow(r) {
    const spans = qsa(r, "span");
    return {
      metric: attr(r, "data-metric"),
      label: clip(spans.length ? text(spans[0]) : text(r), MAX_TEXT),
      value: clip(text(q1(r, "b")), MAX_TEXT),
      baseline: clip(text(q1(r, "small")), MAX_TEXT),
      z: clip(text(q1(r, ".z")), 60)
    };
  }
  function laneRows(root, keyAttr) {
    const isNight = keyAttr === "data-night";
    return qsa(root, ".intra-lane").slice(0, MAX_LANES).map(l => {
      const meta = qsa(l, ".intra-meta span");
      const svg = q1(l, "svg");
      const lane = {
        key: attr(l, keyAttr),
        title: clip(text(q1(l, ".ih-title")), MAX_TEXT),
        summary: clip(text(q1(l, ".ih-val")), MAX_TEXT),
        points: num(attr(l, "data-pts")),
        band_nights: isNight ? num(attr(l, "data-band-nights")) : null,
        band_days: isNight ? null : num(attr(l, "data-band-days")),
        band_slots: num(attr(l, "data-band-slots")),
        band_note: meta.length > 1 ? clip(text(meta[1]), MAX_TEXT) : "",
        t0: meta.length ? clip(text(meta[0]), 40) : "",
        t1: meta.length > 2 ? clip(text(meta[2]), 40) : "",
        empty: !!q1(l, ".intra-empty"),
        chart_aria: svg ? clip(attr(svg, "aria-label"), 200) : null
      };
      if (!isNight) {
        lane.band_kind = attr(l, "data-band-kind");
        lane.band_prov = attr(l, "data-band-prov");
      }
      return lane;
    });
  }
  function sparkInfo(scope) {
    const svg = q1(scope, "svg.metric-line");
    if (svg) return { present: true, title: clip(attr(svg, "title") || text(svg), 200) };
    return { present: false, empty: clip(text(q1(scope, ".spark-empty")) || text(q1(scope, "p.empty")), 200) };
  }
  function noteTexts(scope, sel, cap) {
    return qsa(scope, sel).slice(0, cap || 4).map(p => clip(text(p), 500)).filter(s => s);
  }
  function selectedOption(selEl) {
    if (!selEl) return null;
    const chosen = qsa(selEl, "option").find(o => hasAttr(o, "selected"));
    return chosen || null;
  }
  function selectCtl(root, sel, id, label) {
    const el = q1(root, sel);
    if (!el) return null;
    const chosen = selectedOption(el);
    return ctl(id, label, chosen ? clip(text(chosen), 200) : "", sel);
  }
  function inputCtl(root, sel, id, label) {
    const el = q1(root, sel);
    if (!el) return null;
    let v = null;
    try { v = el.value != null ? String(el.value) : attr(el, "value"); } catch (_) { v = attr(el, "value"); }
    return ctl(id, label, v == null ? "" : v, sel);
  }
  function closestByClass(el, cls) {
    for (let n = el; n;) {
      if (n.nodeType === 1 && hasClass(n, cls)) return n;
      n = n.parentElement || n.parent || null;
    }
    return null;
  }
  function selectedDay() { const st = stateG(); return st && st.selected ? String(st.selected) : null; }

  // ---------- section describers ----------
  function describeDaytimeLab(root) {
    const st = stateG();
    const summary = q1(root, "#labSummary");
    const baselines = qsa(root, "#labBaselines tbody tr").slice(0, 4).map(tr => {
      const td = qsa(tr, "td");
      return {
        window: clip(text(td[0]), 80), n_required: clip(text(td[1]), 30), coverage: clip(text(td[2]), 20),
        median: clip(text(td[3]), 40), robust_sd: clip(text(td[4]), 40), z: clip(text(td[5]), 20),
        status: clip(text(td[6]), 30)
      };
    });
    const suggestions = qsa(root, "#labSuggestions .sug-item").slice(0, 10).map(card => ({
      label: clip(text(q1(card, ".sug-head b")), 120),
      key: clip(text(q1(card, ".sug-head small")), 80),
      reason: clip(text(q1(card, ".sug-reason")), 300),
      count: clip(text(q1(card, ".sug-count")), 40),
      eligible: !!q1(card, ".btn-sug"),
      selected: text(q1(card, ".btn-sug")) === "Selected"
    }));
    const scanRows = qsa(root, "table.lab-scan tr[data-cand]").slice(0, MAX_ROWS).map(tr => {
      const td = qsa(tr, "td");
      return {
        x: attr(tr, "data-cand"), lag: num(attr(tr, "data-lag")),
        label: clip(text(td[0]), 120), pair: clip(text(td[1]), 60),
        rho: clip(text(td[2]), 20), p: clip(text(td[3]), 20), q: clip(text(td[4]), 20),
        n: td.length > 5 ? num(text(td[5])) : null, n_eff: td.length > 6 ? clip(text(td[6]), 20) : "",
        status: td.length > 7 ? clip(text(td[7]), 30) : "", pass: hasClass(tr, "pass")
      };
    });
    const hints = qsa(root, ".lab-hint").slice(0, 8).map(h => ({
      kind: clip(text(q1(h, ".lab-hint-kind")), 40), text: clip(text(h), 300)
    }));

    const controls = [];
    const metric = selectCtl(root, "#labMetric", "labMetric", "Metric");
    if (metric) controls.push(metric);
    const outcome = selectCtl(root, "#labOutcome", "labOutcome", "Outcome");
    if (outcome) controls.push(outcome);
    const mode = selectCtl(root, "#labMode", "labMode", "Transform");
    if (mode) controls.push(mode);
    // The baseline select is hidden in raw mode; only offer live controls.
    const baselineLabel = qsa(root, "label").find(l => attr(l, "for") === "labBaseline");
    const baselineHidden = baselineLabel && (attr(baselineLabel, "style") || "").indexOf("display:none") >= 0;
    if (!baselineHidden) {
      const baseline = selectCtl(root, "#labBaseline", "labBaseline", "Baseline window");
      if (baseline) controls.push(baseline);
    }
    for (const btn of qsa(root, "#labSuggestions button[data-outcome]").slice(0, MAX_CTL_EXTRA.sug)) {
      const key = attr(btn, "data-outcome");
      const card = closestByClass(btn, "sug-item");
      controls.push(ctl(refId("labSug_", key),
        "Suggested outcome " + (card ? clip(text(q1(card, ".sug-head b")), 80) : clip(key, 60)),
        clip(text(btn), 20), 'button[data-outcome="' + key + '"]'));
    }
    for (const btn of qsa(root, "tr[data-cand] .btn-inspect-lab").slice(0, MAX_CTL_EXTRA.inspect)) {
      const cand = attr(btn, "data-cand"), lag = attr(btn, "data-lag");
      controls.push(ctl(refId("labInspect_", cand + "_" + lag),
        "Inspect " + clip(cand, 60) + " (lag " + lag + ")", clip(text(btn), 20),
        'tr[data-cand="' + cand + '"][data-lag="' + lag + '"] .btn-inspect-lab'));
    }

    const scan = lastLabScan();
    let lastScan = null;
    if (scan && scan.scanResult) {
      lastScan = {
        outcome: scan.selectedOutcome || null, mode: scan.mode || null,
        baseline_days: num(scan.baselineDays), history_days: num(scan.historyDays),
        tests: num(scan.scanResult.m),
        rows: (scan.scanResult.rows || []).slice(0, 20).map(r => ({
          x: r.x, lag: num(r.lag), rho: num(r.rho), p: num(r.p), q: num(r.q),
          n: num(r.n), n_eff: num(r.neff), status: r.status
        }))
      };
    }

    return {
      shown: {
        metric: {
          selected: clip(summary && childrenOf(summary).length ? text(childrenOf(summary)[0]) : "", 300),
          definition: clip(text(q1(root, ".lab-metric-desc")), MAX_TEXT)
        },
        baselines, suggestions,
        scan: { present: !!q1(root, "table.lab-scan"), empty_text: clip(text(q1(root, ".lab-empty")), 300), rows: scanRows },
        hints
      },
      controls,
      underlying: {
        lab_state: st && st.lab ? {
          metric: st.lab.metric || null, outcome: st.lab.outcome || null,
          mode: st.lab.mode || null, baseline_days: num(st.lab.baselineDays)
        } : null,
        last_scan: lastScan
      },
      notes: noteTexts(root, ".lab-explainer p", 6)
        .concat(noteTexts(q1(root, "#labResults") || root, "p.note", 3))
        .concat(noteTexts(q1(root, "#labSuggestions") || root, "p.note", 1))
    };
  }

  function describeOvernight(root) {
    const day = selectedDay();
    const night = nightFor(day);
    const controls = qsa(root, "button[data-night-align]").slice(0, 2).map(btn => {
      const v = attr(btn, "data-night-align");
      return ctl(refId("nightAlign_", v), clip(text(btn), 60) || clip(attr(btn, "title"), 80),
        attr(btn, "aria-pressed") === "true", 'button[data-night-align="' + v + '"]');
    });
    return {
      shown: {
        align: attr(root, "data-align"),
        lanes: laneRows(root, "data-night"),
        empty: clip(text(q1(root, "p.empty")), 300)
      },
      controls,
      underlying: {
        selected: day,
        night: night ? {
          calendar_date: night.calendar_date, sleep_id: night.sleep_id || null,
          local_bed: night.local_bed || null, local_wake: night.local_wake || null
        } : null
      },
      notes: noteTexts(root, "p.note", 2)
    };
  }

  function describeDaySoFar(root) {
    return {
      shown: { lanes: laneRows(root, "data-day"), empty: clip(text(q1(root, "p.empty")), 300) },
      controls: [],
      underlying: { selected: selectedDay() },
      notes: noteTexts(root, "p.note", 2)
    };
  }

  function describeFullDay(root) {
    const day = selectedDay();
    const night = nightFor(day);
    const chips = qsa(root, ".boundary-anchors .chip").slice(0, 12).map(c => ({
      metric: attr(c, "data-metric") || attr(c, "data-boundary-metric"),
      text: clip(text(c), 60),
      badge: (attr(c, "class") || "").split(/\s+/).filter(x => x && x !== "chip" && x !== "boundary-chip").join(" ")
    }));
    return {
      shown: {
        track_title: clip(text(q1(root, ".track h3")), 120),
        track_sub: clip(text(q1(root, ".track-sub")), 200),
        boundary_chips: chips,
        lanes: laneRows(root, "data-day"),
        empty: clip(text(q1(root, "p.empty")), 300)
      },
      controls: [],
      underlying: {
        selected_cycle: day,
        night: night ? {
          calendar_date: night.calendar_date, sleep_id: night.sleep_id || null,
          local_bed: night.local_bed || null, local_wake: night.local_wake || null,
          deep_min: num(night.deep_min), rem_min: num(night.rem_min), light_min: num(night.light_min)
        } : null
      },
      notes: noteTexts(root, "p.note", 3)
    };
  }

  function describeDayFamilies(root) {
    const families = qsa(root, ".day-fam").slice(0, 8).map(fam => ({
      family: attr(fam, "data-family"),
      title: clip(text(q1(fam, "h3")), 120),
      sub: clip(text(q1(fam, ".fam-sub")), 200),
      rows: qsa(fam, ".day-metric").slice(0, 12).map(metricRow),
      note: clip(text(q1(fam, ".fam-note")), 300),
      spark: sparkInfo(fam)
    }));
    const env = q1(root, ".env-bar");
    return {
      shown: { families },
      controls: [],
      underlying: { selected: selectedDay() },
      notes: env && attr(env, "title") ? [clip(attr(env, "title"), 300)] : []
    };
  }

  function describeNightFamilies(root) {
    return {
      shown: {
        rows: qsa(root, ".night-metric").slice(0, 12).map(metricRow),
        note: clip(text(q1(root, ".night-note")), 300),
        spark: sparkInfo(root)
      },
      controls: [],
      underlying: { selected: selectedDay() },
      notes: noteTexts(root, ".night-note", 2)
    };
  }

  function describeHypnogram(root) {
    const segs = qsa(root, ".hypno-stage").slice(0, MAX_SEGMENTS).map(r => {
      const stageCls = (attr(r, "class") || "").split(/\s+/).find(c => c.indexOf("stage-") === 0) || "";
      return { stage: stageCls.replace(/^stage-/, ""), x: num(attr(r, "x")), width: num(attr(r, "width")) };
    });
    const counts = {};
    let span = null;
    for (const s of segs) {
      counts[s.stage || "unknown"] = (counts[s.stage || "unknown"] || 0) + 1;
      if (s.x != null && s.width != null) span = Math.max(span == null ? -Infinity : span, s.x + s.width);
    }
    const day = selectedDay();
    const night = nightFor(day);
    return {
      shown: {
        segments: segs.length,
        stage_counts: counts,
        span: span == null || !Number.isFinite(span) ? null : span,
        empty: clip(text(q1(root, "p.empty")), 200)
      },
      controls: [],
      underlying: {
        selected: day,
        sleep_id: night && night.sleep_id != null ? night.sleep_id : null,
        segments: segs
      },
      notes: []
    };
  }

  function describeOutdoor(root) {
    const block = blockBetween(root, "Outdoor · Open-Meteo");
    const dx = dxG();
    return {
      shown: { rows: block.rows },
      controls: [],
      underlying: {
        location: dx && dx.location ? {
          name: dx.location.name || null, lat: num(dx.location.lat), lon: num(dx.location.lon)
        } : null
      },
      notes: block.empties
    };
  }

  function describeAgentLoad(root) {
    // root is the #agentLoad wrapper holding the h2, rows and sparkline; older markup without
    // it falls back to the "Agent load" h2 and walks its following siblings.
    const rows = [], spark = { present: false, title: "", empty: "" };
    const wrapped = attr(root, "id") === "agentLoad";
    const sibs = wrapped ? childrenOf(root) : childrenOf((root && (root.parentElement || root.parent)) || { children: [] });
    let seen = wrapped;
    for (const sib of sibs) {
      if (sib === root) { seen = true; continue; }
      if (!seen) continue;
      if (tagName(sib) === "h2") { if (wrapped) continue; break; }
      if (hasClass(sib, "row-kv")) rows.push(kvRow(sib));
      if (hasClass(sib, "metric-line")) { spark.present = true; spark.title = clip(attr(sib, "title") || text(sib), 200); }
      if (hasClass(sib, "empty") || hasClass(sib, "spark-empty")) spark.empty = clip(text(sib), 200);
    }
    const day = selectedDay();
    const h = agentG();
    let dayLoad = null;
    if (h && day && h[day] && typeof h[day] === "object") {
      dayLoad = {};
      for (const [k, v] of Object.entries(h[day]).slice(0, 10)) dayLoad[k] = num(v) != null ? num(v) : clip(v, 60);
    }
    return {
      shown: { rows, spark },
      controls: [],
      underlying: { day: dayLoad },
      notes: spark.empty ? [spark.empty] : []
    };
  }

  function contextPanel(root) {
    return {
      shown: { rows: kvRows(root) },
      controls: [],
      underlying: { selected: selectedDay(), night_present: !!nightFor(selectedDay()) },
      notes: []
    };
  }

  function describeSymptomContext(root) {
    const flagSel = q1(root, "#cmarker");
    const chosen = selectedOption(flagSel);
    const contrast = qsa(root, "table.scan tbody tr").slice(0, 4).map(tr => {
      const td = qsa(tr, "td");
      return {
        group: clip(text(td[0]), 120),
        measured_days: td.length > 1 ? num(text(td[1])) : null,
        median: td.length > 2 ? clip(text(td[2]), 40) : ""
      };
    });
    const st = stateG();
    return {
      shown: {
        flag: chosen ? clip(text(chosen), 200) : null,
        contrast,
        empty: clip(text(q1(root, "p.empty")), 300)
      },
      controls: flagSel ? [ctl("symptomFlag", "Flag", chosen ? clip(text(chosen), 200) : "", "#cmarker")] : [],
      underlying: {
        cx: st && st.cx ? { lag: num(st.cx.lag), win: st.cx.win || null, mode: st.cx.mode || null, marker: st.cx.marker || null } : null,
        flags: qsa(root, "#cmarker option").slice(0, 20).map(o => ({ key: attr(o, "value"), label: clip(text(o), 120) }))
      },
      notes: noteTexts(root, "p.note", 3)
    };
  }

  function describeRail(root) {
    const rows = qsa(root, ".rail-row");
    const selectedRow = rows.find(r => hasAttr(r, "data-on")) || null;
    const st = stateG();
    return {
      shown: {
        days: num(attr(root, "data-days")) || rows.length,
        first_date: rows.length ? attr(rows[0], "data-date") : null,
        last_date: rows.length ? attr(rows[rows.length - 1], "data-date") : null,
        selected_date: selectedRow ? attr(selectedRow, "data-date") : null,
        rows: rows.slice(0, 30).map(r => ({
          date: attr(r, "data-date"),
          hrv: clip(text(q1(r, ".rail-hrv")), 20),
          selected: hasAttr(r, "data-on"),
          ticks: qsa(r, ".rail-spark i").length
        }))
      },
      controls: [],
      underlying: {
        range_days: st && typeof st.range === "number" ? st.range : null,
        selected: st && st.selected ? String(st.selected) : null,
        nights: dataG() && Array.isArray(dataG().nights) ? dataG().nights.length : null
      },
      notes: []
    };
  }

  function describeOps(root) {
    const st = stateG();
    const events = qsa(root, ".event-list article.event");
    const kinds = qsa(root, "#kinds button").slice(0, MAX_KINDS).map(b => ({
      id: attr(b, "data-kind"), label: clip(text(b), 60), selected: hasClass(b, "on")
    }));
    const fieldDefsNote = qsa(root, "p.empty").map(p => text(p)).find(t => t.indexOf("Field defs:") === 0) || "";

    const controls = [];
    for (const k of kinds) {
      if (k.id == null) continue;
      controls.push(ctl(refId("opsKind_", k.id), "Log kind " + (k.label || k.id), k.selected,
        '#kinds button[data-kind="' + k.id + '"]'));
    }
    const when = inputCtl(root, "#when", "opsWhen", "When (ET)");
    if (when) controls.push(when);
    const save = q1(root, '#logform button[type="submit"]');
    if (save) controls.push(ctl("opsSave", clip(text(save), 60), clip(text(save), 60), '#logform button[type="submit"]'));
    const cancel = q1(root, "#cancelEdit");
    if (cancel) controls.push(ctl("opsCancelEdit", "Cancel edit", clip(text(cancel), 40), "#cancelEdit"));
    for (const art of events.slice(0, MAX_CTL_EXTRA.events)) {
      const id = attr(art, "data-id");
      for (const btn of qsa(art, ".ev-actions button").slice(0, 3)) {
        const which = hasAttr(btn, "data-confirm") ? "confirm" : hasAttr(btn, "data-edit") ? "edit" : hasAttr(btn, "data-del") ? "del" : "act";
        controls.push(ctl(refId("opsEvent_" + which + "_", id), clip(text(btn), 40) + " event " + clip(id, 40),
          clip(text(btn), 40), 'button[data-' + which + '="' + id + '"]'));
      }
    }
    for (const [sel, id, label] of [
      ["#fkey", "opsFieldKey", "Field key"],
      ["#flabel", "opsFieldLabel", "Field label"],
      ["#funit", "opsFieldUnit", "Field unit"]
    ]) {
      const c = inputCtl(root, sel, id, label);
      if (c) controls.push(c);
    }
    const ftype = selectCtl(root, "#ftype", "opsFieldType", "Field type");
    if (ftype) controls.push(ftype);
    const fieldSave = q1(root, '#fieldform button[type="submit"]');
    if (fieldSave) controls.push(ctl("opsFieldSave", clip(text(fieldSave), 60), clip(text(fieldSave), 60), '#fieldform button[type="submit"]'));

    return {
      shown: {
        date: attr(root, "data-date"),
        editing: q1(root, ".editbar") ? clip(text(q1(root, ".editbar")), 120) : null,
        kinds,
        when: when ? when.value : null,
        form_hint: clip(text(q1(root, "#formhint")), 200),
        events: events.slice(0, MAX_EVENTS).map(a => ({
          id: attr(a, "data-id"),
          kind: clip(text(q1(a, ".kind")), 60),
          time: clip(text(q1(a, ".etime")), 40),
          badges: qsa(a, ".badges span").concat(qsa(a, ".badges b")).slice(0, 5).map(b => clip(text(b), 40)),
          draft: hasClass(a, "draft")
        })),
        events_empty: clip(text(q1(root, ".event-list p.empty")), 300),
        field_defs: clip(fieldDefsNote, 500),
        field_hint: clip(text(q1(root, "#fieldhint")), 200)
      },
      controls,
      underlying: {
        event_count: events.length,
        state: st ? { view: st.view || null, selected: st.selected ? String(st.selected) : null } : null
      },
      notes: events.slice(0, MAX_EVENTS).map(a => clip(text(q1(a, ".ev-body")), 500)).filter(s => s)
    };
  }

  function titleOfH2(r) { return clip(text(q1(r, "h2")), 120); }

  // ---------- registration (brief order) ----------
  R.register({ id: "daytime-lab", title: titleOfH2, find: () => byId("daytimeLab"), describe: describeDaytimeLab });
  R.register({ id: "overnight", title: titleOfH2, find: () => byId("nightLanes"), describe: describeOvernight });
  R.register({ id: "day-so-far", title: titleOfH2, find: () => byId("daySoFar"), describe: describeDaySoFar });
  R.register({ id: "full-day", title: titleOfH2, find: () => byId("fullDayCanvas"), describe: describeFullDay });
  R.register({ id: "daytime-physiology", title: titleOfH2, find: () => byId("dayFamilies"), describe: describeDayFamilies });
  R.register({ id: "day-night-boundary", title: titleOfH2, find: () => byId("nightFamilies"), describe: describeNightFamilies });
  R.register({ id: "hypnogram", title: titleOfH2, find: () => panelByHeading("Hypnogram"), describe: describeHypnogram });
  // Outdoor has its own #outdoorWx root, so its outline stops at its own rows; the panel
  // lookup is the fallback for older markup.
  R.register({ id: "outdoor", title: titleOfH2, find: () => byId("outdoorWx") || panelByHeading("Outdoor · Open-Meteo"), describe: describeOutdoor });
  R.register({ id: "agent-load", title: () => "Agent load", find: () => byId("agentLoad") || h2ByPrefix("Agent load"), describe: describeAgentLoad });
  R.register({ id: "cycle-context", title: titleOfH2, find: () => panelByHeading("Cycle context"), describe: contextPanel });
  R.register({ id: "daytime-context", title: titleOfH2, find: () => panelByHeading("Daytime context"), describe: contextPanel });
  R.register({ id: "symptom-context", title: titleOfH2, find: () => byId("eventContext"), describe: describeSymptomContext });
  R.register({ id: "context", title: titleOfH2, find: () => panelByHeading("Context"), describe: contextPanel });
  R.register({ id: "rail", title: () => "Rail", find: () => byId("rail"), describe: describeRail });
  R.register({ id: "ops", title: () => "Ops · event log", find: () => byId("ops"), describe: describeOps });
})();
