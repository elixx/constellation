    // Intraday lines on every window. The page arrives with about a week of 5-minute samples. For
    // any other window the served page asks the store: at a bucket width that suits the span on a month
    // and longer, at 5 minutes on a window of days that lies before the embedded week. A static file://
    // page cannot ask and keeps the embedded week: there these lines draw on short windows inside it only.
    //
    // The first part is pure (test_chart_intraday.cjs loads this file on its own).

    // Bucket width, in seconds, for a window of `spanSec`: about 1,000 to 2,500 points per line.
    function autoBucket(spanSec) {
      const days = spanSec / 86400;
      return days <= 8 ? 300 : days <= 45 ? 1800 : days <= 120 ? 7200 : 86400;
    }
    function bucketLabel(sec) {
      return sec >= 86400 ? "1d" : sec >= 3600 ? (sec / 3600) + "h" : (sec / 60) + "m";
    }
    // Line data with the holes left open. `points`: ascending { time, value }; `width`: seconds from one
    // bucket to the next. Lightweight Charts 4.2 joins every two consecutive values of a line series,
    // whatever lies between them; a point without a value only reserves its place on the time axis. What
    // it does honour is a colour on a point: the stroke from that point to the next takes it. So at a hole
    //   - the last point before it is given a clear colour: nothing is drawn across the hole;
    //   - every missing bucket becomes a point without a value: the hole is as wide as the time it lasted,
    //     also where no other line has samples.
    // A bucket with a hole on both sides would vanish (a stroke needs two points), so it is drawn as a
    // short flat stroke over half its width. `jump(a, b)`: seconds of the step from time a to time b that
    // are not elapsed time (the hour the wall clock skips in spring); they do not count as a hole.
    const CLEAR = "rgba(0, 0, 0, 0)";
    function withBreaks(points, width, jump) {
      const out = [], limit = width * 1.5;
      const hole = (a, b) => b.time - a.time - (jump ? jump(a.time, b.time) : 0) > limit;
      for (let i = 0; i < points.length; i++) {
        const p = points[i], prev = points[i - 1], next = points[i + 1];
        const after = !!next && hole(p, next);
        let last = p;
        if ((!prev || hole(prev, p)) && (!next || after)) {
          out.push(p);
          last = { time: p.time + Math.floor(width / 2), value: p.value };
        }
        out.push(after ? Object.assign({}, last, { color: CLEAR }) : last);
        if (after) for (let t = p.time + width; t < next.time; t += width) out.push({ time: t });
      }
      return out;
    }
    // Store rows [[bucket start in UTC epoch seconds, value], ...] as points on the chart's axis.
    // toAxis(t): the axis time of a bucket start. Buckets that land on the same axis time (the hour the wall
    // clock repeats in autumn) are merged: totals are added, means averaged.
    function axisPoints(rows, toAxis, isSum) {
      const acc = new Map();
      (rows || []).forEach(([t, v]) => {
        const x = toAxis(t), a = acc.get(x);
        if (a) { a.s += v; a.n++; } else acc.set(x, { s: v, n: 1 });
      });
      return [...acc.entries()].sort((x, y) => x[0] - y[0]).map(([time, a]) => ({ time, value: isSum ? a.s : a.s / a.n }));
    }
    if (typeof module !== "undefined" && module.exports) module.exports = { autoBucket, bucketLabel, withBreaks, axisPoints, CLEAR };

    // ---- page part ------------------------------------------------------------------------------------
    const INTRA_SERVED = typeof window !== "undefined" && window.CONSTELLATION_SERVED === true;
    const INTRA_OWN = { steps: 900 };       // a series' own width where it is not 5 minutes
    const INTRA_SUM = new Set(["steps"]);   // totals; the rest are means
    const INTRA_MAX_BUCKETS = 20000;        // the API's limit for one request
    // Loaded store data: bucket -> key -> { start, end (ET days, end exclusive), width, points }.
    const longIntra = {};
    // What the view needs from the store, set by ensureLongIntra at every redraw: { bucket, start, end,
    // keys }. Null where the embedded week serves: a short window inside it, and always on the static page.
    let longWant = null;
    let longPending = null, longError = null;

    // True where an intraday metric can be drawn on the current window.
    function intraDrawable() { return useIntra() || INTRA_SERVED; }
    function longBucket() { const w = visibleWindow(); return autoBucket(w.to - w.from); }
    // Seconds from one point of this intraday line to the next, on the current window.
    function intraWidth(m) {
      const own = INTRA_OWN[m.key] || 300;
      return Math.max(own, useIntra() ? Math.max(300, state.interval) : longBucket());
    }
    // The wall clock skips an hour in spring: that step is not a hole in the samples. The axis runs on
    // America/New_York wall time, five hours behind UTC in winter, so t + 5 h is at or just past the instant.
    function wallJump(a, b) { return Math.max(0, etOffset(b + 18000) - etOffset(a + 18000)) * 3600; }
    // Line data for an intraday metric: breaks at missing buckets. Day buckets sit on calendar noons.
    function intraLine(m, data) {
      const w = intraWidth(m);
      return withBreaks(data, w, w >= 86400 ? null : wallJump);
    }
    // The same for a study line of an intraday Source: where the Source has a hole, so has its study.
    // Studies of nightly and daily series are drawn as before.
    function studyLine(src, data) {
      return src && src.src === "intra" ? intraLine(src, data) : data;
    }
    // First moment of the week of samples the page arrived with (wall clock); Infinity when it has none.
    let embeddedStart = null;
    function embeddedFrom() {
      if (embeddedStart == null) {
        embeddedStart = Infinity;
        Object.values(DATA.intra || {}).forEach(a => { if (a && a.length) embeddedStart = Math.min(embeddedStart, a[0].t); });
      }
      return embeddedStart;
    }
    function longEntry(key) { return longWant ? (longIntra[longWant.bucket] || {})[key] || null : null; }
    // True when what is loaded for a key covers everything the view needs.
    function longCovered(key) {
      const e = longEntry(key);
      return !!e && e.start <= longWant.start && e.end >= longWant.end;
    }
    // Points of an intraday metric from the store data loaded at the view's bucket. While a wider or
    // shifted window is on its way, what is loaded stays drawn; longState() and the legend say that it
    // is not all there.
    function longPoints(m, from, to) {
      const e = longEntry(m.key);
      if (!e) return [];
      // Day buckets sit at noon like the daily series, and take the same half-day tolerance at the edges.
      const pad = e.width >= 86400 ? 43200 : 0;
      return e.points.filter(p => p.time >= from - pad && p.time <= to + pad);
    }
    // Step of the Source's points on a long window, for the studies (stats.js stepSec).
    function longStepSec() {
      const src = METRICS.find(m => m.id === state.source);
      return src && src.src === "intra" && INTRA_SERVED ? intraWidth(src) : 86400;
    }
    // Where the store data of the view stands: null (all there, or none wanted), "loading" or "error".
    function longState() {
      if (!longWant || longWant.keys.every(longCovered)) return null;
      return longPending || !longError ? "loading" : "error";
    }
    function longErrorText() { return longError ? longError.message : "no answer"; }
    // Note what the view needs from the store, fetch what is not loaded yet, then redraw. `from`, `to`:
    // the window with the studies' warm-up; `metrics`: the intraday metrics to draw or to study. One
    // request at a time; after a failure, wait 30 s before trying again.
    function ensureLongIntra(from, to, metrics) {
      longWant = null;
      if (!INTRA_SERVED || !metrics.length) return;
      // A short window inside the embedded week needs nothing from the store.
      if (useIntra() && from >= embeddedFrom()) return;
      const bucket = longBucket(), day = 86400;
      // The axis is ET wall time, so these are ET days; `end` is the day after the last one.
      longWant = { bucket, start: ymdFromUnix(from), end: ymdFromUnix(to + day), keys: [...new Set(metrics.map(m => m.key))] };
      const keys = longWant.keys.filter(k => !longCovered(k));
      if (!keys.length || longPending) return;
      if (longError && Date.now() - longError.at < 30000) return;
      // Ask for one span more on each side, so a drag stays inside what is loaded; only what is needed
      // where that would pass the API's limit.
      const w = visibleWindow(), span = w.to - w.from;
      let a = Math.max(dataStart(), from - span), b = Math.min(dataEnd(), to + span);
      if ((b - a + 2 * day) / bucket > INTRA_MAX_BUCKETS) { a = from; b = to; }
      const start = ymdFromUnix(Math.min(a, from)), end = ymdFromUnix(Math.max(b, to) + day);
      const have = longIntra[bucket] || (longIntra[bucket] = {});
      longPending = { bucket, keys };
      fetch(`/api/intraday?start=${start}&end=${end}&keys=${keys.join(",")}&bucket=${bucket}`, { cache: "no-store" })
        .then(async r => {
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.detail || "HTTP " + r.status);
          return j;
        })
        .then(j => {
          keys.forEach(k => {
            const s = (j.series || {})[k] || { bucket_s: bucket, points: [] };
            const toAxis = s.bucket_s >= 86400 ? t => dayUnix(ymdFromUnix(etShift(t))) : etShift;
            have[k] = { start, end, width: s.bucket_s, points: axisPoints(s.points, toAxis, INTRA_SUM.has(k)) };
          });
          longError = null;
        })
        .catch(e => { longError = { message: String(e.message || e), at: Date.now() }; })
        .finally(() => { longPending = null; rebuildChart(); });
    }
