// Analyst section registry. Review-page sections register here so the analyst panel can let you
// pick one and send what it shows. Contract: docs/analyst.md ("Page mode", "Section registry").
//
//   AnalystSections.register({ id, title, find, describe })
//     id        /^[a-z][a-z0-9-]{1,40}$/, stable (it becomes the citation "P-<id>")
//     title     string, or (root) => string
//     find      () => Element | null   the section's root as the page renders it NOW (stage re-renders
//                                       replace elements, so never keep a reference)
//     describe  (root) => { shown, underlying?, controls?, notes? }
//                 shown       values on screen, as the page computed them (numbers, labels, flags)
//                 underlying  bounded data behind them (series summaries, points in view)
//                 controls    [{ id, label, value, selector }]; selector is relative to root and stays
//                             in the browser (refs), only id/label/value are sent
//                 notes       user-written text shown in the section (event notes, annotations)
//   list()                     [{ id, title, root }] present now, in registration order
//   fromElement(el)            the innermost registered section containing el, or null
//   visible()                  [{ id, title }] intersecting the viewport
//   capture(id, { highlightedText })   { selection, refs } or { error }; trimmed to SELECTION_MAX_CHARS
//   pageContext(selection)     the request's `context` object
//   resolveRef(sectionId, refId)       the control element for a "Show me" highlight, or null
//   highlightedText(root)      the user's text selection, when it lies inside root
//
// Describers must only read the page: no fetches, no state changes, no console output of values.
(function () {
  "use strict";
  const ID_RE = /^[a-z][a-z0-9-]{1,40}$/;
  const REF_RE = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
  const SELECTION_MAX_CHARS = 18000;
  const CONTEXT_MAX_CHARS = 24000;
  const MAX_CONTROLS = 40, MAX_NOTES = 20, NOTE_MAX = 500, LABEL_MAX = 120, VALUE_MAX = 200, TEXT_MAX = 1000;
  const defs = [];

  function register(def) {
    if (!def || !ID_RE.test(def.id)) throw new Error("section id must match " + ID_RE);
    if (typeof def.find !== "function") throw new Error("section " + def.id + ": find must be a function");
    if (typeof def.describe !== "function") throw new Error("section " + def.id + ": describe must be a function");
    if (typeof def.title !== "string" && typeof def.title !== "function") throw new Error("section " + def.id + ": title");
    const i = defs.findIndex(d => d.id === def.id);
    if (i >= 0) defs[i] = def; else defs.push(def);
  }
  function rootOf(def) {
    try { const r = def.find(); return r && r.isConnected !== false ? r : null; } catch (_) { return null; }
  }
  function titleOf(def, root) {
    try {
      const t = typeof def.title === "function" ? def.title(root) : def.title;
      return typeof t === "string" && t.trim() ? t.trim().slice(0, LABEL_MAX) : def.id;
    } catch (_) { return def.id; }
  }
  function list() {
    const out = [];
    for (const def of defs) {
      const root = rootOf(def);
      if (root) out.push({ id: def.id, title: titleOf(def, root), root });
    }
    return out;
  }
  function fromElement(el) {
    if (!el) return null;
    const hits = list().filter(s => s.root.contains(el));
    return hits.find(h => !hits.some(o => o !== h && h.root.contains(o.root))) || null;
  }
  function visible() {
    const vh = (typeof window !== "undefined" && window.innerHeight) || 0;
    return list().filter(s => {
      try {
        const r = s.root.getBoundingClientRect();
        return r.width > 0 && r.bottom > 0 && r.top < vh;
      } catch (_) { return false; }
    }).map(s => ({ id: s.id, title: s.title }));
  }
  const size = v => JSON.stringify(v).length;
  // Copy with every array longer than `keep` cut to its first and last keep/2 items around a marker.
  function shrink(v, keep, depth = 0) {
    if (Array.isArray(v)) {
      const items = v.length > keep
        ? [...v.slice(0, Math.ceil(keep / 2)), `… ${v.length - keep} more items not sent`, ...v.slice(v.length - Math.floor(keep / 2))]
        : v;
      return items.map(x => shrink(x, keep, depth + 1));
    }
    if (v && typeof v === "object") {
      if (depth > 6) return "…";
      const out = {};
      for (const [k, x] of Object.entries(v)) out[k] = shrink(x, keep, depth + 1);
      return out;
    }
    if (typeof v === "string" && v.length > NOTE_MAX) return v.slice(0, NOTE_MAX) + "…";
    return v;
  }
  function fit(sel) {
    if (size(sel) <= SELECTION_MAX_CHARS) return sel;
    sel.trimmed = true;
    const steps = [
      s => { s.underlying = shrink(s.underlying, 50); },
      s => { s.underlying = shrink(s.underlying, 10); },
      s => { s.underlying = { omitted: "too large to send" }; },
      s => { s.shown = shrink(s.shown, 20); },
      s => { s.shown = shrink(s.shown, 6); },
      s => { s.notes = s.notes.slice(0, 5); s.highlighted_text = s.highlighted_text.slice(0, 300); },
      s => { s.shown = { omitted: "too large to send" }; s.controls = s.controls.slice(0, 10); }
    ];
    for (const step of steps) {
      step(sel);
      if (size(sel) <= SELECTION_MAX_CHARS) break;
    }
    return sel;
  }
  function plain(v) {
    // Only JSON-safe data leaves the page: drops functions, elements and cycles.
    try { return JSON.parse(JSON.stringify(v === undefined ? {} : v)); } catch (_) { return { omitted: "not serializable" }; }
  }
  function capture(id, opts = {}) {
    const def = defs.find(d => d.id === id);
    const root = def && rootOf(def);
    if (!root) return { error: "That section isn't on the page any more." };
    let d;
    try { d = def.describe(root) || {}; } catch (_) { return { error: "This section couldn't be described." }; }
    const refs = {}, controls = [];
    for (const c of Array.isArray(d.controls) ? d.controls : []) {
      if (controls.length >= MAX_CONTROLS) break;
      if (!c || !REF_RE.test(c.id) || typeof c.label !== "string") continue;
      const value = ["string", "number", "boolean"].includes(typeof c.value) || c.value === null ? c.value : String(c.value);
      controls.push({ id: c.id, label: c.label.slice(0, LABEL_MAX),
        value: typeof value === "string" ? value.slice(0, VALUE_MAX) : value });
      if (typeof c.selector === "string" && c.selector) refs[c.id] = c.selector;
    }
    const notes = (Array.isArray(d.notes) ? d.notes : []).filter(n => typeof n === "string" && n.trim())
      .slice(0, MAX_NOTES).map(n => n.slice(0, NOTE_MAX));
    const text = typeof opts.highlightedText === "string" ? opts.highlightedText.trim().slice(0, TEXT_MAX) : "";
    const selection = fit({ id, title: titleOf(def, root), highlighted_text: text, controls,
      shown: plain(d.shown), underlying: plain(d.underlying), notes, trimmed: false });
    return { selection, refs };
  }
  function pageContext(selection) {
    const st = typeof state !== "undefined" ? state : null;
    const ctx = { page: "review", view: st && st.view || null, selected_day: st && st.selected || null,
      range_days: st && typeof st.range === "number" ? st.range : null, viewport: visible().slice(0, 40),
      selection: selection || null };
    while (size(ctx) > CONTEXT_MAX_CHARS && ctx.viewport.length) ctx.viewport.pop();
    return ctx;
  }
  function resolveRef(sectionId, refId, refs) {
    const def = defs.find(d => d.id === sectionId);
    const root = def && rootOf(def);
    const map = refs || lastRefs[sectionId] || {};
    if (!root || !map[refId]) return null;
    try { return root.querySelector(map[refId]); } catch (_) { return null; }
  }
  const lastRefs = {};
  function captureAndRemember(id, opts) {
    const r = capture(id, opts);
    if (r.refs) lastRefs[id] = r.refs;
    return r;
  }
  function highlightedText(root) {
    try {
      const s = typeof window !== "undefined" && window.getSelection ? window.getSelection() : null;
      if (!s || !root) return "";
      const inside = n => n && root.contains(n.nodeType === 3 ? n.parentNode : n);
      if (!inside(s.anchorNode) || !inside(s.focusNode)) return "";
      return String(s).trim().slice(0, TEXT_MAX);
    } catch (_) { return ""; }
  }
  window.AnalystSections = { register, list, fromElement, visible, capture: captureAndRemember, pageContext,
    resolveRef, highlightedText, SELECTION_MAX_CHARS, CONTEXT_MAX_CHARS };
})();
