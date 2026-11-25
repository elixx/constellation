    // The rail lists the whole raw extract, oldest raw date to the newest night: the export caps raw sources
    // at 90 days back (91 dates today), and the list follows the export if that ever widens. state.range is not
    // this list; it stays the analyst context's range_days and the sparkline window.
    function rawFirstDate() {
      let first = null;
      const see = d => { if (d && (first === null || d < first)) first = d; };
      DATA.nights.forEach(n => see(n.calendar_date));
      ["hr", "stress", "body_battery", "respiration", "steps"].forEach(k => Object.keys(daily[k] || {}).forEach(see));
      return first || addDays(lastNight, -(state.range - 1));
    }
    // The rail follows the selection only when it changed: a re-render with the same selection
    // (a logbook save, an intraday fetch) must never move the owner's own scrolling.
    let railFollowed = null;
    function visibleDates() {
      const first = rawFirstDate();
      if (!(first <= lastNight)) return dateRange(lastNight, state.range).reverse(); // no raw data: the fallback window
      const out = [];
      for (let d = first; d <= lastNight; d = addDays(d, 1)) out.push(d);
      return out.reverse(); // newest first
    }
    function eventsOn(date) {
      return events.filter(e => e.local_date === date);
    }
    // Numeric analysis is confirmed-only and blank-safe: unconfirmed assistant drafts are
    // excluded, and a missing value (null, never auto-zeroed) drops out instead of counting 0.
    function numericEvents(date, key) {
      return eventsOn(date)
        .filter(eventIsConfirmed)
        .map(e => {
          if (key === "caffeine_mg" && e.kind === "caffeine") return numGuard(e.payload.mg);
          if (key === "hydration_ml" && e.kind === "hydration") return numGuard(e.payload.ml);
          if (key.startsWith("symptom.") && e.kind === "symptom") return numGuard(e.payload[key.slice("symptom.".length)]);
          if (key === "indoor_c" && e.kind === "environment") return numGuard(e.payload.temp_c);
          if (key === "indoor_rh" && e.kind === "environment") return numGuard(e.payload.humidity);
          if (key === "gi.bristol" && (e.kind === "bowel_movement" || e.kind === "gi_symptom")) return numGuard(e.payload.bristol);
          if (e.extra && e.extra[key] != null) return numGuard(e.extra[key]);
          return null;
        })
        .filter(v => v != null && !Number.isNaN(v));
    }
    function seriesValue(date, key) {
      if (key.startsWith("x_")) return dval(key.slice(2), date);
      const n = nightsByDate[date];
      const h = agent[date];
      const st = daily.stress && daily.stress[date];
      const hr = daily.hr && daily.hr[date];
      const bb = daily.body_battery && daily.body_battery[date];
      const steps = daily.steps && daily.steps[date];
      switch (key) {
        case "hrv_ms": return n ? n.hrv_ms : null;
        case "deep_min": return n ? n.deep_min : null;
        case "rem_min": return n ? n.rem_min : null;
        case "rhr": return n ? n.rhr : null;
        case "sleep_h": return n ? n.sleep_h : null;
        case "sleep_score": return n ? n.sleep_score : null;
        case "day_stress": return st ? st.avg : null;
        case "day_hr": return hr ? hr.avg : null;
        case "body_battery": return bb ? bb.avg : null;
        case "steps": return steps != null ? steps : null;
        case "agent_tokens": return h ? (h.input_tok + h.output_tok) : null;
        case "agent_msgs": return h ? (h.messages || 0) : null;
        case "agent_calls": return h ? h.calls : null;
        default: {
          const vals = numericEvents(date, key);
          if (!vals.length) return null;
          const additive = key === "caffeine_mg" || key === "hydration_ml";
          return vals.reduce((a, b) => a + b, 0) / (additive ? 1 : vals.length);
        }
      }
    }

    function renderRail() {
      const el = document.getElementById("rail");
      el.innerHTML = visibleDates().map(date => {
        const n = nightsByDate[date];
        const ev = eventsOn(date);
        const h = agent[date];
        const hrv = n && n.hrv_ms != null ? Math.round(n.hrv_ms) : null;
        const hrvCls = hrv == null ? "" : hrv >= 55 ? "high" : hrv < 48 ? "low" : "";
        const total = n ? (n.deep_min + n.rem_min + n.light_min) || 1 : 1;
        const spark = n ? `<div class="spark" title="deep/rem/light">
            <i style="width:${n.deep_min/total*100}%;background:var(--deep)"></i>
            <i style="width:${n.rem_min/total*100}%;background:var(--rem)"></i>
            <i style="width:${n.light_min/total*100}%;background:var(--light)"></i>
          </div>` : `<div class="spark"></div>`;
        const ticks = [];
        if (h && (h.calls || h.messages)) ticks.push("agent");
        ev.forEach(e => {
          ticks.push(kindMeta(e.kind).cls);
        });
        ((DX.flags || {})[date] || []).forEach(f => {
          if (f.level === "diag") ticks.push("diag");           // about the data, after the day's own ticks
          else if (f.level !== "ctx") ticks.unshift(f.level === "bad" ? "flag-bad" : "warn");
        });
        const dt = parseYMD(date);
        const label = pad(dt.getDate()) + " " + dt.toLocaleString("en-US", { month: "short" });
        return `<button type="button" class="day-row ${date === state.selected ? "sel" : ""} ${n ? "" : "gap"}" data-date="${date}">
          <span class="d">${label}</span>
          <span class="hrv ${hrvCls}">${hrv == null ? "—" : hrv}</span>
          ${spark}
          <span class="ticks">${ticks.slice(0, 6).map(c => `<b class="${c}"></b>`).join("")}</span>
        </button>`;
      }).join("");
      el.querySelectorAll(".day-row").forEach(btn => {
        btn.addEventListener("click", () => {
          state.selected = btn.dataset.date;
          render();
        });
      });
      if (railFollowed !== state.selected) {
        railFollowed = state.selected;
        // Nudge only the rail's own scroll (never the window): align the selected row with the nearest edge.
        const sel = el.querySelector(".day-row.sel");
        if (sel) {
          const a = sel.getBoundingClientRect(), box = el.getBoundingClientRect();
          const top = box.top + el.clientTop, bottom = top + el.clientHeight;
          if (a.top < top) el.scrollTop += a.top - top;
          else if (a.bottom > bottom) el.scrollTop += a.bottom - bottom;
        }
      }
    }

    function hypnoSVG(night) {
      if (!night) return `<p class="empty">No sleep window.</p>`;
      const stages = (DATA.stages && DATA.stages[String(night.sleep_id)]) || [];
      // Served pages carry every night's stages from the store; a static build has the last 14 nights.
      if (!stages.length) return `<p class="empty">${DATA.stages_source === "store"
        ? "No stage timeline recorded for this night."
        : "No stage timeline for this night (only last 14 nights loaded)."}</p>`;
      const segments = stageSegmentsFor(night);
      const t0 = segments[0].t0;
      const t1 = segments[segments.length - 1].t1;
      const span = Math.max(t1 - t0, 1);
      const bars = segments.map(s => {
        const x = ((s.t0 - t0) / span) * 100;
        const w = Math.max((s.durSec / span) * 100, 0.3);
        const cls = "hypno-stage stage-" + String(s.stage || "").toLowerCase();
        return `<rect class="${esc(cls)}" x="${x}" y="8" width="${w}" height="48" fill="${NIGHT_STAGE_COLORS[s.stage] || "#666"}" />`;
      }).join("");
      const hid = laneHoverStagesRegister(`hypno:${night.calendar_date}`, {
        group: "night",
        viewW: 100,
        padX: 0,
        plotW: 100,
        t0,
        t1,
        segments,
      });
      return `<svg class="hypno" data-hover="${hid}" viewBox="0 0 100 64" preserveAspectRatio="none">${bars}<line class="crosshair-line" x1="0" y1="4" x2="0" y2="60" vector-effect="non-scaling-stroke" /></svg>
        <div class="legend">
          <span><i style="background:var(--deep)"></i>Deep ${num(night.deep_min, 0)}m</span>
          <span><i style="background:var(--rem)"></i>REM ${num(night.rem_min, 0)}m</span>
          <span><i style="background:var(--light)"></i>Light ${num(night.light_min, 0)}m</span>
          <span><i style="background:var(--awake)"></i>Awake ${num(night.awake_min, 0)}m</span>
        </div>`;
    }

    function sparkline(dates, key, color) {
      const vals = dates.map(d => seriesValue(d, key)).map(v => (v == null ? null : Number(v)));
      const nums = vals.filter(v => v != null);
      if (!nums.length) return `<p class="empty">No ${esc(key)} in range.</p>`;
      const min = Math.min(...nums);
      const max = Math.max(...nums);
      const span = max - min || 1;
      const w = 100, h = 56, p = 4;
      let d = "";
      vals.forEach((v, i) => {
        if (v == null) return;
        const x = p + (i / Math.max(dates.length - 1, 1)) * (w - 2 * p);
        const y = h - p - ((v - min) / span) * (h - 2 * p);
        d += (d && vals[i - 1] != null ? " L " : " M ") + x.toFixed(2) + " " + y.toFixed(2);
      });
      return `<svg class="metric-line" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
        <path d="${d}" fill="none" stroke="${color}" stroke-width="1.4" />
      </svg>`;
    }

    function scatter(dates, xk, yk) {
      const pts = dates.map(d => ({ d, x: seriesValue(d, xk), y: seriesValue(d, yk) }))
        .filter(p => p.x != null && p.y != null);
      if (pts.length < 2) return `<p class="empty">Need at least two days with both series.</p>`;
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      const xmin = Math.min(...xs), xmax = Math.max(...xs);
      const ymin = Math.min(...ys), ymax = Math.max(...ys);
      const xspan = xmax - xmin || 1, yspan = ymax - ymin || 1;
      const dots = pts.map(p => {
        const x = 8 + ((p.x - xmin) / xspan) * 84;
        const y = 8 + (1 - (p.y - ymin) / yspan) * 84;
        const sel = p.d === state.selected;
        return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${sel ? 2.4 : 1.5}" fill="${sel ? "#d08a3a" : "#8b9bb8"}" />`;
      }).join("");
      const sx = typeof SER !== "undefined" ? SER[xk] : null, sy = typeof SER !== "undefined" ? SER[yk] : null;
      return `<svg class="chart" viewBox="0 0 100 100">
        <line x1="8" y1="92" x2="92" y2="92" stroke="#322f27" />
        <line x1="8" y1="8" x2="8" y2="92" stroke="#322f27" />
        ${dots}
      </svg>
      <div class="legend"><span>x ${esc(xk)} ${num(displayValue(sx, xmin),1)}–${num(displayValue(sx, xmax),1)}</span><span>y ${esc(yk)} ${num(displayValue(sy, ymin),1)}–${num(displayValue(sy, ymax),1)}</span><span>n=${pts.length}</span></div>`;
    }

    function chipsFor(night, date) {
      const chips = derivedChips(date);
      if (!night) {
        chips.push(dval("tst_h", date) != null
          ? `<span class="chip">Outside 90-day raw extract · derived only</span>`
          : `<span class="chip">No Garmin night</span>`);
      } else {
        if (night.hrv_true_high) chips.push(`<span class="chip good" title="Fixed heuristic threshold: overnight HRV ≥55 ms (not baseline-adjusted)">HRV elevated (≥55 ms heuristic)</span>`);
        else if (night.hrv_ms != null) chips.push(`<span class="chip" title="Fixed heuristic threshold: overnight HRV <55 ms">HRV &lt;55 ms (heuristic)</span>`);
        if (night.sleep_h != null && night.sleep_h < 4) chips.push(`<span class="chip bad">Short night ${night.sleep_h}h</span>`);
        const wakeH = night.local_wake ? Number(String(night.local_wake).slice(11, 13)) : null;
        if (wakeH != null && wakeH >= 2 && wakeH <= 5 && night.sleep_h < 5.5) {
          chips.push(`<span class="chip warn">Early wake ${hourMin(night.local_wake)}</span>`);
        }
        if (night.hrv_true_high && (night.deep_min < 60 || night.rem_min === 0)) {
          chips.push(`<span class="chip warn" title="High overnight HRV with low deep/REM sleep: autonomic stillness without restorative sleep architecture">Calm ≠ restored (heuristic)</span>`);
        }
        if (night.hrv_ms != null && night.hrv_baseline_21d != null) {
          const dlt = night.hrv_ms - night.hrv_baseline_21d;
          chips.push(`<span class="chip">${dlt >= 0 ? "+" : ""}${dlt.toFixed(0)} vs 21-night baseline</span>`);
        }
        // Garmin's own scores: quiet context, never struck through; the chart page files them as noise).
        chips.push(`<span class="chip vendor" title="Garmin's proprietary sleep score: context only, not a clinical measure">Sleep score ${night.sleep_score ?? "—"} (vendor)</span>`);
        chips.push(`<span class="chip vendor" title="Garmin proprietary categorization, not a clinical classification">Garmin HRV status: ${esc(night.hrv_status || "—")} (vendor)</span>`);
      }
      const h = agent[date];
      if (h && (h.messages || 0) > 80) chips.push(`<span class="chip warn">Agent primed · ${h.messages} msgs</span>`);
      else if (h && (h.calls || 0) > 0) chips.push(`<span class="chip">Agent ${h.calls} calls</span>`);
      return chips.join("");
    }
