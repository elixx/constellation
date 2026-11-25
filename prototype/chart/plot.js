    // Line looks. state.styles: the looks the user set, { id: { color?, style?, width? } }, saved under
    // their own key so a page build that does not know it leaves them alone. They are read here and not in
    // state.js, which stays loadable without style.js. lineLooks: the resolved look of every selected
    // metric (style.js). spotId: the metric a rail row or legend entry points at; the other lines dim.
    // hotSeries: the line under the pointer on the chart, drawn one step thicker.
    const LS_STYLES = "constellation.chart.styles.v1";
    state.styles = cleanStyles(loadJSON(LS_STYLES, {}));
    function persistStyles() { saveJSON(LS_STYLES, state.styles); }
    let lineLooks = {}, spotId = null, hotSeries = null;
    // Pre-sleep gap flags in intraday windows: one flat lane segment per gap, as wide as the gap.
    let spanBars = [];
    function metricById(id) { return METRICS.find(m => m.id === id); }
    // Which derived flags the chart shows. Context flags (heat, pressure) and diagnostic flags (about the
    // data) each have their own toggle; warn and bad flags follow the Flags toggle alone.
    function flagShown(f) {
      return !(f.level === "ctx" && !state.showCtx) && !(f.level === "diag" && !state.showDiag);
    }
    function resolveLooks() {
      lineLooks = resolveStyles([...state.active].filter(metricById), id => metricById(id).color, state.styles, state.source);
      return lineLooks;
    }
    // Applies every drawn line's look in place. Nothing is rebuilt, so the zoom and scroll position stay.
    function paintLines() {
      const spot = spotId && seriesMap[spotId] ? spotId : null;
      const wide = (w, on) => Math.min(4, w + (on ? 1 : 0));
      Object.keys(seriesMap).forEach(id => {
        const s = seriesMap[id], v = lineLooks[id];
        if (!v) return;
        s.applyOptions({ color: !spot || spot === id ? v.color : fadeColor(v.color, 0.2), lineStyle: v.style,
          lineWidth: wide(v.width, spot === id || hotSeries === s) });
      });
      studySeries.forEach(s => {
        const v = seriesLabel.get(s);
        if (!v) return;
        s.applyOptions({ color: !spot || spot === state.source ? v.color : fadeColor(v.color, 0.2), lineWidth: wide(v.width, hotSeries === s) });
      });
    }

    function ensureChart() {
      if (chart) return;
      const el = document.getElementById("chart");
      chart = LightweightCharts.createChart(el, {
        layout: { background: { color: "#10100e" }, textColor: "#9c9488", fontFamily: "IBM Plex Sans, sans-serif" },
        grid: { vertLines: { color: "#322f27" }, horzLines: { color: "#322f27" } },
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        rightPriceScale: { borderColor: "#322f27" },
        leftPriceScale: { visible: true, borderColor: "#322f27" },
        timeScale: { borderColor: "#322f27", timeVisible: true, secondsVisible: false },
        handleScroll: { mouseWheel: true, pressedMouseMove: true },
        handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true }
      });
      const ro = new ResizeObserver(() => {
        chart.applyOptions({ width: el.clientWidth, height: el.clientHeight });
        // A new size keeps the window on screen; the library would keep the bar spacing instead.
        // It takes the new width on its next frame, so the window is set again after that.
        requestAnimationFrame(() => {
          if (Object.keys(seriesMap).length || studySeries.length) { try { chart.timeScale().setVisibleRange(visibleWindow()); } catch {} }
        });
      });
      ro.observe(el);
      watchView(el);
      chart.subscribeClick(param => {
        if (param.time == null) return;
        state.selDate = ymdFromUnix(Number(param.time));
        renderOps();
      });
      chart.subscribeCrosshairMove(param => {
        hoverTip(param);
        const t = param.time;
        if (t == null) { updateReadout(); return; }
        // Each bit is HTML: a metric's bit starts with a swatch in its line colour. The text is as before.
        const bits = [];
        const d = typeof t === "number" ? ymdFromUnix(t) : String(t);
        bits.push(esc(typeof t === "number" ? new Date(t * 1000).toISOString().replace("T", " ").slice(0, 16) + " ET" : d));
        METRICS.forEach(m => {
          if (!state.active.has(m.id) || !seriesMap[m.id]) return;
          const v = param.seriesData.get(seriesMap[m.id]);
          const u = displayUnit(m);
          if (v && v.value != null) bits.push(`<i style="background:${(lineLooks[m.id] || m).color}"></i>` + esc(m.label + " " + (state.scale === "raw" ? fmtv(m.id, v.value) + (u ? " " + u : "") : Number(v.value).toFixed(2) + (state.scale === "z" ? "z" : ""))));
        });
        const night = nightByDate[d];
        if (night) {
          bits.push(esc("night " + (night.sleep_h ?? "—") + "h"));
          if (night.hrv_true_high) bits.push(esc("HRV ≥55 ms (heuristic)"));
        }
        ((DX.flags || {})[d] || []).forEach(f => { if (flagShown(f)) bits.push(esc("⚑ " + f.text)); });
        document.getElementById("readout").innerHTML = "<span>" + bits.join("  ·  ") + "</span>";
      });
    }

    function clearSeries() {
      Object.values(seriesMap).forEach(s => { try { chart.removeSeries(s); } catch {} });
      studySeries.forEach(s => { try { chart.removeSeries(s); } catch {} });
      if (markerLane) { try { chart.removeSeries(markerLane); } catch {} }
      spanBars.forEach(s => { try { chart.removeSeries(s); } catch {} });
      seriesMap = {};
      studySeries = [];
      markerLane = null;
      spanBars = [];
      hotSeries = null;
      seriesLabel.clear();
    }

    function addLine(color, scale, width, style, opts) {
      return chart.addLineSeries({
        color,
        lineWidth: width || 2,
        priceScaleId: scale,
        lastValueVisible: true,
        priceLineVisible: false,
        crosshairMarkerVisible: true,
        lineStyle: style || 0,
        ...(opts || {})
      });
    }

    const seriesLabel = new Map();
    function line(color, scale, data, style, width, opts) {
      if (!data || !data.length) return null;
      const { label, unit, group, ...rest } = opts || {};
      const s = addLine(color, scale, width || 1, style, Object.assign({ lastValueVisible: false, crosshairMarkerVisible: false }, rest));
      s.setData(data);
      studySeries.push(s);
      // group: the study this line belongs to. The legend shows one entry per study (a band has several lines).
      if (label) seriesLabel.set(s, { label, unit: unit || "", color, style: style || 0, width: width || 1, group: group || label });
      return s;
    }

    // Source-not-drawn notice in the idle readout. Only touches #readout when the notice
    // appears or clears, so the frozen last-crosshair values (base behaviour) survive.
    let readoutNotice = false;
    function sourceHasData(m, from, to) {
      if (!m) return false;
      if (m.src === "intra" && !intraDrawable()) return false;
      return pointsFor(m, from, to).length > 0;
    }
    function updateReadout() {
      const el = document.getElementById("readout");
      if (!el) return;
      const src = METRICS.find(m => m.id === state.source);
      const { from, to } = visibleWindow();
      const missing = !!(src && !sourceHasData(src, from, to));
      // Studies run on the Source even when it is not plotted, so a cleared chart can still show them.
      const none = !state.active.size ? "No metrics selected." + (studySeries.length && src
        ? ` The studies still follow the Source (${src.label}).` : " Pick metrics in the left rail.") : "";
      // Intraday lines of a long range are fetched: say so while that runs, and when it failed.
      const long = longState();
      const wait = long === "loading" ? "Loading intraday samples for this range\u2026"
        : long === "error" ? `Intraday samples for this range are unavailable (${longErrorText()}).` : "";
      if (wait) el.textContent = wait;
      else if (none) el.textContent = none;
      else if (missing) el.textContent = `Source ${src.label} has no points in this window \u2014 studies off.`;
      else if (readoutNotice) el.textContent = "Crosshair a point.";
      readoutNotice = !!wait || !!none || missing;
    }

    function rebuildChart() {
      if (!window.LightweightCharts) {
        document.getElementById("readout").textContent = "Chart library failed to load.";
        return;
      }
      ensureChart();
      clearSeries();
      unitScales = {};
      lastStats = null;
      const { from, to } = visibleWindow();
      // Lines, studies and markers are drawn a span beyond the window on both sides, so a drag shows data
      // at once. Scales, statistics and change points are still those of the window itself.
      const drawn = loadWindow();
      const intraOn = useIntra();
      const src = METRICS.find(m => m.id === state.source);
      const toDisplay = (m, arr) => state.scale === "raw" && tempKind(m)
        ? arr.map(p => ({ time: p.time, value: displayValue(m, p.value) }))
        : arr;
      const looks = resolveLooks();
      // Studies read history before the window so they are warm at the left edge.
      const warmN = Math.max(state.studies.sma ? state.smaN : 0, state.studies.ema ? state.emaN * 3 : 0,
        state.studies.bb ? state.bbN : 0, (state.studies.minmax || state.studies.median) ? state.winN : 0,
        state.studies.base ? state.baseN : 0);
      // On a long range the served page loads the intraday lines for the window, warm-up included, and
      // comes back here when they have arrived.
      ensureLongIntra(from - warmN * stepSec(), to,
        METRICS.filter(m => m.src === "intra" && (state.active.has(m.id) || (src && m.id === src.id))));
      METRICS.forEach(m => {
        if (!state.active.has(m.id)) return;
        if (m.src === "intra" && !intraDrawable()) return;
        const raw = pointsFor(m, from, to);
        if (raw.length < 1) return;
        const f = makeTransform(raw);
        if (!f) return;
        const s = addLine(looks[m.id].color, scaleFor(displayUnit(m)), looks[m.id].width, looks[m.id].style);
        const data = toDisplay(m, pointsFor(m, drawn.from, drawn.to).map(p => ({ time: p.time, value: f(p.value) })));
        // An intraday line stops where samples are missing instead of bridging the hole.
        s.setData(m.src === "intra" ? intraLine(m, data) : data);
        seriesMap[m.id] = s;
      });
      chart.applyOptions({ leftPriceScale: { visible: Object.values(unitScales).includes("left") } });
      const marks = [];
      const host = (src && seriesMap[src.id]) || Object.values(seriesMap)[0];
      // Studies run on the Source series whether or not it is plotted (TA on a hidden metric
      // is a feature); they only need data in the window on a range that carries it.
      // No transform (see makeTransform) means the scale is undefined for the Source in this window: no studies.
      const visible = src && sourceHasData(src, from, to) ? pointsFor(src, from, to) : [];
      const f = visible.length ? makeTransform(visible) : null;
      if (f) {
        const pts = pointsFor(src, drawn.from - warmN * stepSec(), drawn.to).map(p => ({ time: p.time, value: f(p.value) }));
        const clip = arr => arr.filter(p => p.time >= drawn.from);
        const show = arr => studyLine(src, toDisplay(src, clip(arr)));
        const srcUnit = displayUnit(src);
        const sc = scaleFor(srcUnit);
        const dg = state.scale === "raw" ? ((DEF_BY[src.id] || {}).digits ?? 1) : 2;
        // Hover-tooltip labels for study lines: "<study> · <source>" in the source's unit. `group` names the
        // study in the legend where it draws more than one line.
        const L = (label, group, extra) => Object.assign({ label: label + " \u00b7 " + src.label, unit: srcUnit, group: group || label }, extra || {});
        if (state.studies.sma) line("#e8c07a", sc, show(sma(pts, state.smaN)), 0, 2, L("SMA " + state.smaN));
        if (state.studies.ema) line("#9aaa62", sc, show(ema(pts, state.emaN)), 0, 2, L("EMA " + state.emaN));
        if (state.studies.bb) {
          const mid = rolling(pts, state.bbN, mean), sd = rolling(pts, state.bbN, stdev);
          line("#6e685e", sc, show(mid.map((p, i) => ({ time: p.time, value: p.value + state.bbK * sd[i].value }))), 1, 1, L("BB " + state.bbN + " upper", "BB " + state.bbN));
          line("#6e685e", sc, show(mid.map((p, i) => ({ time: p.time, value: p.value - state.bbK * sd[i].value }))), 1, 1, L("BB " + state.bbN + " lower", "BB " + state.bbN));
          line("#9c9488", sc, show(mid), 2, 1, L("BB " + state.bbN + " mid", "BB " + state.bbN));
        }
        if (state.studies.minmax) {
          line("#c45c52", sc, show(rolling(pts, state.winN, q => Math.max(...q))), 1, 1, L("High " + state.winN, "H/L " + state.winN));
          line("#7d9a64", sc, show(rolling(pts, state.winN, q => Math.min(...q))), 1, 1, L("Low " + state.winN, "H/L " + state.winN));
        }
        if (state.studies.median) line("#8b9bb8", sc, show(rolling(pts, state.winN, median)), 2, 2, L("Median " + state.winN));
        if (state.studies.base) {
          const b = baselineBand(pts, state.baseN, state.baseK);
          line("#5f7f74", sc, show(b.up), 3, 1, L("Base " + state.baseN + "d upper", "Base " + state.baseN + "d"));
          line("#5f7f74", sc, show(b.lo), 3, 1, L("Base " + state.baseN + "d lower", "Base " + state.baseN + "d"));
          line("#6aa89a", sc, show(b.mid), 2, 1, L("Base " + state.baseN + "d median", "Base " + state.baseN + "d"));
          const better = (DEF_BY[src.id] || {}).better;
          const longWin = (to - from) > 400 * 86400;
          b.out.filter(o => o.time >= drawn.from).forEach(o => {
            const bad = (better === "up" && o.z < 0) || (better === "down" && o.z > 0);
            // Multi-year windows keep only wrong-direction excursions beyond k+1, otherwise the band drowns in dots.
            if (longWin && !(bad && Math.abs(o.z) > state.baseK + 1)) return;
            marks.push({ time: o.time, position: o.z > 0 ? "aboveBar" : "belowBar", color: bad ? "#c4a05a" : "#6e685e", shape: "circle", size: 0.5 });
          });
        }
        if (state.studies.cp) {
          const vis = pts.filter(p => p.time >= from && p.time <= to);
          const cps = binseg(vis.map(p => p.value), state.cpMin, 6);
          const bounds = [0, ...cps, vis.length];
          const step = [];
          for (let i = 0; i + 1 < bounds.length; i++) {
            const seg = vis.slice(bounds[i], bounds[i + 1]);
            const mu = mean(seg.map(p => p.value));
            seg.forEach(p => step.push({ time: p.time, value: mu }));
            if (i > 0) {
              const prev = mean(vis.slice(bounds[i - 1], bounds[i]).map(p => p.value));
              const diff = state.scale === "raw" ? displaySpread(src, mu - prev) : (mu - prev);
              const t = vis[bounds[i]].time;
              const nearEra = !intraOn && ERAS.some(e => Math.abs(dayUnix(e.date) - t) <= 14 * 86400);
              marks.push({ time: t, position: "aboveBar", color: nearEra ? "#6e685e" : "#e8c07a", shape: "arrowDown",
                text: "Δ" + (diff >= 0 ? "+" : "") + diff.toFixed(dg) + (nearEra ? " era?" : "") });
            }
          }
          line("#e8c07a", sc, studyLine(src, toDisplay(src, step)), 0, 2, L("CP segment mean", "CP", { lineType: 1 }));
        }
        lastStats = windowStats(visible, from, to);
        if (state.scale === "z" && seriesMap[src.id]) {
          [0, -2, 2].forEach(p => seriesMap[src.id].createPriceLine({ price: p, color: p ? "#4a463c" : "#6e685e", lineWidth: 1, lineStyle: 2, axisLabelVisible: false, title: "" }));
        }
      }
      // Date markers (era changes, flags, logged events) are drawn on their own dates: on the host line
      // where it has a point that day, otherwise on the bottom marker lane. Change-point markers stay on the
      // Source series: they sit on its points.
      const laneMarks = [];
      const spans = [];  // gap flags in intraday windows: {from, to, level, id, night} in axis time
      const showText = to - from <= 100 * 86400;
      if (!intraOn) {
        ERAS.forEach(e => {
          const t = dayUnix(e.date);
          if (t >= drawn.from && t <= drawn.to) laneMarks.push({ time: t, position: "belowBar", color: "#9c9488", shape: "square", text: e.short });
        });
        if (state.showFlags) {
          const longWin = to - from > 400 * 86400;
          Object.entries(DX.flags || {}).forEach(([d, fl]) => {
            const t = dayUnix(d);
            if (t < drawn.from || t > drawn.to) return;
            fl.forEach(f => {
              if (!flagShown(f)) return;
              // multi-year: only "bad" flags and context; zoom in for warn and diagnostic
              if (longWin && (f.level === "warn" || f.level === "diag")) return;
              laneMarks.push({ time: t, position: "aboveBar",
                shape: f.level === "ctx" ? "circle" : f.level === "diag" ? "square" : "arrowDown",
                color: f.level === "bad" ? "#c45c52" : f.level === "warn" ? "#c4a05a" : f.level === "diag" ? "#6f93ad" : "#6e685e",
                text: showText ? f.id : "" });
            });
          });
        }
      } else if (state.showFlags) {
        // Intraday keeps the flags in place: one about a stretch of the evening (a pre-sleep gap)
        // draws as a bar covering it, on the evening the night's pre-sleep window sat; a day-level one
        // keeps a marker on the night's day bucket. Era changes stay on the daily view, whose scale
        // they belong to.
        Object.entries(DX.flags || {}).forEach(([d, fl]) => {
          const night = nightByDate[d];
          fl.forEach(f => {
            if (!flagShown(f)) return;
            if (f.gaps && f.gaps.length && night) {
              const eve = ChartMarkers.eveningYmd(night.start_ts, night.timezone_offset_hours);
              f.gaps.forEach(g => {
                const s = { from: ChartMarkers.wallUnix(eve, g.from), to: ChartMarkers.wallUnix(eve, g.to),
                  level: f.level, id: f.id, night: d };
                if (s.to < s.from) s.to += 86400;  // a gap across midnight
                if (s.to >= drawn.from && s.from <= drawn.to) spans.push(s);
              });
            } else {
              const t = dayUnix(d);
              if (t < drawn.from || t > drawn.to) return;
              laneMarks.push({ time: t, position: "aboveBar",
                shape: f.level === "ctx" ? "circle" : f.level === "diag" ? "square" : "arrowDown",
                color: f.level === "bad" ? "#c45c52" : f.level === "warn" ? "#c4a05a" : f.level === "diag" ? "#6f93ad" : "#6e685e",
                text: showText ? f.id : "" });
            }
          });
        });
      }
      // Chart markers are confirmed-only: unconfirmed assistant drafts never plot. Intraday event times snap
      // to the sample bucket so the lane adds no extra time slots. Labels hide on spans over 100 days, as
      // flag labels do; zoom in to read them.
      events.filter(eventIsConfirmed).forEach(e => {
        if (!e.local_date) return;
        const t = intraOn && e.ts_utc
          ? ChartMarkers.snapTime(etShift(Math.floor(new Date(e.ts_utc).getTime() / 1000)), stepSec())
          : dayUnix(e.local_date);
        if (t < drawn.from || t > drawn.to) return;
        laneMarks.push({ time: t, position: "aboveBar", color: "#9aaa62", shape: "circle", text: showText ? e.kind : "" });
      });
      window.__markCount = marks.length + laneMarks.length;
      window.__spans = spans;
      // Date markers stay anchored on the host line where it has a point at that date (or intraday bucket);
      // the rest, before it starts or in its gaps, go to the bottom lane at their own date.
      const { anchored, offLine } = ChartMarkers.split(laneMarks, host ? host.data().map(p => p.time) : []);
      marks.push(...anchored);
      if (host && marks.length) {
        marks.sort((a, b) => a.time - b.time);
        try { host.setMarkers(marks.slice(-400)); } catch (err) { console.warn("markers", err); }
      }
      if (offLine.length || spans.length) {
        const lane = ChartMarkers.lane(offLine, 400);
        markerLane = chart.addLineSeries({ priceScaleId: "markers", lineVisible: false, lastValueVisible: false,
          priceLineVisible: false, crosshairMarkerVisible: false });
        chart.priceScale("markers").applyOptions({ visible: false, scaleMargins: { top: 0.86, bottom: 0.06 } });
        markerLane.setData(lane.data);
        try { markerLane.setMarkers(lane.markers); } catch (err) { console.warn("markers", err); }
        // A pre-sleep gap covers a stretch of the evening: one flat segment on the marker lane's scale,
        // as wide as the gap, coloured by its flag's level.
        spanBars = spans.map(s => {
          const bar = chart.addLineSeries({ priceScaleId: "markers", lineWidth: 8,
            color: s.level === "bad" ? "rgba(196,92,82,.8)" : s.level === "warn" ? "rgba(196,160,90,.7)" : s.level === "diag" ? "rgba(111,147,173,.7)" : "rgba(110,104,94,.7)",
            lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, pointMarkersVisible: false });
          bar.setData([{ time: s.from, value: 0 }, { time: s.to, value: 0 }]);
          return bar;
        });
      }
      try {
        chart.timeScale().setVisibleRange({ from, to });
      } catch {
        chart.timeScale().fitContent();
      }
      if (spotId) paintLines();
      renderLegend();
      refreshSwatches();
      renderDef();
      updateReadout();
    }

