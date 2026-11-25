// AI analyst insights bundle: "What stands out?". Contract: docs/analyst.md, "Insights mode".
// Stream B implements build(): it reads the engines already on the page (Signals, Noteworthy, the
// logbook, coverage) and never fetches, writes or logs values.
//
// Every source only READS page state that was already computed: the Signals engine's
// dval/priorStats/zClass (same flag threshold as the panel), Noteworthy's generate/select/reconcile
// (or the panel's last snapshot in NW), the logbook's events, and the derived coverage. No
// statistics are invented here - when an engine is missing or throws, that source is skipped and
// named in stats.failed instead of worked around. All page globals are probed with typeof guards,
// so a partial page yields a partial bundle, never an exception. Titles are page-written text;
// user-written text (logbook notes, owner annotations) only ever rides in `notes` or data fields.
(function () {
  "use strict";
  const root = typeof window !== "undefined" ? window : globalThis;

  // Contract limits (docs/analyst.md, "Insights mode").
  const DEFAULT_MAX_CHARS = 18000;
  const MAX_ITEMS = 40;    // at most 40 items
  const MAX_NOTES = 30;    // at most 30 notes
  const TITLE_MAX = 200;   // titles up to 200 chars
  const STR_MAX = 500;     // data strings / note text up to 500 chars
  const MAX_EVENTS = 20;   // newest-first cap for the logbook source
  const MAX_THIN = 5;      // metrics named by the thin-data item

  // ---------------------------------------------------------------- pure helpers (no statistics)
  function clip(s, n) { const t = String(s == null ? "" : s); return t.length <= n ? t : t.slice(0, n); }
  function num(v) { return typeof v === "number" && Number.isFinite(v) ? v : null; }
  function rnd(v, d) { const p = Math.pow(10, d == null ? 2 : d); return Math.round(v * p) / p; }
  function isoDay(s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null; }
  function shiftDay(iso, n) {
    const d = new Date(iso + "T12:00:00Z");
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  function lastNDays(end, n) { const out = []; for (let i = n - 1; i >= 0; i--) out.push(shiftDay(end, -i)); return out; }
  function cmpStr(a, b) { return a > b ? 1 : a < b ? -1 : 0; }

  // Keeps any value inside the data contract: finite numbers, strings <= 500 chars, depth <= 6.
  function clean(v, depth) {
    if (v == null) return null;
    const t = typeof v;
    if (t === "string") return clip(v, STR_MAX);
    if (t === "number") return Number.isFinite(v) ? v : null;
    if (t === "boolean") return v;
    if (t !== "object") return null;
    if (depth >= 6) return null;
    if (Array.isArray(v)) return v.slice(0, 60).map(function (x) { return clean(x, depth + 1); });
    const out = {};
    const ks = Object.keys(v).slice(0, 40);
    for (let i = 0; i < ks.length; i++) out[ks[i]] = clean(v[ks[i]], depth + 1);
    return out;
  }

  // ---------------------------------------------------------------- guarded page reads
  function defs_() {
    if (typeof DEFS !== "undefined" && Array.isArray(DEFS)) return DEFS;
    if (typeof DX !== "undefined" && DX && Array.isArray(DX.defs)) {
      return DX.defs.filter(function (d) { return d && d.coverage && d.coverage.n; });
    }
    return null;
  }
  function metricInfo(id) {
    const defObj = typeof DEF !== "undefined" && DEF && typeof DEF === "object" ? DEF : null;
    const serObj = typeof SER !== "undefined" && SER && typeof SER === "object" ? SER : null;
    const m = (defObj && defObj[id]) || (serObj && (serObj[id] || serObj["x_" + id])) || null;
    return m && typeof m === "object" ? m : {};
  }
  function metricLabel(id) { const m = metricInfo(id); return typeof m.label === "string" && m.label ? m.label : String(id || ""); }
  function metricDef(id, fallbackUnit) {
    const m = metricInfo(id);
    if (typeof m.unit === "string" && m.unit) return m;
    return fallbackUnit ? { id: id, unit: fallbackUnit } : m;
  }
  function metricUnit(id, fallbackUnit) {
    const m = metricDef(id, fallbackUnit);
    if (typeof displayUnit === "function") return displayUnit(m);
    return typeof m.unit === "string" ? m.unit : "";
  }
  function dispLevel(def, v) {
    const n = num(v);
    if (n === null) return null;
    if (typeof displayValue !== "function" || typeof tempKind !== "function" || !tempKind(def)) return n;
    return rnd(displayValue(def, n), 2);
  }

  // view/range from the page state; latest_day is the newest night in range (null when no nights).
  function pageBasics() {
    const st = typeof state !== "undefined" && state && typeof state === "object" ? state : null;
    let latest = null;
    if (typeof DATA !== "undefined" && DATA && Array.isArray(DATA.nights)) {
      for (let i = 0; i < DATA.nights.length; i++) {
        const d = DATA.nights[i] && isoDay(DATA.nights[i].calendar_date);
        if (d && (latest === null || d > latest)) latest = d;
      }
    }
    const selDate = st ? isoDay(st.selected) : null;
    return {
      view: st && typeof st.view === "string" ? st.view : null,
      range: st && Number.isFinite(st.range) ? st.range : null,
      latest: latest,
      anchor: latest || selDate // window anchor: newest night, else the page's selected date
    };
  }
  function pageEnd(basics) {
    const ln = typeof lastNight !== "undefined" ? isoDay(lastNight) : null;
    return ln || basics.latest || basics.anchor || "";
  }
  function nightsByDate_() {
    if (typeof nightsByDate !== "undefined" && nightsByDate && typeof nightsByDate === "object") return nightsByDate;
    if (typeof DATA !== "undefined" && DATA && Array.isArray(DATA.nights)) {
      const m = {};
      for (let i = 0; i < DATA.nights.length; i++) {
        const n = DATA.nights[i];
        if (n && typeof n.calendar_date === "string") m[n.calendar_date] = n;
      }
      return m;
    }
    return null;
  }
  // The logbook's own rule (shared/logbook.js eventIsConfirmed): not deleted, not inferred, and
  // assistant drafts count only once confirmed.
  function confirmedInline(e) {
    return !!e && !e.deleted_at && e.status !== "inferred" &&
      (e.source !== "assistant" || e.status === "confirmed");
  }
  function confirmed_() {
    if (typeof eventIsConfirmed === "function") return eventIsConfirmed;
    return confirmedInline;
  }
  function rangeN_(basics) {
    return Number.isFinite(basics.range) ? Math.min(Math.max(basics.range, 1), 90) : 30;
  }

  // ---------------------------------------------------------------- source: signals
  // Night metrics outside the personal baseline on the latest night, with the run of consecutive
  // same-direction out-of-range nights. Uses the page's own dval/priorStats and flag threshold
  // (zClass / |z| >= 1.5); nothing is recomputed differently here.
  function signalSource(basics) {
    const defs = defs_();
    const dvalF = typeof dval === "function" ? dval : null;
    const priorF = typeof priorStats === "function" ? priorStats : null;
    if (!defs || !dvalF || !priorF) throw new Error("signals engine not available");
    const zcF = typeof zClass === "function" ? zClass : null;
    const skip = typeof SIG_SKIP !== "undefined" && SIG_SKIP && typeof SIG_SKIP.has === "function"
      ? SIG_SKIP : new Set(["hrv_band_lo", "hrv_band_hi"]);
    const latest = basics.latest;
    if (!latest) return [];
    const rangeN = rangeN_(basics);
    const out = [];
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      if (!d || typeof d.id !== "string") continue;
      if (skip.has(d.id) || d.grain !== "night") continue;
      const v = num(dvalF(d.id, latest));
      if (v === null) continue;
      const st = priorF(d.id, latest, 28);
      if (!st || !num(st.m) || !(num(st.s) > 1e-9) || !Number.isFinite(st.n)) continue;
      const z = (v - st.m) / st.s;
      const flagged = zcF ? zcF(z, d.better) !== "" : Math.abs(z) >= 1.5;
      if (!flagged) continue;
      // Count the run back through the range: consecutive flagged nights, same direction.
      let run = 1;
      for (let k = 1; k < rangeN; k++) {
        const date = shiftDay(latest, -k);
        const vk = num(dvalF(d.id, date));
        if (vk === null) break;
        const stk = priorF(d.id, date, 28);
        if (!stk || !num(stk.m) || !(num(stk.s) > 1e-9)) break;
        const zk = (vk - stk.m) / stk.s;
        const flaggedK = zcF ? zcF(zk, d.better) !== "" : Math.abs(zk) >= 1.5;
        if (!flaggedK || (zk > 0) !== (z > 0)) break;
        run++;
      }
      const label = typeof d.label === "string" && d.label ? d.label : d.id;
      const dirWord = z > 0 ? "above" : "below";
      const dUnit = typeof displayUnit === "function" ? displayUnit(d) : (typeof d.unit === "string" ? d.unit : "");
      const dMed = typeof displayValue === "function" ? displayValue(d, st.m) : st.m;
      out.push({
        source: "signal",
        title: clip(label + " " + dirWord + " your baseline" + (run > 1 ? " for " + run + " nights" : "") +
          " (z " + rnd(z, 1) + ")", TITLE_MAX),
        data: {
          metric: d.id, label: label, value: dispLevel(d, v), unit: dUnit,
          baseline_median: rnd(dMed, 4), baseline_n: st.n, z: rnd(z, 2),
          direction: z > 0 ? "up" : "down", run_nights: run
        },
        target: { section: "signals", element: null },
        note: null,
        zAbs: Math.abs(z)
      });
    }
    out.sort(function (a, b) { return b.zAbs - a.zAbs || cmpStr(a.data.metric, b.data.metric); });
    return out;
  }

  // ---------------------------------------------------------------- source: findings
  // Noteworthy's bounded default view. Prefers the panel's last generated snapshot (NW.result) so
  // the bundle matches what the owner sees; otherwise runs the engine with the panel's exact
  // generate() inputs. Annotations give each finding its status and the owner's note text.
  function findingStrength(c) {
    const e = c.evidence || {};
    if (c.category === "association" && num(e.q) !== null) return 3 + Math.max(0, 1 - e.q);           // q first
    if (c.category === "unusual" && num(e.z) !== null) return 2 + Math.min(Math.abs(e.z) / 6, 0.9);   // then |z|
    if (c.category === "sustained" && num(e.length) !== null) return 1 + Math.min(e.length / 14, 0.9);
    return 0.5;
  }

  async function findingSource(basics) {
    const engine = root.Noteworthy && typeof root.Noteworthy.generate === "function" ? root.Noteworthy : null;
    if (!engine) throw new Error("Noteworthy engine not available");
    const nw = typeof NW !== "undefined" && NW && typeof NW === "object" ? NW : null;
    let candidates = null;
    let annotations = [];
    let selected = null;

    if (nw && nw.result && Array.isArray(nw.result.candidates)) {
      candidates = nw.result.candidates;
      if (Array.isArray(nw.selected) && nw.selected.length) selected = nw.selected;
      if (Array.isArray(nw.annotations)) annotations = nw.annotations;
    } else {
      // The panel's exact generate() inputs (noteworthy_panel.js nwGenerate), read-only.
      const st = typeof state !== "undefined" && state ? state : null;
      const cx = st && st.cx ? st.cx : null;
      let scanArg = null;
      if (typeof scan === "function" && cx && typeof cx.y === "string" && cx.y) {
        try {
          const sc = scan(cx.y, cx.mode, cx.win);
          const eligF = typeof nwRowEligible === "function" ? nwRowEligible : function (row) {
            return !!row && row.status === "ok" && num(+row.n) !== null && +row.n >= 20 &&
              num(+row.neff) !== null && +row.neff >= 8 && num(+row.p) !== null && num(+row.q) !== null && +row.q < 0.10;
          };
          const pairs = [];
          if (typeof spearLag === "function") {
            const rows = (sc && Array.isArray(sc.rows)) ? sc.rows : [];
            for (let i = 0; i < rows.length; i++) {
              if (!eligF(rows[i])) continue;
              const sp = spearLag(rows[i].x, rows[i].y, rows[i].lag, cx.mode, cx.win);
              if (sp) pairs.push({ x: rows[i].x, y: rows[i].y, lag: rows[i].lag, idx: sp.idx, xs: sp.xs, ys: sp.ys });
            }
          }
          scanArg = {
            outcome: cx.y, mode: cx.mode, win: cx.win,
            m: sc ? sc.m : null, excluded: sc ? sc.excluded : null, skipped: sc ? sc.skipped : null,
            rows: sc ? sc.rows : null, pairs: pairs,
            dates: typeof ALL_DATES !== "undefined" && Array.isArray(ALL_DATES) ? ALL_DATES : [],
            series: typeof SER !== "undefined" && SER ? SER : {}
          };
        } catch (_) { scanArg = null; }
      }
      const result = await engine.generate({
        end: pageEnd(basics),
        defs: defs_() || [],
        daily: (typeof DX !== "undefined" && DX && DX.daily) ? DX.daily : {},
        scan: scanArg
      });
      candidates = result && Array.isArray(result.candidates) ? result.candidates : [];
      if (nw && Array.isArray(nw.annotations)) annotations = nw.annotations;
    }

    if (!Array.isArray(selected) || !selected.length) {
      selected = typeof engine.select === "function"
        ? engine.select(candidates, { perMetric: 1, limit: 12 })
        : candidates.slice(0, 12);
      if (!Array.isArray(selected)) selected = [];
    }

    // Annotation reconciliation: the panel's snapshot if it has one, else the engine's own call.
    let pairs = null;
    if (nw && nw.reconciled && Array.isArray(nw.reconciled.current)) {
      pairs = nw.reconciled.current;
    } else if (typeof engine.reconcile === "function") {
      const rec = engine.reconcile(candidates, annotations);
      pairs = rec && Array.isArray(rec.current) ? rec.current : [];
    }
    const annBy = new Map();
    if (pairs) {
      for (let i = 0; i < pairs.length; i++) {
        const p = pairs[i];
        if (p && p.candidate && p.annotation) annBy.set(p.candidate.id, p.annotation);
      }
    }

    const items = [];
    for (let i = 0; i < selected.length; i++) {
      const c = selected[i];
      if (!c || typeof c !== "object") continue;
      const e = c.evidence || {};
      const a = annBy.get(c.id);
      const ann = a && a.evidence_key === c.evidence_key ? a : null;
      const status = !ann ? "unreviewed" : ann.dismissed ? "dismissed" : ann.bookmarked ? "bookmarked" : "reviewed";
      const note = ann && typeof ann.note === "string" && ann.note.trim() ? ann.note.trim() : null;
      const period = { start: c.start || null, end: c.end || null };
      const label = typeof c.label === "string" && c.label ? c.label : (c.metric || "");
      let data, title;
      if (c.category === "association") {
        const xL = metricLabel(e.x), yL = metricLabel(e.y);
        data = { category: "association", x: e.x, x_label: xL, y: e.y, y_label: yL,
          lag: num(e.lag), effect: num(e.rho), n: num(e.n), period: period, annotation: status };
        if (num(e.neff) !== null) data.n_eff = num(e.neff);
        if (num(e.q) !== null) data.q = num(e.q);
        title = xL + " \u2194 " + yL + " (lag " + (num(e.lag) || 0) + ", \u03c1 " + rnd(num(e.rho) || 0, 2) +
          (data.q != null ? ", q " + rnd(data.q, 2) : "") + ")";
      } else if (c.category === "unusual") {
        const b = e.baseline || {};
        const def = metricDef(c.metric, c.source && c.source.unit);
        const unit = metricUnit(c.metric, c.source && c.source.unit);
        const val = dispLevel(def, e.value);
        const med = dispLevel(def, b.median);
        data = { category: "unusual", metric: c.metric, label: label, value: val, unit: unit,
          baseline_median: med, effect: num(e.z), n: num(b.n), period: period, annotation: status };
        title = label + ": " + rnd(val || 0, 1) + (unit ? " " + unit : "") +
          " vs 28d median " + rnd(med || 0, 1) + " (z " + rnd(num(e.z) || 0, 1) + ")";
      } else if (c.category === "sustained") {
        data = { category: "sustained", metric: c.metric, label: label, effect: num(e.length),
          direction: typeof e.direction === "string" ? e.direction : null, n: num(e.length),
          period: period, annotation: status };
        title = label + " " + (e.direction || "off") + " baseline for " + (num(e.length) || 0) + " days";
      } else if (c.category === "coverage") {
        const recentN = e.recent ? num(e.recent.n) : null;
        data = { category: "coverage", metric: c.metric, label: label,
          effect: typeof e.change === "string" ? e.change : null, recent_n: recentN,
          previous_n: e.previous ? num(e.previous.n) : null, n: recentN, period: period, annotation: status };
        title = label + " logging " + (typeof e.change === "string" ? e.change : "changed");
      } else {
        const cat = typeof c.category === "string" ? c.category : "finding";
        data = { category: cat, metric: c.metric, label: label, period: period, annotation: status };
        title = typeof c.title === "string" && c.title ? c.title : label + " \u00b7 " + cat;
      }
      items.push({
        source: "finding",
        title: clip(title, TITLE_MAX),
        data: data,
        target: { section: "noteworthy", element: null },
        note: note,
        score: findingStrength(c)
      });
    }
    items.sort(function (a, b) { return b.score - a.score; });
    return items;
  }

  // ---------------------------------------------------------------- source: events
  // Confirmed logbook entries from the last 14 days in range, newest first. Titles carry only
  // page-written kind labels and enum/number bits; free text stays in data.fields and notes.
  function eventDetail(kind, p) {
    const bits = [];
    const dir = { better: "better", same: "same", worse: "worse" };
    if (kind === "symptom") {
      const changes = p && typeof p.changes === "object" && p.changes ? p.changes : {};
      for (const area of Object.keys(changes)) {
        const sel = changes[area];
        if (!sel || typeof sel !== "object") continue;
        let s = area + (sel.overall && dir[sel.overall] ? " " + dir[sel.overall] : "");
        const regs = sel.regions && typeof sel.regions === "object"
          ? Object.keys(sel.regions).map(function (rg) { return rg + (dir[sel.regions[rg]] ? " " + dir[sel.regions[rg]] : ""); }).join(", ")
          : "";
        if (regs) s += " (" + regs + ")";
        bits.push(s);
      }
    } else if (kind === "gi_symptom") {
      // One bit: the symptom list, then Bristol, comma-joined like the logbook's own summary.
      let bit = Array.isArray(p.symptoms) ? p.symptoms.filter(String).join(", ") : "";
      if (num(p.bristol) !== null) bit = bit ? bit + ", Bristol " + p.bristol : "Bristol " + p.bristol;
      if (bit) bits.push(bit);
    } else if (kind === "bowel_movement") {
      if (num(p.bristol) !== null) bits.push("Bristol " + p.bristol);
      if (num(p.ease) !== null) bits.push("ease " + p.ease);
    } else if (kind === "hydration") {
      if (num(p.ml) !== null) bits.push(p.ml + " ml");
    } else if (kind === "caffeine") {
      if (num(p.mg) !== null) bits.push(p.mg + " mg");
    } else if (kind === "environment") {
      if (num(p.temp_c) !== null || num(p.humidity) !== null) {
        bits.push((tempFText(num(p.temp_c))) + "\u00b0F " +
          (num(p.humidity) != null ? num(p.humidity) : "?") + "%");
      }
    }
    return clip(bits.filter(Boolean).join(" \u00b7 "), 120);
  }

  function eventSource(basics) {
    const evs = typeof events !== "undefined" && Array.isArray(events) ? events : null;
    const anchor = basics.anchor;
    if (!evs || !anchor) return [];
    const confF = confirmed_();
    const kindF = typeof kindMeta === "function" ? kindMeta : null;
    const win = Math.min(14, rangeN_(basics));
    const days = lastNDays(anchor, win);
    const from = days[0], to = days[days.length - 1];
    const rows = [];
    for (let i = 0; i < evs.length; i++) {
      const e = evs[i];
      if (!e || typeof e !== "object" || !confF(e)) continue;
      const day = isoDay(e.local_date);
      if (!day || day < from || day > to) continue;
      rows.push(e);
    }
    rows.sort(function (a, b) {
      return cmpStr(String(b.local_date), String(a.local_date)) ||
        cmpStr(String(b.ts_local || ""), String(a.ts_local || "")) ||
        cmpStr(String(a.id || ""), String(b.id || ""));
    });
    const out = [];
    const kept = rows.slice(0, MAX_EVENTS);
    for (let i = 0; i < kept.length; i++) {
      const e = kept[i];
      const p = e.payload && typeof e.payload === "object" ? e.payload : {};
      const meta = kindF ? (kindF(e.kind) || {}) : {};
      const kindLabel = typeof meta.label === "string" && meta.label ? meta.label : String(e.kind || "event");
      // String fields are user-written (free text or custom fields), so they travel only in
      // the fenced notes. Data keeps numbers, booleans and the logbook's fixed vocabularies.
      const fields = {};
      const textLines = [];
      for (const k of Object.keys(p)) {
        if (k === "notes" || k === "garmin_original" || k === "garmin_latest") continue;
        const v = p[k];
        if (k === "changes" || k === "symptoms") { fields[k] = v; continue; }
        if (typeof v === "number" || typeof v === "boolean" || v === null) { fields[k] = v; continue; }
        if (typeof v === "string") { if (v.trim()) textLines.push(k + ": " + v.trim()); continue; }
        if (Array.isArray(v) && v.every(x => typeof x === "string")) {
          if (v.length) textLines.push(k + ": " + v.join(", "));
          continue;
        }
        // Anything else (nested objects of a custom field) is treated as text, never as data.
        try { textLines.push(k + ": " + JSON.stringify(v)); } catch (_) { /* skip */ }
      }
      const noteParts = [];
      if (typeof p.notes === "string" && p.notes.trim()) noteParts.push(p.notes);
      noteParts.push(...textLines);
      const detail = eventDetail(e.kind, p);
      out.push({
        source: "event",
        title: clip("Logged: " + kindLabel + (detail ? " \u00b7 " + detail : ""), TITLE_MAX),
        data: {
          kind: e.kind, kind_label: kindLabel, day: e.local_date,
          tags: Array.isArray(e.tags) ? e.tags : [], fields: fields
        },
        target: { section: "rail", element: null },
        note: noteParts.length ? noteParts.join("\n") : null
      });
    }
    return out;
  }

  // ---------------------------------------------------------------- source: coverage
  function coverageSource(basics) {
    const items = [];
    const latest = basics.latest;
    const rangeN = rangeN_(basics);

    // Nights without wear or sleep data in the range.
    const nightsMap = nightsByDate_();
    if (latest && nightsMap) {
      const days = lastNDays(latest, rangeN);
      const missing = [];
      for (let i = 0; i < days.length; i++) if (!nightsMap[days[i]]) missing.push(days[i]);
      if (missing.length) {
        items.push({
          source: "coverage",
          title: clip("No sleep data on " + missing.length + " of the last " + rangeN + " nights", TITLE_MAX),
          data: { missing_nights: missing.length, of: rangeN, last_missing: missing[missing.length - 1] },
          target: { section: "rail", element: null },
          note: null
        });
      }
    }

    // Days in the last 14 with no confirmed logbook entry.
    const anchor = basics.anchor;
    if (anchor) {
      const evs = typeof events !== "undefined" && Array.isArray(events) ? events : [];
      const confF = confirmed_();
      const win = Math.min(14, rangeN);
      const days = lastNDays(anchor, win);
      const daySet = new Set(days);
      const logged = new Set();
      for (let i = 0; i < evs.length; i++) {
        const e = evs[i];
        if (!e || !confF(e)) continue;
        const day = isoDay(e.local_date);
        if (day && daySet.has(day)) logged.add(day);
      }
      const without = [];
      for (let i = 0; i < days.length; i++) if (!logged.has(days[i])) without.push(days[i]);
      if (without.length) {
        let lastLogged = null;
        for (let i = 0; i < days.length; i++) if (logged.has(days[i])) lastLogged = days[i];
        items.push({
          source: "coverage",
          title: clip("No logbook entries on " + without.length + " of the last " + win + " days", TITLE_MAX),
          data: { days_without_logs: without.length, of: win, last_logged: lastLogged },
          target: { section: "rail", element: null },
          note: null
        });
      }
    }

    // Metrics with too little data in the trailing window to baseline at all.
    const defs = defs_();
    const dvalF = typeof dval === "function" ? dval : null;
    if (defs && dvalF && latest) {
      const win = Math.min(28, rangeN);
      const days = lastNDays(latest, win);
      const skip = typeof SIG_SKIP !== "undefined" && SIG_SKIP && typeof SIG_SKIP.has === "function"
        ? SIG_SKIP : new Set(["hrv_band_lo", "hrv_band_hi"]);
      const thin = [];
      for (let i = 0; i < defs.length; i++) {
        const d = defs[i];
        if (!d || typeof d.id !== "string" || skip.has(d.id)) continue;
        let n = 0;
        for (let j = 0; j < days.length; j++) if (num(dvalF(d.id, days[j])) !== null) n++;
        if (n < 7) thin.push({ metric: d.id, label: d.label || d.id, n: n, of: win });
      }
      thin.sort(function (a, b) { return a.n - b.n || cmpStr(a.metric, b.metric); });
      if (thin.length) {
        const shown = thin.slice(0, MAX_THIN);
        items.push({
          source: "coverage",
          title: clip("Thin data: " + shown.map(function (t) { return t.label; }).join(", "), TITLE_MAX),
          data: { window_days: win, thin: shown },
          target: { section: "signals", element: null },
          note: null
        });
      }
    }
    return items;
  }

  // ---------------------------------------------------------------- build
  function noteText(it) {
    const t = it && typeof it.note === "string" ? it.note.trim() : "";
    return t ? clip(t, STR_MAX) : null;
  }

  async function build(opts) {
    const maxChars = opts && Number.isFinite(opts.maxChars) && opts.maxChars > 0 ? opts.maxChars : DEFAULT_MAX_CHARS;
    const basics = pageBasics();
    const collected = [];
    const failed = [];
    const runners = [
      ["signal", function () { return signalSource(basics); }],
      ["finding", function () { return findingSource(basics); }],
      ["event", function () { return eventSource(basics); }],
      ["coverage", function () { return coverageSource(basics); }]
    ];
    for (let i = 0; i < runners.length; i++) {
      try {
        const items = await runners[i][1]();
        if (Array.isArray(items)) collected.push.apply(collected, items);
      } catch (_) {
        failed.push(runners[i][0]); // the source is skipped and named; the others still run
      }
    }

    // Ranking is the collection order: signals by |z|, findings by strength, events newest
    // first, coverage last. Ids are assigned only after trimming, in final order.
    let trimmed = false;
    if (collected.length > MAX_ITEMS) { collected.length = MAX_ITEMS; trimmed = true; }
    let withNote = 0;
    for (let i = 0; i < collected.length; i++) if (noteText(collected[i]) !== null) withNote++;
    if (withNote > MAX_NOTES) trimmed = true;

    const pack = function () {
      const items = collected.map(function (it, i) {
        return { id: "I-" + (i + 1), source: it.source, title: clip(it.title, TITLE_MAX), data: clean(it.data, 0), target: it.target };
      });
      const notes = [];
      for (let i = 0; i < collected.length && notes.length < MAX_NOTES; i++) {
        const t = noteText(collected[i]);
        if (t !== null) notes.push({ item: "I-" + (i + 1), text: t });
      }
      return { items: items, notes: notes };
    };
    let p = pack();
    while (p.items.length && JSON.stringify(p.items).length + JSON.stringify(p.notes).length > maxChars) {
      collected.pop(); // drop the lowest-ranked item first
      trimmed = true;
      p = pack();
    }

    const counts = { signal: 0, finding: 0, event: 0, coverage: 0 };
    for (let i = 0; i < p.items.length; i++) if (counts[p.items[i].source] != null) counts[p.items[i].source]++;

    return {
      context: {
        page: "review",
        view: basics.view,
        range_days: basics.range,
        latest_day: basics.latest,
        items: p.items,
        notes: p.notes,
        trimmed: trimmed
      },
      stats: { counts: counts, trimmed: trimmed, failed: failed }
    };
  }

  root.AnalystInsights = {
    // build({maxChars = 18000} = {}) -> Promise<{context, stats}>
    build: build
  };
})();
