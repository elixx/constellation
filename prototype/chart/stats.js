    function mean(q) { return q.reduce((a, b) => a + b, 0) / q.length; }
    function stdev(q) {
      const m = mean(q);
      return Math.sqrt(q.reduce((a, b) => a + (b - m) * (b - m), 0) / q.length);
    }
    function median(q) {
      const s = q.slice().sort((a, b) => a - b);
      const mid = Math.floor(s.length / 2);
      return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
    }
    function quant(s, q) {
      const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
      return s[lo] + (s[hi] - s[lo]) * (i - lo);
    }
    // Seconds per nominal point: windows are calendar spans, so missing nights do not stretch an "N-day" study.
    // On a month and longer an intraday Source has the bucket width of its loaded window.
    function stepSec() {
      if (useIntra()) return Math.max(300, state.interval);
      return typeof longStepSec === "function" ? longStepSec() : 86400;
    }
    function rolling(data, n, fn) {
      const out = [], span = n * stepSec(), need = Math.max(2, Math.ceil(n * 0.6));
      let i0 = 0;
      for (let i = 0; i < data.length; i++) {
        while (data[i0].time <= data[i].time - span) i0++;
        if (i - i0 + 1 >= need) out.push({ time: data[i].time, value: fn(data.slice(i0, i + 1).map(p => p.value)) });
      }
      return out;
    }
    function sma(data, n) { return rolling(data, n, mean); }
    function ema(data, n) {
      if (!data.length) return [];
      const k = 2 / (n + 1), st = stepSec();
      let prev = data[0].value, pt = data[0].time;
      return data.map(p => {
        const kk = 1 - Math.pow(1 - k, Math.max(1, (p.time - pt) / st));
        prev += kk * (p.value - prev);
        pt = p.time;
        return { time: p.time, value: prev };
      });
    }
    // Personal normal range: median ± k·1.4826·MAD of the prior n days, current point excluded.
    function baselineBand(pts, n, k) {
      const span = n * stepSec(), need = Math.max(7, Math.ceil(n * 0.5));
      const mid = [], up = [], lo = [], out = [];
      let i0 = 0;
      for (let i = 0; i < pts.length; i++) {
        while (pts[i0].time < pts[i].time - span) i0++;
        if (i - i0 < need) continue;
        const q = pts.slice(i0, i).map(p => p.value);
        const m = median(q);
        const s = Math.max(1.4826 * median(q.map(v => Math.abs(v - m))), 1e-9);
        mid.push({ time: pts[i].time, value: m });
        up.push({ time: pts[i].time, value: m + k * s });
        lo.push({ time: pts[i].time, value: m - k * s });
        const z = (pts[i].value - m) / s;
        if (Math.abs(z) > k) out.push({ time: pts[i].time, z });
      }
      return { mid, up, lo, out };
    }
    // Binary segmentation for mean shifts (same rule as export_derived.py): penalty 3·σ²·ln n, min segment, effect ≥ 0.5 within-SD.
    function binseg(xs, minSeg, maxCp) {
      const n = xs.length;
      if (n < 2 * minSeg) return [];
      const s1 = [0], s2 = [0];
      xs.forEach(x => { s1.push(s1[s1.length - 1] + x); s2.push(s2[s2.length - 1] + x * x); });
      const cost = (a, b) => { const L = b - a, s = s1[b] - s1[a]; return (s2[b] - s2[a]) - s * s / L; };
      const pen = 3 * (cost(0, n) / n) * Math.log(n);
      let segs = [[0, n]];
      const cps = [];
      while (cps.length < maxCp) {
        let best = null;
        segs.forEach(([a, b]) => {
          if (b - a < 2 * minSeg) return;
          const c0 = cost(a, b);
          for (let k = a + minSeg; k <= b - minSeg; k++) {
            const g = c0 - cost(a, k) - cost(k, b);
            if (!best || g > best[0]) best = [g, a, b, k];
          }
        });
        if (!best || best[0] <= pen) break;
        const [, a, b, k] = best;
        const m1 = (s1[k] - s1[a]) / (k - a), m2 = (s1[b] - s1[k]) / (b - k);
        const within = Math.sqrt((cost(a, k) + cost(k, b)) / (b - a)) || 1e-9;
        if (Math.abs(m2 - m1) < 0.5 * within) break;
        segs = segs.filter(s => !(s[0] === a && s[1] === b));
        segs.push([a, k], [k, b]);
        cps.push(k);
      }
      return cps.sort((x, y) => x - y);
    }
    // Window summary: robust location/scale, Theil–Sen slope, Kendall τ (no autocorrelation correction: descriptive only).
    function windowStats(pts, from, to) {
      if (pts.length < 3) return null;
      const vs = pts.map(p => p.value), s = vs.slice().sort((a, b) => a - b);
      const med = quant(s, 0.5);
      // Reported spread: 1.4826·MAD, or the SD where more than half the window sits on the median.
      // A flat window has no spread: zero, never a stand-in value. Callers withhold z when it is zero.
      const flat = s[0] === s[s.length - 1];
      const rsd = flat ? 0 : (1.4826 * median(vs.map(v => Math.abs(v - med))) || stdev(vs));
      let P = pts;
      if (P.length > 400) { const k = P.length / 400; P = Array.from({ length: 400 }, (_, i) => pts[Math.floor(i * k)]); }
      const sl = [];
      let S = 0, N = 0;
      for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
        const dt = P[j].time - P[i].time, dv = P[j].value - P[i].value;
        if (dt > 0) sl.push(dv / dt);
        S += Math.sign(dv); N++;
      }
      const intra = useIntra();
      return {
        n: pts.length, med, q1: quant(s, 0.25), q3: quant(s, 0.75), rsd,
        slope: sl.length ? median(sl) * (intra ? 3600 : 30 * 86400) : null, slopeUnit: intra ? "/h" : "/30d",
        tau: N ? S / N : null,
        // Days with a reading. A daily series has one point a day; a line of narrower buckets has many.
        cov: intra ? null : Math.min(100, Math.round(100 * new Set(pts.map(p => Math.floor(p.time / 86400))).size
          / Math.max(1, Math.round((to - from) / 86400))))
      };
    }
    // Null when the scale is undefined for this window: 0–100 and robust z need at least two readings.
    // Callers draw nothing then; a raw value on a normalized axis would be a wrong number.
    function makeTransform(data) {
      if (state.scale === "raw") return v => v;
      if (data.length < 2) return null;
      const vs = data.map(p => p.value);
      if (state.scale === "z") {
        const m = median(vs);
        const s = 1.4826 * median(vs.map(v => Math.abs(v - m))) || stdev(vs) || 1;
        return v => (v - m) / s;
      }
      const lo = Math.min(...vs), hi = Math.max(...vs), span = hi - lo || 1;
      return v => (v - lo) / span * 100;
    }
    function fmtv(id, v) {
      if (v == null || Number.isNaN(Number(v))) return "—";
      const d = DEF_BY[id] || {};
      return Number(v).toFixed(d.digits != null ? d.digits : 1);
    }

    function scaleFor(unit) {
      if (state.scale !== "raw") return "right";
      const srcMetric = METRICS.find(m => m.id === state.source);
      const srcUnit = srcMetric ? displayUnit(srcMetric) : undefined;
      if (unit === srcUnit) return "right";
      if (!unitScales[unit]) unitScales[unit] = Object.keys(unitScales).length === 0 ? "left" : "u_" + Object.keys(unitScales).length;
      return unitScales[unit];
    }

