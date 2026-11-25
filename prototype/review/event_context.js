    // Optional, sparse symptom flags are context, not a complete daily symptom survey.
    function loggedMarkers(logs) {
      const markers = new Map();
      const add = (key, label, date) => {
        if (!markers.has(key)) markers.set(key, { key, label, dates: new Set() });
        markers.get(key).dates.add(date);
      };
      const words = s => String(s).replace(/_/g, " ");
      for (const e of logs) {
        if (e.deleted_at || e.status === "inferred" || (e.source === "assistant" && e.status !== "confirmed")) continue;
        const p = e.payload || {};
        for (const [area, change] of Object.entries(p.changes || {})) {
          if (!change || typeof change !== "object") continue;
          if (["better", "same", "worse"].includes(change.overall)) {
            add(area + ":" + change.overall, words(area) + " · " + change.overall, e.local_date);
          }
          for (const [region, direction] of Object.entries(change.regions || {})) {
            if (["better", "same", "worse"].includes(direction)) {
              add(area + ":" + region + ":" + direction,
                words(area) + " · " + words(region) + " · " + direction, e.local_date);
            }
          }
        }
        if (e.kind === "gi_symptom" || e.kind === "symptom") {
          for (const symptom of (Array.isArray(p.symptoms) ? p.symptoms : [])) {
            if (typeof symptom === "string") add("symptom:" + symptom, "GI · " + words(symptom), e.local_date);
          }
        }
      }
      return [...markers.values()].sort((a, b) => a.label.localeCompare(b.label));
    }
    function eventContextPanel(sy) {
      const markers = loggedMarkers(events), c = state.cx;
      const header = `<h2>Logged symptom context · descriptive</h2><p class="note">Confirmed flags only; unconfirmed assistant inferences are excluded. Missing logs are unknown, not a report of no symptoms. These groups can differ in season, activity and logging habits; this is not a causal test.</p>`;
      if (!markers.length) return `<section id="eventContext">${header}<p class="empty">No confirmed qualitative symptom flags yet. Notes and mixed-region changes remain optional.</p></section>`;
      const marker = markers.find(m => m.key === c.marker) || markers[0];
      const dates = ALL_DATES.slice(winStart(c.win));
      const values = series(sy.key, c.mode), lookup = d => values[DATE_IX[d]];
      const r = markerContrast(marker.dates, dates, lookup, c.lag);
      const pre = c.mode === "anom" ? "Anomaly " : "";
      const u = typeof displayUnit === "function" ? displayUnit(sy) : (sy.unit || "");
      const disp = v => {
        if (v == null) return "—";
        const x = c.mode === "anom"
          ? (typeof displaySpread === "function" ? displaySpread(sy, v) : v)
          : (typeof displayValue === "function" ? displayValue(sy, v) : v);
        return fmt(x, 2);
      };
      return `<section id="eventContext">${header}
        <label class="note">Flag <select id="cmarker">${markers.map(m => `<option value="${esc(m.key)}" ${m.key === marker.key ? "selected" : ""}>${esc(m.label)} (${m.dates.size} logged days)</option>`).join("")}</select></label>
        <p class="note">${esc(pre + sy.label)} · outcome on ${dLab(c.lag)} relative to flag day D · medians${u ? " (" + esc(u) + ")" : ""}.</p>
        <div class="scanwrap"><table class="scan"><thead><tr><th>Group</th><th class="num">Measured days</th><th class="num">Median</th></tr></thead><tbody>
          <tr><td>Flagged days</td><td class="num">${r.flagged.length}</td><td class="num">${disp(r.flaggedMedian)}</td></tr>
          <tr><td>Other measured days (not flagged)</td><td class="num">${r.other.length}</td><td class="num">${disp(r.otherMedian)}</td></tr>
        </tbody></table></div>
        <p class="note">${r.flagged.length < 5 ? "Too few flagged days for a useful comparison yet. " : ""}${r.other.length < 5 ? "Too few other measured days for a useful comparison. " : ""}No p-value or significance claim: optional logging creates selection bias.</p></section>`;
    }
    function markerContrast(markedDays, dates, valueAt, lag) {
      const marked = new Set(markedDays), allowed = new Set(dates), flagged = [], other = [];
      const medianOf = xs => {
        if (!xs.length) return null;
        const v = xs.slice().sort((a, b) => a - b), i = Math.floor(v.length / 2);
        return v.length % 2 ? v[i] : (v[i - 1] + v[i]) / 2;
      };
      const shifted = (day, n) => {
        const d = new Date(day + "T12:00:00Z");
        d.setUTCDate(d.getUTCDate() + n);
        return d.toISOString().slice(0, 10);
      };
      for (const day of dates) {
        const outcome = shifted(day, lag);
        if (!allowed.has(outcome)) continue;
        const v = valueAt(outcome);
        if (v == null || v === "" || !Number.isFinite(Number(v))) continue;
        (marked.has(day) ? flagged : other).push(Number(v));
      }
      return { flagged, other, flaggedMedian: medianOf(flagged), otherMedian: medianOf(other) };
    }
