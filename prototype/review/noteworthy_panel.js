// Noteworthy findings feed: on-demand candidate generation UI + annotation client.
//
// Contract notes:
// - Generation is explicit (Generate/Refresh button). Nothing is computed on initial paint and a
//   stage rerender never regenerates: the last engine snapshot is cached in NW and re-rendered.
// - Association scan runs once for the explicitly chosen outcome (state.cx.y); never all outcomes.
// - Annotations persist only through the server (/api/finding_annotations, X-Constellation:
//   findings). There is no browser-storage fallback: on pages without the API the controls are
//   disabled and say so. A save counts only after a re-read verifies it.
// - No arrays ever go to logs/trackers; evidence arrays are summarized, evidence_key is never
//   re-hashed or truncated before sending (only its DISPLAY is shortened).

const NW = {
  generating: false,
  result: null,        // last Noteworthy.generate() result
  config: null,        // { outcome, mode, win, end, generatedAt } of that snapshot
  selected: [],        // Noteworthy.select() output for the default (bounded) view
  expanded: false,
  staleReason: null,   // explicit invalidation (e.g. logbook edit)
  error: null,
  status: "",
  annotations: [],
  reconciled: null,    // Noteworthy.reconcile() -> { current: [{candidate, annotation}], stale: [annotation] }
  filter: "active",
  conflict: false,
  lastOp: null,
  root: null,
  loaded: false,
  loading: null,
  saving: false,
  drafts: new Map(),
  // UI lifecycle state keyed by exact finding identity (id + evidence_key), so redraws, saves and
  // filter round-trips restore expansion for the SAME finding and never transfer it to a variant.
  openDetails: new Set(),
  openNotes: new Set()
};
const NW_WIRED = new WeakSet();
function nwDraftKey(c) { return encodeURIComponent(c.id + "\0" + (typeof c.evidence_key === "string" ? c.evidence_key : JSON.stringify(c.evidence_key))); }

function nwAnnotationsEnabled() {
  return typeof window !== "undefined" && window.CONSTELLATION_SERVED === true && typeof window.fetch === "function";
}

// The full engine surface is required; a partial engine is surfaced as an honest error, never worked around.
function nwEngine() {
  const n = typeof window !== "undefined" ? window.Noteworthy : null;
  if (!n || ["generate", "select", "reconcile", "annotationBody"].some(f => typeof n[f] !== "function")) return null;
  return n;
}

function nwModeOptions(sel) {
  return `<option value="anom" ${sel === "anom" ? "selected" : ""}>Anomaly vs ±14d median</option>` +
    `<option value="raw" ${sel === "raw" ? "selected" : ""}>Raw</option>`;
}
function nwWinOptions(sel) {
  return [["90", "90 days"], ["365", "365 days"], ["all", "All history"]].map(([v, l]) =>
    `<option value="${v}" ${sel === v ? "selected" : ""}>${esc(l)}</option>`).join("");
}
function nwOutcomeOptions(sel) {
  if (typeof groupedOptions === "function") return groupedOptions(sel);
  return (typeof SERIES !== "undefined" ? SERIES : []).map(s =>
    `<option value="${esc(s.key)}" ${s.key === sel ? "selected" : ""}>${esc(s.label)}</option>`).join("");
}

function noteworthyPanel(bodyOnly = false) {
  // A stage re-mount builds its replacement before detaching the old root.
  if (!bodyOnly) nwSyncOpenStates();
  const c = (typeof state !== "undefined" && state.cx) || {};
  const hasResult = !!NW.result;
  const enabled = nwAnnotationsEnabled();
  const drift = hasResult && NW.config && (NW.config.outcome !== c.y || NW.config.mode !== c.mode || NW.config.win !== c.win);
  let html = (bodyOnly ? "" : `<div class="panel noteworthy" id="noteworthy">`) + `
    <h2>Noteworthy findings · on demand</h2>
    <p class="note">Candidates are generated only when you ask, from the cached derived daily snapshot. Associations scan the one outcome chosen below (your current Correlate selection) — never all outcomes. Grouping is by observation type, not clinical importance.</p>
    <div class="ctl nw-controls">
      <label title="The single outcome associations are scanned against. Kept in sync with the Correlate panel.">Outcome y <select id="nwOutcome">${nwOutcomeOptions(c.y)}</select></label>
      <label title="Anomaly mode uses deviations from each series' own ±14-day median; raw uses plain values.">Values <select id="nwMode">${nwModeOptions(c.mode)}</select></label>
      <label title="History window the association scan pairs over.">Window <select id="nwWin">${nwWinOptions(c.win)}</select></label>
      <button type="button" id="nwGenerate" data-act="generate" class="nw-generate"${NW.generating ? " disabled" : ""}>${NW.generating ? "Generating…" : hasResult ? "Refresh findings" : "Generate findings"}</button>
    </div>
    <div class="nw-status" id="nwStatus" role="status" aria-live="polite">${esc(NW.status)}</div>`;
  if (NW.error) html += `<div class="nw-error" role="alert"><b>Not generated.</b> ${esc(NW.error)}</div>`;
  if (NW.conflict) html += `<div class="nw-conflict" role="alert"><b>Version conflict.</b> This annotation was saved by someone else in the meantime. <button type="button" data-act="reload">Reload annotations</button></div>`;
  // A staleness banner only makes sense against an existing snapshot: before the first Generate
  // there is nothing to be stale, so logbook edits invent no banner and no auto-generation.
  if (hasResult && (NW.staleReason || drift)) {
    html += `<div class="nw-stale-banner" role="note">${esc(drift && NW.staleReason ? "Correlate controls changed since this snapshot, and " + NW.staleReason : drift ? "Correlate controls changed since this snapshot — Refresh to regenerate with the current outcome, values and window." : NW.staleReason)} <button type="button" class="nw-banner-refresh" data-act="regen">Refresh now</button></div>`;
  }
  if (hasResult && NW.config) {
    const oc = (typeof SER !== "undefined" && SER[NW.config.outcome] && SER[NW.config.outcome].label) || NW.config.outcome;
    html += `<p class="note nw-snapshot"><b>Snapshot ${esc(NW.config.end)}</b> · outcome <b>${esc(oc)}</b> · ${NW.config.mode === "anom" ? "anomaly" : "raw"} values · ${esc(NW.config.win === "all" ? "all history" : NW.config.win + " days")} · generated ${esc(NW.config.generatedAt)} · policy: ${esc(NW.result.policy || "")}</p>`;
    html += nwCategoriesHtml();
    html += nwFiltersHtml();
    html += `<div class="nw-list" id="nwList">${NW.generating ? `<p class="empty">Generating…</p>` : nwListHtml()}</div>`;
  } else if (!NW.generating) {
    html += `<p class="empty nw-idle">No snapshot yet. Choose the association outcome, then Generate. Nothing runs until you do.</p>`;
  }
  if (!enabled) {
    html += `<p class="note nw-noserver">Bookmarks, dismissals and notes are saved to the shared annotations server and need the served page (server required); this page keeps them disabled rather than pretending to save.</p>`;
  }
  html += bodyOnly ? "" : `</div>`;
  return html;
}

function nwCategoriesHtml() {
  const cats = (NW.result && NW.result.categories) || [];
  return `<div class="nw-cats">` + cats.map(cat => {
    const ex = cat.excluded && Object.keys(cat.excluded).length
      ? ` · excluded: ` + Object.entries(cat.excluded).map(([k, v]) => `${esc(k)} ${v}`).join(", ")
      : "";
    return `<div class="nw-cat" data-cat="${esc(cat.category)}"><b>${esc(cat.category)}</b><span class="nw-cat-count">${cat.count}</span><span class="nw-cat-reason">${esc(cat.count ? "Selection rules and evidence are shown on the cards." : cat.reason || "")}${ex}</span></div>`;
  }).join("") + `</div>`;
}

function nwFiltersHtml() {
  const counts = nwFilterCounts();
  return `<div class="nw-filters" role="group" aria-label="Findings filter">` + [["active", "Active"], ["saved", "Saved"], ["dismissed", "Dismissed"], ["stale", "Stale"]].map(([k, label]) =>
    `<button type="button" class="nw-filter${NW.filter === k ? " on" : ""}" data-act="filter" data-filter="${k}" aria-pressed="${NW.filter === k}">${label}${counts[k] ? ` (${counts[k]})` : ""}</button>`).join("") + `</div>`;
}

function nwFilterCounts() {
  const rec = NW.reconciled || { current: [], stale: [] };
  let saved = 0, dismissed = 0, active = 0;
  rec.current.forEach(p => {
    if (!p.annotation) active++;
    else {
      if (p.annotation.bookmarked) saved++;
      if (p.annotation.dismissed) dismissed++;
      if (!p.annotation.bookmarked && !p.annotation.dismissed) active++;
    }
  });
  return { active, saved, dismissed, stale: rec.stale.length };
}

// Exact-identity key of the finding article containing a node (null for panel-level controls).
function nwItemKeyOf(node) {
  let cur = node;
  while (cur && cur !== NW.root) {
    if (cur.getAttribute && cur.classList && cur.classList.contains("nw-item") && cur.getAttribute("data-key")) {
      return cur.getAttribute("data-key");
    }
    cur = cur.parentElement;
  }
  return null;
}

// Mirror the live DOM's evidence/note expansion into NW by exact finding identity, so a rebuild
// (or a later stage re-mount) restores the SAME finding's open state and nothing else's.
function nwSyncOpenStates() {
  const root = NW.root;
  if (!root || !root.querySelectorAll) return;
  root.querySelectorAll("article.nw-item[data-key]").forEach(a => {
    const key = a.getAttribute("data-key");
    const det = a.querySelector("details.nw-details");
    const note = a.querySelector("details.nw-note");
    if (det) { if (det.hasAttribute("open")) NW.openDetails.add(key); else NW.openDetails.delete(key); }
    if (note) { if (note.hasAttribute("open")) NW.openNotes.add(key); else NW.openNotes.delete(key); }
  });
}

// Re-render the panel inside its mounted root without touching the rest of the stage.
// Preserves the persistent status region's identity, an in-progress note draft, and each
// finding's evidence/note expansion by exact identity (never by positional data-ix).
function nwRefresh() {
  const root = NW.root;
  if (!root) return;
  nwSyncOpenStates();
  let restore = null;
  const active = typeof document !== "undefined" ? document.activeElement : null;
  if (active && active !== (document.body || active) && root.contains(active)) {
    restore = {
      key: nwItemKeyOf(active),
      act: active.getAttribute ? active.getAttribute("data-act") : null,
      draftKey: active.getAttribute ? active.getAttribute("data-draft-key") : null,
      filter: active.getAttribute ? active.getAttribute("data-filter") : null,
      tag: active.tagName,
      id: active.id,
      value: active.value != null ? String(active.value) : null
    };
  }
  if (restore && restore.draftKey) NW.drafts.set(restore.draftKey, restore.value);
  const status = root.querySelector("#nwStatus");
  root.innerHTML = noteworthyPanel(true);
  const replacement = root.querySelector("#nwStatus");
  if (status && replacement && typeof replacement.replaceWith === "function") {
    replacement.replaceWith(status);
    status.textContent = NW.status;
  }
  root.querySelectorAll('textarea[data-draft-key]').forEach(ta => {
    const key = ta.getAttribute('data-draft-key');
    const pair = nwVisiblePairs()[Number(ta.getAttribute('data-ix'))];
    ta.value = NW.drafts.has(key) ? NW.drafts.get(key) : pair && pair.annotation ? pair.annotation.note || "" : "";
  });
  nwRestoreFocus(restore);
}

// Attribute lookups by exact identity value. Identity keys are percent-encoded evidence
// identities that can contain '.', '(' and other characters some simplistic selector
// engines mis-parse inside quoted attribute values; a presence selector plus an exact
// string compare keeps identity matching exact everywhere.
function nwFindByAttr(scope, attr, value) {
  if (!scope || value == null) return null;
  const all = scope.querySelectorAll("[" + attr + "]");
  for (const el of all) if (el.getAttribute(attr) === value) return el;
  return null;
}

// Restore focus after a rebuild: to the exact same control of the SAME finding (identity, never
// data-ix). If that control is gone or temporarily disabled (save in progress), fall back to a
// visible, ENABLED control of the same finding (open note editor, then the evidence summary) —
// never a different candidate's button and never a control hidden inside a closed details.
function nwRestoreFocus(f) {
  const root = NW.root;
  if (!root || !f) return;
  const chain = [];
  if (f.draftKey) chain.push(nwFindByAttr(root, "data-draft-key", f.draftKey));
  if (f.id) chain.push(root.querySelector("#" + f.id));
  if (f.filter != null) chain.push(root.querySelector(`[data-act="filter"][data-filter="${f.filter}"]`));
  const scope = f.key ? nwFindByAttr(root, "data-key", f.key) : null;
  if (scope) {
    if (f.act) chain.push(nwFindByAttr(scope, "data-act", f.act));
    const note = scope.querySelector("details.nw-note");
    if (note && note.hasAttribute("open")) chain.push(note.querySelector("textarea"));
    const det = scope.querySelector("details.nw-details");
    if (det) chain.push(det.querySelector("summary"));
  }
  for (const el of chain) {
    if (el && !el.disabled && typeof el.focus === "function") {
      el.focus();
      return el;
    }
  }
  // The finding itself left the current view (filter or removal): keep focus on a visible,
  // enabled panel control instead of dropping it to body or onto another candidate.
  let panelCtl = null;
  for (const btn of root.querySelectorAll('[data-act="filter"]')) {
    if (!btn.disabled) { panelCtl = btn; break; }
  }
  if (!panelCtl) panelCtl = root.querySelector("#nwOutcome") || root.querySelector("#nwGenerate");
  if (panelCtl && !panelCtl.disabled && typeof panelCtl.focus === "function") {
    panelCtl.focus();
    return panelCtl;
  }
  return null;
}

function setNwStatus(text) {
  NW.status = text;
  const el = NW.root && NW.root.querySelector("#nwStatus");
  if (el) el.textContent = text;
}

// Explicit invalidation hook (boot registers this on logbook changes). Keeps the snapshot visible
// but clearly marked, so stale evidence is never mistaken for current.
function markNoteworthyStale(reason) {
  NW.staleReason = String(reason || "Inputs changed after this snapshot.");
  if (NW.root) nwRefresh();
}

function wireNoteworthy(root) {
  const panelEl = root && root.querySelector ? root.querySelector("#noteworthy") : null;
  if (!panelEl) return;
  NW.root = panelEl;
  if (!NW_WIRED.has(panelEl)) {
    NW_WIRED.add(panelEl);
    panelEl.addEventListener("change", ev => {
      const v = ev.target.value;
      if (ev.target.id === "nwOutcome" && (typeof SER === "undefined" || SER[v])) state.cx.y = v;
      else if (ev.target.id === "nwMode" && ["raw", "anom"].includes(v)) state.cx.mode = v;
      else if (ev.target.id === "nwWin" && ["90", "365", "all"].includes(v)) state.cx.win = v;
      else return;
      if (typeof renderStage === "function") renderStage(); else nwRefresh();
    });
    panelEl.addEventListener("input", ev => {
      const key = ev.target.getAttribute && ev.target.getAttribute("data-draft-key");
      if (key) NW.drafts.set(key, ev.target.value);
    });
    panelEl.addEventListener("click", ev => nwPanelClick(panelEl, ev));
  }
  if (nwAnnotationsEnabled() && !NW.loaded && !NW.loading) nwLoadAnnotations();
}

function nwClosestAct(panelEl, node) {
  let cur = node;
  while (cur && cur !== panelEl) {
    if (cur.getAttribute && cur.getAttribute("data-act")) return cur;
    cur = cur.parentElement;
  }
  return null;
}

function nwPanelClick(panelEl, ev) {
  const btn = nwClosestAct(panelEl, ev.target);
  if (!btn) return;
  const act = btn.getAttribute("data-act");
  if (act === "regen" || act === "generate") { nwGenerate(); return; }
  if (act === "filter") { NW.filter = btn.getAttribute("data-filter") || "active"; nwRefresh(); return; }
  if (act === "more") { NW.expanded = true; nwRefresh(); return; }
  if (act === "day") {
    const d = btn.getAttribute("data-date");
    if (d) state.selected = d;
    if (typeof render === "function") render();
    return;
  }
  if (act === "inspect") {
    const c = nwCandidateByIx(btn.getAttribute("data-ix"));
    if (!c) return;
    if (c.category === "association" && c.finding && typeof openFindingInspector === "function") {
      // Preserves the finding's actual mode/win/date — the parent patches inspector support.
      openFindingInspector(c.finding, { triggerEl: btn });
    } else if (typeof openMetricInspector === "function") {
      openMetricInspector(c.metric, c.end, { triggerEl: btn });
    }
    return;
  }
  if (act === "bookmark" || act === "dismiss") {
    const pressed = btn.getAttribute("aria-pressed") !== "true";
    const changes = {};
    changes[act === "bookmark" ? "bookmarked" : "dismissed"] = pressed;
    nwSaveChange(Number(btn.getAttribute("data-ix")), changes);
    return;
  }
  if (act === "save-note") {
    const ix = btn.getAttribute("data-ix");
    const ta = panelEl.querySelector('textarea[data-act="note"][data-ix="' + ix + '"]');
    nwSaveChange(Number(ix), { note: ta ? ta.value : "" });
    return;
  }
  if (act === "reload") {
    NW.conflict = false;
    setNwStatus("Reloading annotations…");
    nwLoadAnnotations();
    return;
  }
}

function nwCandidateByIx(ix) {
  const i = Number(ix);
  if (!Number.isInteger(i)) return null;
  const pairs = nwVisiblePairs();
  return pairs[i] ? pairs[i].candidate : null;
}

// Default bounded view: engine.select(perMetric:1, limit:12); Show more reveals variants beyond it.
function nwVisiblePairs() {
  const rec = NW.reconciled;
  if (!rec) return (NW.selected || []).map(candidate => ({ candidate, annotation: null }));
  if (NW.filter !== "active" && NW.filter !== "saved" && NW.filter !== "dismissed") return [];
  const keep = rec.current.filter(p => {
    const a = p.annotation;
    if (NW.filter === "saved") return a && a.bookmarked;
    if (NW.filter === "dismissed") return a && a.dismissed;
    return !a || (!a.bookmarked && !a.dismissed);
  });
  if (NW.expanded) return keep;
  const engine = nwEngine();
  const selected = engine.select(keep.map(p => p.candidate), { perMetric: 1, limit: 12 });
  const visible = new Set(selected.map(c => c.id));
  return keep.filter(p => visible.has(p.candidate.id));
}

// Eligibility gate for association pairs: conservative effective-N (>=8) explained in the UI;
// the scan's own q values and BH handling are untouched (no re-BH after filtering).
function nwRowEligible(row) {
  return !!row && row.status === "ok" &&
    Number.isFinite(+row.n) && +row.n >= 20 &&
    Number.isFinite(+row.neff) && +row.neff >= 8 &&
    Number.isFinite(+row.p) && Number.isFinite(+row.q) && +row.q < 0.10;
}

function nwPairFor(row, config) {
  const sp = spearLag(row.x, row.y, row.lag, config.mode, config.win);
  return { x: row.x, y: row.y, lag: row.lag, idx: sp.idx, xs: sp.xs, ys: sp.ys };
}

async function nwGenerate() {
  if (NW.generating) return;
  const engine = nwEngine();
  if (!engine) {
    NW.error = "The findings engine is not available on this page, so nothing was generated.";
    if (NW.root) nwRefresh();
    return;
  }
  const c = Object.assign({}, (typeof state !== "undefined" && state.cx) || {});
  NW.generating = true;
  NW.error = null;
  setNwStatus("Generating findings…");
  if (NW.root) nwRefresh();
  try {
    // scan() runs exactly once, for the one explicitly chosen outcome — never all outcomes.
    let scanArg = null;
    if (typeof scan === "function") {
        const sc = scan(c.y, c.mode, c.win);
        const pairs = [];
        for (const row of (sc.rows || [])) if (nwRowEligible(row)) pairs.push(nwPairFor(row, c));
        scanArg = {
          outcome: c.y, mode: c.mode, win: c.win,
          m: sc.m, excluded: sc.excluded, skipped: sc.skipped, rows: sc.rows,
          pairs,
          dates: (typeof ALL_DATES !== "undefined" ? ALL_DATES : []),
          series: (typeof SER !== "undefined" ? SER : {})
        };
    }
    const end = (typeof lastNight !== "undefined" && lastNight) || (typeof state !== "undefined" && state.selected) || "";
    const result = await engine.generate({ end, defs: (typeof DEFS !== "undefined" ? DEFS : []), daily: (typeof DX !== "undefined" ? DX.daily : {}), scan: scanArg });
    const cands = (result && result.candidates) || [];
    NW.result = result;
    NW.selected = engine.select(cands, { perMetric: 1, limit: 12 });
    NW.reconciled = engine.reconcile(cands, NW.annotations);
    NW.config = {
      outcome: c.y, mode: c.mode, win: c.win, end,
      generatedAt: new Date().toISOString().replace("T", " ").slice(0, 16)
    };
    NW.staleReason = null;
    NW.expanded = false;
    setNwStatus(`Generated ${cands.length} candidates. Use the filters to explore; Show more reveals additional variants.`);
  } catch (e) {
    NW.error = (e && e.message) ? e.message : String(e);
    setNwStatus("Generation failed.");
  } finally {
    NW.generating = false;
    if (NW.root) nwRefresh();
  }
}

// ------------------------------------------------------------------ item rendering
function nwDef(cOrMetric) {
  const metric = typeof cOrMetric === "string" ? cOrMetric : (cOrMetric && cOrMetric.metric);
  const found = (typeof SER !== "undefined" && (SER[metric] || SER["x_" + metric])) || (typeof DEF !== "undefined" && DEF[metric]);
  if (found) return found;
  if (cOrMetric && typeof cOrMetric === "object" && cOrMetric.source && cOrMetric.source.unit) {
    return { id: metric, unit: cOrMetric.source.unit };
  }
  return {};
}
function nwUnit(cOrMetric) {
  const s = nwDef(cOrMetric);
  const u = typeof displayUnit === "function" ? displayUnit(s) : (s.unit || "");
  return u ? " " + u : "";
}
function nwVal(c, v) {
  return typeof displayValue === "function" ? displayValue(nwDef(c), v) : v;
}
function nwSpread(c, v) {
  return typeof displaySpread === "function" ? displaySpread(nwDef(c), v) : v;
}

function nwEvidenceRows(c) {
  const e = c.evidence || {};
  const rows = [];
  const F = (v, d) => (typeof fmt === "function" ? fmt(v, d == null ? 1 : d) : String(v == null ? "—" : v));
  const S = (v, d) => (typeof sgn === "function" ? sgn(v, d == null ? 1 : d) : String(v == null ? "—" : v));
  // Provenance first: source/method as reported by the engine; "unknown" when null — never invented.
  const src = c.source || {};
  const srcText = src.source ? String(src.source) : "unknown";
  rows.push(["Source", srcText + (src.method ? " · method: " + String(src.method) : "")]);
  if (c.category === "unusual") {
    const b = e.baseline || {};
    rows.push(["Value", `${F(nwVal(c, e.value))}${nwUnit(c)}`]);
    if (e.z != null) rows.push(["Deviation", `z ${S(e.z, 1)} vs prior baseline`]);
    rows.push(["Prior baseline", `${b.n == null ? "?" : b.n} measured dates ${b.start || "?"} → ${b.end || "?"} · median ${F(nwVal(c, b.median))}${nwUnit(c)} · MAD ${F(nwSpread(c, b.mad))}${b.status && b.status !== "ok" ? " · " + String(b.status) : ""}`]);
  } else if (c.category === "sustained") {
    rows.push(["Run", `${e.window_limited ? "At least " : ""}${e.length == null ? "?" : e.length} measured days ${e.direction === "below" ? "below" : "above"} baseline ${c.start || ""} → ${c.end || ""}`]);
    const days = Array.isArray(e.days) ? e.days : [];
    rows.push(["Measured dates", days.map(d => `${d.date} ${F(nwVal(c, d.value))}${nwUnit(c)} (z ${S(d.z, 1)})`).join(" · ") || "—"]);
  } else if (c.category === "association") {
    const p = e.sample_period || e.period || {};
    const lab = k => ((typeof SER !== "undefined" && SER[k] && SER[k].label) || k);
    rows.push(["Pair", `${lab(e.x)} ↔ ${lab(e.y)} at lag ${e.lag}`]);
    if (e.rho != null) rows.push(["Spearman ρ", F(e.rho, 2)]);
    if (e.n != null) rows.push(["Paired days", F(e.n, 0)]);
    if (e.neff != null) rows.push(["Effective n", `${F(e.neff, 0)} (conservative ≥8 required for pairing)`]);
    if (e.q != null) rows.push(["q (BH within scan)", (typeof fmtP === "function" ? fmtP(e.q) : String(e.q))]);
    if (p.start) rows.push(["Paired period", `${p.start} → ${p.end}`]);
    if (e.m != null) rows.push(["Original BH family", `${e.m} tests; ${e.excluded || 0} mechanically linked series excluded; ${e.skipped || 0} pairings skipped`]);
    if (e.p != null) rows.push(["Unadjusted p", typeof fmtP === "function" ? fmtP(e.p) : String(e.p)]);
  } else if (c.category === "coverage") {
    const r = e.recent || {}, pv = e.previous || {};
    rows.push(["Recent window", `${r.n == null ? "?" : r.n} of ${r.days == null ? "?" : r.days} dates had data (${r.start || "?"} → ${r.end || "?"})`]);
    rows.push(["Previous window", `${pv.n == null ? "?" : pv.n} of ${pv.days == null ? "?" : pv.days} dates had data (${pv.start || "?"} → ${pv.end || "?"})`]);
    if (e.change != null) rows.push(["Change", typeof e.change === "string" ? "Recorded coverage " + e.change : `${S(e.change, 0)} measured days vs previous window`]);
  } else {
    for (const [k, v] of Object.entries(e)) {
      if (v == null || typeof v === "object") continue;
      rows.push([k, String(v)]);
    }
  }
  return rows;
}

// The evidence_key is a bounded canonical JSON object; never re-hashed or truncated for transport.
// Only its DISPLAY is shortened (full value kept in the title attribute).
function nwKeyPreview(key) {
  const s = JSON.stringify(key);
  return s.length > 110 ? s.slice(0, 110) + "…" : s;
}

function nwSummary(c) {
  const e = c.evidence || {}, unit = nwUnit(c);
  const f = n => typeof fmt === "function" ? fmt(n, 1) : String(n == null ? "—" : n);
  if (c.category === "unusual") {
    const b = e.baseline || {};
    return `${f(nwVal(c, e.value))}${unit}, compared with your prior 28-day median of ${f(nwVal(c, b.median))}${unit} (${b.n || 0}/28 measured dates).`;
  }
  if (c.category === "sustained") return `${e.window_limited ? "At least " : ""}${e.length} consecutive measured dates ${e.direction} the personal reference. A sustained deviation to explore, not proof of a new regime.`;
  if (c.category === "association") return `These series moved ${e.rho < 0 ? "in opposite directions" : "together"} across ${e.n} paired dates at lag ${e.lag} calendar days. Exploratory association, not cause.`;
  if (c.category === "coverage") return `${e.recent.n}/${e.recent.days} recent dates recorded, versus ${e.previous.n}/${e.previous.days} in the earlier window. Missing means unknown, not symptom-free.`;
  return c.reason || "Inspect the underlying evidence.";
}

// The engine title ends in " · <category>". That title is stored as annotation text, so it stays
// unchanged; the category chip already names the category, so the heading drops the repeat.
function nwHeadingText(title, category) {
  const text = String(title || "");
  const suffix = " · " + category;
  return category && text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

function nwItemHtml(pair, ix) {
  const c = pair.candidate;
  const a = pair.annotation || null;
  const enabled = nwAnnotationsEnabled();
  const key = nwDraftKey(c); // exact finding identity (id + evidence_key); never positional
  const lims = Array.isArray(c.limitations) ? c.limitations : [];
  const buttons = [];
  buttons.push(`<button type="button" data-act="inspect" data-ix="${ix}">Inspect ${c.category === "association" ? "pair" : "metric"}</button>`);
  if (c.start) buttons.push(`<button type="button" data-act="day" data-date="${esc(c.start)}">Day ${esc(c.start)}</button>`);
  const dis = enabled && !NW.saving ? "" : ' disabled title="' + (enabled ? 'Save in progress' : 'Server required') + '"';
  buttons.push(`<button type="button" class="nw-persist" data-act="bookmark" data-ix="${ix}" aria-pressed="${!!(a && a.bookmarked)}"${dis}>Bookmark</button>`);
  buttons.push(`<button type="button" class="nw-persist" data-act="dismiss" data-ix="${ix}" aria-pressed="${!!(a && a.dismissed)}"${dis}>Dismiss</button>`);
  const noteArea = enabled
    ? `<details class="nw-note"${NW.openNotes.has(key) ? " open" : ""}><summary>${a && a.note ? "Your saved note" : "Add a note"} · shared on this server</summary><label>Your note<textarea maxlength="4000" data-act="note" data-ix="${ix}" data-draft-key="${esc(key)}" placeholder="Why this matters to you">${esc(NW.drafts.has(key) ? NW.drafts.get(key) : (a && a.note) || "")}</textarea></label>` +
      `<button type="button" class="nw-persist" data-act="save-note" data-ix="${ix}"${dis}>Save note</button></details>`
    : "";
  return `<article class="nw-item" data-ix="${ix}" data-key="${esc(key)}">
    <h3>${esc(nwHeadingText(c.title || c.label || c.metric, c.category))}<span class="nw-cat-chip">${esc(c.category)}</span></h3>
    <p class="nw-card-summary">${esc(nwSummary(c))}</p>
    <details class="nw-details"${NW.openDetails.has(key) ? " open" : ""}><summary>Why this appears · evidence &amp; limits</summary>
    <p class="nw-reason">${esc(c.reason || "")}</p>
    ${lims.length ? `<ul class="nw-lim">${lims.map(l => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}
    <dl class="nw-ev">${nwEvidenceRows(c).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <div class="nw-key" title="${esc(JSON.stringify(c.evidence_key))}">${esc(nwKeyPreview(c.evidence_key))}</div>
    </details>
    <div class="nw-actions">${buttons.join("")}</div>
    ${noteArea}
  </article>`;
}

function nwListHtml() {
  const pairs = nwVisiblePairs();
  let html = pairs.map((p, i) => nwItemHtml(p, i)).join("");
  if (NW.filter === "stale") {
    const stale = (NW.reconciled && NW.reconciled.stale) || [];
    return stale.map(a => nwStaleItemHtml(a)).join("") ||
      `<p class="empty">No stale annotations. Saved notes surface here when a refresh drops or changes the evidence they were attached to.</p>`;
  }
  if (!html) html = `<p class="empty">No ${NW.filter === "active" ? "active" : esc(NW.filter)} findings in this snapshot.</p>`;
  // Show more reveals repeated variants hidden by the default bounded view — rationale never hidden.
  const total = nwFilterCounts()[NW.filter] || 0;
  if (!NW.expanded && total > pairs.length) {
    html += `<button type="button" class="nw-more" data-act="more">Show more (${total - pairs.length} more variants)</button>`;
  }
  return html;
}

function nwStaleItemHtml(a) {
  // Saved identity only — no live inspection of old results, no automatic note transfer.
  const bits = [a.bookmarked ? "bookmark" : "", a.dismissed ? "dismissal" : "", a.note ? "note" : ""].filter(Boolean).join(" · ");
  return `<article class="nw-item nw-stale-item">
    <h3>${esc(a.title || a.id)}<span class="nw-cat-chip">stale</span></h3>
    <p class="nw-reason">Saved ${bits || "annotation"} from ${esc(a.rule_version || "unknown rule")} · ${esc(a.end || "unknown date")} — no longer matching current evidence, kept for your record.</p>
    ${a.note ? `<p class="nw-reason">“${esc(a.note)}”</p>` : ""}
    <div class="nw-key" title="${esc(JSON.stringify(a.evidence_key))}">${esc(nwKeyPreview(a.evidence_key))}</div>
  </article>`;
}

// ------------------------------------------------------------------ annotation client
// Server-backed only (/api/finding_annotations, X-Constellation: findings). No browser-storage
// fallback: unsaved means unsaved, and the status line says so.

async function nwLoadAnnotations() {
  if (!nwAnnotationsEnabled()) return false;
  if (NW.loading) return NW.loading;
  NW.loading = (async () => {
    try {
      const out = [], seen = new Set();
      let cursor = null, complete = false;
      for (let i = 0; i < 200; i++) {
        const url = "/api/finding_annotations" + (cursor ? "?cursor=" + encodeURIComponent(cursor) : "");
        const r = await fetch(url, { cache: "no-store", headers: { "X-Constellation": "findings" } });
        if (!r.ok) throw new Error("annotations server responded " + r.status);
        const j = await r.json();
        if (!Array.isArray(j.annotations)) throw new Error("invalid annotations response");
        out.push(...j.annotations);
        if (j.next_cursor == null) { complete = true; break; }
        if (typeof j.next_cursor !== "string" || seen.has(j.next_cursor)) throw new Error("annotations pagination did not advance");
        seen.add(j.next_cursor);
        cursor = j.next_cursor;
      }
      if (!complete) throw new Error("annotations exceed the pagination safety limit; no partial list applied");
      NW.annotations = out;
      NW.loaded = true;
      const engine = nwEngine();
      if (engine && NW.result) NW.reconciled = engine.reconcile(NW.result.candidates || [], out);
      if (NW.root && NW.result) nwRefresh();
      return true;
    } catch (e) {
      setNwStatus("Annotations unavailable — " + (e && e.message ? e.message : String(e)) + ".");
      return false;
    }
  })();
  try { return await NW.loading; } finally { NW.loading = null; }
}

async function nwSaveChange(ix, changes) {
  if (NW.saving) return;
  if (!nwAnnotationsEnabled()) { setNwStatus("Not saved — annotations need the served page (server required)."); return; }
  const engine = nwEngine();
  if (!engine) { setNwStatus("Not saved — findings engine unavailable."); return; }
  const pair = nwVisiblePairs()[ix];
  if (!pair) return;
  const body = engine.annotationBody(pair.candidate, pair.annotation || null, changes);
  if (typeof changes.note === "string") NW.drafts.set(nwDraftKey(pair.candidate), changes.note);
  const fields = Object.keys(body).filter(k => k !== "revision");
  const matchesBody = annotation => annotation && fields.every(k => JSON.stringify(annotation[k]) === JSON.stringify(body[k]));
  NW.saving = true;
  setNwStatus("Saving…");
  nwRefresh();
  try {
    const r = await fetch("/api/finding_annotations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Constellation": "findings" }, body: JSON.stringify(body)
    });
    if (r.status === 409) {
      NW.conflict = true;
      setNwStatus("Conflict — this annotation changed elsewhere. Reload it before retrying; your note draft is retained.");
      return;
    }
    if (!r.ok) throw new Error("annotations server responded " + r.status);
    const saved = (await r.json()).annotation;
    if (!matchesBody(saved) || !Number.isSafeInteger(saved.revision) || saved.revision < 1) {
      throw new Error("save response did not match the requested annotation; reload to verify");
    }
    // Do not reuse an older in-flight GET to verify this write.
    if (NW.loading) await NW.loading;
    if (!await nwLoadAnnotations()) {
      setNwStatus("Save response received, but could not verify it on re-read. Reload annotations; the server may have saved it.");
      return;
    }
    const verified = NW.annotations.find(a => a.revision === saved.revision && matchesBody(a));
    if (!verified) {
      NW.conflict = true;
      setNwStatus("Save response received but not visible on re-read — reload annotations to verify the current state.");
      return;
    }
    NW.conflict = false;
    setNwStatus("Saved.");
  } catch (e) {
    setNwStatus("Not saved — " + (e && e.message ? e.message : String(e)) + ".");
  } finally {
    NW.saving = false;
    nwRefresh();
  }
}
