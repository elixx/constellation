// Step bodies shared by several steps_*.mjs files. verify_page.mjs runs each in the page as
// `(${fn})()`, so a function here must not reference anything outside its own body.

// Attribute text leaked into the rendered page. An earlier bug rendered
// `<div class="seg"> role="group">` as the visible text ` role="group">`. Plants a known leak
// first to prove the scan catches it, then scans every review view (or the whole chart page).
export function markupScan() {
  const LEAK = /(^|\s)[a-z][\w:-]*="/i;
  const scan = () => {
    const out = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement;
      if (!p || p.closest("script, style, textarea, code, pre, .schema")) continue;
      if (LEAK.test(n.nodeValue)) out.push(`${p.tagName.toLowerCase()}${p.id ? "#" + p.id : ""}: ${n.nodeValue.trim().slice(0, 60)}`);
    }
    return out;
  };
  const probe = document.createElement("div");
  probe.innerHTML = '<span class="x"> role="group">planted</span>';
  document.body.appendChild(probe);
  const selfTest = scan().some(s => s.includes('role="group"'));
  probe.remove();
  const leaks = {};
  const views = typeof setView === "function" ? ["night", "day", "fullday"] : [""];
  const before = typeof state === "object" && state.view;
  for (const v of views) {
    if (v) setView(v);
    const found = scan();
    if (found.length) leaks[v || "page"] = found;
  }
  if (before && typeof setView === "function") setView(before);
  return { selfTest, leaks };
}
