    function render() {
      renderRail();
      renderStage();
      renderOps();
      syncDayNav();
      intraEnsure(state.selected); // served pages: fetch this day's intraday window if it isn't loaded
    }

    document.querySelectorAll("#viewToggle [data-view]").forEach(btn => {
      btn.addEventListener("click", () => setView(btn.dataset.view));
    });
    syncViewToggle();
    {
      const wx = document.getElementById("srcWeather"), dv = document.getElementById("srcDerived");
      if (wx && typeof DEF !== "undefined" && DEF.tmax_c) {
        const loc = (DX.location && DX.location.label) || "";
        wx.textContent = "Weather · " + (loc.split(" ")[0] || "bound");
        wx.title = loc + " · Open-Meteo archive";
        wx.classList.add("on");
      }
      if (dv && typeof DEFS !== "undefined" && DEFS.length) { dv.textContent = "Derived · " + DEFS.length; dv.classList.add("on"); }
    }
    {
      const prevBtn = document.getElementById("btnPrevDay");
      const nextBtn = document.getElementById("btnNextDay");
      const goDay = (step) => { // step +1 = toward newer (visibleDates is newest-first)
        const dates = visibleDates();
        const i = dates.indexOf(state.selected);
        if (i < 0) return;
        const j = i - step;
        if (j < 0 || j >= dates.length) return;
        state.selected = dates[j];
        render();
      };
      if (prevBtn) prevBtn.addEventListener("click", () => goDay(-1));
      if (nextBtn) nextBtn.addEventListener("click", () => goDay(1));
      // Arrow keys step the same way: Left goes back (older), Right forward (newer). Plain keys
      // only. A field keeps its caret, a modified arrow belongs to the browser or the OS (Alt+Left
      // is history back), and an open modal keeps its keys: the day behind it cannot be stepped by
      // mouse either. A key another control already handled is left alone, and this one is swallowed
      // only when it stepped, so at either end of the rail it keeps its usual meaning.
      document.addEventListener("keydown", (ev) => {
        if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
        if (ev.defaultPrevented || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
        const el = ev.target;
        if (!el || el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName || "")) return;
        if (document.querySelector('[aria-modal="true"]:not([hidden])')) return;
        const before = state.selected;
        goDay(ev.key === "ArrowLeft" ? -1 : 1);
        if (state.selected !== before) ev.preventDefault();
      });
    }
    {
      const appEl = document.querySelector(".app");
      const bOps = document.getElementById("btnOps");
      if (appEl && bOps) {
        const LS_OPS = "constellation.ops.v1";
        const applyOps = (hidden, persist) => {
          appEl.classList.toggle("ops-hidden", hidden);
          bOps.setAttribute("aria-expanded", String(!hidden));
          const chev = bOps.querySelector(".ops-chev");
          if (chev) chev.textContent = hidden ? "\u25c2" : "\u25b8";
          if (persist) saveJSON(LS_OPS, { opsHidden: hidden });
        };
        const savedOps = loadJSON(LS_OPS, null);
        applyOps(!!(savedOps && savedOps.opsHidden), false);
        bOps.addEventListener("click", () => applyOps(!appEl.classList.contains("ops-hidden"), true));
      }
    }
    function syncDayNav() {
      const prevBtn = document.getElementById("btnPrevDay");
      const nextBtn = document.getElementById("btnNextDay");
      if (!prevBtn || !nextBtn) return;
      const dates = visibleDates();
      const i = dates.indexOf(state.selected);
      prevBtn.disabled = i < 0 || i >= dates.length - 1;
      nextBtn.disabled = i < 0 || i <= 0;
    }
    // Boot the shared logbook (central fetch + migration when CONSTELLATION_LOGBOOK_API is on)
    // before the first render, and re-derive the page whenever the drawer saves or the store
    // syncs — the drawer itself only invalidates via these callbacks.
    onLogbookChange(() => { invalidate(); render(); });
    // Logbook edits change the inputs findings were computed from: mark the cached snapshot
    // stale so it is never mistaken for current evidence (regeneration stays explicit).
    onLogbookChange(() => { if (typeof markNoteworthyStale === "function") markNoteworthyStale("Logbook edited after this snapshot — Refresh so evidence matches the current logbook."); });
    if (!DATA || !DATA.nights) {
      document.getElementById("stage").innerHTML = "<p>Data not injected.</p>";
    } else {
      initializeLogbook().then(() => {
        if (typeof window !== "undefined" && window.location && window.location.search) {
          try {
            const params = new URLSearchParams(window.location.search);
            // Deep links are untrusted input: accept only a real ET date up to the newest night,
            // series keys the correlate panel knows, and a lag inside its -3..+3 strip.
            const selParam = params.get("selected") || params.get("date");
            if (selParam && /^\d{4}-\d{2}-\d{2}$/.test(selParam) && selParam <= lastNight &&
                Number.isFinite(Date.parse(selParam + "T00:00:00Z")) && new Date(selParam + "T00:00:00Z").toISOString().slice(0, 10) === selParam) state.selected = selParam;
            const cxX = params.get("cx_x");
            const cxY = params.get("cx_y");
            const cxLag = params.get("cx_lag");
            if (cxX && SER[cxX]) state.cx.x = cxX;
            if (cxY && SER[cxY]) state.cx.y = cxY;
            if (cxLag != null && /^-?\d$/.test(cxLag) && Math.abs(Number(cxLag)) <= 3) state.cx.lag = Number(cxLag);
            const cxMode = params.get("cx_mode"), cxWin = params.get("cx_win"), cxDir = params.get("cx_dir");
            if (["raw", "anom"].includes(cxMode)) state.cx.mode = cxMode;
            if (["90", "365", "all"].includes(cxWin)) state.cx.win = cxWin;
            if (["x", "y"].includes(cxDir)) state.cx.dir = cxDir;
            const metricParam = params.get("metric");
            if (metricParam && typeof openMetricInspector === "function") {
              setTimeout(() => openMetricInspector(metricParam, state.selected), 200);
            }
          } catch {}
        }
        render();
      });
    }
