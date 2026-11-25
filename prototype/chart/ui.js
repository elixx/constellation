    function renderToolbar() {
      const iv = [
        { id: 300, l: "5m" },
        { id: 900, l: "15m" },
        { id: 3600, l: "1h" },
        { id: 86400, l: "1D" }
      ];
      const num = (id, min, max, step, title) =>
        `<input type="number" id="${id}" min="${min}" max="${max}" step="${step}" value="${state[id]}" title="${title}" aria-label="${title}" />`;
      const st = (id, l, title) => `<button type="button" data-st="${id}" class="${state.studies[id] ? "on" : ""}" title="${title}">${l}</button>`;
      const sc = [["raw", "raw units"], ["pct", "0–100 (window)"], ["z", "robust z (window)"]];
      document.getElementById("toolbar").innerHTML = `
        ${RANGES.map(r => `<button type="button" data-range="${r.id}" class="${rangeLit(r) ? "on" : ""}" title="${r.l ? r.l : "Span of the window. Drag the chart to move through time, or zoom with the wheel; a range chosen after that keeps the right edge."}">${r.id}</button>`).join("")}
        <button type="button" id="btnLatest" title="Back to the newest data"${atLatest() ? " disabled" : ""}>Latest</button>
        <span class="gap"></span>
        ${iv.map(i => `<button type="button" data-iv="${i.id}" class="${state.interval === i.id ? "on" : ""}" title="Bucket size for intraday samples on 4H, 1D and 7D (5m–1h). 1D = one point per night/day. On 1M and longer the range sets the bucket.">${i.l}</button>`).join("")}
        <span class="gap"></span>
        ${st("sma", "SMA", "Simple moving average. Window = days on daily ranges, buckets on intraday; gaps are respected.")}${num("smaN", 2, 365, 1, "SMA length")}
        ${st("ema", "EMA", "Gap-aware exponential moving average")}${num("emaN", 2, 365, 1, "EMA length")}
        ${st("bb", "BB", "Bollinger: rolling mean ± k·σ")}${num("bbN", 5, 365, 1, "BB length")}${num("bbK", 0.5, 4, 0.5, "BB sigma")}
        ${st("minmax", "H/L", "Rolling highest / lowest")}${st("median", "Med", "Rolling median")}${num("winN", 2, 365, 1, "H/L and median window")}
        ${st("base", "Base", "Personal normal range: median ± k·MAD of the prior N days (today excluded). Out-of-band points are marked; amber = wrong direction.")}${num("baseN", 14, 365, 1, "Baseline days")}${num("baseK", 0.5, 3, 0.5, "Baseline k (robust SD)")}
        ${st("cp", "CP", "Change points: binary segmentation on mean shifts, minimum segment length. Shifts within 14 days of a device era are tagged era?")}${num("cpMin", 7, 180, 1, "Min segment length")}
        <span class="gap"></span>
        <label title="All active studies are computed on this series. Picking a metric that is not plotted turns it on in the rail.">Source
          <select id="source">${(() => {
            const intraOn = intraDrawable();
            const opt = m => {
              const offRange = m.src === "intra" && !intraOn;
              const tag = offRange ? " (not shown on this range)" : "";
              const tit = offRange ? ' title="Intraday series only draw on 4H / 1D / 7D."' : "";
              const sel = m.id === state.source ? " selected" : "";
              return `<option value="${m.id}"${offRange ? ' class="muted"' : ""}${tit}${sel}>${esc(m.label)}${tag}</option>`;
            };
            const on = METRICS.filter(m => state.active.has(m.id)), off = METRICS.filter(m => !state.active.has(m.id));
            return `<optgroup label="Plotted">${on.map(opt).join("")}</optgroup>` +
              (off.length ? `<optgroup label="Not plotted \u2014 pick to add" class="muted">${off.map(opt).join("")}</optgroup>` : "");
          })()}</select>
        </label>
        <label title="raw = native units. 0–100 = each metric rescaled to the visible window's min/max. robust z = deviation from the window median in robust SDs, so wildly different metrics become comparable. Both rescaled modes need at least two readings in the window; a metric with fewer is not drawn.">Scale
          <select id="scale">${sc.map(([v, l]) => `<option value="${v}" ${state.scale === v ? "selected" : ""}>${l}</option>`).join("")}</select>
        </label>
        <button type="button" data-tg="showFlags" class="${state.showFlags ? "on" : ""}" title="Derived warn/bad flags (unrestored, HRV below band, respiration up, ADI, non-dipping)">Flags</button>
        <button type="button" data-tg="showCtx" class="${state.showCtx ? "on" : ""}" title="Context flags: outdoor heat, pressure swings">Context</button>
        <button type="button" data-tg="showDiag" class="${state.showDiag ? "on" : ""}" title="Diagnostic flags: about the data, such as a stretch without a stress value before sleep">Diagnostic</button>
      `;
      document.querySelectorAll("[data-range]").forEach(b => b.addEventListener("click", () => {
        chooseRange(b.dataset.range);
        state.selDate = null;
        state.navDate = null;
        const short = state.range === "4H" || state.range === "1D" || state.range === "7D";
        const hasIntra = [...state.active].some(id => (METRICS.find(m => m.id === id) || {}).src === "intra");
        if (short && !hasIntra) {
          state.active.add("hr");
          state.active.add("stress");
          state.source = "hr";
        }
        persist(); render();
      }));
      document.getElementById("btnLatest").addEventListener("click", () => {
        state.view = null;
        state.navDate = null;
        render();
        document.getElementById("btnLatest").blur();
      });
      document.querySelectorAll("[data-iv]").forEach(b => b.addEventListener("click", () => {
        state.interval = Number(b.dataset.iv); persist(); render();
      }));
      document.querySelectorAll("[data-st]").forEach(b => b.addEventListener("click", () => {
        state.studies[b.dataset.st] = !state.studies[b.dataset.st]; persist(); render();
      }));
      document.querySelectorAll("[data-tg]").forEach(b => b.addEventListener("click", () => {
        state[b.dataset.tg] = !state[b.dataset.tg]; persist(); render();
      }));
      ["smaN", "emaN", "bbN", "bbK", "winN", "baseN", "baseK", "cpMin"].forEach(id => {
        const el = document.getElementById(id);
        el.addEventListener("change", () => {
          const v = /K$/.test(id) ? Number(el.value) : parseInt(el.value, 10);
          if (!Number.isFinite(v) || v <= 0) return;
          state[id] = v;
          persist(); rebuildChart();
        });
      });
      document.getElementById("source").addEventListener("change", e => {
        state.source = e.target.value;
        // A Source that is not plotted gets turned on, so the study input is always a visible line.
        const added = !state.active.has(state.source);
        if (added) state.active.add(state.source);
        persist();
        if (added) render(); else rebuildChart();
      });
      document.getElementById("scale").addEventListener("change", e => {
        state.scale = e.target.value; persist(); rebuildChart();
      });
    }

    // Select or deselect one metric (rail row, its swatch while unselected, legend ×).
    function toggleMetric(id) {
      if (state.active.has(id)) state.active.delete(id);
      else state.active.add(id);
      if (!state.active.has(state.source)) state.source = [...state.active][0] || "hrv";
      persist(); render();
    }
    // "None" glyph beside the rail filter: clears the selection, and brings it back when clicked again
    // while nothing is selected. The remembered selection lasts until the page is reloaded.
    let lastCleared = null;
    function clearOrRestore() {
      if (state.active.size) {
        lastCleared = { active: [...state.active], source: state.source };
        state.active.clear();
      } else if (lastCleared) {
        state.active = new Set(lastCleared.active);
        state.source = lastCleared.source;
        lastCleared = null;
      } else return;
      persist(); render();
      document.getElementById("btnNone").focus();
    }
    const ICON_NONE = `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M2.8 9.2 9.2 2.8" stroke="currentColor" stroke-width="1.2" /></svg>`;
    const ICON_UNDO = `<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M4.4 1.8 1.8 4.4 4.4 7M1.8 4.4h5.4a2.9 2.9 0 0 1 0 5.8H4" fill="none" stroke="currentColor" stroke-width="1.2" /></svg>`;
    const ICON_CLOCK = `<svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.2" /><path d="M6 3.6V6l1.9 1.3" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" /></svg>`;
    const ERA_HINT = `Watch era only: first data ${WATCH_ERA ? WATCH_ERA.date : ""} onward. Older raw samples have aged off Garmin's servers, so this series (and everything derived from it) starts at the watch era; nightly summaries reach back years.`;
    // The rail's pinned first group: every metric currently plotted, moved out of its natural
    // group so the chart's own selection reads at a glance. Internal key — never a real group name.
    const PLOTTED_G = "__plotted";

    function renderRail() {
      window.__railCalls = (window.__railCalls || 0) + 1;
      resolveLooks();
      const q = state.filter.trim().toLowerCase();
      const groups = {};
      METRICS.forEach(m => {
        // The filter matches the natural group words even for plotted metrics, so an active
        // Agent row stays findable by "agent" while it lives in the Plotted group.
        if (q && !(m.label + " " + m.group + " " + m.id).toLowerCase().includes(q)) return;
        const g = state.active.has(m.id) ? PLOTTED_G : m.group;
        (groups[g] || (groups[g] = [])).push(m);
      });
      const rank = g => { if (g === PLOTTED_G) return -1; const i = GROUP_ORDER.indexOf(g); return i < 0 ? 99 : i; };
      const names = Object.keys(groups).sort((a, b) => rank(a) - rank(b));
      const rail = document.getElementById("rail");
      const hadFocus = document.activeElement && document.activeElement.id === "mfilter";
      const undo = !state.active.size && lastCleared;
      const noneTitle = undo ? `Bring back the ${lastCleared.active.length} metrics just cleared` : "Deselect all metrics. Click again to bring them back.";
      rail.innerHTML = `<div class="railtop"><input class="filter" id="mfilter" placeholder="Filter ${METRICS.length} metrics" value="${esc(state.filter)}" aria-label="Filter metrics" />` +
        `<button type="button" id="btnNone" class="rail-none" title="${noneTitle}" aria-label="${undo ? "Bring back the cleared metrics" : "Deselect all metrics"}"${state.active.size || undo ? "" : " disabled"}>${undo ? ICON_UNDO : ICON_NONE}</button></div>` +
        names.map(g => {
          const items = groups[g];
          const on = items.filter(m => state.active.has(m.id)).length;
          const closed = !q && state.collapsed.has(g);
          const label = g === PLOTTED_G ? "Plotted" : g;
          const hint = g === PLOTTED_G ? ' title="Everything currently on the chart. Click a row to unplot it; it returns to its natural group below."' : "";
          const cnt = g === PLOTTED_G ? `${items.length}` : `${on ? on + "/" : ""}${items.length}`;
          return `<div class="group ${closed ? "closed" : ""}">
            <h2 data-g="${esc(g)}" role="button" tabindex="0" aria-expanded="${!closed}"${hint}><span>${closed ? "▸" : "▾"} ${esc(label)}</span><span class="cnt">${cnt}</span></h2>
            ${items.map(m => `
              <div class="mline${state.active.has(m.id) ? " on" : ""}" data-row="${m.id}">${swatchButton(m)}
              <button type="button" class="mrow ${state.active.has(m.id) ? "on" : ""}" data-m="${m.id}" aria-pressed="${state.active.has(m.id)}" title="${esc((DEF_BY[m.id] || {}).tip || (DEF_BY[m.id] || {}).method || "")}">
                <span>${esc(m.label)}${eraLimited(m) ? `<span class="era" title="${esc(ERA_HINT)}">${ICON_CLOCK}</span>` : ""}</span>
                <span class="unit">${esc(displayUnit(m))}</span>
              </button></div>`).join("")}
          </div>`;
        }).join("");
      const f = document.getElementById("mfilter");
      f.addEventListener("input", () => { state.filter = f.value; renderRail(); });
      if (hadFocus) { f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
      document.getElementById("btnNone").addEventListener("click", clearOrRestore);
      rail.querySelectorAll("[data-g]").forEach(h => {
        const tog = () => {
          const g = h.dataset.g;
          if (state.collapsed.has(g)) state.collapsed.delete(g); else state.collapsed.add(g);
          persist(); renderRail();
        };
        h.addEventListener("click", tog);
        h.addEventListener("keydown", e => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); tog(); } });
      });
      rail.querySelectorAll("[data-m]").forEach(b => b.addEventListener("click", () => {
        toggleMetric(b.dataset.m);
        // The rail was re-rendered: put the focus back on the row, so the keyboard can carry on from it.
        const again = [...rail.querySelectorAll("[data-m]")].find(x => x.dataset.m === b.dataset.m);
        if (again) again.focus();
      }));
    }

    function defCard(date) {
      const m = METRICS.find(x => x.id === state.source);
      if (!m) return "";
      const d = DEF_BY[m.id] || {};
      const st = lastStats;
      const cov = d.coverage;
      const dir = d.better === "up" ? "higher is better" : d.better === "down" ? "lower is better" : "";
      const vSel = (dailyMaps[m.id] || {})[date];
      const flags = (DX.flags || {})[date] || [];
      const { from, to } = visibleWindow();
      const eras = useIntra() ? [] : ERAS.filter(e => dayUnix(e.date) > from && dayUnix(e.date) < to);
      const n = v => fmtv(m.id, displayValue(m, v));
      const ns = v => fmtv(m.id, displaySpread(m, v));
      const sl = st && st.slope != null ? displaySpread(m, st.slope) : null;
      return `<div class="defcard">
        <div class="t">${esc(m.label)} <span class="unit">${esc(displayUnit(m))}</span></div>
        ${d.tip ? `<div class="p">${esc(d.tip)}</div>` : ""}
        <div class="m">${esc(d.method || "No definition recorded.")}</div>
        ${d.cite ? `<div class="c">${esc(d.cite)}</div>` : ""}
        <dl>
          ${dir ? `<dt>direction</dt><dd>${dir}</dd>` : ""}
          ${cov && cov.n ? `<dt>history</dt><dd>${cov.n} · ${esc(cov.min)}→${esc(cov.max)}</dd>` : ""}
          ${st ? `<dt>window n</dt><dd>${st.n}${st.cov != null ? " · " + st.cov + "% of days" : ""}</dd>
            <dt>median [IQR]</dt><dd>${n(st.med)} [${n(st.q1)}–${n(st.q3)}]</dd>
            <dt>robust SD</dt><dd>${ns(st.rsd)}</dd>
            <dt>trend</dt><dd>${sl == null ? "—" : (sl >= 0 ? "+" : "") + Number(sl).toPrecision(2) + st.slopeUnit} · τ ${st.tau == null ? "—" : st.tau.toFixed(2)}</dd>` : ""}
          <dt>${esc(date)}</dt><dd>${n(vSel)}${st && st.rsd > 0 && vSel != null ? " · z " + ((vSel - st.med) / st.rsd).toFixed(1) : ""}</dd>
        </dl>
        ${eras.map(e => `<div class="era">Window crosses ${esc(e.date)}: ${esc(e.text)}</div>`).join("")}
        ${flags.map(f => `<div class="flag ${esc(f.level)}">${esc(f.text)}</div>`).join("")}
        <button type="button" class="defcard-inspect-btn" id="btnInspectDef" aria-label="Inspect ${esc(m.label)}">Inspect metric &rarr;</button>
      </div>`;
    }
    function renderDef() {
      const el = document.getElementById("defslot");
      if (el) {
        el.innerHTML = defCard(selectedDate());
        if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(el);
      }
    }

    function selectedDate() {
      if (state.selDate) return state.selDate;
      const { to } = visibleWindow();
      return ymdFromUnix(to - 1);
    }

    function renderOps() {
      const date = selectedDate();
      renderLogbook(document.getElementById("ops"), {
        date,
        top: `<div id="defslot">${defCard(date)}</div>`,
        onSaved: () => { rebuildEventMaps(); render(); }
      });
      if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(document.getElementById("ops"));
    }

    function render() {
      const c = DATA.coverage || {};
      const bits = [];
      if (c.sleep) bits.push("sleep " + c.sleep.min + "→" + c.sleep.max + " (" + c.sleep.n + ")");
      if (c.hrv_nights) bits.push("HRV nights " + c.hrv_nights.min + "→" + c.hrv_nights.max);
      if (c.heart_rate) bits.push("HR " + String(c.heart_rate.min).slice(0, 10) + "→" + String(c.heart_rate.max).slice(0, 10));
      bits.push(METRICS.filter(m => m.src === "derived").length + " derived");
      document.getElementById("cov").textContent = bits.join(" · ");
      wireLooks();
      closeStylePop(false);
      renderToolbar();
      renderRail();
      renderOps();
      rebuildChart();
      if (typeof wireInspectorTriggers === "function") wireInspectorTriggers(document);
    }

