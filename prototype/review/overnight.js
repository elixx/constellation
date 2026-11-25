    // ---------------------------------------------------------------- Night view: overnight lanes
    // Heart rate, sleep stress, HRV and respiration across the sleep window (30 min either side), at the
    // pages' 5-minute buckets, each against a band of your own prior nights. By default bands line the
    // nights up by time since sleep onset: sleep timing varies a lot from night to night, and overnight
    // HR and HRV follow the sleep cycle more than the clock. A toggle in the panel switches to clock time.
    const NIGHT_KEYS = ["heart_rate", "stress", "hrv", "respiration"];
    const NIGHT_PAD = 30 * 60;   // seconds shown before onset and after wake
    const NIGHT_SLOT = 30 * 60;  // band slot width, seconds since (onset - NIGHT_PAD)
    const NIGHT_POOL = 28;       // prior nights the band may draw on
    const NIGHT_MIN_NIGHTS = 3;  // nights a slot needs before it gets a band
    // Band alignment, saved in this browser. Both modes pool the same prior nights' sleep windows, so
    // switching shows only what the alignment changes.
    const LS_NIGHT_ALIGN = "constellation.review.nightAlign.v1";
    const NIGHT_ALIGN_TEXT = { onset: "at the same time since sleep onset", clock: "at the same clock time (ET)" };
    let nightAlign = loadJSON(LS_NIGHT_ALIGN, "onset") === "clock" ? "clock" : "onset";
    function setNightAlign(a) {
      nightAlign = a === "clock" ? "clock" : "onset";
      saveJSON(LS_NIGHT_ALIGN, nightAlign);
      renderStage();
    }
    document.addEventListener("click", e => {
      const b = e.target && e.target.closest ? e.target.closest("[data-night-align]") : null;
      if (b) setNightAlign(b.dataset.nightAlign);
    });
    // Seconds since America/New_York midnight.
    function etClockSec(t) { return (((t + etOffset(t) * 3600) % 86400) + 86400) % 86400; }
    const NIGHT_META = {
      heart_rate: {
        label: "Heart rate", noun: "heart-rate", unit: "bpm", digits: 0, color: "#c45c52", floor: 2.0, better: "down",
        bandFill: "rgba(196, 92, 82, 0.17)", bandStroke: "#8a4b45",
        tip: "Overnight 5-min heart rate across the sleep window (±30 min) vs your band."
      },
      stress: {
        label: "Sleep stress", noun: "stress", unit: "", digits: 0, color: "#d08a3a", floor: 3.0, better: "down",
        bandFill: "rgba(208, 138, 58, 0.17)", bandStroke: "#8a5e28",
        tip: "Overnight 5-min Garmin stress (0–100, HRV-derived; ≤25 is rest) vs your band."
      },
      hrv: {
        label: "HRV (RMSSD)", noun: "HRV", unit: "ms", digits: 0, color: "#8b9bb8", floor: 3.0, better: "up",
        bandFill: "rgba(139, 155, 184, 0.17)", bandStroke: "#5c6880",
        tip: "Overnight HRV samples (RMSSD in ms, about every 5 min while asleep) vs your band. Single samples are noisy; the nightly average is the steadier number."
      },
      respiration: {
        label: "Respiration", noun: "respiration", unit: "br/min", digits: 1, color: "#6aa89a", floor: 0.5, better: null,
        bandFill: "rgba(106, 168, 154, 0.17)", bandStroke: "#3f6a60",
        tip: "Overnight 5-min respiration rate vs your band. Garmin reports whole breaths per minute; the 5-min means smooth that."
      }
    };

    function nightWindowUtc(night) {
      if (!night || !night.start_ts || !night.end_ts) return null;
      const on = Date.parse(String(night.start_ts).slice(0, 19).replace(" ", "T") + "Z") / 1000;
      const off = Date.parse(String(night.end_ts).slice(0, 19).replace(" ", "T") + "Z") / 1000;
      return Number.isFinite(on) && Number.isFinite(off) && off > on ? { on, off } : null;
    }
    // Samples of DATA.intra[key] with lo <= t < hi. The arrays are sorted by time.
    function intraSlice(key, lo, hi) {
      const arr = (DATA.intra && DATA.intra[key]) || [];
      let a = 0, b = arr.length;
      while (a < b) { const m = (a + b) >> 1; if (arr[m].t < lo) a = m + 1; else b = m; }
      const out = [];
      for (let i = a; i < arr.length && arr[i].t < hi; i++) if (arr[i].v != null) out.push(arr[i]);
      return out;
    }
    function nightStageAt(night, t) {
      const stages = (DATA.stages && DATA.stages[String(night.sleep_id)]) || [];
      for (const s of stages) {
        const a = Date.parse(s.start.replace(" ", "T") + "Z") / 1000, b = Date.parse(s.end.replace(" ", "T") + "Z") / 1000;
        if (t >= a && t < b) return s.stage;
      }
      return null;
    }
    // Per 30-min slot of the selected night's axis (from selT0): median ± 1.4826·MAD over the prior
    // nights' samples (each night's sleep window ± pad) that fall in that slot. In "onset" mode a prior
    // sample's slot is its time since its own (onset - pad); in "clock" mode, its ET clock time relative
    // to selT0's. A slot needs NIGHT_MIN_NIGHTS nights. Also the median and MAD of the prior nights' own
    // in-sleep averages, for the lane's summary z (independent of alignment).
    function nightBand(key, night, slots, selT0) {
      const c0 = etClockSec(selT0);
      const meta = NIGHT_META[key];
      const date = night.calendar_date, lo = shiftYMD(date, -NIGHT_POOL);
      const vals = Array.from({ length: slots }, () => []);
      const nightsIn = Array.from({ length: slots }, () => new Set());
      const avgs = [];
      (DATA.nights || []).filter(n => n.calendar_date < date && n.calendar_date >= lo).forEach(n => {
        const w = nightWindowUtc(n);
        if (!w) return;
        const t0 = w.on - NIGHT_PAD;
        const pts = intraSlice(key, t0, w.off + NIGHT_PAD);
        const asleep = pts.filter(p => p.t >= w.on && p.t < w.off).map(p => p.v);
        if (asleep.length) avgs.push(asleep.reduce((s, v) => s + v, 0) / asleep.length);
        pts.forEach(p => {
          const k = nightAlign === "clock"
            ? Math.floor((((etClockSec(p.t) - c0) % 86400) + 86400) % 86400 / NIGHT_SLOT)
            : Math.floor((p.t - t0) / NIGHT_SLOT);
          if (k >= 0 && k < slots) { vals[k].push(p.v); nightsIn[k].add(n.calendar_date); }
        });
      });
      const band = vals.map((v, k) => {
        if (nightsIn[k].size < NIGHT_MIN_NIGHTS) return null;
        const m = median(v);
        const r = Math.max(1.4826 * median(v.map(x => Math.abs(x - m))), meta.floor);
        return { med: m, lo: m - r, hi: m + r };
      });
      let avg = null;
      if (avgs.length >= NIGHT_MIN_NIGHTS) {
        const m = median(avgs);
        avg = { m, s: Math.max(1.4826 * median(avgs.map(x => Math.abs(x - m))), meta.floor / 2), n: avgs.length };
      }
      return { band, nights: avgs.length, avg };
    }

    function nightLaneSVG(key, night) {
      const meta = NIGHT_META[key];
      const win = nightWindowUtc(night);
      const t0 = win.on - NIGHT_PAD, t1 = win.off + NIGHT_PAD, span = t1 - t0;
      const slots = Math.ceil(span / NIGHT_SLOT);
      const pts = intraSlice(key, t0, t1);
      const { band, nights: poolNights, avg: prior } = nightBand(key, night, slots, t0);
      const W = 240, H = 68, padX = 4, padY = 6;
      const plotW = W - 2 * padX, plotH = H - 2 * padY - 5;  // 5 px strip below the plot for the stages
      const xOf = t => padX + Math.max(0, Math.min(1, (t - t0) / span)) * plotW;
      const xSlot = k => xOf(Math.min(t1, t0 + (k + 0.5) * NIGHT_SLOT));

      const all = pts.map(p => p.v);
      band.forEach(b => { if (b) all.push(b.lo, b.hi); });
      const vmin = all.length ? Math.min(...all) : 0, vmax = all.length ? Math.max(...all) : 1;
      const vs = (vmax - vmin) || 1;
      const yOf = v => padY + (1 - (v - vmin) / vs) * plotH;

      // The band can have holes (slots with too few nights): draw each run of slots separately.
      let bandArea = "", bandMid = "", run = [];
      const flush = () => {
        if (run.length) {
          const up = run.map((r, i) => (i ? "L" : "M") + xSlot(r.k).toFixed(1) + " " + yOf(r.b.hi).toFixed(1)).join(" ");
          const dn = run.slice().reverse().map(r => "L" + xSlot(r.k).toFixed(1) + " " + yOf(r.b.lo).toFixed(1)).join(" ");
          bandArea += `${up} ${dn} Z `;
          bandMid += run.map((r, i) => (i ? "L" : "M") + xSlot(r.k).toFixed(1) + " " + yOf(r.b.med).toFixed(1)).join(" ") + " ";
        }
        run = [];
      };
      band.forEach((b, k) => { if (b) run.push({ k, b }); else flush(); });
      flush();

      const xOn = xOf(win.on), xOff = xOf(win.off);
      const sleepRect = `<rect class="sleep-win" x="${xOn.toFixed(1)}" y="${padY}" width="${Math.max(1, xOff - xOn).toFixed(1)}" height="${plotH}" fill="rgba(61,74,122,0.20)" />`;
      const stages = (DATA.stages && DATA.stages[String(night.sleep_id)]) || [];
      const stageStrip = stages.map(s => {
        const a = Date.parse(s.start.replace(" ", "T") + "Z") / 1000, b = Date.parse(s.end.replace(" ", "T") + "Z") / 1000;
        const x = xOf(a), w = Math.max(0.4, xOf(b) - x);
        return `<rect class="night-stage" x="${x.toFixed(1)}" y="${(padY + plotH + 1).toFixed(1)}" width="${w.toFixed(1)}" height="4" fill="${NIGHT_STAGE_COLORS[s.stage] || "#5c574e"}" />`;
      }).join("");

      let lineD = "";
      pts.forEach((p, i) => {
        const gap = i > 0 && p.t - pts[i - 1].t > 1200;
        lineD += (i === 0 || gap ? "M" : "L") + xOf(p.t).toFixed(1) + " " + yOf(p.v).toFixed(1) + " ";
      });

      const u = meta.unit ? " " + meta.unit : "";
      const asleep = pts.filter(p => p.t >= win.on && p.t < win.off).map(p => p.v);
      let valSummary = "—", bandNote;
      if (asleep.length) {
        const a = asleep.reduce((s, v) => s + v, 0) / asleep.length;
        valSummary = `${fmt(a, meta.digits)}${u}<small>asleep avg · range ${fmt(Math.min(...asleep), meta.digits)}–${fmt(Math.max(...asleep), meta.digits)}</small>`;
        bandNote = prior
          ? `vs ${prior.n} prior nights: median ${fmt(prior.m, meta.digits)} · z ${sgn((a - prior.m) / prior.s, 1)}`
          : `fewer than ${NIGHT_MIN_NIGHTS} prior nights with samples · no band yet`;
      } else {
        const gap = intraGapText([shiftYMD(night.calendar_date, -1), night.calendar_date], true);
        bandNote = gap && gap !== "no intraday samples" ? gap : `no ${meta.noun} samples recorded this night`;
      }

      const hid = laneHoverRegister(`night:${key}:${night.calendar_date}`, pts.map(p => {
        const st = nightStageAt(night, p.t);
        const where = st ? (NIGHT_STAGE_NAMES[st] || st) : p.t < win.on ? "before onset" : p.t >= win.off ? "after wake" : "asleep";
        return { t: p.t, x: xOf(p.t), value: `${fmt(p.v, meta.digits)}${u}`, when: etStamp(p.t), note: `${where} · 5-min avg` };
      }), meta.label, laneHoverMaxDx(300 / span, plotW),
      { group: "night", viewW: W, padX: (W - plotW) / 2, plotW, t0, t1, tolSec: 155, date: night.calendar_date });

      const body = pts.length
        ? `<svg class="intra-svg" data-hover="${hid}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="${esc(meta.label)} overnight timeline with personal baseline band">
            ${sleepRect}
            ${bandArea ? `<path class="band-area" d="${bandArea.trim()}" fill="${meta.bandFill}" />` : ""}
            ${bandMid ? `<path class="band-mid" d="${bandMid.trim()}" fill="none" stroke="${meta.bandStroke}" stroke-width="1" stroke-dasharray="2,2" />` : ""}
            <path class="intra-line" d="${lineD.trim()}" fill="none" stroke="${meta.color}" stroke-width="1.6" />
            ${stageStrip}
            <line class="crosshair-line" x1="0" y1="6" x2="0" y2="${H - 6}" vector-effect="non-scaling-stroke" />
          </svg>`
        : `<p class="empty intra-empty">${esc(bandNote.charAt(0).toUpperCase() + bandNote.slice(1))}</p>`;
      return `<div class="intra-lane" data-night="${esc(key)}" data-pts="${pts.length}" data-band-nights="${poolNights}" data-band-slots="${band.filter(Boolean).length}" title="${esc(meta.tip + " Band: median ± 1.4826·MAD of up to " + NIGHT_POOL + " prior nights, " + NIGHT_ALIGN_TEXT[nightAlign] + ".")}">
        <div class="intra-head"><span class="ih-title">${esc(meta.label)}</span><span class="ih-val">${valSummary}</span></div>
        ${body}
        <div class="intra-meta"><span>${etHM(t0)}</span><span>${esc(bandNote)}</span><span>${etHM(t1)} ET</span></div>
      </div>`;
    }

    function nightLanesPanel(night) {
      if (!night) return "";
      const win = nightWindowUtc(night);
      if (!win) {
        return `<div class="panel" id="nightLanes"><h2>Overnight · intraday timeline</h2><p class="empty">No sleep window for this night.</p></div>`;
      }
      const loading = intraState([shiftYMD(night.calendar_date, -1), night.calendar_date]) === "loading";
      const alignBtn = (a, label, title) => `<button type="button" class="vt-btn${nightAlign === a ? " active" : ""}" data-night-align="${a}" aria-pressed="${nightAlign === a}" title="${esc(title)}">${label}</button>`;
      return `<div class="panel" id="nightLanes" data-date="${esc(night.calendar_date)}" data-align="${nightAlign}">
        <div class="night-lanes-head">
          <h2>Overnight · intraday timeline &amp; personal baseline bands</h2>
          <div class="view-toggle night-align" role="group" aria-label="Line up the baseline bands by">
            ${alignBtn("onset", "Since onset", "Line prior nights up by time since sleep onset. Saved in this browser.")}
            ${alignBtn("clock", "Clock time", "Line prior nights up by clock time (ET). Saved in this browser.")}
          </div>
        </div>
        <p class="note">Sleep window ${esc(hourMin(night.local_bed))} → ${esc(hourMin(night.local_wake))} ET (shaded) with 30 min either side; the strip under each lane is the hypnogram. Bands = your median ± 1.4826·MAD ${NIGHT_ALIGN_TEXT[nightAlign]}, over up to ${NIGHT_POOL} prior nights' sleep windows (at least ${NIGHT_MIN_NIGHTS} nights per 30-min slot).${loading ? " Loading overnight samples…" : ""}</p>
        <div class="intra-grid">
          ${NIGHT_KEYS.map(k => nightLaneSVG(k, night)).join("")}
        </div>
      </div>`;
    }
