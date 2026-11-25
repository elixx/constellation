// Served chart page: run by verify_served.py against the API, not file://.
// A drag across the chart pane, from and to given in pixels from the pane's left edge
// (a negative number counts from its right edge); dragging right moves back in time.
const DRAG = (a, b) => `(() => { const r = document.getElementById('chart').getBoundingClientRect(); let leftW = 0; try { leftW = chart.priceScale('left').width(); } catch {} const pw = chart.timeScale().width(), at = v => r.left + leftW + (v < 0 ? pw + v : v), y = r.top + r.height / 2; return { from: { x: at(${a}), y }, to: { x: at(${b}), y } }; })()`;
const ASKED = "performance.getEntriesByType('resource').filter(e => e.name.includes('/api/intraday'))";
const TAG = "(document.querySelector('#legend [data-row=\"hr\"] .lg-res') || {}).textContent || null";

export default [
  {
    label: "page data came from the API, the library loaded as an asset, and the chart drew",
    until: () => document.documentElement.dataset.ready === "1" && typeof LightweightCharts === "object" && !!document.querySelector("#chart canvas"),
    timeout: 30000,
  },
  {
    label: "intraday is the store window (8 days), not an embedded export",
    eval: () => window.CONSTELLATION_SERVED === true && DATA.intra_window.source === "store" && DATA.intra.heart_rate.length > 1000 && DATA.intra.steps.length > 100,
    expect: true,
  },
  {
    // Lightweight Charts draws a series' markers on that series' own data points, so a marker dated
    // before the series starts, or in one of its gaps, used to be drawn on another date. Markers on a date
    // the Source series has a point for stay anchored on its line; only the others go to the bottom lane.
    // Synthetic events only (swapped in, then the page's own events are restored); no personal values are read.
    label: "markers sit on their own dates, anchored on the Source line where it has a point, else on the bottom lane",
    eval: () => {
      const saved = { range: state.range, source: state.source, active: new Set(state.active), navDate: state.navDate,
        showFlags: state.showFlags, interval: state.interval };
      const savedEvents = events;
      const lane = () => (typeof markerLane !== "undefined" && markerLane) || null;
      const carriers = () => [seriesMap[state.source], lane()].filter(Boolean);
      const misplaced = () => {
        const bad = [];
        carriers().forEach(s => { const times = new Set(s.data().map(p => p.time)); s.markers().forEach(m => { if (!times.has(m.time)) bad.push(m.text || m.shape); }); });
        return bad.length;
      };
      // An event marker (green circle) at time t with label `text` on series s. Labels hide on 1Y (over 100 days) and show on 7D.
      const has = (s, text, t) => !!s && s.markers().some(m => m.shape === "circle" && m.color === "#9aaa62" && m.time === t && m.text === text);
      const ev = (id, localDate, kind, tsUtc) => ({ id: "t39-" + id, kind, local_date: localDate, ts_utc: tsUtc || null, source: "manual", status: "confirmed" });
      try {
        state.navDate = null; state.showFlags = true;
        state.range = "1Y"; state.active = new Set(["hrv"]); state.source = "hrv"; events = []; rebuildChart();
        const hd = seriesMap.hrv.data().map(p => p.time), have = new Set(hd);
        let gap = null;
        for (let t = hd[0] + 86400; t < hd[hd.length - 1] && gap == null; t += 86400) if (!have.has(t)) gap = t;
        const before = hd[0] - 20 * 86400, on = hd[3];
        events = [ev("before", ymdFromUnix(before), "t39before"), ev("on", ymdFromUnix(on), "t39on")]
          .concat(gap ? [ev("gap", ymdFromUnix(gap), "t39gap")] : []);
        rebuildChart();
        const daily = { misplaced: misplaced(), anchoredOnLine: has(seriesMap.hrv, "", on) && !has(lane(), "", on),
          offLineOnLane: has(lane(), "", before) && (gap == null || has(lane(), "", gap)) && !has(seriesMap.hrv, "", before) };
        state.range = "7D"; state.interval = 900; state.active = new Set(["hr"]); state.source = "hr"; events = []; rebuildChart();
        const id = seriesMap.hr.data().map(p => p.time), bucket = id[Math.floor(id.length / 2)], wall = bucket + 7 * 60;
        const tsUtc = new Date((wall - etOffset(wall) * 3600) * 1000).toISOString();
        events = [ev("intra", ymdFromUnix(wall), "t39intra", tsUtc)]; rebuildChart();
        const intra = { misplaced: misplaced(), anchoredOnLine: has(seriesMap.hr, "t39intra", bucket) };
        return { daily, intra };
      } finally {
        events = savedEvents;
        Object.assign(state, saved);
        rebuildChart();
      }
    },
    expect: { daily: { misplaced: 0, anchoredOnLine: true, offLineOnLane: true }, intra: { misplaced: 0, anchoredOnLine: true } },
  },
  {
    // On a month and longer the served page loads the intraday lines for the window from the store,
    // at a bucket that follows the span. Heart rate and Stress are real store data; only shapes are checked.
    label: "long range: 1M asks the store for Heart rate and Stress (the lines are not there yet)",
    eval: () => { window.__keep54 = { range: state.range, interval: state.interval, active: new Set(state.active), source: state.source, studies: Object.assign({}, state.studies), smaN: state.smaN, scale: state.scale }; state.range = '7D'; state.scale = 'raw'; state.active = new Set(['hr', 'stress']); state.source = 'hr'; Object.keys(state.studies).forEach(k => state.studies[k] = false); state.studies.sma = true; state.smaN = 21; render(); const on7d = Object.keys(seriesMap).sort(); document.querySelector('[data-range="1M"]').click(); return { on7d, state: longState(), drawn: Object.keys(seriesMap), readout: document.getElementById('readout').textContent, legend: [...document.querySelectorAll('#legend .lg-item')].map(e => e.dataset.row + (e.classList.contains('idle') ? ':idle' : '')) }; },
    expect: { on7d: ["hr", "stress"], state: "loading", drawn: [], readout: "Loading intraday samples for this range\u2026", legend: ["hr:idle", "stress:idle"] },
  },
  {
    label: "long range: 1M loaded",
    until: () => longState() === null && !!seriesMap.hr && !!seriesMap.stress,
    timeout: 20000,
  },
  {
    label: "long range: 1M draws both lines in 30-minute buckets over the whole month, holes marked, the study follows",
    eval: () => { const w = visibleWindow(), hr = METRICS.find(m => m.id === 'hr'), width = intraWidth(hr); const raw = pointsFor(hr, w.from, w.to), L = loadWindow(), all = pointsFor(hr, L.from, L.to), d = seriesMap.hr.data(); let holes = 0; for (let i = 0; i + 1 < all.length; i++) if (all[i + 1].time - all[i].time - wallJump(all[i].time, all[i + 1].time) > width * 1.5) holes++; const asked = performance.getEntriesByType('resource').filter(e => e.name.includes('/api/intraday')).map(e => { const q = new URL(e.name).searchParams; return q.get('bucket') + ':' + q.get('keys'); }); return { bucket: longBucket(), width, step: stepSec(), enough: raw.length > 500 && raw.length <= 1441, onTheGrid: raw.every(p => p.time % 1800 === 0), spanDays: Math.round((raw[raw.length - 1].time - raw[0].time) / 86400) >= 20, inWindow: raw[0].time >= w.from && raw[raw.length - 1].time <= w.to, holesMarked: d.filter(p => p.color === CLEAR).length === holes, loadedBeyondTheWindow: all.length > raw.length && all[0].time < w.from - 86400, tags: [...document.querySelectorAll('#legend .lg-res')].map(e => e.textContent), studies: studySeries.length, study: [...seriesLabel.values()][0].label, asked, readout: document.getElementById('readout').textContent }; },
    expect: { bucket: 1800, width: 1800, step: 1800, enough: true, onTheGrid: true, spanDays: true, inWindow: true, holesMarked: true, loadedBeyondTheWindow: true, tags: ["30m", "30m"], studies: 1, study: "SMA 21 \u00b7 Heart rate", asked: ["1800:heart_rate,stress"], readout: "Crosshair a point." },
  },
  { shot: "long-1m", settle: 400 },
  {
    label: "long range: 3M",
    eval: () => { document.querySelector('[data-range="3M"]').click(); return longState(); },
    expect: "loading",
  },
  { label: "long range: 3M loaded", until: () => longState() === null && !!seriesMap.hr, timeout: 20000 },
  {
    label: "long range: 3M is in 2-hour buckets",
    eval: () => ({ bucket: longBucket(), step: stepSec(), tags: [...document.querySelectorAll('#legend .lg-res')].map(e => e.textContent), onTheGrid: seriesMap.hr.data().filter(p => p.color !== CLEAR).every(p => p.time % 3600 === 0), points: seriesMap.hr.data().length > 300 }),
    expect: { bucket: 7200, step: 7200, tags: ["2h", "2h"], onTheGrid: true, points: true },
  },
  {
    label: "long range: 1Y",
    eval: () => { document.querySelector('[data-range="1Y"]').click(); return longState(); },
    expect: "loading",
  },
  { label: "long range: 1Y loaded", until: () => longState() === null && !!seriesMap.hr, timeout: 20000 },
  {
    label: "long range: 1Y is one point per ET day, on the calendar noon the daily series use",
    eval: () => { const d = pointsFor(METRICS.find(m => m.id === 'hr'), visibleWindow().from, visibleWindow().to); return { bucket: longBucket(), step: stepSec(), tags: [...document.querySelectorAll('#legend .lg-res')].map(e => e.textContent), atNoon: d.every(p => p.time === dayUnix(ymdFromUnix(p.time))), oneADay: new Set(d.map(p => p.time)).size === d.length, days: d.length > 30 }; },
    expect: { bucket: 86400, step: 86400, tags: ["1d", "1d"], atNoon: true, oneADay: true, days: true },
  },
  {
    label: "long range: back on 1M the loaded window is reused (no new request, lines at once)",
    eval: () => { const n = () => performance.getEntriesByType('resource').filter(e => e.name.includes('/api/intraday')).length; const before = n(); document.querySelector('[data-range="1M"]').click(); return { state: longState(), drawn: Object.keys(seriesMap).sort(), requests: [before, n()], tags: [...document.querySelectorAll('#legend .lg-res')].map(e => e.textContent) }; },
    expect: { state: null, drawn: ["hr", "stress"], requests: [3, 3], tags: ["30m", "30m"] },
  },
  {
    label: "long range: when the store cannot be asked, what is loaded stays drawn and the readout and the legend say it is incomplete",
    eval: async () => { const real = window.fetch; window.fetch = () => Promise.resolve(new Response(JSON.stringify({ detail: "store unreachable" }), { status: 503 })); try { document.querySelector('[data-range="ALL"]').click(); for (let i = 0; i < 50 && longState() === 'loading'; i++) await new Promise(r => setTimeout(r, 20)); return { state: longState(), drawn: Object.keys(seriesMap), readout: document.getElementById('readout').textContent, tags: [...document.querySelectorAll('#legend .lg-res')].map(e => e.textContent), tagTip: document.querySelector('#legend .lg-res').title, coversTheWindow: longCovered('heart_rate') }; } finally { window.fetch = real; } },
    expect: { state: "error", drawn: ["hr", "stress"], readout: "Intraday samples for this range are unavailable (store unreachable).", tags: ["1d \u00b7 incomplete", "1d \u00b7 incomplete"], tagTip: "Part of this window is unavailable (store unreachable)", coversTheWindow: false },
  },
  {
    // On the served page the store is asked as the window moves. Shapes and counts only.
    label: "browse (served): 7D at the newest data is drawn from the embedded week, nothing asked",
    eval: `(() => { longError = null; state.view = null; state.navDate = null; state.range = '7D'; state.interval = 300; state.active = new Set(['hr']); state.source = 'hr'; Object.keys(state.studies).forEach(k => state.studies[k] = false); render(); window.__b = { n: ${ASKED}.length, w: visibleWindow(), emb: embeddedFrom() }; return { short: useIntra(), want: longWant, drawn: Object.keys(seriesMap), state: longState() }; })()`,
    expect: { short: true, want: null, drawn: ["hr"], state: null },
    after: 500,
  },
  { label: "browse (served): drag 7D back past the embedded week", drag: DRAG(150, 480), after: 600 },
  { label: "browse (served): the older days are loaded", until: () => longState() === null && !!longWant && !!seriesMap.hr, timeout: 20000 },
  {
    label: "browse (served): one request at 5 minutes; the line is drawn from the left edge, before the embedded week",
    eval: `(() => { const b = window.__b, w = visibleWindow(), hr = METRICS.find(m => m.id === 'hr'); const asked = ${ASKED}.slice(b.n).map(e => { const q = new URL(e.name).searchParams; return q.get('bucket') + ':' + q.get('keys'); }); const v = seriesMap.hr.data().filter(p => p.value != null), raw = pointsFor(hr, w.from, w.to); b.n2 = b.n + asked.length; b.w1 = w; return { movedBack: b.w.from - w.from >= 86400, short: useIntra(), asked, bucket: longWant.bucket, beforeEmbedded: v.some(p => p.time < b.emb), fromTheLeftEdge: v[0].time <= w.from, onTheGrid: raw.length > 100 && raw.every(p => p.time % 300 === 0), tag: ${TAG} }; })()`,
    expect: { movedBack: true, short: true, asked: ["300:heart_rate"], bucket: 300, beforeEmbedded: true, fromTheLeftEdge: true, onTheGrid: true, tag: "5m" },
  },
  { label: "browse (served): a small drag forward, inside what is loaded", drag: DRAG(400, 330), after: 900 },
  {
    label: "browse (served): the window moved and nothing was asked",
    eval: `(() => { const b = window.__b, w = visibleWindow(); return { moved: w.from - b.w1.from >= 3600, requests: ${ASKED}.length - b.n2, state: longState(), drawn: Object.keys(seriesMap) }; })()`,
    expect: { moved: true, requests: 0, state: null, drawn: ["hr"] },
  },
  {
    label: "browse (served): 1M at the newest data (loaded earlier in these steps)",
    eval: `(() => { state.view = null; state.range = '1M'; render(); Object.assign(window.__b, { n: ${ASKED}.length, w: visibleWindow() }); return { state: longState(), drawn: Object.keys(seriesMap), tag: ${TAG} }; })()`,
    expect: { state: null, drawn: ["hr"], tag: "30m" },
    after: 500,
  },
  { label: "browse (served): drag 1M a week back", drag: DRAG(150, 350), after: 900 },
  {
    label: "browse (served): inside the loaded window: moved, nothing asked",
    eval: `(() => { const b = window.__b, w = visibleWindow(); return { movedBack: b.w.from - w.from >= 3 * 86400, requests: ${ASKED}.length - b.n, state: longState(), drawn: Object.keys(seriesMap) }; })()`,
    expect: { movedBack: true, requests: 0, state: null, drawn: ["hr"] },
  },
  {
    // What is loaded reaches a month further back than the window. To make the next drag leave it whatever
    // distance the drag covers, the loaded entry is cut to start at the window. The store is slowed down so
    // the loading state can be looked at.
    label: "browse (served): cut what is loaded to the window, and slow the store down",
    eval: () => { const e = longIntra[1800].heart_rate, w = visibleWindow(); e.start = ymdFromUnix(w.from); e.points = e.points.filter(p => p.time >= w.from); const real = window.fetch; window.__realFetch = real; window.fetch = (...a) => new Promise(r => setTimeout(r, 2500)).then(() => real(...a)); return { covered: longCovered('heart_rate'), state: longState() }; },
    expect: { covered: true, state: null },
  },
  { label: "browse (served): drag 1M most of a month back, past what is loaded", drag: DRAG(30, -30), after: 700 },
  {
    // The pointer rests on the chart after the drag, so the readout shows the crosshair; the legend carries the state.
    label: "browse (served): while the rest loads, what was loaded stays drawn and the legend says so",
    eval: `(() => ({ state: longState(), drawn: Object.keys(seriesMap), tag: ${TAG}, tagTip: document.querySelector('#legend [data-row="hr"] .lg-res').title, covered: longCovered('heart_rate') }))()`,
    expect: { state: "loading", drawn: ["hr"], tag: "30m · loading…", tagTip: "More of this window is loading", covered: false },
  },
  { label: "browse (served): the rest is loaded", until: () => longState() === null && !!seriesMap.hr, timeout: 20000 },
  {
    label: "browse (served): one request for the big move; the line covers the window",
    eval: `(() => { window.fetch = window.__realFetch; const b = window.__b, w = visibleWindow(), raw = pointsFor(METRICS.find(m => m.id === 'hr'), w.from, w.to); const r = { requests: ${ASKED}.length - b.n, state: longState(), tag: ${TAG}, movedBack: b.w.from - w.from >= 15 * 86400, fromTheLeftEdge: raw.length > 300 && raw[0].time <= w.from + 86400, covered: longCovered('heart_rate') }; state.view = null; return r; })()`,
    expect: { requests: 1, state: null, tag: "30m", movedBack: true, fromTheLeftEdge: true, covered: true },
  },
  {
    label: "long range: restore the view the steps started from",
    eval: () => { longError = null; Object.assign(state, window.__keep54); render(); return { range: state.range, source: state.source, state: longState() }; },
    after: 600,
  },
  { shot: "chart" },
  {
    label: "chart inspector: open from defcard button",
    eval: () => {
      const btn = document.getElementById("btnInspectDef");
      if (!btn) return "no defcard button";
      btn.click();
      const el = document.getElementById("metricInspector");
      const title = document.getElementById("inspectorTitle")?.textContent.trim();
      return el && !el.hasAttribute("hidden") && !!title;
    },
    expect: true,
  },
  {
    label: "chart inspector: contents include window stats, method, coverage, and review link",
    eval: () => {
      const el = document.getElementById("metricInspector");
      if (!el || el.hasAttribute("hidden")) return "not open";
      const text = el.textContent;
      const hasMethod = text.includes("Calculation method") || text.includes("Data source");
      const hasReviewLink = !!el.querySelector('a[href*="constellation-review.html"]');
      const hasClose = !!document.getElementById("inspectorCloseBtn");
      return hasMethod && hasReviewLink && hasClose;
    },
    expect: true,
  },
  {
    label: "chart inspector: close and focus restore",
    eval: () => {
      const btn = document.getElementById("btnInspectDef");
      const closeBtn = document.getElementById("inspectorCloseBtn");
      closeBtn.click();
      const el = document.getElementById("metricInspector");
      const closed = el.hasAttribute("hidden");
      const focusRestored = document.activeElement === btn;
      return closed && focusRestored;
    },
    expect: true,
  },
  {
    label: "chart inspector: open for 390px responsive shot",
    eval: () => {
      openMetricInspector(state.source, selectedDate());
      const el = document.getElementById("metricInspector");
      return el && !el.hasAttribute("hidden");
    },
    expect: true,
  },
  {
    shot: "served-chart-390-inspector",
    w: 390,
    h: 844,
    mobile: true,
    settle: 800,
  },
  {
    label: "chart inspector: 390px mobile viewport without overflow",
    eval: () => {
      const docSW = document.documentElement.scrollWidth;
      const w = window.innerWidth;
      const card = document.querySelector("#metricInspector .inspector-card");
      const cardWidth = card ? card.getBoundingClientRect().width : 0;
      const noOverflow = docSW <= w && cardWidth > 0 && cardWidth <= w;
      closeInspector();
      return noOverflow;
    },
    expect: true,
  },
];
