// Analyst section describers, part B1: Signals, Correlate, the FDR scan, Noteworthy findings and
// the inspector. Registers with window.AnalystSections (analyst_sections.js); contract in docs/analyst.md.
//
// Describers only READ the page: no fetches, no state changes, no listeners, no console output of
// values. Everything reported is what the page already computed — rendered text, select states,
// window.__lastCorrelateScan and NW — nothing is recalculated here. Every global access is guarded, so
// a missing global (DATA, DERIVED, state, engine results) yields a partial result, never an exception.
(function () {
  "use strict";
  const REG = typeof window !== "undefined" ? window.AnalystSections : null;
  if (!REG || typeof REG.register !== "function") return; // the registry failed to load: stay silent

  // ---------------------------------------------------------------- shared read helpers
  function q(root, sel) {
    try { return root && root.querySelector ? root.querySelector(sel) : null; } catch (_) { return null; }
  }
  function qa(root, sel) {
    try { return root && root.querySelectorAll ? Array.prototype.slice.call(root.querySelectorAll(sel)) : []; }
    catch (_) { return []; }
  }
  function txt(el) {
    return el && typeof el.textContent === "string" ? el.textContent.replace(/\s+/g, " ").trim() : "";
  }
  // Text of an element's own text nodes only (skips nested elements such as <small>).
  function directText(el) {
    if (!el) return "";
    const kids = el.childNodes || el.children || [];
    let out = "";
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i];
      if (k.nodeType === 3 || k.tagName === "#TEXT") out += k.textContent || "";
    }
    return out.replace(/\s+/g, " ").trim();
  }
  // The page renders minus signs as U+2212 and missing numbers as "—".
  function num(s) {
    if (s == null) return null;
    const t = String(s).replace(/\u2212/g, "-").replace(/,/g, "").trim();
    if (!/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return null;
    const v = Number(t);
    return Number.isFinite(v) ? v : null;
  }
  function selectedOption(selEl) {
    if (!selEl) return null;
    if (selEl.options && selEl.selectedIndex != null && selEl.options[selEl.selectedIndex]) {
      return selEl.options[selEl.selectedIndex];
    }
    return q(selEl, "option[selected]") || q(selEl, "option");
  }
  function optValue(opt) {
    if (!opt) return null;
    const v = opt.value != null && opt.value !== "" ? opt.value : opt.getAttribute("value");
    return v == null ? null : String(v);
  }
  function idSafe(s) {
    let out = String(s).replace(/[^A-Za-z0-9_-]+/g, "_");
    if (!/^[A-Za-z]/.test(out)) out = "x" + out;
    return out.slice(0, 64);
  }
  // A control entry; selector optional when no safe unique selector exists.
  function ctl(id, label, value, selector) {
    const c = {
      id: idSafe(id),
      label: String(label == null || label === "" ? id : label).slice(0, 120),
      value: typeof value === "string" ? value.slice(0, 200) : (value === undefined ? null : value)
    };
    if (selector) c.selector = selector;
    return c;
  }
  // Quoted attribute selector, or null when the value could break out of the quotes.
  function attrSel(tag, name, value) {
    if (value == null || /["\\\]]/.test(String(value))) return null;
    return (tag || "") + "[" + name + "=\"" + value + "\"]";
  }
  function byId(id) {
    try { return typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null; }
    catch (_) { return null; }
  }
  // The .panel whose first h2 starts with `prefix` (fallback when a section has no element id).
  function findPanelByHeading(prefix) {
    let panels = [];
    try {
      if (typeof document !== "undefined" && document.querySelectorAll) {
        panels = Array.prototype.slice.call(document.querySelectorAll(".panel"));
      }
    } catch (_) { return null; }
    for (let i = 0; i < panels.length; i++) {
      const h = q(panels[i], "h2");
      if (h && txt(h).indexOf(prefix) === 0) return panels[i];
    }
    return null;
  }
  function state_() { return typeof state !== "undefined" ? state : null; }
  function defFor(id, fallbackUnit) {
    const d = (typeof DEF !== "undefined" && DEF && DEF[id])
      || (typeof SER !== "undefined" && SER && (SER[id] || SER["x_" + id]))
      || null;
    if (d) return d;
    return fallbackUnit ? { id: id, unit: fallbackUnit } : null;
  }
  function dispVal(def, v) {
    if (v == null || !Number.isFinite(Number(v))) return v;
    if (typeof displayValue !== "function" || typeof tempKind !== "function" || !tempKind(def)) return Number(v);
    return Math.round(displayValue(def, Number(v)) * 100) / 100;
  }
  function dispSpread(def, v) {
    if (v == null || !Number.isFinite(Number(v))) return v;
    if (typeof displaySpread !== "function" || typeof tempKind !== "function" || !tempKind(def)) return Number(v);
    return Math.round(displaySpread(def, Number(v)) * 100) / 100;
  }
  const MAX_CONTROLS = 40;

  // ---------------------------------------------------------------- signals
  function findSignals() { return byId("signals") || findPanelByHeading("Signals"); }

  function describeSignals(root) {
    const st = state_();
    const shown = { date: st ? st.selected : null, view: st ? st.view : null };
    const sections = [];
    qa(root, "h3").forEach(function (h) {
      if (h.classList && h.classList.contains("sub")) return;
      const t = txt(h);
      if (t) sections.push(t);
    });
    if (sections.length) shown.sections = sections;

    const rows = [], controls = [];
    qa(root, ".row-kv[data-sig]").slice(0, 48).forEach(function (r) {
      const id = r.getAttribute("data-sig") || "";
      const spans = qa(r, "span");
      const label = spans.length ? txt(spans[0]) : id;
      const b = q(r, "b");
      const value = directText(b);
      const base = txt(q(b, "small"));
      const zEl = q(r, "span.z");
      const z = num(txt(zEl).replace(/^z\s+/i, ""));
      const cls = zEl && zEl.classList
        ? (zEl.classList.contains("good") ? "good" : zEl.classList.contains("bad") ? "bad"
          : zEl.classList.contains("odd") ? "odd" : "")
        : "";
      const row = { metric: id, label: label, value: value };
      if (base) row.baseline = base;
      if (z != null) row.z = z;
      if (cls) row.flag = cls;
      rows.push(row);
      const sel = attrSel("", "data-sig", id);
      if (sel && id && controls.length < MAX_CONTROLS - 1) {
        controls.push(ctl("sig-" + id, label, value, sel));
      }
    });
    shown.rows = rows;

    const adi = qa(root, ".note").map(txt).filter(function (t) { return t.indexOf("ADI parts") === 0; })[0];
    if (adi) shown.adi_parts = adi.slice(0, 400);

    const regimes = [];
    qa(root, ".sig").slice(1).forEach(function (d) {
      qa(d, ".row-kv").forEach(function (r) {
        const spans = qa(r, "span");
        regimes.push({ label: spans.length ? txt(spans[0]) : "", detail: txt(q(r, "b")).slice(0, 200) });
      });
    });
    if (regimes.length) shown.regimes = regimes.slice(0, 12);

    const more = q(root, "#sigAll");
    if (more) {
      const t = txt(more);
      const m = t.match(/Show (\d+) more/);
      if (m) shown.hidden_in_range = Number(m[1]);
      shown.showing_all = /Core \+ outliers only/.test(t);
      controls.push(ctl("sigAll", "Signals shown", t, "#sigAll"));
    }

    const underlying = {};
    const dvals = (typeof dval === "function") ? dval : null;
    const addDays_ = (typeof addDays === "function") ? addDays : null;
    if (dvals && addDays_ && st && st.selected) {
      const series = {};
      rows.slice(0, 24).forEach(function (r) {
        const def = defFor(r.metric);
        const vals = [];
        for (let k = 13; k >= 0; k--) {
          const v = dvals(r.metric, addDays_(st.selected, -k));
          if (v != null && Number.isFinite(Number(v))) vals.push(dispVal(def, Number(v)));
        }
        if (vals.length) series[r.metric] = { n: vals.length, last14: vals };
      });
      if (Object.keys(series).length) underlying.prior_days = series;
    }
    return { shown: shown, controls: controls, underlying: underlying };
  }

  // ---------------------------------------------------------------- correlate
  function findCorrelate() { return byId("correlate") || findPanelByHeading("Correlate"); }

  // Shared by Correlate and Noteworthy: reads each labelled <select>; returns {id: {key, label}}.
  function selectControls(root, ctlSel, defs, controls) {
    const info = {};
    const scope = q(root, ctlSel) || root;
    defs.forEach(function (def) {
      const el = q(scope, "#" + def[0]);
      if (!el) return;
      const opt = selectedOption(el);
      const key = optValue(opt);
      const lab = el.parentElement && String(el.parentElement.tagName).toUpperCase() === "LABEL"
        ? directText(el.parentElement) : def[1];
      controls.push(ctl(def[0], lab || def[1], opt ? txt(opt) : null, "#" + def[0]));
      if (key != null) info[def[0]] = { key: key, label: opt ? txt(opt) : key };
    });
    return info;
  }

  function describeCorrelate(root) {
    const controls = [];
    const info = selectControls(root, ".ctl",
      [["cy", "Outcome y"], ["cxk", "Exposure x"], ["cmode", "Values"], ["cwin", "Window"], ["cdir", "Scan"]],
      controls);
    const shown = {};
    if (info.cy) shown.outcome_y = info.cy;
    if (info.cxk) shown.exposure_x = info.cxk;
    if (info.cmode) shown.values = { mode: info.cmode.key, as_shown: info.cmode.label };
    if (info.cwin) shown.window = { days: info.cwin.key, as_shown: info.cwin.label };
    if (info.cdir) shown.scan = { direction: info.cdir.key, as_shown: info.cdir.label };

    const strip = q(root, ".lagstrip");
    const on = strip ? q(strip, ".on") : null;
    if (on) {
      const lag = num(on.getAttribute("data-lag"));
      if (lag != null) shown.lag = lag;
    }

    const sum = q(root, "#cxSummary");
    if (sum) {
      // "night→D · day D+1 · x precedes y · ρ −0.31 · n 88 · n_eff 52 · p 0.04"
      const segs = txt(sum).split(" · ");
      const ordIdx = segs.findIndex(function (s) { return /precedes|follows|reverse/.test(s); });
      if (ordIdx > 0) {
        shown.pairing = segs.slice(0, ordIdx).join(" · ");
        shown.order = segs[ordIdx];
      } else if (segs.length) {
        shown.pairing = segs[0];
      }
      const bs = qa(sum, "b").map(txt);
      if (bs.length) {
        shown.rho = num(bs[0]);
        shown.n_pairs = num(bs[1]);
        shown.n_eff = num(bs[2]);
        shown.p = num(bs[3]);
      }
    }

    const underlying = {};
    if (strip) {
      const lags = [];
      qa(strip, "[data-lag]").forEach(function (b) {
        const lag = num(b.getAttribute("data-lag"));
        if (lag == null) return;
        const row = { lag: lag };
        const rho = num(txt(q(b, ".lv")));
        if (rho != null) row.rho = rho;
        const title = b.getAttribute("title") || "";
        const mN = title.match(/n=(\d+)/), mE = title.match(/n_eff=([-\d.]+)/), mP = title.match(/p=([\d.eE+-]+)/);
        if (mN) row.n = Number(mN[1]);
        if (mE) row.n_eff = num(mE[1]);
        if (mP) row.p = num(mP[1]);
        lags.push(row);
        if (controls.length < MAX_CONTROLS) {
          const sel = attrSel("button", "data-lag", b.getAttribute("data-lag"));
          controls.push(ctl("lag" + lag, "lag " + lag, txt(q(b, ".lv")) || "—", sel));
        }
      });
      if (lags.length) underlying.lag_strip = lags;
    }
    const legend = qa(root, ".legend span").map(txt).filter(Boolean);
    if (legend.length) underlying.scatter_legend = legend;

    return { shown: shown, controls: controls, underlying: underlying };
  }

  // ---------------------------------------------------------------- FDR scan (inside #correlate)
  function correlatePanel_() { return byId("correlate") || findPanelByHeading("Correlate"); }
  function findFdrScan() {
    const panel = correlatePanel_();
    const wrap = q(panel, ".scanwrap");
    if (wrap) return wrap;
    return byId("scanSummary"); // empty scan: the section is the summary line alone
  }
  function fdrTitle() {
    const h2s = qa(correlatePanel_(), "h2");
    for (let i = 0; i < h2s.length; i++) {
      const t = txt(h2s[i]);
      if (t.indexOf("FDR scan") === 0) return t;
    }
    return "FDR scan";
  }

  function describeFdrScan(root) {
    const lcs = typeof window !== "undefined" ? window.__lastCorrelateScan : null;
    const shown = {};
    if (lcs) {
      if (lcs.dir === "x" && lcs.sx) shown.exposure_x = { key: lcs.sx.key, label: lcs.sx.label };
      if (lcs.dir !== "x" && lcs.sy) shown.outcome_y = { key: lcs.sy.key, label: lcs.sy.label };
      if (lcs.mode) shown.values_mode = lcs.mode;
      if (lcs.win) shown.window = lcs.win;
    }
    const sum = byId("scanSummary");
    const sumTxt = txt(sum);
    if (sumTxt) {
      const t = sumTxt.match(/(\d+) tests/); if (t) shown.tests = Number(t[1]);
      const p = sumTxt.match(/(\d+) at q/); if (p) shown.passing_q10 = Number(p[1]);
      const e = sumTxt.match(/(\d+) same-family series excluded/); if (e) shown.excluded_same_family = Number(e[1]);
      const s = sumTxt.match(/(\d+) pairings skipped/); if (s) shown.skipped_low_n = Number(s[1]);
      const l = sumTxt.match(/lags ([^)\u00b7\u00d7]+)/);
      if (l) shown.lags = l[1].split(/[^\d-]+/).map(num).filter(function (v) { return v != null; });
    }

    const rows = [], controls = [];
    qa(root, "tr[data-lag]").slice(0, 15).forEach(function (tr) {
      const tds = qa(tr, "td");
      if (tds.length < 6) return;
      const keyAttr = tr.getAttribute("data-x") != null ? "data-x"
        : (tr.getAttribute("data-y") != null ? "data-y" : null);
      const key = keyAttr ? tr.getAttribute(keyAttr) : null;
      const lag = num(tr.getAttribute("data-lag"));
      const label = directText(tds[0]);
      const row = {};
      if (key != null) row[keyAttr === "data-x" ? "x" : "y"] = key;
      if (label) row.label = label;
      const group = txt(q(tds[0], "small"));
      if (group) row.group = group;
      if (lag != null) row.lag = lag;
      const pairing = directText(tds[1]);
      if (pairing) row.pairing = pairing;
      if (/reverse/.test(txt(tds[1]))) row.reverse_order = true;
      const rho = num(directText(tds[2])); if (rho != null) row.rho = rho;
      const n = num(directText(tds[3])); if (n != null) row.n = n;
      const neff = num(directText(tds[4])); if (neff != null) row.n_eff = neff;
      const qv = num(directText(tds[5])); if (qv != null) row.q = qv;
      rows.push(row);

      if (key != null && lag != null) {
        const valueStr = "ρ " + directText(tds[2]) + " · q " + directText(tds[5]) + " · n " + directText(tds[3]);
        const rowSel = attrSel("tr", keyAttr, key);
        const fullSel = rowSel ? rowSel + "[data-lag=\"" + lag + "\"]" : null;
        if (controls.length < MAX_CONTROLS - 1 && fullSel) {
          controls.push(ctl("scan-" + key + "-lag" + lag, label + " row", valueStr, fullSel));
        }
        const btn = q(tr, ".btn-inspect-scan");
        if (btn && controls.length < MAX_CONTROLS) {
          const idx = btn.getAttribute("data-scan-idx");
          const bsel = idx != null && idx !== "" ? attrSel("", "data-scan-idx", idx) : null;
          controls.push(ctl("inspect-" + key + "-lag" + lag, "Inspect " + label, null, bsel));
        }
      }
    });

    const underlying = {};
    if (rows.length) underlying.rows = rows;
    return { shown: shown, controls: controls, underlying: underlying };
  }

  // ---------------------------------------------------------------- noteworthy
  function findNoteworthy() { return byId("noteworthy") || findPanelByHeading("Noteworthy findings"); }

  function nwBrief(c) {
    if (!c || typeof c !== "object") return null;
    const e = c.evidence || {};
    const def = defFor(c.metric, c.source && c.source.unit);
    const out = { metric: c.metric, category: c.category };
    if (c.start) out.start = c.start;
    if (c.end) out.end = c.end;
    if (c.category === "unusual") {
      if (e.value != null) out.value = dispVal(def, e.value);
      if (e.z != null) out.z = e.z;
      const b = e.baseline || {};
      out.baseline = { n: b.n, median: dispVal(def, b.median), mad: dispSpread(def, b.mad) };
    } else if (c.category === "sustained") {
      if (e.direction) out.direction = e.direction;
      if (e.length != null) out.length = e.length;
      out.days = (Array.isArray(e.days) ? e.days : []).slice(0, 14).map(function (d) {
        return { date: d.date, value: dispVal(def, d.value), z: d.z };
      });
    } else if (c.category === "association") {
      out.pair = { x: e.x, y: e.y, lag: e.lag, rho: e.rho, n: e.n, neff: e.neff, p: e.p, q: e.q };
    } else if (c.category === "coverage") {
      if (e.recent) out.recent = { n: e.recent.n, days: e.recent.days };
      if (e.previous) out.previous = { n: e.previous.n, days: e.previous.days };
    }
    return out;
  }

  function describeNoteworthy(root) {
    let N = null;
    try { N = typeof NW !== "undefined" ? NW : null; } catch (_) { N = null; }
    const shown = {};
    const controls = [];

    const info = selectControls(root, ".nw-controls",
      [["nwOutcome", "Outcome y"], ["nwMode", "Values"], ["nwWin", "Window"]], controls);
    if (info.nwOutcome) shown.outcome_y = info.nwOutcome;
    if (info.nwMode) shown.values = { mode: info.nwMode.key, as_shown: info.nwMode.label };
    if (info.nwWin) shown.window = { days: info.nwWin.key, as_shown: info.nwWin.label };

    const gen = q(root, "#nwGenerate");
    if (gen) {
      const t = txt(gen);
      controls.push(ctl("nwGenerate", "Generate findings", t || null, "#nwGenerate"));
      shown.generating = gen.disabled === true || /^Generating/.test(t);
    }

    qa(root, ".nw-filter").forEach(function (b) {
      const f = b.getAttribute("data-filter");
      if (f == null) return;
      if (controls.length < MAX_CONTROLS) {
        controls.push(ctl("nwFilter-" + f, directText(b) || f, b.getAttribute("aria-pressed") === "true",
          attrSel("", "data-filter", f)));
      }
      if (b.classList && b.classList.contains("on")) shown.filter = f;
    });
    if (shown.filter == null && N && N.filter) shown.filter = N.filter;

    const statusEl = q(root, "#nwStatus");
    if (statusEl && txt(statusEl)) shown.status = txt(statusEl).slice(0, 300);
    const snap = q(root, ".nw-snapshot");
    if (snap) shown.snapshot = txt(snap).slice(0, 500);
    const err = q(root, ".nw-error");
    if (err) shown.error = txt(err).slice(0, 300);
    if (q(root, ".nw-conflict")) shown.annotation_conflict = true;
    const banner = q(root, ".nw-stale-banner");
    if (banner) shown.stale_banner = txt(banner).slice(0, 300);
    shown.annotations_available = !q(root, ".nw-noserver");
    shown.has_snapshot = !!snap;

    const cats = [];
    qa(root, ".nw-cat").forEach(function (d) {
      const n = num(txt(q(d, ".nw-cat-count")));
      const cat = { category: d.getAttribute("data-cat"), count: n == null ? 0 : n };
      const reason = txt(q(d, ".nw-cat-reason"));
      if (reason) cat.reason = reason.slice(0, 300);
      cats.push(cat);
    });
    if (cats.length) shown.categories = cats;

    const findings = [], notes = [];
    qa(root, "article.nw-item").forEach(function (a) {
      if (a.classList && a.classList.contains("nw-stale-item")) return;
      const chip = txt(q(a, ".nw-cat-chip"));
      const heading = directText(q(a, "h3"));
      const f = { heading: heading };
      if (chip) f.category = chip;
      const summary = txt(q(a, ".nw-card-summary"));
      if (summary) f.summary = summary.slice(0, 400);
      const day = qa(a, "[data-act=\"day\"]")[0];
      if (day) f.start = day.getAttribute("data-date");
      const bm = qa(a, "[data-act=\"bookmark\"]")[0];
      if (bm) f.bookmarked = bm.getAttribute("aria-pressed") === "true";
      const dm = qa(a, "[data-act=\"dismiss\"]")[0];
      if (dm) f.dismissed = dm.getAttribute("aria-pressed") === "true";
      findings.push(f);

      const ix = a.getAttribute("data-ix");
      const ixSel = ix != null && ix !== "" ? attrSel("", "data-ix", ix) : null;
      const add = function (act, id, label, value, selOverride) {
        if (controls.length >= MAX_CONTROLS) return;
        const s = selOverride !== undefined ? selOverride
          : (ixSel ? attrSel("", "data-act", act) + ixSel : null);
        controls.push(ctl(id, label, value, s));
      };
      add("inspect", "nwInspect-" + ix, "Inspect " + (chip === "association" ? "pair" : "metric") + ": " + heading, null);
      // The day button is keyed by data-date, not data-ix (noteworthy_panel.js renders it that way).
      if (day) add("day", "nwDay-" + ix, txt(day), f.start,
        f.start != null ? attrSel("", "data-act", "day") + attrSel("", "data-date", f.start) : undefined);
      if (bm) add("bookmark", "nwBookmark-" + ix, "Bookmark", f.bookmarked);
      if (dm) add("dismiss", "nwDismiss-" + ix, "Dismiss", f.dismissed);

      // A note is user-written text; only an OPEN editor (or a stale card) actually shows it.
      const noteDet = qa(a, "details.nw-note")[0];
      if (noteDet) {
        const isOpen = typeof noteDet.open === "boolean"
          ? noteDet.open : !!(noteDet.hasAttribute && noteDet.hasAttribute("open"));
        if (isOpen) {
          const ta = qa(noteDet, "textarea")[0];
          const raw = ta ? ((typeof ta.value === "string" && ta.value) || txt(ta)) : "";
          if (raw.trim()) notes.push(raw.trim().slice(0, 500));
        }
      }
    });
    if (findings.length) shown.findings = findings.slice(0, 12);

    const staleItems = [];
    qa(root, ".nw-stale-item").forEach(function (a) {
      const s = { heading: directText(q(a, "h3")) };
      const ps = qa(a, ".nw-reason").map(txt);
      if (ps[0]) s.detail = ps[0].slice(0, 300);
      const note = ps.filter(function (t) { return /^[\u201C\u201D]/.test(t); })[0];
      if (note) {
        s.had_note = true;
        notes.push(note.replace(/^[\u201C\u201D]+|[\u201C\u201D]+$/g, "").slice(0, 500));
      }
      staleItems.push(s);
    });
    if (staleItems.length) shown.stale_annotations = staleItems.slice(0, 10);

    const more = qa(root, "[data-act=\"more\"]")[0];
    if (more) {
      const m = txt(more).match(/\((\d+) more/);
      if (m) shown.more_variants_hidden = Number(m[1]);
      if (controls.length < MAX_CONTROLS) {
        controls.push(ctl("nwMore", txt(more), null, "[data-act=\"more\"]"));
      }
    }

    const underlying = {};
    if (N && N.result && typeof N.result === "object") {
      if (N.result.rule_version) underlying.rule_version = N.result.rule_version;
      if (N.result.start) underlying.window = { start: N.result.start, end: N.result.end };
      const cands = Array.isArray(N.result.candidates) ? N.result.candidates : [];
      underlying.total_candidates = cands.length;
      if (N.result.policy) underlying.policy = String(N.result.policy).slice(0, 400);
    }
    if (N && N.reconciled && typeof N.reconciled === "object") {
      const cur = Array.isArray(N.reconciled.current) ? N.reconciled.current : [];
      underlying.annotations = {
        matched: cur.filter(function (p) { return p && p.annotation; }).length,
        stale: Array.isArray(N.reconciled.stale) ? N.reconciled.stale.length : 0
      };
    }
    if (N && Array.isArray(N.selected)) {
      const briefs = N.selected.slice(0, 12).map(nwBrief).filter(Boolean);
      if (briefs.length) underlying.default_view = briefs;
    }
    return { shown: shown, controls: controls, underlying: underlying, notes: notes };
  }

  // ---------------------------------------------------------------- inspector (while open)
  function findInspector() {
    const el = byId("metricInspector");
    return el && !(el.hasAttribute && el.hasAttribute("hidden")) ? el : null;
  }

  function describeInspector(root) {
    const badge = txt(q(root, ".inspector-badge"));
    const shown = {
      kind: /Correlation finding/.test(badge) ? "finding" : "metric",
      title: txt(q(root, "#inspectorTitle")) || "Inspector"
    };
    if (badge) shown.badge = badge;
    const sub = txt(q(root, ".inspector-sub"));
    if (sub) shown.subtitle = sub;
    const meaning = txt(q(root, ".inspector-meaning"));
    if (meaning) shown.meaning = meaning.slice(0, 400);

    const stats = [];
    qa(root, ".inspector-stat").forEach(function (s) {
      const o = { label: txt(q(s, ".inspector-stat-label")) };
      const v = txt(q(s, ".inspector-stat-val"));
      if (v) o.value = v;
      const sb = txt(q(s, ".inspector-stat-sub"));
      if (sb) o.sub = sb;
      stats.push(o);
    });
    if (stats.length) shown.stats = stats;

    const sections = [];
    qa(root, ".inspector-section").forEach(function (sec) {
      const t = txt(q(sec, ".inspector-section-title"));
      if (!t) return;
      const entries = {};
      const dts = qa(sec, "dt"), dds = qa(sec, "dd");
      for (let i = 0; i < dts.length && i < dds.length; i++) entries[txt(dts[i])] = txt(dds[i]).slice(0, 300);
      sections.push({ title: t, entries: entries });
    });
    if (sections.length) shown.sections = sections;

    const lim = txt(q(root, ".inspector-notice.limit"));
    if (lim) shown.limitations = lim.slice(0, 600);

    const controls = [];
    const closeBtn = q(root, "#inspectorCloseBtn");
    if (closeBtn) controls.push(ctl("inspectorCloseBtn", "Close inspector", null, "#inspectorCloseBtn"));

    const techDet = q(root, ".inspector-tech");
    if (techDet) {
      const tech = {};
      const dts = qa(techDet, "dt"), dds = qa(techDet, "dd");
      for (let i = 0; i < dts.length && i < dds.length; i++) tech[txt(dts[i])] = txt(dds[i]).slice(0, 200);
      if (Object.keys(tech).length) shown.technical = tech;
      shown.technical_open = !!(techDet.hasAttribute && techDet.hasAttribute("open"));
      if (q(techDet, "summary")) {
        controls.push(ctl("techDetails", "Expand technical details",
          shown.technical_open ? "open" : "closed", ".inspector-tech summary"));
      }
    }

    qa(root, ".inspector-actions").forEach(function (act) {
      qa(act, "a").forEach(function (a) {
        const href = a.getAttribute("href") || "";
        const label = txt(a);
        let id = null, sel = null;
        const src = href.match(/[?&]source=([^&]+)/);
        if (/^constellation-chart\.html/.test(href) && src) {
          id = "chart-" + decodeURIComponent(src[1]);
          sel = "a[href*=\"source=" + src[1] + "\"]";
        } else if (/^constellation-review\.html/.test(href)) {
          id = "view-in-review";
          sel = "a[href^=\"constellation-review.html\"]";
        } else if (href) {
          id = "link-" + href.slice(0, 40);
        }
        if (id) controls.push(ctl(id, label || "link", href.slice(0, 200), sel));
      });
      qa(act, "button.inspector-btn").forEach(function (b) {
        const id = b.getAttribute("id");
        if (id) controls.push(ctl(id, txt(b) || id, b.disabled === true ? "disabled" : null, "#" + id));
      });
    });

    return { shown: shown, controls: controls };
  }

  // ---------------------------------------------------------------- registration
  REG.register({
    id: "signals",
    title: function (root) { return txt(q(root, "h2")) || "Signals"; },
    find: findSignals,
    describe: describeSignals
  });
  REG.register({
    id: "correlate",
    title: function (root) { return txt(q(root, "h2")) || "Correlate"; },
    find: findCorrelate,
    describe: describeCorrelate
  });
  REG.register({
    id: "fdr-scan",
    title: function () { return fdrTitle(); },
    find: findFdrScan,
    describe: describeFdrScan
  });
  REG.register({
    id: "noteworthy",
    title: function (root) { return txt(q(root, "h2")) || "Noteworthy findings"; },
    find: findNoteworthy,
    describe: describeNoteworthy
  });
  REG.register({
    id: "inspector",
    title: function (root) { return txt(q(root, "#inspectorTitle")) || "Inspector"; },
    find: findInspector,
    describe: describeInspector
  });
})();
