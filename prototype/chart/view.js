    // The window on screen as the user browses. A drag or a wheel zoom on the chart moves
    // the window; when the gesture has settled the page takes the window the chart shows as its own
    // (state.view) and redraws for it. The chart is drawn a span beyond the window on both sides, so a
    // drag shows data at once.
    //
    // The first part is pure (test_chart_view.cjs loads this file on its own).

    // The window [from, to] moved inside [lo, hi], its span kept where the bounds allow.
    function clampWindow(from, to, lo, hi) {
      const span = to - from;
      if (span >= hi - lo) return { from: lo, to: hi };
      if (from < lo) return { from: lo, to: lo + span };
      if (to > hi) return { from: hi - span, to: hi };
      return { from, to };
    }
    // What is drawn for a window: the window and one span on each side, inside the data.
    function bufferWindow(w, lo, hi) {
      const span = w.to - w.from;
      return { from: Math.max(lo, w.from - span), to: Math.min(hi, w.to + span) };
    }
    function windowMoved(a, b, tol) {
      return Math.abs(a.from - b.from) > tol || Math.abs(a.to - b.to) > tol;
    }
    // A window is a range preset when its span is within 2 % of the preset's.
    function spanMatches(span, sec) {
      return !!sec && Math.abs(span - sec) <= sec * 0.02;
    }
    // The chart reports the times of the first and last bar on screen, never the empty space beside them.
    // x0, x1: where those bars sit, in pixels from the left of a pane `width` wide. The window on screen
    // runs to the pane's edges at the same seconds per pixel, so a drag past the drawn data still moves it.
    function seenWindow(from, to, x0, x1, width) {
      const perPx = x1 > x0 ? (to - from) / (x1 - x0) : 0;
      return { from: from - Math.max(0, x0) * perPx, to: to + Math.max(0, width - x1) * perPx };
    }
    if (typeof module !== "undefined" && module.exports) module.exports = { clampWindow, bufferWindow, windowMoved, spanMatches, seenWindow };

    // ---- page part ------------------------------------------------------------------------------------
    function loadWindow() { return bufferWindow(visibleWindow(), dataStart(), dataEnd()); }
    // Time of the newest point any line can have. The preset windows end later, at the end of that day.
    function newestPoint() {
      let max = 0;
      Object.values(DATA.intra || {}).forEach(arr => { if (arr && arr.length) max = Math.max(max, arr[arr.length - 1].t); });
      const nights = DATA.nights || [];
      if (nights.length) max = Math.max(max, dayUnix(nights[nights.length - 1].calendar_date));
      return max || dataEnd();
    }
    // True when the window reaches the newest point.
    function atLatest() {
      const w = visibleWindow();
      return w.to >= newestPoint() - Math.max(60, (w.to - w.from) * 0.02);
    }
    // A range button is lit when it is the selected range and the window still has its span.
    function rangeLit(r) {
      if (state.range !== r.id) return false;
      const v = state.view;
      return !v || v.range !== state.range || spanMatches(v.to - v.from, r.sec);
    }
    // A range is a span preset. Chosen while the user has browsed away from the newest data, it keeps the
    // window's right edge; otherwise it is the preset as before, ending at the newest sample.
    function chooseRange(id) {
      const was = visibleWindow(), browsed = !!state.view && state.view.range === state.range && !atLatest();
      const sec = (RANGES.find(r => r.id === id) || {}).sec;
      state.range = id;
      state.view = browsed && sec ? Object.assign(clampWindow(was.to - sec, was.to, dataStart(), dataEnd()), { range: id }) : null;
    }

    // Gestures. The chart library reports every change of the visible range alike, its own and the page's
    // included, so the page notes when the user is at it: while a button is down, and for a moment after
    // a release or a wheel step. Only then is the range the chart shows taken over, once, 250 ms after it
    // stopped changing and never while the button is still down (a redraw under a drag would jump).
    let gestureUntil = 0, pointerDown = false, viewTimer = 0, viewRedraws = 0;
    function watchView(el) {
      const settle = () => { clearTimeout(viewTimer); viewTimer = setTimeout(adoptView, 250); };
      el.addEventListener("pointerdown", () => { pointerDown = true; gestureUntil = Infinity; }, true);
      const up = () => { if (!pointerDown) return; pointerDown = false; gestureUntil = Date.now() + 1500; settle(); };
      window.addEventListener("pointerup", up, true);
      window.addEventListener("pointercancel", up, true);
      el.addEventListener("wheel", () => { if (!pointerDown) gestureUntil = Date.now() + 1500; }, { capture: true, passive: true });
      chart.timeScale().subscribeVisibleTimeRangeChange(() => { if (!pointerDown && Date.now() <= gestureUntil) settle(); });
    }
    function adoptView() {
      if (!chart || pointerDown || Date.now() > gestureUntil) return;
      const ts = chart.timeScale(), r = ts.getVisibleRange();
      if (!r) return;
      const x0 = ts.timeToCoordinate(r.from), x1 = ts.timeToCoordinate(r.to);
      if (x0 == null || x1 == null) return;
      const from = Number(r.from), to = Number(r.to), width = ts.width();
      const s = seenWindow(from, to, x0, x1, width), seen = clampWindow(s.from, s.to, dataStart(), dataEnd());
      const w = visibleWindow(), span = w.to - w.from;
      // Less than a bar or two, or 2 % of the span, is not a move.
      const bar = x1 > x0 ? (to - from) / (x1 - x0) * (ts.options().barSpacing || 6) : 0;
      const tol = Math.max(300, span * 0.02, bar * 1.5);
      // A window that reaches the newest point ends where the presets end, so it stays "latest".
      if (seen.to >= newestPoint() - tol) seen.to = dataEnd();
      gestureUntil = 0;
      if (!(seen.to > seen.from) || !windowMoved(seen, w, tol)) return;
      state.view = { from: seen.from, to: seen.to, range: state.range };
      viewRedraws++;
      renderToolbar();
      rebuildChart();
    }
