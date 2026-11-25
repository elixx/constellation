    function dayUnix(ymd) {
      const [y, m, d] = ymd.split("-").map(Number);
      return Math.floor(Date.UTC(y, m - 1, d, 12, 0, 0) / 1000);
    }
    function ymdFromUnix(t) {
      const d = new Date(t * 1000);
      const z = n => String(n).padStart(2, "0");
      return d.getUTCFullYear() + "-" + z(d.getUTCMonth() + 1) + "-" + z(d.getUTCDate());
    }

    const nightByDate = {};
    const dailyMaps = {};
    (DATA.nights || []).forEach(n => { nightByDate[n.calendar_date] = n; });

    function setMap(id, date, val) {
      if (val == null || Number.isNaN(Number(val))) return;
      (dailyMaps[id] || (dailyMaps[id] = {}))[date] = Number(val);
    }
    (DATA.nights || []).forEach(n => {
      setMap("hrv", n.calendar_date, n.hrv_ms);
      setMap("hrv_base", n.calendar_date, n.hrv_baseline_21d);
      setMap("deep", n.calendar_date, n.deep_min);
      setMap("rem", n.calendar_date, n.rem_min);
      setMap("rhr", n.calendar_date, n.rhr);
      setMap("sleep_h", n.calendar_date, n.sleep_h);
      setMap("awake", n.calendar_date, n.awake_min);
      setMap("sleep_stress", n.calendar_date, n.avg_sleep_stress);
      setMap("score", n.calendar_date, n.sleep_score);
    });
    Object.entries(DATA.daily || {}).forEach(([k, obj]) => {
      if (k === "steps") {
        Object.entries(obj).forEach(([d, v]) => setMap("steps", d, v));
      } else {
        Object.entries(obj).forEach(([d, rec]) => {
          if (k === "stress") setMap("day_stress", d, rec.avg);
          if (k === "hr") setMap("day_hr", d, rec.avg);
          if (k === "body_battery") setMap("bb", d, rec.avg);
        });
      }
    });
    Object.entries(DATA.agent || {}).forEach(([d, h]) => {
      setMap("agent_tok", d, h.tokens || ((h.input_tok || 0) + (h.output_tok || 0)));
      setMap("agent_msg", d, h.messages);
    });

    function eventValue(e, key) {
      if (key === "caffeine_mg" && e.kind === "caffeine") return numGuard(e.payload.mg);
      if (key === "hydration_ml" && e.kind === "hydration") return numGuard(e.payload.ml);
      if (key === "indoor_c" && e.kind === "environment") return numGuard(e.payload.temp_c);
      if (key === "symptom.spasticity" && e.kind === "symptom") return numGuard(e.payload.spasticity);
      if (e.extra && e.extra[key] != null) return numGuard(e.extra[key]);
      return null;
    }
    function rebuildEventMaps() {
      ["caffeine", "hydration", "indoor_c", "symptom_spasm"].forEach(id => { dailyMaps[id] = {}; });
      const sums = { caffeine: {}, hydration: {} };
      const last = { indoor_c: {}, symptom_spasm: {} };
      // Numeric series are confirmed-only: unconfirmed assistant drafts never feed the chart.
      events.filter(eventIsConfirmed).forEach(e => {
        const d = e.local_date;
        const c = eventValue(e, "caffeine_mg");
        const h = eventValue(e, "hydration_ml");
        const t = eventValue(e, "indoor_c");
        const s = eventValue(e, "symptom.spasticity");
        if (c != null && !Number.isNaN(c)) sums.caffeine[d] = (sums.caffeine[d] || 0) + c;
        if (h != null && !Number.isNaN(h)) sums.hydration[d] = (sums.hydration[d] || 0) + h;
        if (t != null && !Number.isNaN(t)) last.indoor_c[d] = t;
        if (s != null && !Number.isNaN(s)) last.symptom_spasm[d] = s;
      });
      Object.entries(sums.caffeine).forEach(([d, v]) => setMap("caffeine", d, v));
      Object.entries(sums.hydration).forEach(([d, v]) => setMap("hydration", d, v));
      Object.entries(last.indoor_c).forEach(([d, v]) => setMap("indoor_c", d, v));
      Object.entries(last.symptom_spasm).forEach(([d, v]) => setMap("symptom_spasm", d, v));
    }
    rebuildEventMaps();

    // Intraday samples arrive as UTC epochs; plot them on America/New_York wall-clock time (DST-aware).
    // The fall-back hour repeats on the wall clock, so samples landing on the same shifted time are averaged
    // (the chart needs strictly ascending times; the 01:00–02:00 hour on that night is a 2-sample mean).
    Object.keys(DATA.intra || {}).forEach(k => {
      const acc = new Map();
      (DATA.intra[k] || []).forEach(p => {
        const t = etShift(p.t), a = acc.get(t);
        if (a) { a.s += p.v; a.n++; } else acc.set(t, { s: p.v, n: 1 });
      });
      DATA.intra[k] = [...acc.entries()].sort((x, y) => x[0] - y[0]).map(([t, a]) => ({ t, v: a.s / a.n }));
    });

    const DX = DERIVED || { defs: [], daily: {}, flags: {}, findings: [], conventions: {} };
    const XPAL = ["#d08a3a", "#6aa89a", "#8b9bb8", "#c4a05a", "#7d9a64", "#c45c52", "#a67c52", "#9aaa62", "#b48ead", "#6d7a9a"];
    const ALIAS = { rhr: "rhr", steps: "steps" };
    const DEF_BY = {};
    METRICS.push({ id: "steps_i", label: "Steps (15m)", unit: "steps", group: "Intraday", color: "#7d9a64", src: "intra", key: "steps" });
    METRICS.forEach(m => { DEF_BY[m.id] = { id: m.id, label: m.label, unit: m.unit, group: m.group, method: RAW_NOTES[m.id] || "", tip: RAW_NOTES[m.id] || "", cite: "", digits: 1 }; });
    (DX.defs || []).forEach((d, i) => {
      if (!d.coverage || !d.coverage.n) return;
      const alias = ALIAS[d.id];
      if (alias && dailyMaps[alias]) {
        DEF_BY[alias] = Object.assign({}, d, { id: alias, label: DEF_BY[alias].label, method: (RAW_NOTES[alias] || "") + " Derived definition: " + d.method });
        return;
      }
      const id = "x_" + d.id;
      METRICS.push({ id, label: d.label, unit: d.unit, group: d.group, color: XPAL[i % XPAL.length], src: "derived", key: d.id });
      // src marker: on older snapshots (no d.source) the inspector still identifies this as derived
      DEF_BY[id] = Object.assign({ id, src: "derived" }, d);
      Object.entries((DX.daily || {})[d.id] || {}).forEach(([dt, v]) => setMap(id, dt, v));
    });
    const ERAS = [];
    {
      const cov = id => (((DX.defs || []).find(d => d.id === id) || {}).coverage) || {};
      if (cov("resp_rate").min) ERAS.push({ date: cov("resp_rate").min, short: "device Δ",
        text: "Respiration and sleep-stress series begin here, which points to a device/firmware change. Level shifts at this boundary are instrument effects, not physiology." });
      if (cov("ln_rmssd").min) ERAS.push({ date: cov("ln_rmssd").min, short: "watch",
        text: "Watch era begins: nightly HRV, intraday HR/stress/BB/SpO2 and real steps exist only from here." });
    }

    // Sidebar era consolidation: raw-intraday series — and everything derived from them —
    // exist only from the watch era onward (Garmin ages raw samples off its servers after a few
    // months, while nightly/daily summaries persist for years). Metrics whose own first data
    // point falls inside the watch era keep their nominal group but carry a small clock glyph
    // in the rail row, marking them as watch-era-only next to the complete series.
    // Logged-event groups never get the glyph: their short history is logging, not Garmin roll-off.
    const WATCH_ERA = ERAS.find(e => e.short === "watch") || null;
    const watchEraTs = WATCH_ERA ? dayUnix(WATCH_ERA.date) : null;
    const NON_GARMIN_GROUPS = new Set(["Agent", "Events", "Noise", "Environment"]);
    const FIRST_TS = new Map();
    function firstDataTs(m) {
      if (FIRST_TS.has(m.id)) return FIRST_TS.get(m.id);
      let t = null;
      const dm = dailyMaps[m.id];
      if (dm) { const k = Object.keys(dm).sort()[0]; if (k) t = dayUnix(k); }
      if (t == null && m.src === "intra") {
        const a = (DATA.intra || {})[m.key];
        if (a && a.length) t = dayUnix(ymdFromUnix(a[0].t));  // date grain, so DST/wall shifts cannot flip the era
      }
      FIRST_TS.set(m.id, t);
      return t;
    }
    function eraLimited(m) {
      if (watchEraTs == null || m.group === "Intraday" || NON_GARMIN_GROUPS.has(m.group)) return false;
      const f = firstDataTs(m);
      return f != null && f >= watchEraTs;
    }
    if (typeof window !== "undefined") window.__era = {
      boundaryYmd: WATCH_ERA ? WATCH_ERA.date : null,
      nonGarminGroups: [...NON_GARMIN_GROUPS],
      limited: eraLimited,
    };

    function dataEnd() {
      const intra = DATA.intra || {};
      let max = 0;
      Object.values(intra).forEach(arr => {
        if (arr && arr.length) max = Math.max(max, arr[arr.length - 1].t);
      });
      const nights = DATA.nights || [];
      if (nights.length) max = Math.max(max, dayUnix(nights[nights.length - 1].calendar_date) + 12 * 3600);
      return max || Math.floor(Date.now() / 1000);
    }
    function dataStart() {
      const nights = DATA.nights || [];
      return nights.length ? dayUnix(nights[0].calendar_date) : dataEnd() - 365 * 86400;
    }
    // The window on screen. A drag or zoom on the chart sets state.view (view.js). It holds while the
    // range it was made under is still the selected one, so choosing a range in code gives that preset.
    function visibleWindow() {
      const v = state.view;
      return v && v.range === state.range ? { from: v.from, to: v.to } : presetWindow();
    }
    function presetWindow() {
      const r = RANGES.find(x => x.id === state.range);
      const start = dataStart();
      const end = dataEnd();

      // ALL semantics: range is "ALL" or !r || !r.sec
      // Full history: must cover dataStart() to dataEnd(), never truncated by date selection or 90-day fallback!
      if (!r || !r.sec) {
        return { from: start, to: end };
      }

      // Explicit navigation deep link centering (dedicated state: state.navDate)
      // Ordinary point selection (state.selDate without navDate) does NOT alter plotted window
      if (state.navDate && /^\d{4}-\d{2}-\d{2}$/.test(state.navDate)) {
        const navT = dayUnix(state.navDate);
        if (Number.isFinite(navT)) {
          const sec = r.sec;
          const half = Math.floor(sec / 2);
          let from = Math.max(start, navT - half);
          let to = Math.min(end, from + sec);
          if (to === end) {
            from = Math.max(start, to - sec);
          }
          if (from === start) {
            to = Math.min(end, from + sec);
          }
          return { from, to };
        }
      }

      return { from: Math.max(start, end - r.sec), to: end };
    }
    // Short mode: the window spans at most 8 days (4H, 1D and 7D, and any window zoomed in that far).
    // Intraday samples at the interval buttons' grain, and everything else that differs between the short
    // and the long ranges, follow the span on screen.
    function useIntra() {
      const w = visibleWindow();
      return w.to - w.from <= 8 * 86400;
    }

    function resample(arr, bucket) {
      if (!arr || !arr.length) return [];
      if (!bucket || bucket <= 300) return arr.map(p => ({ time: p.t, value: p.v }));
      const acc = {}, n = {};
      arr.forEach(p => {
        const t = p.t - (p.t % bucket);
        acc[t] = (acc[t] || 0) + p.v;
        n[t] = (n[t] || 0) + 1;
      });
      return Object.keys(acc).map(Number).sort((a, b) => a - b).map(t => ({ time: t, value: acc[t] / n[t] }));
    }

    function pointsFor(metric, from, to) {
      // Intraday metrics (intraday.js). A short window inside the embedded week is drawn from that
      // week. Any other window comes from what the served page loaded from the store (longWant is set):
      // 5-minute samples on a short window, put through the same interval as the embedded ones, and
      // buckets of the span's width on a month and longer. A static page has the embedded week only.
      const stored = typeof longWant !== "undefined" && !!longWant;
      if (metric.src === "intra" && useIntra() && !stored) {
        const raw = (DATA.intra || {})[metric.key] || [];
        return resample(raw, state.interval).filter(p => p.time >= from && p.time <= to);
      }
      if (metric.src === "intra") {
        const pts = stored && typeof longPoints === "function" ? longPoints(metric, from, to) : [];
        return useIntra() ? resample(pts.map(p => ({ t: p.time, v: p.value })), state.interval) : pts;
      }
      const map = dailyMaps[metric.id] || {};
      const out = [];
      Object.entries(map).forEach(([d, v]) => {
        const t = dayUnix(d);
        if (t >= from - 43200 && t <= to + 43200) out.push({ time: t, value: v });
      });
      out.sort((a, b) => a.time - b.time);
      return out;
    }

    if (typeof window !== "undefined") {
      window.visibleWindow = visibleWindow;
      window.dataStart = dataStart;
      window.dataEnd = dataEnd;
      window.dayUnix = dayUnix;
    }
    if (typeof globalThis !== "undefined") {
      globalThis.visibleWindow = visibleWindow;
      globalThis.dataStart = dataStart;
      globalThis.dataEnd = dataEnd;
      globalThis.dayUnix = dayUnix;
    }

