    // ---------------------------------------------------------------- View mode toggle & intraday timelines
    const LS_REVIEW_UI = "constellation.review.ui.v1";
    {
      const savedUI = loadJSON(LS_REVIEW_UI, {});
      if (savedUI && (savedUI.view === "day" || savedUI.view === "night" || savedUI.view === "fullday")) state.view = savedUI.view;
    }
    function syncViewToggle() {
      const v = (state.view === "day" || state.view === "fullday") ? state.view : "night";
      document.body.dataset.view = v;
      const tg = document.getElementById("viewToggle");
      if (tg) tg.dataset.view = v;
      document.querySelectorAll("#viewToggle [data-view]").forEach(b => {
        const on = b.dataset.view === v;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }
    function setView(v) {
      state.view = (v === "day" || v === "fullday") ? v : "night";
      saveJSON(LS_REVIEW_UI, { view: state.view });
      syncViewToggle();
      render();
    }

    function ymdFromShifted(ts) {
      const d = new Date(ts * 1000);
      return d.getUTCFullYear() + "-" + pad(d.getUTCMonth() + 1) + "-" + pad(d.getUTCDate());
    }
    function minFromShifted(ts) {
      const d = new Date(ts * 1000);
      return d.getUTCHours() * 60 + d.getUTCMinutes();
    }
    function minToHM(m) {
      const c = Math.max(0, Math.min(1440, Math.round(m)));
      return pad(Math.floor(c / 60)) + ":" + pad(c % 60);
    }

    const INTRA_KEYS = ["heart_rate", "stress", "body_battery", "steps"];
    const INTRA_BY_DAY = {};
    const INTRA_DAYS = new Set();
    // Index DATA.intra (UTC epoch buckets) by America/New_York day and minute of day. A served page
    // calls it again, rebuilding in place, after it merges a fetched window.
    function indexIntra() {
      INTRA_DAYS.clear();
      INTRA_KEYS.forEach(k => {
        const byDay = {};
        const raw = (DATA.intra && DATA.intra[k]) || [];
        const acc = {};
        raw.forEach(p => {
          if (p == null || p.v == null) return;
          const ts = etShift(p.t);
          const d = ymdFromShifted(ts);
          const m = minFromShifted(ts);
          const key = d + "|" + m;
          if (!acc[key]) acc[key] = { d, m, s: 0, n: 0 };
          acc[key].s += Number(p.v);
          acc[key].n += 1;
          INTRA_DAYS.add(d);
        });
        Object.values(acc).forEach(x => {
          (byDay[x.d] || (byDay[x.d] = [])).push({ m: x.m, v: k === "steps" ? Math.round(x.s / x.n) : x.s / x.n });
        });
        Object.values(byDay).forEach(arr => arr.sort((a, b) => a.m - b.m));
        INTRA_BY_DAY[k] = byDay;
      });
    }
    indexIntra();

    // Served pages fetch intraday windows on demand: the selected day plus the INTRA_LOOKBACK days
    // before it, which are its baseline pool. A static build has no API and keeps its embedded window.
    const INTRA_SERVED = window.CONSTELLATION_SERVED === true;
    const INTRA_LOOKBACK = 28;
    const INTRA_LOADED = new Set(); // ET days fetched from the store, with or without samples
    // The Day lanes need INTRA_KEYS; the Night view's overnight lanes also use HRV and respiration.
    const INTRA_FETCH_KEYS = INTRA_KEYS.concat(["hrv", "respiration"]);
    let intraPending = null;
    let intraError = null;
    if (DATA.intra_window) {
      for (let d = DATA.intra_window.start; d < DATA.intra_window.end; d = shiftYMD(d, 1)) INTRA_LOADED.add(d);
    }
    function intraState(dates) {
      if (!INTRA_SERVED) return "static";
      if (dates.every(d => INTRA_LOADED.has(d))) return "loaded";
      return intraError ? "error" : "loading";
    }
    // Wording for a day without intraday samples. Null on a static page: callers keep their own text.
    function intraGapText(dates, short) {
      const st = intraState(dates), d = dates[dates.length - 1];
      if (st === "loading") return short ? "loading intraday" : `Loading intraday for ${d}`;
      if (st === "error") return short ? "intraday unavailable" : `Intraday for ${d} is unavailable (${intraError.message})`;
      if (st === "loaded") return short ? "no intraday samples" : `No intraday samples recorded on ${d}`;
      return null;
    }
    function intraMerge(series) {
      DATA.intra = DATA.intra || {};
      Object.entries(series || {}).forEach(([k, s]) => {
        const byT = new Map((DATA.intra[k] || []).map(p => [p.t, p]));
        (s.points || []).forEach(([t, v]) => byT.set(t, { t, v }));
        DATA.intra[k] = [...byT.values()].sort((a, b) => a.t - b.t);
      });
    }
    // Fetch the days `date` needs that aren't loaded yet, then re-render. One request at a time; after
    // a failure, wait 30 s before trying again.
    function intraEnsure(date) {
      if (!INTRA_SERVED || !date || intraPending) return;
      if (intraError && Date.now() - intraError.at < 30000) return;
      const need = [];
      // One day more than the pool: the earliest pooled night can start the evening before its day.
      for (let i = INTRA_LOOKBACK + 1; i >= 0; i--) {
        const d = shiftYMD(date, -i);
        if (!INTRA_LOADED.has(d)) need.push(d);
      }
      if (!need.length) return;
      const start = need[0], end = shiftYMD(need[need.length - 1], 1);
      intraPending = { start, end };
      fetch(`/api/intraday?start=${start}&end=${end}&keys=${INTRA_FETCH_KEYS.join(",")}`, { cache: "no-store" })
        .then(async r => {
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.detail || "HTTP " + r.status);
          return j;
        })
        .then(j => {
          intraMerge(j.series);
          for (let d = start; d < end; d = shiftYMD(d, 1)) INTRA_LOADED.add(d);
          intraError = null;
          indexIntra();
        })
        .catch(e => { intraError = { message: String(e.message || e), at: Date.now() }; })
        .finally(() => { intraPending = null; render(); });
    }

    const INTRA_META = {
      heart_rate: {
        label: "Heart rate", unit: "bpm", color: "#c45c52",
        bandFill: "rgba(196, 92, 82, 0.17)", bandStroke: "#8a4b45",
        floor: 2.5, minB: 38, maxB: 195, better: "down",
        refDef: "hr_wake",
        tip: "Intraday 5-min heart-rate samples (America/New_York wall clock) vs your personal diurnal baseline band (clock-slot median ± 1.4826·MAD across reference days)."
      },
      stress: {
        label: "Stress", unit: "", color: "#d08a3a",
        bandFill: "rgba(208, 138, 58, 0.17)", bandStroke: "#8a5e28",
        floor: 4.0, minB: 0, maxB: 100, better: "down",
        refDef: "stress_awake",
        tip: "Intraday 5-min Garmin stress (0–100, HRV-derived; ≤25 parasympathetic rest, ≥51 high load) vs your personal diurnal baseline band."
      },
      body_battery: {
        label: "Body Battery", unit: "", color: "#6aa89a",
        bandFill: "rgba(106, 168, 154, 0.17)", bandStroke: "#3f6a60",
        floor: 4.0, minB: 5, maxB: 100, better: "up",
        refDef: "bb_peak",
        tip: "Intraday 5-min Body Battery (Garmin's proprietary composite energy model — overnight charge → morning peak → daytime drain, not a direct measurement) vs your personal diurnal baseline band."
      },
      steps: {
        label: "Steps (cumul. + 15m bins)", unit: "steps", color: "#7d9a64",
        bandFill: "rgba(125, 154, 100, 0.17)", bandStroke: "#4f643e",
        floor: 20.0, minB: 0, maxB: 25000, better: "up",
        refDef: "steps",
        tip: "Intraday 15-min step bins (bars) and cumulative day-so-far step curve (line) vs your personal diurnal cumulative step baseline band."
      }
    };

    // Reference days for `date`'s band: loaded days within INTRA_LOOKBACK days either side, except
    // `date` itself. The band prefers the prior ones; later days fill in only when prior days are too
    // few. The bound keeps a band independent of what else the page has fetched.
    function intraPoolDays(key, date) {
      const lo = shiftYMD(date, -INTRA_LOOKBACK), hi = shiftYMD(date, INTRA_LOOKBACK);
      return Object.keys(INTRA_BY_DAY[key] || {}).filter(d => d !== date && d >= lo && d <= hi).sort();
    }

    // Compute 48 half-hour clock-slot personal baseline band (median ± 1.4826·MAD) for `key` on `date`.
    function intraBaselineBand(key, date, startMinute = 0) {
      const meta = INTRA_META[key];
      const byDay = INTRA_BY_DAY[key] || {};
      const allDays = intraPoolDays(key, date);
      const priorDays = allDays.filter(d => d < date);
      const slots = [];
      if (key === "steps") {
        const dayMaxM = {};
        const dayCumAt = {};
        allDays.forEach(d => {
          const arr = byDay[d] || [];
          if (!arr.length) return;
          dayMaxM[d] = arr[arr.length - 1].m;
          if (startMinute === 0) {
            dayCumAt[d] = endM => {
              let s = 0;
              for (let i = 0; i < arr.length && arr[i].m <= endM; i++) s += arr[i].v;
              return s;
            };
          } else {
            // startMinute === 720 (noon-start 24h cycle)
            dayCumAt[d] = endM => {
              let s = 0;
              if (endM <= 720) {
                for (let i = 0; i < arr.length; i++) {
                  if (arr[i].m > 720 && arr[i].m <= 720 + endM) s += arr[i].v;
                }
              } else {
                for (let i = 0; i < arr.length; i++) {
                  if (arr[i].m > 720) s += arr[i].v;
                }
                const nextD = shiftYMD(d, 1);
                const nextArr = byDay[nextD] || arr;
                for (let i = 0; i < nextArr.length; i++) {
                  if (nextArr[i].m <= endM - 720) s += nextArr[i].v;
                }
              }
              return s;
            };
          }
        });
        const st28 = priorStats("steps", date, 28);
        const target28 = st28 ? st28.m : 600;
        const spread28 = st28 && st28.s > 10 ? st28.s : Math.max(80, target28 * 0.35);
        let prevLo = 0, prevMed = 0, prevHi = 0;
        for (let s = 0; s < 48; s++) {
          const endM = (s + 1) * 30;
          const m = s * 30 + 15;
          const coveredPrior = priorDays.filter(d => (dayMaxM[d] || 0) >= (startMinute === 0 ? endM - 45 : 720));
          const coveredAll = allDays.filter(d => (dayMaxM[d] || 0) >= (startMinute === 0 ? endM - 45 : 720));
          let provenance = "prior28";
          let pool = coveredPrior;
          if (coveredPrior.length < 3) {
            pool = coveredAll;
            provenance = "all_fallback";
          }
          let medV, rsdV, heuristic = false;
          if (pool.length >= 2) {
            const vals = pool.map(d => dayCumAt[d](endM));
            medV = median(vals);
            rsdV = Math.max(1.4826 * median(vals.map(v => Math.abs(v - medV))), meta.floor);
          } else {
            heuristic = true;
            provenance = "synthetic";
            let frac;
            if (startMinute === 0) {
              frac = endM <= 420 ? 0.03 * (endM / 420) : 0.03 + 0.97 * Math.min(1, (endM - 420) / 900);
            } else {
              if (endM <= 660) frac = 0.50 * (endM / 660);
              else if (endM <= 1140) frac = 0.50 + 0.03 * ((endM - 660) / 480);
              else frac = 0.53 + 0.47 * Math.min(1, (endM - 1140) / 300);
            }
            medV = target28 * frac;
            rsdV = Math.max(meta.floor, spread28 * Math.sqrt(frac));
          }
          prevMed = Math.max(prevMed, medV);
          prevLo = Math.max(prevLo, Math.max(0, prevMed - rsdV));
          prevHi = Math.max(prevHi, prevMed + rsdV);
          slots.push({ m, med: prevMed, lo: prevLo, hi: prevHi, rsd: Math.max(rsdV, meta.floor), heuristic, provenance });
        }
        return slots;
      }
      const st28 = priorStats(meta.refDef, date, 28);
      const fallbackMed = st28 ? st28.m : (key === "heart_rate" ? 68 : key === "stress" ? 32 : 55);
      const fallbackRsd = st28 && st28.s > meta.floor ? st28.s : meta.floor * 2.5;
      for (let s = 0; s < 48; s++) {
        const m = s * 30 + 15;
        const clockM = (startMinute + m) % 1440;
        const collect = days => {
          const out = [];
          days.forEach(d => {
            const arr = byDay[d] || [];
            for (let i = 0; i < arr.length; i++) {
              const diff = Math.abs(arr[i].m - clockM);
              const circ = startMinute === 0 ? diff : Math.min(diff, 1440 - diff);
              if (circ <= 45) out.push(arr[i].v);
            }
          });
          return out;
        };
        let vals = collect(priorDays);
        let provenance = "prior28";
        if (vals.length < 6) {
          vals = collect(allDays);
          provenance = "all_fallback";
        }
        let medV = fallbackMed, rsdV = fallbackRsd, heuristic = false;
        if (vals.length >= 3) {
          medV = median(vals);
          rsdV = Math.max(1.4826 * median(vals.map(v => Math.abs(v - medV))), meta.floor);
        } else {
          heuristic = true;
          provenance = "synthetic";
        }
        const lo = Math.max(meta.minB, medV - rsdV);
        const hi = Math.min(meta.maxB, medV + rsdV);
        slots.push({ m, med: medV, lo, hi, rsd: rsdV, heuristic, provenance });
      }
      return slots;
    }

    function sleepWakeMin(night) {
      if (!night || !night.local_wake) return null;
      const hm = String(night.local_wake).slice(11, 16).split(":").map(Number);
      return hm.length === 2 && !Number.isNaN(hm[0]) ? hm[0] * 60 + hm[1] : null;
    }

    const NIGHT_STAGE_COLORS = { DEEP: "#3d4a7a", LIGHT: "#6d7a8e", REM: "#c9843a", AWAKE: "#c45c52" };
    const NIGHT_STAGE_NAMES = { DEEP: "Deep sleep", LIGHT: "Light sleep", REM: "REM sleep", AWAKE: "Awake" };

    /** Formats UTC epoch seconds as HH:MM in America/New_York. */
    function etHM(t) {
      const d = new Date((t + etOffset(t) * 3600) * 1000);
      return pad(d.getUTCHours()) + ":" + pad(d.getUTCMinutes());
    }

    /** Formats a duration in seconds compactly for hypnogram tooltips. */
    function stageDurationText(sec) {
      const mins = Math.round(Math.max(0, sec) / 60);
      if (mins < 1) return Math.max(1, Math.round(sec)) + "s";
      const h = Math.floor(mins / 60), m = mins % 60;
      return h ? (m ? `${h}h ${m}m` : `${h}h`) : `${mins}m`;
    }

    /** Parses sleep stage intervals for a night into UTC-second segments. */
    function stageSegmentsFor(night) {
      if (!night) return [];
      const raw = (DATA.stages && DATA.stages[String(night.sleep_id)]) || [];
      const out = [];
      for (const s of raw) {
        const t0 = Date.parse(String(s.start).replace(" ", "T") + "Z") / 1000;
        const t1 = Date.parse(String(s.end).replace(" ", "T") + "Z") / 1000;
        if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) {
          out.push({ stage: s.stage, t0, t1, durSec: t1 - t0 });
        }
      }
      return out;
    }

    // Garmin nap windows from the snapshot's DATA.naps, keyed by Garmin's nap date (the local day
    // the nap started). Shown as Garmin reported them; the derived metrics clip any part inside the
    // night's sleep window.
    const NAP_SOURCES = { automatic: "detected automatically", manual_device: "started on the watch", manual_connect: "entered in Garmin Connect" };
    const NAP_WINDOWS = [];
    Object.entries(DATA.naps || {}).forEach(([day, list]) => (list || []).forEach(n => {
      const t0 = Date.parse(String(n.start).replace(" ", "T") + "Z") / 1000;
      const t1 = Date.parse(String(n.end).replace(" ", "T") + "Z") / 1000;
      if (Number.isFinite(t0) && Number.isFinite(t1) && t1 > t0) NAP_WINDOWS.push({ day, t0, t1, source: n.source || "", feedback: n.feedback || "" });
    }));
    NAP_WINDOWS.sort((a, b) => a.t0 - b.t0);
    /** Nap windows overlapping the UTC-second span [a, b]. */
    function napWindowsIn(a, b) { return NAP_WINDOWS.filter(n => n.t0 < b && n.t1 > a); }
    /** Nap windows Garmin dates to this local day. */
    function napWindowsOn(ymd) { return NAP_WINDOWS.filter(n => n.day === ymd); }
    /** Garmin's nap feedback code as words: IDEAL_TIMING_LONG_DURATION_LOW_NEED -> "ideal timing, long duration, low need". */
    function napFeedbackText(code) {
      return String(code || "").toLowerCase().replace(/_(timing|duration|need)_/g, " $1, ").replace(/_/g, " ");
    }
    /** Lane rectangles for the naps inside [t0, t1]; xOfT maps UTC seconds to the lane's x. */
    function napRects(t0, t1, xOfT, y, h) {
      return napWindowsIn(t0, t1).map(n => {
        const x0 = xOfT(Math.max(n.t0, t0)), x1 = xOfT(Math.min(n.t1, t1));
        return `<rect class="nap-win" x="${x0.toFixed(1)}" y="${y}" width="${Math.max(0.8, x1 - x0).toFixed(1)}" height="${h}" fill="rgba(61,74,122,0.30)" />`;
      }).join("");
    }

    /** Returns UTC epoch seconds for 00:00 America/New_York on YYYY-MM-DD. */
    function dayMidnightUtc(ymd) {
      const [Y, M, D] = ymd.split("-").map(Number);
      const naive = Date.UTC(Y, M - 1, D, 0, 0, 0) / 1000;
      const guess = naive - etOffset(naive + 5 * 3600) * 3600;
      return naive - etOffset(guess) * 3600;
    }

    // Linked hover state and tooltips for review lanes and hypnograms. Each chart registers under a
    // stable id with its group ("day" | "night" | "fullday") and UTC [t0, t1] domain so pointer
    // hover activates the primary chart (#laneTip) plus matching-timestamp sibling crosshairs/tips.
    const LANE_HOVER = {};
    const LANE_VIEW_W = 240;
    const SYNC_TIPS = [];
    function laneHoverMaxDx(binFrac, plotW) { return 1.6 * binFrac * plotW; }
    function laneHoverRegister(id, samples, label, maxDx, meta) {
      const m = meta || {};
      const viewW = m.viewW || LANE_VIEW_W;
      const padX = m.padX != null ? m.padX : 4;
      LANE_HOVER[id] = {
        id,
        kind: "lane",
        samples,
        label,
        maxDx,
        group: m.group || "",
        viewW,
        padX,
        plotW: m.plotW || (viewW - 2 * padX),
        t0: m.t0,
        t1: m.t1,
        tolSec: m.tolSec || 155,
        date: m.date || "",
        dayWall: Boolean(m.dayWall),
      };
      return id;
    }
    function laneHoverStagesRegister(id, meta) {
      const m = meta || {};
      const viewW = m.viewW || 100;
      const padX = m.padX != null ? m.padX : 0;
      LANE_HOVER[id] = {
        id,
        kind: "stages",
        group: m.group || "",
        viewW,
        padX,
        plotW: m.plotW || (viewW - 2 * padX),
        t0: m.t0,
        t1: m.t1,
        segments: m.segments || [],
        sleepWin: m.sleepWin || null,
        naps: m.naps || [],
      };
      return id;
    }
    function laneTipEl() {
      let el = document.getElementById("laneTip");
      if (!el) {
        el = document.createElement("div");
        el.id = "laneTip";
        el.className = "lane-tip";
        document.body.appendChild(el);
      }
      return el;
    }
    function syncTipEl(idx) {
      if (!SYNC_TIPS[idx]) {
        const el = document.createElement("div");
        el.className = "lane-tip lane-tip-sync";
        document.body.appendChild(el);
        SYNC_TIPS[idx] = el;
      }
      return SYNC_TIPS[idx];
    }
    function hideTip(el) {
      if (!el) return;
      el.classList.remove("on");
      delete el.dataset.tipFor;
    }
    function clearLaneHover() {
      hideTip(document.getElementById("laneTip"));
      for (const el of SYNC_TIPS) hideTip(el);
      document.querySelectorAll("svg[data-hover] line.crosshair-line.on").forEach(ln => ln.classList.remove("on"));
    }
    function setCrosshair(svg, viewX) {
      const ln = svg && svg.querySelector("line.crosshair-line");
      if (!ln) return;
      if (viewX == null) { ln.classList.remove("on"); return; }
      const xStr = String(Math.round(viewX * 100) / 100);
      ln.setAttribute("x1", xStr);
      ln.setAttribute("x2", xStr);
      ln.classList.add("on");
    }
    function tToViewX(reg, t) {
      const span = Math.max(1, reg.t1 - reg.t0);
      return reg.padX + Math.max(0, Math.min(1, (t - reg.t0) / span)) * reg.plotW;
    }
    function findStageSegment(segments, t) {
      if (!segments || !segments.length) return null;
      for (let i = 0; i < segments.length; i++) {
        const s = segments[i];
        if (t >= s.t0 && (t < s.t1 || (i === segments.length - 1 && t <= s.t1))) return s;
      }
      return null;
    }
    function nearestByT(samples, t) {
      let best = null, bestDt = Infinity;
      for (const s of samples) {
        if (!Number.isFinite(s.t)) continue;
        const dt = Math.abs(s.t - t);
        if (dt < bestDt) { best = s; bestDt = dt; }
      }
      return best ? { s: best, dt: bestDt } : null;
    }
    function stageTipHTML(reg, anchorT) {
      const seg = findStageSegment(reg.segments, anchorT);
      if (seg) {
        const color = NIGHT_STAGE_COLORS[seg.stage] || "#666";
        const name = NIGHT_STAGE_NAMES[seg.stage] || seg.stage;
        const dur = stageDurationText(seg.durSec);
        return `<i class="tip-swatch" style="background:${color}"></i><b>${esc(name)}</b> ${esc(dur)}<br><small>${esc(etStamp(anchorT))} · ${esc(etHM(seg.t0))}–${esc(etHM(seg.t1))}</small>`;
      }
      if (reg.sleepWin && anchorT >= reg.sleepWin.onsetUtc && anchorT <= reg.sleepWin.wakeUtc) {
        const dur = stageDurationText(reg.sleepWin.wakeUtc - reg.sleepWin.onsetUtc);
        return `<b>Sleep window</b> ${esc(dur)}<br><small>${esc(etStamp(anchorT))} · ${esc(etHM(reg.sleepWin.onsetUtc))}–${esc(etHM(reg.sleepWin.wakeUtc))}</small>`;
      }
      const nap = (reg.naps || []).find(n => anchorT >= n.t0 && anchorT < n.t1);
      if (nap) {
        return `<b>Nap</b> ${esc(stageDurationText(nap.t1 - nap.t0))}<br><small>${esc(etStamp(anchorT))} · ${esc(etHM(nap.t0))}–${esc(etHM(nap.t1))}</small>`;
      }
      if (reg.sleepWin) {
        const phase = anchorT < reg.sleepWin.onsetUtc ? "Before sleep" : "After wake";
        return `<b>Daytime</b> · ${phase}<br><small>${esc(etStamp(anchorT))}</small>`;
      }
      return `<b>Hypnogram</b><br><small>${esc(etStamp(anchorT))}</small>`;
    }
    function laneTipHTML(reg, sample, anchorT) {
      if (sample) {
        return `<b>${esc(reg.label)}</b> ${esc(sample.value)}<br><small>${esc(sample.when)}${sample.note ? " · " + esc(sample.note) : ""}</small>`;
      }
      const when = reg.dayWall
        ? etLabelYMD(reg.date, Math.max(0, Math.min(1440, Math.round((anchorT - reg.t0) / 60))))
        : etStamp(anchorT);
      return `<b>${esc(reg.label)}</b> no sample<br><small>${esc(when)}</small>`;
    }
    function placePrimaryTip(tip, ev) {
      tip.classList.add("on");
      const w = tip.offsetWidth, h = tip.offsetHeight;
      const left = ev.clientX + 14 + w > window.innerWidth ? ev.clientX - 14 - w : ev.clientX + 14;
      const rawTop = ev.clientY - 40;
      const top = rawTop + h > window.innerHeight - 4 ? Math.max(4, window.innerHeight - h - 4) : Math.max(4, rawTop);
      tip.style.left = Math.max(4, left) + "px";
      tip.style.top = top + "px";
    }
    function placeSiblingTip(tip, svg, reg, crossViewX) {
      const r = svg.getBoundingClientRect();
      if (!r.width || !r.height || r.bottom <= 4 || r.top >= window.innerHeight - 4) {
        hideTip(tip);
        return;
      }
      tip.classList.add("on");
      const tipW = tip.offsetWidth, tipH = tip.offsetHeight;
      const boxEl = svg.closest(".intra-lane, .fullday-overview-wrap, .panel") || svg;
      const box = boxEl.getBoundingClientRect();
      const crossX = r.left + (crossViewX / reg.viewW) * r.width;
      const minL = Math.max(4, box.left + 4);
      const maxL = Math.max(minL, Math.min(window.innerWidth - 4, box.right - 4) - tipW);
      const rightPos = crossX + 8;
      const left = rightPos <= maxL ? Math.max(minL, rightPos) : Math.max(minL, Math.min(maxL, crossX - 8 - tipW));
      const rawTop = r.height < 60 ? r.top + 2 : r.top + 4;
      const top = Math.max(4, Math.min(window.innerHeight - tipH - 4, rawTop));
      tip.style.left = left + "px";
      tip.style.top = top + "px";
    }
    function resolvePrimaryHover(svg, reg, ev) {
      const r = svg.getBoundingClientRect();
      if (!r.width) return null;
      const x = (ev.clientX - r.left) * (reg.viewW / r.width);
      if (reg.kind === "lane") {
        if (!reg.samples.length || !Number.isFinite(reg.t0) || !Number.isFinite(reg.t1)) return null;
        let best = null;
        for (const s of reg.samples) {
          const d = Math.abs(s.x - x);
          if (!best || d < best.d) best = { s, d };
        }
        if (!best || best.d > reg.maxDx) return null;
        return { anchorT: best.s.t, viewX: best.s.x, html: laneTipHTML(reg, best.s, best.s.t) };
      }
      if (!Number.isFinite(reg.t0) || !Number.isFinite(reg.t1)) return null;
      if (x < reg.padX - 6 || x > reg.padX + reg.plotW + 6) return null;
      const frac = Math.max(0, Math.min(1, (x - reg.padX) / Math.max(1, reg.plotW)));
      const anchorT = reg.t0 + frac * (reg.t1 - reg.t0);
      return { anchorT, viewX: reg.padX + frac * reg.plotW, html: stageTipHTML(reg, anchorT) };
    }
    function laneHoverAt(ev) {
      const tip = laneTipEl();
      const svg = ev.target && ev.target.closest ? ev.target.closest("svg[data-hover]") : null;
      const reg = svg && LANE_HOVER[svg.dataset.hover];
      if (!reg) { clearLaneHover(); return; }
      const primary = resolvePrimaryHover(svg, reg, ev);
      if (!primary) { clearLaneHover(); return; }

      setCrosshair(svg, primary.viewX);
      tip.dataset.tipFor = reg.id;
      tip.innerHTML = primary.html;
      placePrimaryTip(tip, ev);

      for (const el of SYNC_TIPS) hideTip(el);
      const container = document.getElementById("stage") || document;
      let syncIdx = 0;
      for (const sibSvg of container.querySelectorAll("svg[data-hover]")) {
        if (sibSvg === svg) continue;
        const sibReg = LANE_HOVER[sibSvg.dataset.hover];
        if (!sibReg || sibReg.group !== reg.group) continue;
        if (!Number.isFinite(sibReg.t0) || !Number.isFinite(sibReg.t1)) { setCrosshair(sibSvg, null); continue; }
        if (primary.anchorT < sibReg.t0 || primary.anchorT > sibReg.t1) {
          setCrosshair(sibSvg, null);
          continue;
        }
        const sibX = tToViewX(sibReg, primary.anchorT);
        setCrosshair(sibSvg, sibX);
        const sTip = syncTipEl(syncIdx++);
        sTip.dataset.tipFor = sibReg.id;
        if (sibReg.kind === "stages") {
          sTip.innerHTML = stageTipHTML(sibReg, primary.anchorT);
        } else {
          const hit = nearestByT(sibReg.samples, primary.anchorT);
          const sample = hit && hit.dt <= sibReg.tolSec ? hit.s : null;
          sTip.innerHTML = laneTipHTML(sibReg, sample, primary.anchorT);
        }
        placeSiblingTip(sTip, sibSvg, sibReg, sibX);
      }
    }
    document.addEventListener("pointermove", laneHoverAt, { passive: true });
    document.addEventListener("pointerdown", laneHoverAt, { passive: true });
    document.addEventListener("pointerleave", clearLaneHover, { passive: true });
    window.addEventListener("blur", clearLaneHover);
    window.addEventListener("scroll", clearLaneHover, { capture: true, passive: true });

    function intraLaneSVG(key, date, night) {
      const meta = INTRA_META[key];
      const pts = (INTRA_BY_DAY[key] && INTRA_BY_DAY[key][date]) || [];
      const band = intraBaselineBand(key, date);
      const W = 240, H = 68, padX = 4, padY = 6;
      const plotW = W - 2 * padX, plotH = H - 2 * padY;
      const xOf = m => padX + (Math.max(0, Math.min(1440, m)) / 1440) * plotW;

      let linePts = pts;
      if (key === "steps") {
        let sum = 0;
        linePts = pts.map(p => { sum += p.v; return { m: p.m, v: sum, bin: p.v }; });
      }

      const allVals = [];
      band.forEach(b => { allVals.push(b.lo, b.hi); });
      linePts.forEach(p => allVals.push(p.v));
      if (!linePts.length) {
        const dm = key === "heart_rate" ? (daily.hr && daily.hr[date])
          : key === "stress" ? (daily.stress && daily.stress[date])
          : key === "body_battery" ? (daily.body_battery && daily.body_battery[date])
          : null;
        if (dm && dm.min != null && dm.max != null) allVals.push(dm.min, dm.max);
        if (key === "steps" && daily.steps && daily.steps[date] != null) allVals.push(0, daily.steps[date]);
      }
      const vmin = allVals.length ? Math.min(...allVals) : meta.minB;
      const vmax = allVals.length ? Math.max(...allVals) : meta.maxB;
      const span = (vmax - vmin) || 1;
      const yOf = v => padY + (1 - (v - vmin) / span) * plotH;

      const upPath = band.map((b, i) => (i ? "L" : "M") + xOf(b.m).toFixed(1) + " " + yOf(b.hi).toFixed(1)).join(" ");
      const loPath = band.slice().reverse().map(b => "L" + xOf(b.m).toFixed(1) + " " + yOf(b.lo).toFixed(1)).join(" ");
      const bandArea = `${upPath} ${loPath} Z`;
      const bandMid = band.map((b, i) => (i ? "L" : "M") + xOf(b.m).toFixed(1) + " " + yOf(b.med).toFixed(1)).join(" ");

      const wakeM = sleepWakeMin(night);
      const sleepRect = wakeM != null && wakeM > 0
        ? `<rect class="sleep-win" x="${padX}" y="${padY}" width="${(xOf(wakeM) - padX).toFixed(1)}" height="${plotH}" fill="rgba(61,74,122,0.20)" />`
        : "";
      const grid = [360, 720, 1080].map(m => {
        const x = xOf(m).toFixed(1);
        return `<line x1="${x}" y1="${padY}" x2="${x}" y2="${H - padY}" stroke="#25231d" stroke-width="0.7" />`;
      }).join("");

      let stepBars = "";
      if (key === "steps" && pts.length) {
        const maxBin = Math.max(40, ...pts.map(p => p.v));
        stepBars = pts.filter(p => p.v > 0).map(p => {
          const bh = Math.max(2, (p.v / maxBin) * (plotH * 0.45));
          const x = Math.max(padX, xOf(p.m) - 1.4);
          return `<rect class="step-bar" x="${x.toFixed(1)}" y="${(H - padY - bh).toFixed(1)}" width="2.2" height="${bh.toFixed(1)}" fill="#7d9a64" fill-opacity="0.55" />`;
        }).join("");
      }

      let lineD = "";
      linePts.forEach((p, i) => {
        const gap = i > 0 && (p.m - linePts[i - 1].m) > 60;
        lineD += (i === 0 || gap ? "M" : "L") + xOf(p.m).toFixed(1) + " " + yOf(p.v).toFixed(1) + " ";
      });

      let nowEl = "", valSummary = "—", bandNote = "", statusNote = "";
      if (linePts.length) {
        const last = linePts[linePts.length - 1];
        const slotIx = Math.min(47, Math.max(0, Math.floor(last.m / 30)));
        const sb = band[slotIx];
        const zNow = sb && sb.rsd > 1e-9 ? (last.v - sb.med) / sb.rsd : 0;
        const zCls = zClass(zNow, meta.better);
        const dotColor = zCls === "bad" ? "#c45c52" : zCls === "good" ? "#7d9a64" : meta.color;
        const lx = xOf(last.m).toFixed(1), ly = yOf(last.v).toFixed(1);
        nowEl = `<line class="now-line" x1="${lx}" y1="${padY}" x2="${lx}" y2="${H - padY}" stroke="#6e685e" stroke-width="0.8" stroke-dasharray="1.5,1.5" />` +
          `<circle class="intra-now" cx="${lx}" cy="${ly}" r="2.6" fill="${dotColor}" stroke="#10100e" stroke-width="0.8" />`;
        const u = meta.unit ? " " + meta.unit : "";
        if (key === "steps") {
          const activeBins = pts.filter(p => p.v > 0).length;
          valSummary = `${Math.round(last.v)}${u}<small>@ ${minToHM(last.m)} · ${activeBins} active bins</small>`;
        } else {
          const vs = linePts.map(p => p.v);
          const loV = Math.min(...vs), hiV = Math.max(...vs);
          valSummary = `${fmt(last.v, key === "heart_rate" ? 0 : 0)}${u}<small>@ ${minToHM(last.m)} · range ${fmt(loV, 0)}–${fmt(hiV, 0)}</small>`;
        }
        const isSynth = sb && (sb.provenance === "synthetic" || sb.heuristic);
        const isFallback = sb && sb.provenance === "all_fallback";
        const bType = isSynth ? " · heuristic band" : isFallback ? " · all-days fallback band" : "";
        const refName = isSynth ? "heuristic" : isFallback ? "all-days" : "28d";
        bandNote = `vs ${refName} median ${fmt(sb.med, 0)} (band ${fmt(sb.lo, 0)}–${fmt(sb.hi, 0)}${bType}) · z ${sgn(zNow, 1)}`;
      } else {
        const dm = key === "heart_rate" ? (daily.hr && daily.hr[date])
          : key === "stress" ? (daily.stress && daily.stress[date])
          : key === "body_battery" ? (daily.body_battery && daily.body_battery[date])
          : null;
        if (key === "steps" && daily.steps && daily.steps[date] != null) {
          const tot = daily.steps[date];
          const ly = yOf(tot).toFixed(1);
          lineD = `M ${padX} ${yOf(0).toFixed(1)} L ${W - padX} ${ly}`;
          valSummary = `${Math.round(tot)} steps<small>daily rollup</small>`;
        } else if (dm && dm.avg != null) {
          const ly = yOf(dm.avg).toFixed(1);
          lineD = `M ${padX} ${ly} L ${W - padX} ${ly}`;
          valSummary = `avg ${fmt(dm.avg, 1)}<small>min ${fmt(dm.min, 0)} · max ${fmt(dm.max, 0)}</small>`;
        }
        const midSlot = band[24];
        const isSynth = midSlot && (midSlot.provenance === "synthetic" || midSlot.heuristic);
        const isFallback = midSlot && midSlot.provenance === "all_fallback";
        const bType = isSynth ? " · heuristic band" : isFallback ? " · all-days fallback band" : "";
        const refName = isSynth ? "heuristic" : isFallback ? "all-days" : "28d";
        bandNote = `vs ${refName} median ${fmt(midSlot.med, 0)} (band ${fmt(midSlot.lo, 0)}–${fmt(midSlot.hi, 0)}${bType})`;
      }
      const prior28Count = band.filter(s => s.provenance === "prior28").length;
      const allFallbackCount = band.filter(s => s.provenance === "all_fallback").length;
      const syntheticCount = band.filter(s => s.provenance === "synthetic" || s.heuristic).length;

      let bandKind = "measured";
      if (!band.length) {
        bandKind = "absent";
      } else if (syntheticCount === band.length) {
        bandKind = "heuristic";
      } else if (allFallbackCount === band.length) {
        bandKind = "fallback";
      } else if (prior28Count === band.length) {
        bandKind = "measured";
      } else {
        bandKind = "mixed";
      }
      if (bandKind === "mixed") {
        bandNote += " · mixed band";
      }

      const bandDays = intraPoolDays(key, date).length;
      const bandProv = `prior:${prior28Count},fallback:${allFallbackCount},synthetic:${syntheticCount}`;
      const t0 = dayMidnightUtc(date), t1 = t0 + 86400;
      const napBands = napRects(t0, t1, t => xOf((t - t0) / 60), padY, plotH);
      const hid = laneHoverRegister(`day:${key}:${date}`, key === "steps"
        ? pts.map((p, i) => ({ t: t0 + p.m * 60, x: xOf(p.m), value: `${p.v} steps`, when: etLabelYMD(date, p.m), note: `15-min bin · ${Math.round(linePts[i].v)} so far` }))
        : pts.map(p => ({ t: t0 + p.m * 60, x: xOf(p.m), value: `${fmt(p.v, 0)}${meta.unit ? " " + meta.unit : ""}`, when: etLabelYMD(date, p.m), note: "5-min avg" })),
        meta.label, laneHoverMaxDx((key === "steps" ? 15 : 5) / 1440, plotW),
        { group: "day", viewW: W, padX, plotW, t0, t1, tolSec: key === "steps" ? 455 : 155, date, dayWall: true });
      return `<div class="intra-lane" data-intra="${esc(key)}" data-pts="${pts.length}" data-band-days="${bandDays}" data-band-kind="${bandKind}" data-band-prov="${bandProv}" title="${esc(meta.tip)}">
        <div class="intra-head"><span class="ih-title">${esc(meta.label)}</span><span class="ih-val">${valSummary}</span></div>
        <svg class="intra-svg" data-hover="${hid}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(meta.label)} intraday timeline with personal baseline band">
          ${sleepRect}${napBands}${grid}
          <path class="band-area" d="${bandArea}" fill="${meta.bandFill}" />
          <path class="band-mid" d="${bandMid}" fill="none" stroke="${meta.bandStroke}" stroke-width="1" stroke-dasharray="2,2" />
          ${stepBars}
          ${lineD ? `<path class="intra-line" d="${lineD.trim()}" fill="none" stroke="${meta.color}" stroke-width="1.6" />` : ""}
          ${nowEl}
          <line class="crosshair-line" x1="0" y1="${padY}" x2="0" y2="${H - padY}" vector-effect="non-scaling-stroke" />
        </svg>
        <div class="intra-meta"><span>00:00</span><span>${esc(bandNote)}</span><span>24:00 ET</span></div>
      </div>`;
    }

    function daySoFarPanel(date, night) {
      const hrPts = (INTRA_BY_DAY.heart_rate && INTRA_BY_DAY.heart_rate[date]) || [];
      const stPts = (INTRA_BY_DAY.stress && INTRA_BY_DAY.stress[date]) || [];
      const bbPts = (INTRA_BY_DAY.body_battery && INTRA_BY_DAY.body_battery[date]) || [];
      const spPts = (INTRA_BY_DAY.steps && INTRA_BY_DAY.steps[date]) || [];
      const lastMin = Math.max(
        hrPts.length ? hrPts[hrPts.length - 1].m : -1,
        stPts.length ? stPts[stPts.length - 1].m : -1,
        bbPts.length ? bbPts[bbPts.length - 1].m : -1,
        spPts.length ? spPts[spPts.length - 1].m : -1
      );
      const isLive = date === lastNight && lastMin >= 0 && lastMin < 1380;
      const wakeM = sleepWakeMin(night);
      const dayT0 = dayMidnightUtc(date), napCount = napWindowsIn(dayT0, dayT0 + 86400).length;
      const napTxt = napCount ? ` · ${napCount} nap${napCount > 1 ? "s" : ""} shaded darker` : "";
      const subNote = lastMin >= 0
        ? `Intraday coverage on ${esc(date)}: <b>00:00 → ${minToHM(lastMin)} ET</b>${isLive ? " (live · day so far)" : " (full day)"}${wakeM != null ? " · wake " + minToHM(wakeM) + " shaded in blue" : ""}${napTxt}. Shaded bands = your personal time-of-day median ± 1.4826·MAD across reference days.`
        : intraGapText([date])
          ? `${esc(intraGapText([date]))}; showing the daily rollup against your personal diurnal baseline bands (median ± 1.4826·MAD).`
          : `Selected day ${esc(date)} is outside the 7-day 5m intraday window; showing daily rollup against your personal diurnal baseline bands (median ± 1.4826·MAD).`;
      return `<div class="panel" id="daySoFar" data-date="${esc(date)}">
        <h2>Day so far · intraday timeline &amp; personal baseline bands</h2>
        <p class="note" id="daySoFarNote">${subNote}</p>
        <div class="intra-grid">
          ${INTRA_KEYS.map(k => intraLaneSVG(k, date, night)).join("")}
        </div>
      </div>`;
    }
