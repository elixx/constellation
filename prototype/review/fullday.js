    // ---------------------------------------------------------------- Full day (24h unified cycle) canvas & machinery
    function shiftYMD(ymd, days) {
      const p = ymd.split("-").map(Number);
      const dt = new Date(Date.UTC(p[0], p[1] - 1, p[2] + days, 12, 0, 0));
      return dt.getUTCFullYear() + "-" + pad(dt.getUTCMonth() + 1) + "-" + pad(dt.getUTCDate());
    }

    function formatCycleSpan(dPrev, dCur) {
      const dt0 = parseYMD(dPrev);
      const dt1 = parseYMD(dCur);
      const m0 = dt0.toLocaleString("en-US", { month: "short" });
      const m1 = dt1.toLocaleString("en-US", { month: "short" });
      if (m0 === m1) return `${m0} ${dt0.getDate()}–${dt1.getDate()}`;
      return `${m0} ${dt0.getDate()} – ${m1} ${dt1.getDate()}`;
    }

    function cycleUtcWindow(dPrev, dCur) {
      const noonUtc = ymd => {
        const p = ymd.split("-").map(Number);
        const rough = Date.UTC(p[0], p[1] - 1, p[2], 12, 0, 0) / 1000;
        const off = etOffset(rough + 5 * 3600);
        return rough - off * 3600;
      };
      const t0 = noonUtc(dPrev);
      const t1 = noonUtc(dCur);
      return { t0, t1, spanSec: t1 - t0 };
    }

    function cycleUtcMidnight(dCur) {
      const p = dCur.split("-").map(Number);
      const rough = Date.UTC(p[0], p[1] - 1, p[2], 0, 0, 0) / 1000;
      const off = etOffset(rough + 5 * 3600);
      return rough - off * 3600;
    }

    function cycleSleepWindow(date, night) {
      if (night && night.start_ts && night.end_ts) {
        const tStart = Date.parse(night.start_ts.replace(" ", "T") + "Z") / 1000;
        const tEnd = Date.parse(night.end_ts.replace(" ", "T") + "Z") / 1000;
        const bedHM = night.local_bed ? night.local_bed.slice(11, 16) : null;
        const wakeHM = night.local_wake ? night.local_wake.slice(11, 16) : null;
        return { onsetUtc: tStart, wakeUtc: tEnd, bedHM, wakeHM };
      }
      const onsetH = dval("onset_h", date);
      const tstH = dval("tst_h", date);
      if (onsetH != null) {
        const isPrevDay = onsetH < 0;
        const clkH = ((onsetH % 24) + 24) % 24;
        const bedDate = isPrevDay ? shiftYMD(date, -1) : date;
        const p = bedDate.split("-").map(Number);
        const bedMin = Math.round(clkH * 60);
        const bedRough = Date.UTC(p[0], p[1] - 1, p[2], Math.floor(bedMin / 60), bedMin % 60, 0) / 1000;
        const off = etOffset(bedRough + 5 * 3600);
        const onsetUtc = bedRough - off * 3600;
        const durSec = Math.round((tstH || 7.0) * 3600);
        const wakeUtc = onsetUtc + durSec;
        const bedHM = pad(Math.floor(bedMin / 60)) + ":" + pad(bedMin % 60);
        const wakeLocalTs = wakeUtc + etOffset(wakeUtc) * 3600;
        const wDate = new Date(wakeLocalTs * 1000);
        const wakeHM = pad(wDate.getUTCHours()) + ":" + pad(wDate.getUTCMinutes());
        return { onsetUtc, wakeUtc, bedHM, wakeHM };
      }
      return null;
    }

    function boundaryChipHTML(id, date) {
      const d = DEF[id];
      const v = dval(id, date);
      const digs = d && d.digits != null ? d.digits : 1;
      const u = d && d.unit ? " " + d.unit : "";
      const isGap = id.endsWith("_gap") || id.endsWith("_slope");
      let valTxt = "—";
      let tip = "";
      let nullGuard = "";
      if (v != null) {
        valTxt = (isGap ? sgn(v, digs) : fmt(v, digs)) + u;
        tip = (d && d.tip) || (d && d.label) || id;
      } else {
        valTxt = "—";
        // The export says which guard left the metric without a value. Older snapshots and nights
        // before the intraday period have no such record.
        const why = ((DX.null_reasons || {})[date] || {})[id];
        const reason = why ? "No value: " + why.text + "."
          : date < "2026-07-01"
          ? "Outside 2026-07+ intraday era (metric requires intraday telemetry)."
          : "Coverage guard abort: insufficient samples or >15m gap in evaluation window.";
        tip = (d && d.tip ? d.tip + " · " : "") + reason;
        nullGuard = why ? why.parts.map(p => p.guard).join(" ") : "";
      }
      const st = priorStats(id, date, 28);
      const z = v != null && st && st.s > 1e-9 ? (v - st.m) / st.s : null;
      const cls = z != null ? zClass(z, d && d.better) : "";
      const badgeCls = cls === "bad" ? " bad" : cls === "good" ? " good" : cls === "odd" ? " warn" : "";
      return `<span class="chip boundary-chip${badgeCls}" data-metric="${esc(id)}" data-boundary-metric="${esc(id)}"${nullGuard ? ` data-null-guard="${esc(nullGuard)}"` : ""} title="${esc(tip)}">${esc(valTxt)}</span>`;
    }

    function fullDayCanvasTrackSVG(date, night, sleep, t0, t1, spanSec) {
      const W = 1000, H = 56, padX = 12, padY = 6;
      const plotW = W - 2 * padX;
      const xOfUtc = t => padX + Math.max(0, Math.min(1, (t - t0) / spanSec)) * plotW;

      const t18 = t0 + 6 * 3600;
      const tMid = cycleUtcMidnight(date);
      const t06 = tMid + 6 * 3600;
      const x18 = xOfUtc(t18), xMid = xOfUtc(tMid), x06 = xOfUtc(t06);

      const grid = `
        <line x1="${x18.toFixed(1)}" y1="${padY}" x2="${x18.toFixed(1)}" y2="${H - padY}" stroke="#25231d" stroke-width="0.8" />
        <line x1="${x06.toFixed(1)}" y1="${padY}" x2="${x06.toFixed(1)}" y2="${H - padY}" stroke="#25231d" stroke-width="0.8" />
      `;

      const midnightMarker = `
        <line class="rollover-line" x1="${xMid.toFixed(1)}" y1="${padY}" x2="${xMid.toFixed(1)}" y2="${H - 14}" stroke="#3e3a32" stroke-width="1.2" stroke-dasharray="2,2" />
        <text class="rollover-txt" x="${xMid.toFixed(1)}" y="${H - 4}" text-anchor="middle" fill="var(--faint)" font-size="9" font-family="IBM Plex Mono, monospace">00:00 · ${esc(date)}</text>
      `;

      let sleepBand = "";
      if (sleep && sleep.onsetUtc && sleep.wakeUtc) {
        const xOn = xOfUtc(sleep.onsetUtc);
        const xOff = xOfUtc(sleep.wakeUtc);
        const bandW = Math.max(2, xOff - xOn);
        const stages = (night && DATA.stages && DATA.stages[String(night.sleep_id)]) || [];
        if (stages.length > 0) {
          const STAGE_COLORS = { DEEP: "#3d4a7a", LIGHT: "#6d7a8e", REM: "#c9843a", AWAKE: "#c45c52" };
          const stageBars = stages.map(s => {
            const s0 = Date.parse(s.start.replace(" ", "T") + "Z") / 1000;
            const s1 = Date.parse(s.end.replace(" ", "T") + "Z") / 1000;
            const sx = xOfUtc(s0);
            const sw = Math.max(0.5, xOfUtc(s1) - sx);
            const c = STAGE_COLORS[s.stage] || "#5c574e";
            return `<rect class="hypno-stage stage-${s.stage.toLowerCase()}" x="${sx.toFixed(1)}" y="10" width="${sw.toFixed(1)}" height="26" fill="${c}" />`;
          }).join("");
          sleepBand = `<g class="night-band stages" data-night-id="${night ? night.sleep_id : ''}"><rect x="${xOn.toFixed(1)}" y="10" width="${bandW.toFixed(1)}" height="26" fill="rgba(61,74,122,0.25)" rx="2" />${stageBars}</g>`;
        } else {
          sleepBand = `<g class="night-band plain" data-night-id="${night ? night.sleep_id : ''}"><rect class="sleep-band-plain" x="${xOn.toFixed(1)}" y="10" width="${bandW.toFixed(1)}" height="26" fill="rgba(61,74,122,0.40)" rx="2" /><text x="${(xOn + bandW / 2).toFixed(1)}" y="27" text-anchor="middle" fill="#8b9bb8" font-size="10" font-family="IBM Plex Mono, monospace">Sleep window (${night ? night.sleep_h + 'h' : 'whole band'})</text></g>`;
        }
        const onsetMarker = `
          <line class="sleep-marker onset-marker" x1="${xOn.toFixed(1)}" y1="6" x2="${xOn.toFixed(1)}" y2="40" stroke="#8b9bb8" stroke-width="1.4" />
          <text class="sleep-marker-txt onset-txt" x="${(xOn - 5).toFixed(1)}" y="8" text-anchor="end" fill="var(--muted)" font-size="9" font-family="IBM Plex Mono, monospace">Onset ${esc(sleep.bedHM || "")}</text>
        `;
        const wakeMarker = `
          <line class="sleep-marker wake-marker" x1="${xOff.toFixed(1)}" y1="6" x2="${xOff.toFixed(1)}" y2="40" stroke="#8b9bb8" stroke-width="1.4" />
          <text class="sleep-marker-txt wake-txt" x="${(xOff + 5).toFixed(1)}" y="8" text-anchor="start" fill="var(--muted)" font-size="9" font-family="IBM Plex Mono, monospace">Wake ${esc(sleep.wakeHM || "")}</text>
        `;
        sleepBand += onsetMarker + wakeMarker;
      } else {
        sleepBand = `<text x="500" y="26" text-anchor="middle" fill="var(--faint)" font-size="11" font-family="IBM Plex Mono, monospace">No sleep window for this night</text>`;
      }

      // Naps Garmin detected inside the cycle: the same band as sleep, unstaged.
      const napBands = napWindowsIn(t0, t1).map(n => {
        const nx = xOfUtc(Math.max(n.t0, t0));
        const nw = Math.max(2, xOfUtc(Math.min(n.t1, t1)) - nx);
        return `<rect class="nap-band" x="${nx.toFixed(1)}" y="10" width="${nw.toFixed(1)}" height="26" fill="rgba(61,74,122,0.45)" rx="2" />`;
      }).join("");

      const tickLabels = `
        <text x="${padX}" y="${H - 4}" text-anchor="start" fill="var(--faint)" font-size="9" font-family="IBM Plex Mono, monospace">12:00</text>
        <text x="${x18.toFixed(1)}" y="${H - 4}" text-anchor="middle" fill="var(--faint)" font-size="9" font-family="IBM Plex Mono, monospace">18:00</text>
        <text x="${x06.toFixed(1)}" y="${H - 4}" text-anchor="middle" fill="var(--faint)" font-size="9" font-family="IBM Plex Mono, monospace">06:00</text>
        <text x="${(W - padX).toFixed(1)}" y="${H - 4}" text-anchor="end" fill="var(--faint)" font-size="9" font-family="IBM Plex Mono, monospace">12:00 ET</text>
      `;

      return `${grid}${napBands}${sleepBand}${midnightMarker}${tickLabels}`;
    }

    // Seconds between two points of a lane beyond which the line is not drawn across (default: an hour).
    const LANE_BREAK_S = { stress: 900, heart_rate: 900 };

    function fullDayLaneSVG(key, date, sleep, t0, t1, spanSec) {
      const meta = INTRA_META[key];
      const raw = (DATA.intra && DATA.intra[key]) || [];
      const pts = raw.filter(p => p && p.v != null && p.t >= t0 && p.t <= t1);
      const band = intraBaselineBand(key, date, 720);
      const gapShort = intraGapText([shiftYMD(date, -1), date], true);
      const W = 240, H = 68, padX = 4, padY = 6;
      const plotW = W - 2 * padX, plotH = H - 2 * padY;
      const xOf = t => padX + (Math.max(0, Math.min(1, (t - t0) / spanSec))) * plotW;
      const xOfSlot = s => padX + ((s + 0.5) / 48) * plotW;

      let linePts = pts;
      if (key === "steps") {
        let sum = 0;
        linePts = pts.map(p => { sum += p.v; return { t: p.t, v: sum, bin: p.v }; });
      }

      const allVals = [];
      band.forEach(b => allVals.push(b.lo, b.hi));
      linePts.forEach(p => allVals.push(p.v));
      const vmin = allVals.length ? Math.min(...allVals) : meta.minB;
      const vmax = allVals.length ? Math.max(...allVals) : meta.maxB;
      const span = (vmax - vmin) || 1;
      const yOf = v => padY + (1 - (v - vmin) / span) * plotH;

      const upPath = band.map((b, s) => (s ? "L" : "M") + xOfSlot(s).toFixed(1) + " " + yOf(b.hi).toFixed(1)).join(" ");
      const loPath = band.slice().reverse().map((b, s) => "L" + xOfSlot(47 - s).toFixed(1) + " " + yOf(b.lo).toFixed(1)).join(" ");
      const bandArea = `${upPath} ${loPath} Z`;
      const bandMid = band.map((b, s) => (s ? "L" : "M") + xOfSlot(s).toFixed(1) + " " + yOf(b.med).toFixed(1)).join(" ");

      let sleepRect = "";
      if (sleep && sleep.onsetUtc && sleep.wakeUtc) {
        const sx0 = Math.max(padX, xOf(sleep.onsetUtc));
        const sx1 = Math.min(W - padX, xOf(sleep.wakeUtc));
        const sw = Math.max(1, sx1 - sx0);
        sleepRect = `
          <rect class="sleep-win" x="${sx0.toFixed(1)}" y="${padY}" width="${sw.toFixed(1)}" height="${plotH}" fill="rgba(61,74,122,0.20)" />
          <line class="sleep-onset-line" x1="${sx0.toFixed(1)}" y1="${padY}" x2="${sx0.toFixed(1)}" y2="${H - padY}" stroke="#6d7a8e" stroke-width="0.8" stroke-dasharray="2,2" />
          <line class="sleep-wake-line" x1="${sx1.toFixed(1)}" y1="${padY}" x2="${sx1.toFixed(1)}" y2="${H - padY}" stroke="#6d7a8e" stroke-width="0.8" stroke-dasharray="2,2" />
        `;
      }

      const napBands = napRects(t0, t1, xOf, padY, plotH);

      const xMid = xOf(cycleUtcMidnight(date));
      const midLine = `<line class="midnight-line" x1="${xMid.toFixed(1)}" y1="${padY}" x2="${xMid.toFixed(1)}" y2="${H - padY}" stroke="#3e3a32" stroke-width="0.8" stroke-dasharray="1.5,1.5" />`;

      const x18 = xOf(t0 + 6 * 3600);
      const x06 = xOf(cycleUtcMidnight(date) + 6 * 3600);
      const grid = `
        <line x1="${x18.toFixed(1)}" y1="${padY}" x2="${x18.toFixed(1)}" y2="${H - padY}" stroke="#25231d" stroke-width="0.7" />
        <line x1="${x06.toFixed(1)}" y1="${padY}" x2="${x06.toFixed(1)}" y2="${H - padY}" stroke="#25231d" stroke-width="0.7" />
      `;

      let stepBars = "";
      if (key === "steps" && pts.length) {
        const maxBin = Math.max(40, ...pts.map(p => p.v));
        stepBars = pts.filter(p => p.v > 0).map(p => {
          const bh = Math.max(2, (p.v / maxBin) * (plotH * 0.45));
          const x = Math.max(padX, xOf(p.t) - 1.4);
          return `<rect class="step-bar" x="${x.toFixed(1)}" y="${(H - padY - bh).toFixed(1)}" width="2.2" height="${bh.toFixed(1)}" fill="#7d9a64" fill-opacity="0.55" />`;
        }).join("");
      }

      // A lane is drawn across missing points only up to its limit. Stress and heart rate use the limit
      // of the Day↔Night coverage guard, so a stretch that leaves a boundary metric without a value
      // shows as an open stretch of the lane.
      const breakAfter = LANE_BREAK_S[key] || 3600;
      let lineD = "", laneBreaks = 0;
      linePts.forEach((p, i) => {
        const gap = i > 0 && (p.t - linePts[i - 1].t) > breakAfter;
        if (gap) laneBreaks++;
        lineD += (i === 0 || gap ? "M" : "L") + xOf(p.t).toFixed(1) + " " + yOf(p.v).toFixed(1) + " ";
      });

      let nowEl = "", valSummary = "—", bandNote = "";
      if (linePts.length) {
        const last = linePts[linePts.length - 1];
        const slotIx = Math.min(47, Math.max(0, Math.floor(((last.t - t0) / spanSec) * 48)));
        const sb = band[slotIx];
        const zNow = sb && sb.rsd > 1e-9 ? (last.v - sb.med) / sb.rsd : 0;
        const zCls = zClass(zNow, meta.better);
        const dotColor = zCls === "bad" ? "#c45c52" : zCls === "good" ? "#7d9a64" : meta.color;
        const lx = xOf(last.t).toFixed(1), ly = yOf(last.v).toFixed(1);
        const lastLocalTs = last.t + etOffset(last.t) * 3600;
        const lDate = new Date(lastLocalTs * 1000);
        const lastHM = pad(lDate.getUTCHours()) + ":" + pad(lDate.getUTCMinutes());
        nowEl = `<line class="now-line" x1="${lx}" y1="${padY}" x2="${lx}" y2="${H - padY}" stroke="#6e685e" stroke-width="0.8" stroke-dasharray="1.5,1.5" />` +
          `<circle class="intra-now" cx="${lx}" cy="${ly}" r="2.6" fill="${dotColor}" stroke="#10100e" stroke-width="0.8" />`;
        const u = meta.unit ? " " + meta.unit : "";
        if (key === "steps") {
          const activeBins = pts.filter(p => p.v > 0).length;
          valSummary = `${Math.round(last.v)}${u}<small>@ ${lastHM} · ${activeBins} active bins</small>`;
        } else {
          const vs = linePts.map(p => p.v);
          const loV = Math.min(...vs), hiV = Math.max(...vs);
          valSummary = `${fmt(last.v, 0)}${u}<small>@ ${lastHM} · range ${fmt(loV, 0)}–${fmt(hiV, 0)}</small>`;
        }
        const isSynth = sb && (sb.provenance === "synthetic" || sb.heuristic);
        const isFallback = sb && sb.provenance === "all_fallback";
        const bType = isSynth ? " · heuristic band" : isFallback ? " · all-days fallback band" : "";
        const refName = isSynth ? "heuristic" : isFallback ? "all-days" : "28d";
        bandNote = `vs ${refName} median ${fmt(sb.med, 0)} (band ${fmt(sb.lo, 0)}–${fmt(sb.hi, 0)}${bType}) · z ${sgn(zNow, 1)}`;
      } else {
        valSummary = "—";
        bandNote = (gapShort || "outside 7-day intraday window") + " · nightly summary only";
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
      if (bandKind === "mixed" && linePts.length) {
        bandNote += " · mixed band";
      }

      const bandDays = intraPoolDays(key, date).length;
      const bandProv = `prior:${prior28Count},fallback:${allFallbackCount},synthetic:${syntheticCount}`;
      const hid = laneHoverRegister(`full:${key}:${date}`, key === "steps"
        ? pts.map((p, i) => ({ t: p.t, x: xOf(p.t), value: `${p.v} steps`, when: etStamp(p.t), note: `15-min bin · ${Math.round(linePts[i].v)} so far` }))
        : pts.map(p => ({ t: p.t, x: xOf(p.t), value: `${fmt(p.v, 0)}${meta.unit ? " " + meta.unit : ""}`, when: etStamp(p.t), note: "5-min avg" })),
        meta.label, laneHoverMaxDx((key === "steps" ? 900 : 300) / spanSec, plotW),
        { group: "fullday", viewW: W, padX: (W - plotW) / 2, plotW, t0, t1, tolSec: key === "steps" ? 455 : 155, date });
      const emptyContent = !pts.length
        ? `<p class="empty intra-empty">${esc(gapShort ? gapShort[0].toUpperCase() + gapShort.slice(1) : "Outside 7-day intraday window")} · nightly telemetry summary only</p>`
        : `
          <svg class="intra-svg" data-hover="${hid}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(meta.label)} 24-hour cycle timeline with personal baseline band">
            ${sleepRect}${napBands}${grid}${midLine}
            <path class="band-area" d="${bandArea}" fill="${meta.bandFill}" />
            <path class="band-mid" d="${bandMid}" fill="none" stroke="${meta.bandStroke}" stroke-width="1" stroke-dasharray="2,2" />
            ${stepBars}
            ${lineD ? `<path class="intra-line" data-breaks="${laneBreaks}" d="${lineD.trim()}" fill="none" stroke="${meta.color}" stroke-width="1.6" />` : ""}
            ${nowEl}
            <line class="crosshair-line" x1="0" y1="6" x2="0" y2="${H - 6}" vector-effect="non-scaling-stroke" />
          </svg>
        `;

      return `<div class="intra-lane" data-intra="${esc(key)}" data-pts="${pts.length}" data-band-days="${bandDays}" data-band-kind="${bandKind}" data-band-prov="${bandProv}" title="${esc(meta.tip)}">
        <div class="intra-head"><span class="ih-title">${esc(meta.label)}</span><span class="ih-val">${valSummary}</span></div>
        ${emptyContent}
        <div class="intra-meta"><span>12:00</span><span>${esc(bandNote)}</span><span>12:00 ET</span></div>
      </div>`;
    }

    function fullDayCanvasPanel(date, night, dPrev, spanText, t0, t1, spanSec, sleep, hasIntra) {
      const napCount = napWindowsIn(t0, t1).length;
      const subNote = hasIntra
        ? `24-hour unified cycle canvas: <b>12:00 ${esc(dPrev)} → 12:00 ${esc(date)} ET</b> (noon-to-noon). Shaded sleep band onset→wake with Day↔Night boundary contrast chips anchored at transitions.${napCount ? ` ${napCount} nap${napCount > 1 ? "s" : ""} in the cycle shaded as sleep.` : ""} Personal baseline bands (median ± 1.4826·MAD) continuous across 24h.`
        : intraGapText([dPrev, date])
          ? `${esc(intraGapText([dPrev, date]))} (cycle <b>${esc(spanText)}</b>); rendering complete sleep band &amp; Day↔Night boundary contrast chips above, with lane empty-states below.`
          : `Selected cycle <b>${esc(spanText)}</b> is outside the 7-day intraday window; rendering complete sleep band &amp; Day↔Night boundary contrast chips above, with lane empty-states below.`;
      return `<div class="panel" id="fullDayCanvas" data-date="${esc(date)}">
        <h2>Full day 24h cycle · noon-to-noon canvas</h2>
        <p class="note" id="fullDayCanvasNote">${subNote}</p>
        <div class="fullday-overview-wrap">
          <div class="fullday-track-head">
            <span class="track-title">Sleep window &amp; Day↔Night boundary contrast</span>
            <span class="track-sub">${sleep && sleep.bedHM && sleep.wakeHM ? `Onset ${sleep.bedHM} → Wake ${sleep.wakeHM} ET (${night ? night.sleep_h + "h" : ""})` : "Sleep window"}</span>
          </div>
          <svg class="fullday-canvas-svg" data-hover="${laneHoverStagesRegister(`fullhypno:${date}`, { group: "fullday", viewW: 1000, padX: 12, plotW: 976, t0, t1, segments: stageSegmentsFor(night), sleepWin: sleep ? { onsetUtc: sleep.onsetUtc, wakeUtc: sleep.wakeUtc } : null, naps: napWindowsIn(t0, t1) })}" viewBox="0 0 1000 56" preserveAspectRatio="none" role="img" aria-label="Full-day 24-hour cycle canvas showing unbroken night band and boundary contrast">
            ${fullDayCanvasTrackSVG(date, night, sleep, t0, t1, spanSec)}
            <line class="crosshair-line" x1="0" y1="4" x2="0" y2="44" vector-effect="non-scaling-stroke" />
          </svg>
          <div class="boundary-anchors" id="fullDayBoundaryChips">
            <div class="boundary-edge edge-onset">
              <span class="edge-title" title="Pre-sleep autonomic telemetry over [onset−3h, onset)">Onset: pre-sleep</span>
              <div class="chips">
                ${boundaryChipHTML("presleep_stress_3h", date)}
                ${boundaryChipHTML("presleep_hr_3h", date)}
                ${boundaryChipHTML("presleep_bb", date)}
              </div>
            </div>
            <div class="boundary-edge edge-wake">
              <span class="edge-title" title="Evening−morning contrast gaps &amp; post-wake stress slope over [wake, wake+2h]">Wake: recovery &amp; gaps</span>
              <div class="chips">
                ${boundaryChipHTML("morn_eve_stress_gap", date)}
                ${boundaryChipHTML("morn_eve_hr_gap", date)}
                ${boundaryChipHTML("wake_stress_slope", date)}
              </div>
            </div>
          </div>
        </div>
        <div class="intra-grid" id="fullDayLanes">
          ${INTRA_KEYS.map(k => fullDayLaneSVG(k, date, sleep, t0, t1, spanSec)).join("")}
        </div>
      </div>`;
    }

    function fullDayTruth(date, night) {
      const sleepH = night ? night.sleep_h : (dval("tst_h", date) != null ? fmt(dval("tst_h", date), 1) : "—");
      const hrv = night && night.hrv_ms != null ? fmt(night.hrv_ms, 0) : (dval("ln_rmssd", date) != null ? fmt(Math.exp(dval("ln_rmssd", date)), 0) : "—");
      const rhr = night && night.rhr != null ? night.rhr : (dval("rhr", date) != null ? fmt(dval("rhr", date), 0) : "—");
      
      const psSt = dval("presleep_stress_3h", date);
      const psHr = dval("presleep_hr_3h", date);
      const psBb = dval("presleep_bb", date);
      
      const hw = dval("hr_wake", date);
      const wsSlope = dval("wake_stress_slope", date);
      const stGap = dval("morn_eve_stress_gap", date);
      
      const stp = dval("steps", date) ?? (daily.steps ? daily.steps[date] : null);
      const bbChg = night ? night.body_battery_change : dval("bb_charge", date);

      return `<div class="truth" id="fullDayTruth">
        <figure title="${esc((DEF.tst_h && DEF.tst_h.tip) || "")}">
          <figcaption>Sleep &amp; overnight recovery</figcaption>
          <strong>${sleepH !== "—" ? sleepH + "h" : "—"}</strong>
          <em>${hrv !== "—" ? hrv + " ms HRV" : "sleep duration"}${rhr !== "—" ? " · RHR " + rhr + " bpm" : ""}${bbChg != null ? " · +" + fmt(bbChg, 0) + " BB" : ""}</em>
        </figure>
        <figure title="${esc((DEF.presleep_stress_3h && DEF.presleep_stress_3h.tip) || "")}">
          <figcaption>Pre-sleep wind-down (3h)</figcaption>
          <strong>${psSt != null ? fmt(psSt, 1) : "—"}</strong>
          <em>${psSt != null ? "pre-sleep stress" : "wind-down stress"}${psHr != null ? " · HR " + fmt(psHr, 0) + " bpm" : ""}${psBb != null ? " · BB " + fmt(psBb, 0) : ""}</em>
        </figure>
        <figure title="${esc((DEF.wake_stress_slope && DEF.wake_stress_slope.tip) || "")}">
          <figcaption>Waking autonomic recovery</figcaption>
          <strong>${wsSlope != null ? sgn(wsSlope, 2) + "/h" : (hw != null ? fmt(hw, 0) + " bpm" : "—")}</strong>
          <em>${wsSlope != null ? "wake stress slope" : "post-wake"}${stGap != null ? " · gap " + sgn(stGap, 1) : ""}${hw != null ? " · wake HR " + fmt(hw, 0) : ""}</em>
        </figure>
        <figure title="${esc((DEF.steps && DEF.steps.tip) || "")}">
          <figcaption>24h cycle movement</figcaption>
          <strong>${stp != null ? Math.round(stp) : "—"}</strong>
          <em>steps on ${esc(date)}${dval("longest_sed_h", date) != null ? " · still " + fmt(dval("longest_sed_h", date), 1) + "h" : ""}</em>
        </figure>
      </div>`;
    }

    function fullDayChipsFor(night, date) {
      const chips = derivedChips(date);
      const boundaryIds = ["presleep_stress_3h", "presleep_hr_3h", "presleep_bb", "morn_eve_stress_gap", "morn_eve_hr_gap", "wake_stress_slope"];
      boundaryIds.forEach(id => {
        const d = DEF[id];
        const v = dval(id, date);
        if (!d || v == null) return;
        const st = priorStats(id, date, 28);
        const z = st && st.s > 1e-9 ? (v - st.m) / st.s : null;
        if (z != null && Math.abs(z) >= 1.5) {
          const cls = zClass(z, d.better);
          const badgeCls = cls === "bad" ? "bad" : cls === "good" ? "good" : "warn";
          chips.push(`<span class="chip ${badgeCls}" title="${esc(d.tip || d.method || "")}">${esc(d.label)} ${esc(fmtDef(d, v))} (z ${sgn(z, 1)})</span>`);
        }
      });
      if (night && night.local_bed && night.local_wake) {
        chips.push(`<span class="chip ctx" title="Recorded sleep onset to wake.">Sleep ${hourMin(night.local_bed)} → ${hourMin(night.local_wake)}</span>`);
      }
      const acts = (DATA.activities || []).filter(a => a.local_date === date);
      if (acts.length) {
        chips.push(`<span class="chip good" title="Recorded Garmin activities on ${esc(date)}.">${acts.map(a => esc(a.activity_type_key)).join(", ")} · ${fmt(dval("activity_min", date), 0)}m</span>`);
      }
      if (!chips.length) chips.push(`<span class="chip">Full day cycle telemetry within 28d baseline</span>`);
      return chips.join("");
    }
