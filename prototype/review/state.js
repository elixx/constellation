    const LS_INDOOR = "constellation.indoor.v1";

    const state = {
      // The analyst context's range_days (the API accepts only 30 or 90) and the sparkline window in days.
      // It is not the rail: that lists the whole raw extract (rawFirstDate). There is no range switch.
      range: 90,
      selected: null,
      cx: { x: "x_stress_awake", y: "x_ln_rmssd", lag: 1, mode: "anom", win: "all", dir: "y" },
      sigAll: false,
      view: "night"
    };

    const nightsByDate = Object.fromEntries((DATA.nights || []).map(n => [n.calendar_date, n]));
    const agent = DATA.agent || {};
    const daily = DATA.daily || {};

    function parseYMD(s) {
      const [y, m, d] = s.split("-").map(Number);
      return new Date(y, m - 1, d);
    }
    function fmtYMD(dt) {
      return dt.getFullYear() + "-" + pad(dt.getMonth() + 1) + "-" + pad(dt.getDate());
    }
    function addDays(s, n) {
      const d = parseYMD(s);
      d.setDate(d.getDate() + n);
      return fmtYMD(d);
    }
    function dateRange(end, days) {
      const out = [];
      for (let i = days - 1; i >= 0; i--) out.push(addDays(end, -i));
      return out;
    }
    function hourMin(ts) {
      if (!ts) return "—";
      const t = ts.replace("T", " ").slice(11, 16);
      return t;
    }
    function num(v, d) {
      if (v == null || Number.isNaN(v)) return "—";
      return typeof d === "number" ? Number(v).toFixed(d) : String(v);
    }

    const lastNight = DATA.nights.length ? DATA.nights[DATA.nights.length - 1].calendar_date : fmtYMD(new Date());
    state.selected = lastNight;
