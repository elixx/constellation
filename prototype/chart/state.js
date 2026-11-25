    const LS_UI = "constellation.chart.ui.v1";

    const METRICS = [
      { id: "hrv", label: "Overnight HRV", unit: "ms", group: "Truth", color: "#d08a3a", src: "night", key: "hrv_ms" },
      { id: "hrv_base", label: "HRV 21-night baseline", unit: "ms", group: "Truth", color: "#8a5e28", src: "night", key: "hrv_baseline_21d" },
      { id: "deep", label: "Deep", unit: "min", group: "Truth", color: "#6d7a9a", src: "night", key: "deep_min" },
      { id: "rem", label: "REM", unit: "min", group: "Truth", color: "#c9843a", src: "night", key: "rem_min" },
      { id: "rhr", label: "Resting HR", unit: "bpm", group: "Truth", color: "#c45c52", src: "night", key: "rhr" },
      { id: "sleep_h", label: "Sleep duration", unit: "h", group: "Architecture", color: "#9c9488", src: "night", key: "sleep_h" },
      { id: "awake", label: "Awake", unit: "min", group: "Architecture", color: "#c45c52", src: "night", key: "awake_min" },
      { id: "sleep_stress", label: "Overnight stress", unit: "", group: "Architecture", color: "#a67c52", src: "night", key: "avg_sleep_stress" },
      { id: "score", label: "Sleep score (noise)", unit: "", group: "Noise", color: "#5c574e", src: "night", key: "sleep_score" },
      { id: "day_stress", label: "Day stress avg", unit: "", group: "Day", color: "#a67c52", src: "daily", key: "stress.avg" },
      { id: "day_hr", label: "Day HR avg", unit: "bpm", group: "Day", color: "#c45c52", src: "daily", key: "hr.avg" },
      { id: "bb", label: "Body battery avg", unit: "", group: "Day", color: "#6aa89a", src: "daily", key: "body_battery.avg" },
      { id: "steps", label: "Steps", unit: "steps", group: "Day", color: "#7d9a64", src: "daily", key: "steps" },
      { id: "hr", label: "Heart rate", unit: "bpm", group: "Intraday", color: "#c45c52", src: "intra", key: "heart_rate" },
      { id: "stress", label: "Stress", unit: "", group: "Intraday", color: "#a67c52", src: "intra", key: "stress" },
      { id: "bb_i", label: "Body battery", unit: "", group: "Intraday", color: "#6aa89a", src: "intra", key: "body_battery" },
      { id: "resp", label: "Respiration", unit: "br/m", group: "Intraday", color: "#8b9bb8", src: "intra", key: "respiration" },
      { id: "hrv_i", label: "Overnight HRV samples", unit: "ms", group: "Intraday", color: "#d08a3a", src: "intra", key: "hrv" },
      { id: "agent_tok", label: "Agent tokens", unit: "tok", group: "Agent", color: "#8b9bb8", src: "agent", key: "tokens" },
      { id: "agent_msg", label: "Agent messages", unit: "", group: "Agent", color: "#8b9bb8", src: "agent", key: "messages" },
      { id: "caffeine", label: "Caffeine", unit: "mg", group: "Events", color: "#e8c07a", src: "event", key: "caffeine_mg" },
      { id: "hydration", label: "Hydration", unit: "ml", group: "Events", color: "#6aa89a", src: "event", key: "hydration_ml" },
      { id: "indoor_c", label: "Indoor °F", unit: "°C", group: "Events", color: "#6aa89a", src: "event", key: "indoor_c" },
      { id: "symptom_spasm", label: "Symptom spasticity", unit: "0-10", group: "Events", color: "#c45c52", src: "event", key: "symptom.spasticity" }
    ];

    const RANGES = [
      { id: "4H", sec: 4 * 3600 },
      { id: "1D", sec: 86400 },
      { id: "7D", sec: 7 * 86400 },
      { id: "1M", sec: 30 * 86400 },
      { id: "3M", sec: 90 * 86400 },
      { id: "1Y", sec: 365 * 86400 },
      { id: "ALL", sec: null }
    ];
    const RAW_NOTES = {
      hrv: "Garmin overnight HRV: mean RMSSD over the sleep window (ms). Exists only from the watch era. Use the 7-night mean and its band for decisions, not single nights.",
      hrv_base: "Garmin's own trailing baseline as reported. The derived HRV band (median ± MAD) is the reproducible version.",
      deep: "Garmin stage classifier (motion + HR), not EEG. Single-night stage minutes are noisy; read trends.",
      rem: "Garmin stage classifier (motion + HR), not EEG. Single-night stage minutes are noisy; read trends.",
      rhr: "Resting HR for the night/day (bpm). Long history back to 2021, so this is the best multi-year autonomic series.",
      sleep_h: "Time asleep (h) keyed by wake date.",
      awake: "Minutes awake inside the sleep window (WASO proxy).",
      sleep_stress: "Mean Garmin stress (HRV-derived, 0–100) while asleep. Lower = more parasympathetic. From 2024.",
      score: "Proprietary composite of the other sleep inputs. Reference only: never correlate it against its own inputs.",
      day_stress: "Daily mean of all stress samples (sentinels removed), ET day.",
      day_hr: "Daily mean of all HR samples, ET day.",
      bb: "Daily mean body battery. Derived charge/drain metrics are more interpretable.",
      steps: "Sum of 15-min step buckets per ET day. Zero-filled placeholder days (no activity level) are dropped, so this starts with the watch era.",
      agent_tok: "Agent tokens per ET day from state.db.",
      agent_msg: "Agent messages per ET day, all sources.",
      hr: "Continuous heart-rate samples at the chosen bucket. The substrate for the HR cosinor rhythm metrics (mesor/amplitude/acrophase).",
      stress: "Continuous Garmin stress samples (HRV-derived, 0-100). High-resolution daytime load; 0-25 counts as genuine rest.",
      bb_i: "Continuous body-battery samples. The derived charge / drain / peak metrics are the per-night summary of this.",
      resp: "Continuous respiration samples (whole br/min). The nightly resp_rate and resp_dev metrics are the decision-level view.",
      hrv_i: "Individual overnight RMSSD samples (ms). Noisy at this resolution - use nightly ln_rmssd and the 7-day views for decisions.",
      steps_i: "Continuous 15-minute step counts on worn days (zero-filled placeholder rows dropped).",
      caffeine: "Caffeine mg from your logged events, at day grain. Try lag 0 against that night's arousal metrics.",
      hydration: "Logged hydration ml per day; the electrolyte/water split lives in the event payload.",
      indoor_c: "Logged indoor temperature.",
      symptom_spasm: "Symptom spasticity self-rating (0-10) from logged events."
    };
    const GROUP_ORDER = ["Truth", "Autonomic", "Composite", "Architecture", "Sleep architecture", "Circadian", "Day↔Night boundary", "Respiratory",
      "Day", "Day load", "Naps", "Movement", "Body", "Intraday", "Environment", "Agent", "Events", "Noise"];

    const saved = loadJSON(LS_UI, {});
    const state = {
      range: saved.range || "3M",
      interval: saved.interval || 300,
      active: new Set(saved.active || ["hrv", "deep", "rem"]),
      studies: Object.assign({ sma: true, ema: false, bb: false, minmax: false, median: false, base: false, cp: false }, saved.studies || {}),
      smaN: saved.smaN || 21,
      emaN: saved.emaN || 9,
      bbN: saved.bbN || 20,
      bbK: saved.bbK || 2,
      winN: saved.winN || 20,
      source: saved.source || "hrv",
      scale: saved.scale || (saved.normalize ? "pct" : "raw"),
      baseN: saved.baseN || 60,
      baseK: saved.baseK || 1,
      cpMin: saved.cpMin || 28,
      showFlags: saved.showFlags !== false,
      showCtx: !!saved.showCtx,
      showDiag: saved.showDiag !== false,
      collapsed: new Set(saved.collapsed || ["Sleep architecture", "Circadian", "Respiratory", "Day load", "Naps", "Movement", "Body",
        "Intraday", "Environment", "Agent", "Events", "Noise", "Composite"]),
      filter: "",
      selDate: null,
      navDate: null
    };
    if (typeof window !== "undefined") window.state = state;
    if (typeof globalThis !== "undefined") globalThis.state = state;
    let chart, seriesMap = {}, studySeries = [], markerLane = null, unitScales = {}, lastStats = null;

    function persist() {
      saveJSON(LS_UI, {
        range: state.range, interval: state.interval,
        active: [...state.active], studies: state.studies,
        smaN: state.smaN, emaN: state.emaN, bbN: state.bbN, bbK: state.bbK, winN: state.winN,
        source: state.source, scale: state.scale, baseN: state.baseN, baseK: state.baseK, cpMin: state.cpMin,
        showFlags: state.showFlags, showCtx: state.showCtx, showDiag: state.showDiag, collapsed: [...state.collapsed]
      });
    }

