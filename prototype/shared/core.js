    // Helpers both pages use. build.py puts this first in each page's single <script>.
    function pad(n) { return String(n).padStart(2, "0"); }
    function esc(s) {
      return String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    }
    function loadJSON(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    }
    function saveJSON(key, value) {
      localStorage.setItem(key, JSON.stringify(value));
    }

    // America/New_York UTC offset (hours) for a unix time in seconds: -4 from the 2nd Sunday of
    // March 07:00 UTC to the 1st Sunday of November 06:00 UTC, else -5. Cached per year.
    const _dst = {};
    function etOffset(t) {
      const y = new Date(t * 1000).getUTCFullYear();
      if (!_dst[y]) {
        const sun = (m, n) => { const wd = new Date(Date.UTC(y, m, 1)).getUTCDay(); return Date.UTC(y, m, 1 + (7 - wd) % 7 + 7 * (n - 1)) / 1000; };
        _dst[y] = [sun(2, 2) + 7 * 3600, sun(10, 1) + 6 * 3600];
      }
      return t >= _dst[y][0] && t < _dst[y][1] ? -4 : -5;
    }
    function etShift(t) { return t + etOffset(t) * 3600; }

    // Time labels for hover readouts. wallStamp takes a value already shifted to America/New_York
    // wall clock (the chart's time axis); etStamp takes a real UTC epoch in seconds. With
    // dateOnlyAtMidnight, an exact midnight shows the date only: daily chart points sit at midnight.
    // etLabelYMD takes a local date and a minute of day (the Day lanes).
    const MON_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    function wallStamp(sec, dateOnlyAtMidnight) {
      const w = new Date(sec * 1000);
      const day = `${MON_SHORT[w.getUTCMonth()]} ${w.getUTCDate()}`;
      if (dateOnlyAtMidnight && w.getUTCHours() === 0 && w.getUTCMinutes() === 0) return day;
      return `${day}, ${pad(w.getUTCHours())}:${pad(w.getUTCMinutes())} ET`;
    }
    function etStamp(t) { return wallStamp(etShift(t)); }
    function etLabelYMD(ymd, minute) {
      const [, mo, d] = ymd.split("-").map(Number);
      return `${MON_SHORT[mo - 1]} ${d}, ${pad(Math.floor(minute / 60))}:${pad(minute % 60)} ET`;
    }

    // Temperatures are stored and computed in °C (Open-Meteo, logged payloads, derived JSON, page
    // state and in-page statistics) and shown in °F only at display time. All °C <-> °F helpers live
    // here (plus the logbook form). Differences (daily swing, day-over-day change, spreads, slopes,
    // anomalies) scale by 9/5 with no +32 offset.
    const TEMP_DELTA_IDS = new Set(["t_range_c", "tmax_d24"]);
    // Blank, null and non-numeric input is null, never 0 (Number("") is 0, so it is checked first).
    function tempNumber(x) { const n = x == null || x === "" ? NaN : Number(x); return Number.isFinite(n) ? n : null; }
    function cToF(c) { const n = tempNumber(c); return n == null ? null : n * 9 / 5 + 32; }
    function dCToF(d) { const n = tempNumber(d); return n == null ? null : n * 9 / 5; }
    // Typed °F back to stored °C, rounded to 0.01 (far finer than any thermometer reads).
    function fToC(f) { const n = tempNumber(f); return n == null ? null : Math.round((n - 32) * 500 / 9) / 100; }
    // °F text for display with one decimal; "?" when there is no usable reading.
    function tempFText(c) { const f = cToF(c); return f == null ? "?" : f.toFixed(1); }
    // Temperature kind for a metric/series definition: "level" (absolute °C), "delta" (difference in
    // °C such as t_range_c / tmax_d24), or null for non-temperature definitions.
    function tempKind(def) {
      if (!def || def.unit !== "°C") return null;
      const id = String(def.id || def.key || "").replace(/^x_/, "");
      return TEMP_DELTA_IDS.has(id) ? "delta" : "level";
    }
    // Display conversion for a location/value (reading, median, mean, min/max, quantile, band edge,
    // moving average, change-point mean). Non-temperature defs pass through; non-finite stays null.
    function displayValue(def, v) {
      const n = tempNumber(v);
      if (n == null) return null;
      const k = tempKind(def);
      return k === "level" ? n * 9 / 5 + 32 : k === "delta" ? n * 9 / 5 : n;
    }
    // Display conversion for a spread or difference (MAD, robust SD, SD, IQR width, range, slope,
    // anomaly, diff of two values): scales by 9/5 with no +32 offset for both level and delta temps.
    function displaySpread(def, v) {
      const n = tempNumber(v);
      if (n == null) return null;
      return tempKind(def) ? n * 9 / 5 : n;
    }
    // Display unit for a metric/series definition ("°F" for stored "°C", otherwise unchanged).
    function displayUnit(def) {
      return tempKind(def) ? "°F" : (def && def.unit ? def.unit : "");
    }
