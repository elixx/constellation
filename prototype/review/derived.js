    // ---------------------------------------------------------------- derived, weather, statistics
    const DX = DERIVED || { defs: [], daily: {}, flags: {}, findings: [], adi_parts: {}, conventions: {}, location: null };
    const DEFS = (DX.defs || []).filter(d => d.coverage && d.coverage.n);
    const DEF = Object.fromEntries(DEFS.map(d => [d.id, d]));
    function dval(id, date) {
      const m = (DX.daily || {})[id];
      const v = m ? m[date] : null;
      return v == null ? null : v;
    }
    function fmt(v, d) { return v == null || Number.isNaN(v) ? "—" : Number(v).toFixed(d); }
    function sgn(v, d) { return v == null ? "—" : (v > 0 ? "+" : v < 0 ? "−" : "") + Math.abs(v).toFixed(d); }
    function fmtP(p) { return p == null ? "—" : p < 0.001 ? p.toExponential(1) : p.toFixed(3); }
    const CLOCK = new Set(["onset_h", "midpoint_h", "hr_acro_h", "nap_end_h"]);
    function clock(h) {
      const m = Math.round((((h % 24) + 24) % 24) * 60);
      return pad(Math.floor(m / 60) % 24) + ":" + pad(m % 60);
    }
    function fmtDef(d, v) {
      if (v == null) return "—";
      if (CLOCK.has(d.id)) return clock(v);
      if (d.unit === "0/1") return v ? "yes" : "no";
      const val = displayValue(d, v);
      const u = displayUnit(d);
      return fmt(val, d.digits == null ? 1 : d.digits) + (u ? " " + u : "");
    }
    function median(q) {
      const s = q.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2);
      return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
    }
