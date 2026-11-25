    function loadLib() {
      return new Promise((resolve, reject) => {
        if (window.LightweightCharts) return resolve();
        const s = document.createElement("script");
        s.src = "lightweight-charts.standalone.production.js";
        s.onload = resolve;
        s.onerror = () => {
          const s2 = document.createElement("script");
          s2.src = "https://cdn.jsdelivr.net/npm/lightweight-charts@4.2.3/dist/lightweight-charts.standalone.production.js";
          s2.onload = resolve;
          s2.onerror = reject;
          document.head.appendChild(s2);
        };
        document.head.appendChild(s);
      });
    }

    // Nearest drawn line under the pointer (<= 18 px vertically at the crosshair time):
    // one line, "<label>: <value> <unit>", so congested charts stay legible. Study lines
    // carry their own labels via seriesLabel; the unit follows the active scale. The tooltip
    // starts with a sample of the line's own look, and that line is marked on the chart.
    function hoverTip(param) {
      const tip = document.getElementById("hoverTip");
      if (!tip) return;
      const pt = param && param.point;
      if (!pt || param.time == null || !param.seriesData) { tip.classList.remove("on"); setHot(null, null); return; }
      let best = null;
      const consider = (s, meta) => {
        const d = param.seriesData.get(s);
        if (!d || d.value == null) return;
        const y = s.priceToCoordinate(d.value);
        if (y == null) return;
        const dist = Math.abs(y - pt.y);
        if (dist <= 18 && (!best || dist < best.dist)) best = Object.assign({ dist, value: d.value, series: s }, meta);
      };
      METRICS.forEach(m => { if (seriesMap[m.id]) consider(seriesMap[m.id], { id: m.id, label: m.label, unit: displayUnit(m), look: lineLooks[m.id] || { color: m.color, style: 0, width: 1 } }); });
      studySeries.forEach(s => { const meta = seriesLabel.get(s); if (meta) consider(s, Object.assign({ id: state.source, study: true, look: meta }, meta)); });
      setHot(best ? best.series : null, best && !best.study ? best.id : null);
      if (!best) { tip.classList.remove("on"); return; }
      const digits = state.scale === "raw" ? ((DEF_BY[best.id] || {}).digits ?? 1) : 2;
      const unit = state.scale === "pct" ? "%" : state.scale === "z" ? " z" : (best.unit ? " " + best.unit : "");
      const when = typeof param.time === "number" ? wallStamp(param.time, true) : "";
      tip.innerHTML = `${swatchSVG(best.look)}${esc(best.label)}: ${Number(best.value).toFixed(digits)}${esc(unit)}${when ? `<small> · ${esc(when)}</small>` : ""}`;
      const stage = tip.parentElement;
      const ev = param.sourceEvent;
      let x = pt.x, y = pt.y;
      if (ev && ev.localX != null) { x = ev.localX; y = ev.localY; }
      else { try { x += chart.priceScale("left").width(); } catch {} }
      tip.classList.add("on");
      const w = tip.offsetWidth, sw = stage.clientWidth;
      tip.style.left = Math.max(0, (x + 14 + w > sw) ? x - 14 - w : x + 14) + "px";
      // The chart sits below the legend bar inside the stage; the tooltip is positioned in the stage.
      tip.style.top = Math.max(0, y + document.getElementById("chart").offsetTop - 30) + "px";
    }

    // Ops drawer toggle (mirrors the review page; own key so each page remembers its layout).
    (() => {
      const appEl = document.querySelector(".app"), bOps = document.getElementById("btnOps");
      if (!appEl || !bOps) return;
      const LS_OPS = "constellation.chart.ops.v1";
      const applyOps = (hidden, persist) => {
        appEl.classList.toggle("ops-hidden", hidden);
        bOps.setAttribute("aria-expanded", String(!hidden));
        const chev = bOps.querySelector(".ops-chev");
        if (chev) chev.textContent = hidden ? "\u25c2" : "\u25b8";
        if (persist) saveJSON(LS_OPS, { opsHidden: hidden });
      };
      applyOps(!!(loadJSON(LS_OPS, null) || {}).opsHidden, false);
      bOps.addEventListener("click", () => applyOps(!appEl.classList.contains("ops-hidden"), true));
    })();

    loadLib().then(async () => {
      if (!DATA || !DATA.nights) {
        document.getElementById("readout").textContent = "Data not injected.";
        return;
      }
      // Central-mode boot may replace the local event pool with server events; rebuild the
      // event-derived series and markers from the adopted pool before the first render.
      await initializeLogbook();
      rebuildEventMaps();
      if (typeof window !== "undefined" && window.location && window.location.search) {
        try {
          const params = new URLSearchParams(window.location.search);
          const srcParam = params.get("source") || params.get("metric");
          const dateParam = params.get("date") || params.get("selected");
          if (srcParam) {
            const found = METRICS.find(m => m.id === srcParam || m.id === "x_" + srcParam || m.key === srcParam || (srcParam.startsWith("x_") && (m.id === srcParam.slice(2) || m.key === srcParam.slice(2))));
            if (found) {
              state.source = found.id;
              state.active.add(found.id);
            }
          }
          if (dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
            state.selDate = dateParam;
            state.navDate = dateParam;
          }
        } catch {}
      }
      onLogbookChange(() => { rebuildEventMaps(); render(); });
      render();
    }).catch(() => {
      document.getElementById("readout").textContent = "Could not load Lightweight Charts.";
    });
