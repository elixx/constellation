    // Marker lane. Lightweight Charts draws a series' markers on that series' own data points:
    // a marker dated before the series' first point is drawn on the first point, and one inside a gap on
    // the nearest earlier point. Date markers (events, flags, era changes) therefore stay anchored on the
    // host line only where it has a point at that time; the others go on a hidden lane series that has a
    // point at every one of their times, so each marker is drawn on its own date.
    const ChartMarkers = (() => {
      // Same bucketing as resample(): p.t - (p.t % bucket).
      function snapTime(t, bucket) {
        return bucket > 0 ? t - (t % bucket) : t;
      }
      // A wall-clock time on a calendar date, as chart axis time. The axis shows wall time as if GMT
      // (lines and markers are placed by etShift, which lands them there), so 17:42 on 2026-11-19 is
      // 2026-11-19T17:42Z whatever the real offset was that day.
      function wallUnix(ymd, hm) {
        const [y, m, d] = ymd.split("-").map(Number);
        const [hh, mm] = hm.split(":").map(Number);
        return Math.floor(Date.UTC(y, m - 1, d, hh, mm, 0) / 1000);
      }
      // The local calendar date a night's pre-sleep window sat on: the night's GMT start time, shifted
      // by the night's timezone offset. Nights are keyed by the GMT date of sleep start, which for an
      // evening bedtime is a day later than the evening itself.
      function eveningYmd(startTs, tzOffHours) {
        const t = Math.floor(Date.parse(String(startTs).trim().slice(0, 19).replace(" ", "T") + "Z") / 1000)
          + Math.round(Number(tzOffHours) * 3600);
        const d = new Date(t * 1000), z = n => String(n).padStart(2, "0");
        return d.getUTCFullYear() + "-" + z(d.getUTCMonth() + 1) + "-" + z(d.getUTCDate());
      }
      // Markers sorted by time (the library requires it), capped to the newest `cap`, plus one lane point
      // per distinct marker time.
      function lane(marks, cap) {
        const markers = marks.slice().sort((a, b) => a.time - b.time).slice(-(cap || 400));
        const data = [...new Set(markers.map(m => m.time))].map(time => ({ time, value: 0 }));
        return { markers, data };
      }
      // Markers on a time the host series has a point for stay anchored on its line; the rest (before it
      // starts, after it ends, or in a gap) go to the lane.
      function split(marks, hostTimes) {
        const have = new Set(hostTimes || []);
        const anchored = [], offLine = [];
        marks.forEach(m => (have.has(m.time) ? anchored : offLine).push(m));
        return { anchored, offLine };
      }
      return { snapTime, wallUnix, eveningYmd, lane, split };
    })();
    if (typeof module !== "undefined" && module.exports) module.exports = ChartMarkers;
