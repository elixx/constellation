    // Legend bar, hover spotlight and the line-look editor. The looks themselves are resolved in
    // style.js and applied by paintLines() in plot.js.

    // A metric's swatch: its line sample and the way into the editor when it is selected; otherwise the
    // default colour as a dot, and a click selects the metric like the rest of its row.
    function swatchButton(m) {
      const look = lineLooks[m.id];
      return look
        ? `<button type="button" class="mstyle" data-sty="${esc(m.id)}" title="Colour and line style" aria-label="Colour and line style of ${esc(m.label)}" aria-haspopup="dialog">${swatchSVG(look)}</button>`
        : `<button type="button" class="mstyle" data-sty="${esc(m.id)}" tabindex="-1" aria-hidden="true"><i style="background:${m.color}"></i></button>`;
    }
    // After a look changes: redraw the samples in place, so rows keep their hover and focus.
    function refreshSwatches() {
      document.querySelectorAll("[data-sty]").forEach(b => {
        const look = lineLooks[b.dataset.sty];
        if (look) b.innerHTML = swatchSVG(look);
      });
    }

    // Everything on the chart in one place, whichever rail group it lives in: the selected metrics in the
    // order they were picked, then one entry per study with a sample of each line it draws.
    function renderLegend() {
      const el = document.getElementById("legend");
      if (!el) return;
      const src = metricById(state.source);
      const lines = [...state.active].map(metricById).filter(Boolean).map(m => {
        const drawn = !!seriesMap[m.id], intra = m.src === "intra", long = intra ? longState() : null;
        const tip = drawn ? (DEF_BY[m.id] || {}).tip || ""
          : intra && !intraDrawable() ? "Intraday series only draw on 4H / 1D / 7D on this static page."
          : long === "loading" ? "Loading samples for this range\u2026"
          : long === "error" ? `Samples for this range are unavailable (${longErrorText()}).`
          : "Nothing to draw in this window.";
        // An intraday line's resolution follows the range: say which it is.
        // It also says when the line is not all there: more is loading, or part of it could not be loaded.
        const part = drawn && intra && long && !longCovered(m.key) ? long : null;
        const resTip = part === "loading" ? "More of this window is loading" : part ? `Part of this window is unavailable (${longErrorText()})` : `Each point is one ${bucketLabel(intraWidth(m))} bucket`;
        const res = drawn && intra ? `<small class="lg-res" title="${esc(resTip)}">${bucketLabel(intraWidth(m))}${part === "loading" ? " · loading…" : part ? " · incomplete" : ""}</small>` : "";
        return `<span class="lg-item${drawn ? "" : " idle"}${src && m.id === src.id ? " src" : ""}" role="listitem" data-row="${esc(m.id)}">${swatchButton(m)}<span class="lg-name" title="${esc(tip)}">${esc(m.label)}</span>${res}<button type="button" class="lg-x" data-off="${esc(m.id)}" title="Remove from the chart" aria-label="Remove ${esc(m.label)} from the chart">&times;</button></span>`;
      });
      const studies = [];
      studySeries.forEach(s => {
        const v = seriesLabel.get(s);
        if (!v) return;
        let g = studies.find(x => x.name === v.group);
        if (!g) studies.push(g = { name: v.group, looks: [] });
        if (!g.looks.some(k => k.color === v.color && k.style === v.style)) g.looks.push(v);
      });
      el.innerHTML = lines.join("")
        + (studies.length && src ? `<span class="lg-cap">Studies of ${esc(src.label)}:</span>` + studies.map(g =>
          `<span class="lg-study" role="listitem">${g.looks.map(swatchSVG).join("")}${esc(g.name)}</span>`).join("") : "")
        || `<span class="lg-empty">Nothing plotted.</span>`;
    }

    // Spotlight: pointing at a rail row or a legend entry dims every other line. A short delay keeps a
    // pointer that only travels across the rail from flashing the chart.
    let spotTimer = 0;
    function wantSpot(id) {
      clearTimeout(spotTimer);
      spotTimer = setTimeout(() => {
        if (spotId === id) return;
        spotId = id;
        paintLines();
      }, 120);
    }
    // The line under the pointer on the chart (the one the hover tooltip names): one step thicker, and its
    // legend entry and rail row are outlined. id is null for a study line.
    function setHot(series, id) {
      if (hotSeries === series) return;
      hotSeries = series;
      paintLines();
      document.querySelectorAll("[data-row]").forEach(e => e.classList.toggle("hot", !!id && e.dataset.row === id));
    }

    // Line-look editor: a small panel anchored to a swatch. stylePop = { id, box } while it is open (the
    // metric, and whether its swatch sits in the legend or the rail, for returning focus).
    let stylePop = null;
    function styleEl() {
      let el = document.getElementById("stylePop");
      if (el) return el;
      el = document.createElement("div");
      el.id = "stylePop";
      el.className = "style-pop";
      el.hidden = true;
      el.setAttribute("role", "dialog");
      document.body.appendChild(el);
      el.addEventListener("click", e => {
        const b = e.target.closest("button");
        if (!b || !stylePop) return;
        const id = stylePop.id, d = b.dataset;
        if (d.close != null) closeStylePop(true);
        else if (d.c) setLook(id, { color: d.c }, `[data-c="${d.c}"]`);
        else if (d.ls) setLook(id, { style: Number(d.ls) }, `[data-ls="${d.ls}"]`);
        else if (d.w) setLook(id, { width: Number(d.w) }, `[data-w="${d.w}"]`);
        else if (d.resetAll != null) { state.styles = {}; setLook(id, null, "[data-close]"); }
        else if (d.reset != null) setLook(id, null, "[data-close]");
      });
      // The native colour picker reports every drag step as `input` and the final choice as `change`.
      // The panel is only redrawn on `change`: redrawing would replace the input and close the picker.
      el.addEventListener("input", e => { if (e.target.id === "spColor" && stylePop) setLook(stylePop.id, { color: e.target.value }, null); });
      el.addEventListener("change", e => { if (e.target.id === "spColor" && stylePop) setLook(stylePop.id, { color: e.target.value }, "#spColor"); });
      return el;
    }
    function drawStylePop() {
      const el = styleEl(), id = stylePop.id, m = metricById(id), look = lineLooks[id];
      if (!m || !look) { closeStylePop(false); return; }
      const colors = [m.color].concat(SERIES_PALETTE, PICKER_EXTRA).filter((c, i, a) => a.indexOf(c) === i);
      const pick = (attr, on, title, sample) =>
        `<button type="button" class="sp-b${on ? " on" : ""}" ${attr} title="${title}" aria-label="${title}" aria-pressed="${on}">${swatchSVG(sample)}</button>`;
      el.setAttribute("aria-label", "Colour and line style of " + m.label);
      el.innerHTML = `
        <div class="sp-h"><span class="sp-t">${swatchSVG(look)}<span>${esc(m.label)}</span></span><button type="button" class="sp-x" data-close title="Close (Esc)" aria-label="Close">&times;</button></div>
        <div class="sp-l">Colour</div>
        ${look.auto ? `<div class="sp-note">Auto colour: the default is too close to another plotted line.</div>` : ""}
        <div class="sp-row">${colors.map(c => {
          const name = c === m.color ? "Default colour" : "Colour " + c;
          return `<button type="button" class="sp-c${c === look.color ? " on" : ""}${c === m.color ? " def" : ""}" data-c="${c}" style="background:${c}" title="${name}" aria-label="${name}" aria-pressed="${c === look.color}"></button>`;
        }).join("")}<input type="color" id="spColor" value="${look.color}" title="Any other colour" aria-label="Any other colour" /></div>
        <div class="sp-l">Line</div>
        <div class="sp-row">${LINE_STYLES.map(s => pick(`data-ls="${s.id}"`, s.id === look.style, s.label, { color: look.color, style: s.id, width: 1 })).join("")}</div>
        <div class="sp-l">Width</div>
        <div class="sp-row">${LINE_WIDTHS.map(w => pick(`data-w="${w}"`, w === look.width, "Width " + w, { color: look.color, style: 0, width: w })).join("")}</div>
        <div class="sp-f"><button type="button" data-reset title="Back to the default look of this line"${state.styles[id] ? "" : " disabled"}>Reset</button>${
          Object.keys(state.styles).some(k => k !== id) ? `<button type="button" data-reset-all title="Back to the default look of every line">Reset all lines</button>` : ""}</div>`;
    }
    function openStylePop(id, anchor) {
      if (!metricById(id) || !lineLooks[id]) return;
      const el = styleEl();
      stylePop = { id, box: anchor.closest("#legend") ? "legend" : "rail" };
      el.hidden = false;
      drawStylePop();
      // Below the swatch; above it when there is no room, and never off the right or left edge.
      const r = anchor.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight;
      el.style.left = Math.max(8, Math.min(r.left, window.innerWidth - w - 8)) + "px";
      el.style.top = (r.bottom + 6 + h > window.innerHeight - 8 ? Math.max(8, r.top - 6 - h) : r.bottom + 6) + "px";
      (el.querySelector(".sp-c.on") || el.querySelector("[data-close]")).focus();
    }
    function closeStylePop(refocus) {
      if (!stylePop) return;
      const { id, box } = stylePop;
      stylePop = null;
      styleEl().hidden = true;
      if (!refocus) return;
      const back = [...document.querySelectorAll(`#${box} [data-sty]`)].find(b => b.dataset.sty === id);
      if (back) back.focus();
    }
    // patch: { color } | { style } | { width }, or null to drop the metric's saved look. refocus: selector of
    // the control to focus once the panel is redrawn, or null to leave the panel untouched.
    function setLook(id, patch, refocus) {
      const next = patch ? cleanStyle(Object.assign({}, state.styles[id], patch)) : {};
      if (Object.keys(next).length) state.styles[id] = next; else delete state.styles[id];
      persistStyles();
      resolveLooks();
      paintLines();
      refreshSwatches();
      if (refocus === null) return;
      drawStylePop();
      const again = styleEl().querySelector(refocus);
      if (again && !again.disabled) again.focus();
    }

    // One-time wiring. The rail and the legend are re-rendered often, so their handlers are delegated.
    let looksWired = false;
    function wireLooks() {
      if (looksWired) return;
      looksWired = true;
      const rowOf = e => { const r = e.target.closest("[data-row]"); return r ? r.dataset.row : null; };
      ["rail", "legend"].forEach(boxId => {
        const box = document.getElementById(boxId);
        box.addEventListener("mouseover", e => wantSpot(rowOf(e)));
        box.addEventListener("mouseleave", () => wantSpot(null));
        // Keyboard focus spotlights like the pointer does; focus a mouse click leaves behind does not.
        box.addEventListener("focusin", e => { if (e.target.matches(":focus-visible")) wantSpot(rowOf(e)); });
        box.addEventListener("focusout", () => wantSpot(null));
        box.addEventListener("click", e => {
          const sty = e.target.closest("[data-sty]"), off = e.target.closest("[data-off]");
          if (sty) {
            const id = sty.dataset.sty;
            if (!state.active.has(id)) toggleMetric(id);
            else if (stylePop && stylePop.id === id) closeStylePop(true);
            else openStylePop(id, sty);
          } else if (off) {
            const at = [...box.querySelectorAll("[data-off]")].indexOf(off);
            toggleMetric(off.dataset.off);
            const left = box.querySelectorAll("[data-off]");
            if (left.length) left[Math.min(at, left.length - 1)].focus();
          }
        });
      });
      document.addEventListener("pointerdown", e => {
        if (stylePop && !e.target.closest("#stylePop, [data-sty]")) closeStylePop(false);
      }, true);
      document.addEventListener("keydown", e => {
        if (e.key === "Escape" && stylePop) { e.preventDefault(); closeStylePop(true); }
      });
      window.addEventListener("resize", () => closeStylePop(false));
    }
