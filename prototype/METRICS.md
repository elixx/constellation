# Constellation — metric & calculation reference

What every number on the **Review** and **Chart** pages means, how it is computed,
what it is for, and where it will lie to you. Written for one reader: you, managing
symptoms with a Garmin watch, an event log, weather data, and Agent activity traces.

Companion files: `README.md` (setup / pipeline), the in-page tooltips (hover any
metric or control), and the Chart page's defcard (click a metric in the sidebar).

---

## 1. What this dashboard is for

You cannot run controlled experiments on yourself. What you *can* do is measure
the same things every day for years, keep the definitions stable, and let slow
patterns surface. Constellation is that measurement layer:

- **Sleep, autonomic, respiratory** telemetry from the watch — the nightly
  "how did the body actually do" record.
- **Symptoms and inputs** you log by hand (Bristol, ease, symptom scales, meals,
  hydration, caffeine, environment).
- **Outdoor weather** (Open-Meteo ERA5) — heat/humidity for heat sensitivity, pressure
  swings, season.
- **Cognitive load** proxies from Agent message activity.

The question the tool is built to answer is never "is this value good?" but
**"is this value different from *my* usual, and does it move together with
anything else?"** Almost every derived metric is therefore expressed against
your own rolling baseline (median/MAD of the prior 28–60 days), not a
population norm.

Two mental rules:

1. **Single nights are noise.** Wrist sensors, first-night effects, life.
   Decisions live in 7-day views and trends.
2. **Correlation here is a lead to investigate, not a cause.** The correlate
   panel controls for chance (FDR) and overlap (autocorrelation), not for
   confounding. Use it to decide what to watch next week.

---

## 2. Conventions

| Thing | Convention |
|---|---|
| **Night key** | Nights are keyed by **wake date** (the morning they end). `Fri` = the night you woke up on Friday. |
| **Day key** | Day-grain metrics (steps, stress, weather, Agent) use the **local calendar day**. |
| **Timezone** | All clock-hour metrics (`onset_h`, `midpoint_h`, `hr_acro_h`, `nap_end_h`) are **local time**, with DST handled by the America/New_York rules; the exporter stores a per-night offset when the watch supplies one, falling back to a fixed EST/EDT approximation. |
| **`better`** | Each metric declares a direction (`up`/`down`/none) — used for color-coding and for the "wrong direction" emphasis on baseline breaches. |
| **Worn days** | A day counts as worn if any 15-minute step bin is non-empty. Non-worn days are excluded, not zero-filled. |
| **Awake** | Awake means outside the night's sleep window **and outside every Garmin-detected nap**. A nap is sleep (§3.12). Every "awake" metric below uses this one rule. |
| **Device eras** | Device/algorithm changes (new watch, firmware-era changes in sleep staging or respiration) are recorded as era markers. The Chart flags windows that cross one; treat cross-era comparisons as suspect. |

**Known data quirks** (verified against the raw DB):

- Garmin's `sleep_time_seconds` and the sum of sleep **stages** disagree by
  ≥1 minute on ~120 of 1,340 nights. Derived sleep metrics use
  `sleep_time_seconds` (Garmin's official total); the Chart's raw `sleep_h`
  series uses the stage sum (deep+REM+light, excluding awake). Both are
  defensible; they occasionally differ — don't be surprised when they do.
- One night (2021-12-10) has a zero-length sleep window in the vendor data and
  is excluded from derived metrics.
- Respiration is stored in **whole breaths/min**, so ±1 br/min quantization is
  real signal here. The respiration flags require persistence (see §3.3).
- SpO₂ and HRV come from the wrist: **screening grade**, not clinical grade.
- Nightly HRV (RMSSD) only exists from 2026-07; before that the only HRV
  series is Garmin's weekly average (`hrv_weekly`, from 2024-01).
- Steps before 2026-07 contain zero-filled placeholders; they are dropped.
- `sleep.nap_time_seconds` is a zero placeholder before Garmin's nap detection
  reached this account (first nap 2024-01-08). Nap metrics start at that date.
- Garmin labels nap bins `sedentary`, not `sleeping`, in its 15-minute step
  data. Constellation does not follow that label (§3.12).

---

## 3. Derived metrics by group

All nightly/daily values are exported by `export_derived.py` into
`constellation-derived.json`. Every definition carries `method` (the formula),
`cite` (source where applicable), a one-line `tip`, and `source` — a specific,
traced description of the data the metric is derived from (e.g. "Derived by
Constellation from Garmin sleep stages", "…from Open-Meteo ERA5 daily weather",
"…from other derived metrics (nightly lnRMSSD)") — this section is the
long-form version of those tips. The inspector and Noteworthy cards show
`source` verbatim; snapshots exported before this field existed fall back to
"Derived by Constellation; inputs not recorded in this snapshot".

### 3.1 Sleep architecture

| Metric | What it is | Use it for |
|---|---|---|
| `tst_h` | Total sleep time: deep+light+REM (Garmin's `sleep_time_seconds`), keyed by wake date. | The base quantity. Judge against **your** 30-night median, not 8h. |
| `sleep_eff` | TST ÷ time-in-bed × 100 (AASM definition; <85% ≈ the usual insomnia threshold). | Fragmentation signal that survives changes in bedtime. |
| `waso_min` | Wake-after-sleep-onset minutes inside the window. | Rising WASO with stable TIB = lighter, more broken sleep. |
| `deep_pct` / `rem_pct` | Stage minutes ÷ TST × 100. | Physical restoration vs memory/emotional processing. REM drops when sleep is cut short. Trends only — wrist staging is an estimate. |
| `frag_idx` | (awakenings + restless moments) per hour of TST. | One number for "how broken was the night." |
| `unrestored` | Flag: TST ≥ your 30-night median +60 min **and** ADI ≥ 0.75 the same night. | The symptom-relevant "slept long, still wrecked" pattern (sedation trap / poor-quality sleep). |

### 3.2 Sleep timing & regularity

| Metric | What it is | Use it for |
|---|---|---|
| `onset_h` | Clock hour of sleep start; negative = before midnight (−1.5 = 22:30). | Consistency beats the absolute value. Pair with `h_presleep_msgs`. |
| `midpoint_h` | Clock hour halfway through the window (Roenneberg MSF). | The most stable chronotype marker — slow to drift, meaningful when it does. |
| `midpoint_sd7` | SD of midpoint over the last 7 nights (≥5). | Schedule irregularity: jet-lag without travel. |
| `sri7` | Sleep Regularity Index (Phillips 2017): P(same sleep/wake state 24h apart), −100..100, over 7 noon-to-noon blocks. Main sleep only: naps are not counted, so the series is comparable back to 2021. | The single best "is my rhythm holding" number. |
| `sri7_nap` | The same index with Garmin-detected naps counted as sleep, which is how the SRI is defined (the whole sleep/wake series; Phillips 2017, Fischer 2021). Only where all 7 blocks fall in the nap era (2024-01 on). | The gap to `sri7` is what napping does to your regularity. Naps at a different time each day lower it; a nap at the same time every day does not. |
| `sleep_debt7` | Σ (Garmin sleep need − TST) over the last 7 nights (≥5). Positive = owed. Garmin's need already carries its nap credit (§3.12), so nap time is not added to TST. | Rolling sleep budget. Watch it creep during busy stretches. |

### 3.3 Autonomic (HRV / HR / stress)

| Metric | What it is | Use it for |
|---|---|---|
| `ln_rmssd` | ln(Garmin overnight RMSSD). HRV is log-normal; averaging happens in ln space. | Nightly vagal tone. Noisy alone — read with the 7-day family. |
| `hrv7` | exp(mean lnRMSSD, 7 nights) — geometric mean. | The week-over-week HRV number. |
| `hrv_band_lo`/`hi` | exp(mean ∓ 0.5 SD) of lnRMSSD over the **prior** 60 nights (≥21) — the "smallest worthwhile change" band (Plews). | Only trust "my HRV is low" when it's below the band, not when it's below yesterday. |
| `hrv_cv7` | SD/mean of lnRMSSD × 100 over 7 nights. | Instability: a wavering system even when the mean holds. |
| `hrv_weekly` | Garmin's own 7-day HRV average — the only HRV reaching back to 2024-01. | Long-history comparisons across the nightly-HRV era boundary. |
| `rhr` | Garmin resting HR for the night. | Cheapest long-term autonomic thermometer. |
| `rhr_dev` | RHR − median of prior 30 nights (≥14). | A few bpm up for several days often precedes infection / overreach. |
| `hr_dip` | (awake HR − sleeping HR) ÷ awake HR × 100, over the 16h before sleep. <10% = non-dipping. Nap samples are left out of the awake mean: a nap counted as awake pulls that mean toward sleeping HR and understates the dip (the same bias is documented for blood-pressure dipping when a siesta is ignored, Stergiou 1997). | Blunted day/night autonomic swing. |
| `stress_awake` | Mean Garmin stress over awake samples (HRV-derived). Sleep and naps excluded. | Overall daytime load. |
| `stress_hi_min` | Awake minutes with stress ≥ 51. | Volume of high-load time, not just average. |
| `stress_rest_pct` | % of measured awake minutes with stress 0–25. Rest while awake only; a nap is not awake rest (see `nap_stress`). | Daytime parasympathetic recovery capacity. |
| `adi` | **Autonomic deviation index**: mean robust-z of (+RHR, +respiration, −lnRMSSD, +sleep stress) vs prior 28 nights, needs ≥2 parts. ≥1.5 watch, ≥2.5 strong (Mishra 2020, Natarajan 2020). | Composite "something is off" early warning that one noisy channel can't trigger alone. |

### 3.4 Respiratory & oxygen

| Metric | What it is | Use it for |
|---|---|---|
| `resp_rate` | Average sleeping respiration. | Baseline for `resp_dev`. |
| `resp_dev` | Respiration − prior-30-night median. Vendor stores whole br/min, so the **flag** needs +1 for 3 nights running or +2 once. | Quietly climbing respiration is a classic early infection tell — persistence is what makes it real. |
| `spo2_avg` / `spo2_nadir` | Nightly mean / lowest SpO₂. | Screening only (wrist sensor). |
| `t90` | % of overnight SpO₂ samples <90% (Kulkas 2013). | Disordered-breathing screening hint, not a diagnosis. |
| `odi3` | ODI proxy: desaturations ≥3 pts below the median of the prior 5 samples, per hour of TST. | Screening for sleep-disordered breathing. Sedatives/GABAergics depress respiratory drive — interpret together with your med log. |
| `breath_var` | Count of Garmin "breathing disruption" segments (level 1–3). | Weak hint; vendor semantics unverified. |

### 3.5 Energy (body battery)

| Metric | What it is | Use it for |
|---|---|---|
| `bb_charge` | Body-battery change across the night. | Did the night pay off? |
| `bb_charge_rate` | Overnight change ÷ TST hours. | Recovery *efficiency* — separates "slept long" from "slept well." |
| `bb_peak` | Max battery within 4h of waking. | Where the day starts. Body Battery is Garmin's **proprietary composite model** (not a direct measurement; 5–7d learning period) — use as a relative budget signal. |
| `bb_drain` | Morning peak − lowest awake value after it (nap samples are not awake). Net of whatever a nap recharged: see `nap_bb`. | Energy-envelope spending: what a day actually cost. The **envelope pair**: `bb_drain` vs `bb_peak` is your budget/spend picture. |

### 3.6 Movement & circadian behavior

| Metric | What it is | Use it for |
|---|---|---|
| `steps` | Daily steps, worn days only. | Volume of movement. |
| `longest_sed_h` | Longest run of consecutive awake 15-min bins with zero steps. Sleep and naps are not awake, and either one ends a run. | Prolonged stillness — both a symptom (fatigue, heat, spasticity) and a driver (deconditioning). |
| `active_bins` | Awake 15-min bins with any steps. | Spread of movement through the day, not just volume. |
| `is7` | NPCRA interdaily stability on hourly steps, 7 worn days (0..1). | How alike your days are. Steps are a sparse actigraphy substrate — read with the HR cosinor family. |
| `iv7` | NPCRA intradaily variability (0..2, Van Someren 1999). | Rest-activity fragmentation *within* the day. Note: on perfectly alternating binary data the formula can mathematically reach ~4, not just 2; real data rarely exceeds 2. |
| `hr_mesor`/`hr_amp`/`hr_acro_h`/`hr_pr` | 24h cosinor on intraday HR over the trailing 72h (≥50% coverage): fitted mean, amplitude, peak clock hour, percent rhythm (R²) (Cornelissen 2014). | The robust circadian family — works even on low-step days. `hr_amp` falling = weaker day/night rhythm; `hr_acro_h` drifting = internal clock sliding. |

### 3.7 Training & body

| Metric | What it is |
|---|---|
| `train_load` | Σ Garmin activity training-load points, per day (0 on worn days without activities). |
| `activity_min` | Σ recorded activity durations. |
| `intensity_min` | Garmin intensity minutes — a score Garmin computes **from HR** (moderate/vigorous zones, 10-minute rule), not raw logged activity. |
| `weight_kg` | Last body-composition reading of the day, kg. |

### 3.8 Environment (Open-Meteo ERA5, your location)

All temperature series (outdoor weather metrics and logged indoor `indoor_c`) are stored and computed in **°C** throughout exports, page state, baselines, scans, Noteworthy evidence and chart studies, and converted to **°F** only at display time (`shared/core.js`). Absolute levels take the full conversion; differences (`t_range_c`, `tmax_d24`), spreads (MAD, SD), slopes and anomalies are rescaled only, with no offset.

| Metric | What it is | Use it for |
|---|---|---|
| `tmax_c`, `tmin_c` | Daily max and min 2m temperature. | Base outdoor heat and overnight cooling exposure. |
| `t_range_c`, `tmax_d24` | Daily high minus low (diurnal swing); 24h change in daily high. | Rapid temperature swings and cold/warm fronts (delta metrics: shown rescaled to °F, without the offset). |
| `app_tmax_c` | Apparent (feels-like) max: heat + humidity (Davis 2010). | **Heat-sensitivity screening**: heat can transiently worsen symptoms. Match symptom-scale days against this. |
| `rh_mean`, `dew_c` | Relative humidity; dew point (absolute moisture). | Dew point is the more physical of the two. |
| `pressure_hpa`, `pressure_d24`, `pressure_range`, `pressure_tend3h` | Mean sea-level pressure; 24h change; daily range; 3h tendency. | Front passage (large \|d24\|, range, tendency) — anecdotally linked to pain/spasticity swings. |
| `daylight_h`, `sunshine_h` | Photoperiod; sunshine duration. | Season / light-exposure / vitamin-D proxies for slow drifts. |

### 3.9 Cognitive load (Agent)

| Metric | What it is | Use it for |
|---|---|---|
| `h_user_msgs` | Interactive user messages per local day (automated sources excluded). | Time-on-task proxy. |
| `h_active_h` | Distinct clock hours with ≥1 user message. | How spread-out cognitive work is — long tails = no shutdown. |
| `h_late_msgs` | Messages 22:00–04:00, keyed to the **following wake date**. | Late-night engagement that lands on the night you're about to have. |
| `h_presleep_msgs` | Messages in the 2h before that night's sleep onset. | Bedtime cognitive arousal — the cleanest "I went to bed with my brain on" metric. |

### 3.10 Daytime derived families (sedentary bouts, post-spike HR recovery, morning HR)

All three families are keyed by the **America/New_York local calendar day** (`grain = "day"`, DST-correct), respect sample gaps without zero-filling, and are evaluated against your own rolling 28–60 day median/MAD baseline on the Review and Chart pages.

#### A. Sedentary-bout profile (`Movement` group; `Diaz 2017; Chastin & Granat 2010`)

Uses the exact same worn-day (`any(activity_level != 'none')`), awake, and stillness (`value == 0`) rules as `longest_sed_h`. A bin is awake when neither its start nor its start + 14 min is inside the night's sleep window and no nap overlaps it. Awake 15-minute step bins on each worn local day are partitioned into maximal runs of zero-step bins that are **contiguous in time** (`b` bins = `15·b` min). A step, a sleep or nap bin, or a missing bin ends a run. Stillness before a nap and stillness after it are two bouts, and the nap itself is in `nap_min`, not here. This follows the research definition of sedentary behaviour as *waking* behaviour (SBRN consensus, Tremblay 2017):

| Metric | Definition | Purpose & symptom use-case | Caveats |
|---|---|---|---|
| `sed_bouts_60` | Count of maximal awake zero-step bouts lasting ≥60 min (≥4 bins). `better = "down"`. | Tracks how often the day locks into 1h+ unbroken stillness (desk lock-in, fatigue rest, spasticity). | Wrist step bins miss seated upper-body movement; a 15-min bin with even 1 step breaks a run. |
| `sed_min_60` | Total minutes in awake zero-step bouts lasting ≥60 min (`15 × Σ b` for `b ≥ 4`). `better = "down"`. | Cumulative prolonged-stillness load across the day, complementing `longest_sed_h` (which only sees the single worst stretch). | Partial watch-wear days shorten the observable awake window; read alongside `active_bins`. |
| `sed_bouts_120` | Count of maximal awake zero-step bouts lasting ≥120 min (≥8 bins). `better = "down"`. | Isolates 2h+ unbroken stillness blocks where orthostatic deconditioning and stiffness accumulate. | Discrete 15-min bin edges quantize bout durations to multiples of 15 min. |
| `sed_min_120` | Total minutes in awake zero-step bouts lasting ≥120 min (`15 × Σ b` for `b ≥ 8`). `better = "down"`. | Volume of multi-hour stillness; separates a single 2h block from repeated 2h blocks. | Same measurement family as `longest_sed_h` and `steps` (excluded from each other's FDR scans). |
| `sed_bouts_180` | Count of maximal awake zero-step bouts lasting ≥180 min (≥12 bins). `better = "down"`. | Flags deep daytime immobilization episodes (≥3h without a step). | A nap Garmin did not detect, or one taken with the watch off, still appears as a zero-step run. Detected naps do not (§3.12). |
| `sed_min_180` | Total minutes in awake zero-step bouts lasting ≥180 min (`15 × Σ b` for `b ≥ 12`). `better = "down"`. | Total time spent in ≥3h stillness episodes during crash or flare days. | Zero on days where `longest_sed_h < 3.0 h`. |

#### B. Post-spike HR recovery (`Autonomic` group; `Cole 1999; Peçanha 2014`)

Computed from intraday ~2-min `heart_rate` samples while awake (outside sleep and naps, `value > 0`) on local days with **≥6h awake coverage** (`≥180` samples). Nap heart rate is sleeping heart rate, so it stays out of the awake baseline. For each covered day `d`, let `m_d` be the awake HR median and `s_d = max(1.4826·MAD, 1.0)` be the awake HR robust SD. On day `o`, the personal rolling baseline `base_o` and spread `rsd_o` are the medians of `m_d` and `s_d` over the **prior 28 days** (requiring ≥7 prior covered days; falling back to `m_o, s_o` during the first week of the watch era). An elevation episode begins when awake HR crosses `thr_o = base_o + 2.0·rsd_o`, tracks its maximum (`pk_v` at earliest timestamp `pk_t`), and completes when awake HR returns to `≤ base_o`, yielding recovery duration `(t_return − pk_t)` in minutes. Both logged workouts and spontaneous daytime HR spikes (stairs, heat, stress, orthostatic surges) are captured.

| Metric | Definition | Purpose & symptom use-case | Caveats |
|---|---|---|---|
| `hr_rec_n` | Count of completed awake HR elevation episodes (`≥ base_o + 2·rsd_o` returning to `≤ base_o`). `better = "down"`. | Measures how frequently HR spikes above your personal normal band across the day. | Episodes interrupted by a sample gap >15 min, or still elevated when the night's sleep or a nap starts, are aborted rather than guessed. |
| `hr_rec_med` | Median recovery time (minutes from episode peak back to `≤ base_o`). `better = "down"`. | Typical vagal reactivation speed across the day's excursions; sluggish recovery tracks heat sensitivity, dehydration, or autonomic fatigue. | ~2-min Garmin HR sampling quantizes individual episode recovery times to ~2-min steps. |
| `hr_rec_p90` | 90th-percentile recovery time (minutes, linear interpolation). `better = "down"`. | Captures slow-recovering tail episodes when sustained exertion or thermal load delays return to baseline. | Equals `hr_rec_med` and `hr_rec_max` on days with only 1 completed episode. |
| `hr_rec_max` | Longest single episode recovery time (minutes) on that local day. `better = "down"`. | Worst-case post-spike recovery lag of the day — useful for spotting a single prolonged post-exertional or heat-triggered plateau. | Sensitive to prolonged steady activity where HR stays above `base_o` after the peak before finally sitting down. |

#### C. Morning HR (`Autonomic` group; `Sherwood 2002; Freeman 2011`)

Computed over the **first 120 minutes after wake** (`w <= t <= w + 2h`, where `w = sleep.end_ts` for the night ending on local day `o`, requiring `TST ≥ 30 min`, **≥30 HR samples** in `[w, w + 2h]`, and **≥3 HR samples** in `[w, w + 15m]`). The window is awake time: when a nap starts inside it, it ends at the nap, and the sample minimums still apply, so a nap in the first hour leaves the morning without values:

| Metric | Definition | Purpose & symptom use-case | Caveats |
|---|---|---|---|
| `hr_wake` | Mean HR over `[w, w + 15 min]`. `better = "down"`. | Immediate waking autonomic set-point before the day's physical and cognitive load accumulates. | If you stay in bed scrolling after `sleep.end_ts`, `hr_wake` reflects supine wakefulness rather than standing. |
| `hr_morn_pk_m` | Minutes from `w` to the first sample attaining the maximum HR in `[w, w + 2h]`. `better = "up"`. | Separates an immediate orthostatic/sympathetic spike right on standing (short time to peak) from a gradual ramp as morning activity unfolds. | Tied integer bpm peaks resolve to the earliest attainment after wake. |
| `hr_morn_rng` | `max(HR) − min(HR)` over `[w, w + 2h]` (bpm). `better = "down"`. | Magnitude of the morning HR excursion (orthostatic surge + morning routine). High range with low steps hints at orthostatic intolerance. | Early-morning workouts inside the 2h post-wake window will widen the range mechanically. |
| `hr_morn_sd` | Population SD (`pstdev`) of HR over `[w, w + 2h]` (bpm). `better = "down"`. | Morning HR lability/variability across all samples in the 2h post-wake window (bounded by `hr_morn_rng / 2`). | Shares intraday HR substrate with `hr_dip`, `day_hr`, and `rhr` (excluded from each other's FDR scans). |

**Relationship to overnight `hr_dip`:**
`hr_dip` (`100 × (awake_HR_16h_pre_sleep − sleep_HR) / awake_HR_16h_pre_sleep`) measures the **evening down-step** into sleep, whereas the Morning HR family measures the **morning up-step** out of sleep over `[w, w + 2h]` (which also forms the opening 2-hour segment of the awake window that feeds the *next* night's `hr_dip` denominator). Reading them together separates two distinct autonomic patterns:
1. **Blunted nocturnal dipping (`hr_dip < 10%` + elevated `hr_wake`)**: overnight sympathetic withdrawal failed, so HR never dropped at night and starts the morning already high with a compressed morning range.
2. **Intact nocturnal dip with morning orthostatic overshoot (normal `hr_dip` + low `hr_wake`, but high `hr_morn_rng`/`hr_morn_sd` and short `hr_morn_pk_m`)**: sleep restored vagal tone overnight, but transitioning upright triggers an exaggerated morning HR surge.

### 3.11 Day↔Night boundary

Cross-boundary metrics joining the waking evening to morning post-sleep telemetry. All six metrics are keyed by the **WAKE date** (`grain = "night"`), aligning the entire evening wind-down, sleep window, and morning waking response onto a single nightly cycle.

**The 2026-07+ era gate:**
Intraday second-level telemetry (`heart_rate`, `stress`, `body_battery`) only exists in the Garmin warehouse from **July 2026 onward**. Before this era, all six metrics evaluate to `null` (never zero-filled). Rolling 28-day baselines (median and MAD) require at least 14 covered nights within the intraday era before emitting a baseline or robust z-score.

**Window and gap rules:**
- **Evening window (`18:00→onset`)**: Begins at 18:00 on the calendar day of `onset` (or the previous calendar day if sleep onset occurs after midnight, e.g. 01:00). All clock arithmetic uses DST-correct America/New_York local time converted to UTC.
- **Pre-sleep window (`[onset−3h, onset)`)**: 3-hour half-open window directly preceding sleep start.
- **Morning window (`[wake, wake+2h]`)**: First 120 minutes post-wake (`w = sleep.end_ts`).
- **Naps inside a window**: these windows describe the waking evening and morning. A nap inside one clips it to the awake stretch next to its anchor: after the last nap before onset, before the first nap after wake. The coverage guard below still measures against the full window, so a window a nap leaves less than half of gives `null`, not a value from a sliver.
- **Sample and coverage guards**: Each evaluated window requires $\ge 3$ samples, span coverage of at least 50% of the window duration, and aborts to `null` on any sample gap $> 15$ minutes. A gap is the time between two samples, or between an end of the window's awake stretch and the nearest sample, so values missing at the start or the end of a window count like values missing inside it. If either the evening or morning window aborts or lacks data, contrast gap metrics evaluate to `null` (never 0). Pre-sleep Body Battery requires the last reading at or before `onset−5m` to be within 15 minutes of the cutoff.
- **Why a value is missing**: in the era, a metric without a value carries the guard that failed, with its numbers: too few samples, the longest gap with its clock times, the span against the window, a nap covering the window, sleep before 18:00, or a stale Body Battery sample. The Review page shows it in the boundary table and on the metric's chip.
- **Diagnostic flag `no_stress`**: every gap $> 15$ minutes in the stress samples of the pre-sleep window is flagged at level `diag`, with its clock times and Garmin's own reason. Garmin sends a code for each slot without a stress level: not enough data to detect stress, or too much motion (Garmin Health API documentation). A gap without heart rate says so instead. The flag describes the data, not the body: "not enough data" does not tell whether the algorithm or the optical signal fell short. Nap time is not a gap.

| Metric | Definition | Purpose & symptom use-case | How to misread (Caveats) |
|---|---|---|---|
| `presleep_stress_3h` | Mean Garmin stress over `[onset−3h, onset)`. `better = "down"`. | Autonomic bedtime wind-down. High pre-sleep stress flags failure to transition into parasympathetic rest before entering sleep. | Mistaking elevated pre-sleep stress for purely emotional anxiety when it is driven by thermal load (hot bath, warm bedroom, heat sensitivity), late dinner digestion, evening alcohol, or screen stimulation. Wrist stress is HRV-derived: motion artifacts can elevate the reading. |
| `presleep_hr_3h` | Mean HR over `[onset−3h, onset)` (bpm). `better = "down"`. | Cardiovascular calming before bed. Reflects physical de-escalation and vagal reactivation leading into sleep. | Attributing elevated pre-sleep HR to baseline cardiac decline rather than acute evening pacing failure (late caffeine, upright chores right up to bedtime). |
| `presleep_bb` | Last Body Battery sample at or before `onset−5m`. `better = None`. | Bedtime energy reserve budget entering the night. Context metric paired with overnight `bb_charge`. | Treating Garmin Body Battery as an objective clinical assay of fatigue or disease activity. Body Battery is a proprietary vendor composite (HR/HRV/stress/sleep); a low pre-sleep score means the modeled budget is spent, not that a symptom relapse is underway. |
| `morn_eve_stress_gap` | Evening mean stress (`18:00→onset`) minus morning mean stress (`wake→wake+2h`). `better = "down"`. | Day↔night autonomic contrast. Negative values (down) indicate calmer evenings relative to post-wake load; positive values flag evening stress failing to settle below waking levels. | Interpreting a positive gap (evening > morning) as morning calm rather than evening arousal. Conversely, an artificially negative gap can occur when waking morning stress surges (orthostatic rush) even though evening stress was elevated. Read alongside absolute morning and evening levels. |
| `morn_eve_hr_gap` | Evening mean HR (`18:00→onset`) minus morning mean HR (`wake→wake+2h`) (bpm). `better = "down"`. | Evening-to-morning cardiovascular downregulation. Negative values reflect the expected circadian drop from active day to evening rest. | Confusing this contrast with nocturnal `hr_dip`. `hr_dip` compares daytime awake HR to sleeping HR; `morn_eve_hr_gap` compares the pre-sleep evening to the 2h post-wake morning. An early morning workout or hot shower elevates morning HR and artificially widens the negative gap. |
| `wake_stress_slope` | OLS slope (points/hour) of Garmin stress over `[wake, wake+2h]`. `better = "down"`. | Trajectory of autonomic state across the first 2h awake. Negative slope = stress decaying after wake (recovering); positive slope = stress still climbing. | Assuming any positive slope is pathological. Rising from bed and starting morning tasks naturally ramps up sympathetic tone. Furthermore, if wake stress begins extremely high (e.g. 75) and decays to 60, the slope is negative (−7.5/h) despite the body remaining in sustained high stress. |

### 3.12 Naps

**What Garmin provides.** Compatible watches detect naps automatically "through
long enough periods of inactivity", and a nap can also be started on the watch
or entered in Garmin Connect. Garmin's
[Nap Detection](https://www.garmin.com/en-US/garmin-technology/health-science/nap-detection/)
page defines a nap as under 3 hours including awake periods (longer sessions
are classified as sleep) and outside the normal sleep window, and states that
sleep stages are not tracked during naps. Each nap arrives as a window (start,
end, source, a timing/duration/need feedback code) inside the day's sleep
record. The source codes follow Garmin's public FIT profile: automatic, started
on the watch, entered in Garmin Connect. Garmin does not publish the detection
algorithm.

**The rule.** A nap is sleep. Everything this page calls *awake* leaves nap
windows out, exactly as it leaves the night's sleep window out:

- awake stress (`stress_awake`, `stress_hi_min`, `stress_rest_pct`) and the
  awake low in `bb_drain` skip nap samples;
- still bouts (`longest_sed_h`, `sed_*`, `active_bins`) skip nap bins, and a
  nap ends a bout;
- the awake HR baseline and the recovery episodes (`hr_rec_*`) skip nap
  samples, and an episode still open when a nap starts is dropped;
- the awake side of `hr_dip` skips nap samples;
- the windows anchored at wake or onset (Morning HR, Day↔Night boundary) are
  clipped to the awake stretch next to the anchor.

Where a nap window overlaps the night's sleep window, the overlap counts once,
as night sleep. Overlapping naps merge into one.

**Why not follow Garmin's own labels.** Garmin marks nap bins `sedentary` in
its 15-minute step data, so its activity classes count a nap as sedentary time.
Sedentary behaviour is defined as *waking* behaviour (SBRN consensus, Tremblay
2017), and Garmin's other features treat a nap as sleep: sleep coach lowers the
night's sleep need after one, and Body Battery can charge during one. The step
label is the outlier, so the metrics here use the nap windows.

| Metric | What it is | Use it for |
|---|---|---|
| `nap_min` | Minutes inside nap windows on the local day the nap started (Garmin's nap date). Window length, awake moments included, because Garmin does not stage naps. | How much of the day went to napping. On symptom-fatigue days this is the number that used to hide inside the stillness metrics. |
| `nap_n` | Number of naps that day. | One long nap and several short ones are different patterns. |
| `nap_end_h` | Local clock time the day's last nap ended. Only on nap days. | Late naps: Garmin's guidance is to end a nap at least 1 h before the normal bedtime. Compare with the following night (lag +1). |
| `sleep_24h_h` | Total sleep of the night that ended this morning + nap time later that day, the grouping Garmin's own daily sleep record uses. An upper bound, since nap time is window length. | All the sleep in the cycle. Naps are mostly light sleep, so this is not the same as a longer night. |
| `nap_stress` | Mean Garmin stress over the samples inside the day's naps (≥5 samples). | Whether the nap was restful: Garmin's rest range is 0–25, the range in which Body Battery charges. |
| `nap_bb` | Body Battery at each nap's end minus at its start, summed over the day's naps. | Whether naps recharged you, in Garmin's own model. A relative signal, not a measurement. |

**The zero rule.** Naps arrive inside Garmin's sleep record for the day, and
the morning sync pulls that record before the day's naps exist. `nap_min` and
`nap_n` are 0 only when the record lists no nap **and** was pulled after the
day ended. A day whose record was pulled earlier and never again stays empty,
because "no nap listed" does not yet mean "no nap". The same applies to today:
its naps appear after the next sleep sync, and until then today's awake metrics
still contain any nap.

**What does not change, and why.**

- `sleep_debt7` uses Garmin's sleep need, and Garmin states that napping "can
  reduce your nightly sleep need recommendation and will never increase it".
  The warehouse agrees: the nap adjustment is only ever "no change" or
  "decreasing", it follows the naps of the day before the night, and with every
  other adjustment neutral the need drops by 20 to 50 min in 10-minute steps.
  Adding nap minutes to TST would count the nap twice.
- `sri7` keeps its main-sleep definition so its history has no step at the
  start of nap detection. `sri7_nap` is the nap-inclusive index.
- The 24-hour rhythm metrics (`is7`, `iv7`, the HR cosinor) describe the whole
  day, sleep included. A nap is part of that rhythm and stays in.
- `bb_peak` and `presleep_bb` are single Body Battery readings, not awake
  averages. A morning nap can lift the peak; Garmin's model already accounts
  for it.
- Night metrics (architecture, HRV, resting HR, respiration, SpO₂) describe the
  main sleep and do not read naps.

**Caveats.**

- Automatic detection can record quiet rest as a nap and can miss a nap. In
  the intraday era, mean nap heart rate was below that day's awake mean in
  every nap with coverage, and typically most of the way down to that night's
  sleeping heart rate. That shows the windows look like sleep. It is not
  independent validation: Garmin detects naps from the same signals.
- A nap edited or deleted in Garmin Connect follows the next time that date is
  pulled. Until then the old window is used.
- Before 2024-01-08 no naps exist in the data, so none could be excluded. The
  awake-state metrics only start in 2026-07, well inside the nap era, so they
  have no pre-nap history to mix with.

---

## 4. Chart page

### 4.1 Raw series
The sidebar's top groups are near-raw nightly/daily series (deep/rem minutes,
avg sleep stress, HRV ms, sleep hours as stage sum, awake HR, sleeping HR,
respiration, SpO₂, body battery, steps…). The `x_*` groups below them are the
derived metrics of §3. Click a metric to select it as the **Source**; the
defcard under the chart shows its definition, direction, history coverage and
window stats.

### 4.2 Studies (computed on the Source series)

| Study | What it does | Notes |
|---|---|---|
| **SMA** | Simple moving average. | Window = days on daily ranges, buckets on intraday. Gaps respected (a gap doesn't count as a value); a window with <60% coverage doesn't emit. |
| **EMA** | Exponential moving average, **gap-aware**: the decay weight spans elapsed time, not row count. | Smooths like SMA but reacts faster; the honest choice for sparse series. |
| **BB** | Bollinger: rolling mean ± k·σ. | Uses the same gap-aware window as SMA; σ is population-SD over covered points. |
| **H/L** | Rolling highest / lowest. | Envelope for "best/worst in N days." |
| **Med** | Rolling median. | Robust twin of SMA — outliers don't bend it. |
| **Base** | Personal normal range: median ± k·MAD of the **prior N days, today excluded**. | Out-of-band points get marked; amber if the breach is in the metric's "bad" direction. This is the same own-baseline idea as the review's z-scores, drawn as a band. |
| **CP** | Change points: binary segmentation on mean shifts, minimum segment length. | Shifts within 14 days of a device era get tagged `era?` — blame the hardware change before blaming the body. |

### 4.3 Scale modes
- **raw units** — as exported.
- **0–100 (window)** — min/max of the visible window, per metric. A metric with fewer than two readings in the window is not drawn in this mode or in robust z: there is nothing to rescale against.
- **robust z (window)** — deviation from the window median in robust SDs. The
  mode for putting HRV (ms) and steps on one comparable axis.

### 4.4 Defcard stats
Window statistics over the visible range: n & coverage, median [IQR], robust
SD, and **trend** — a Theil–Sen slope per 30 days (robust to outliers) plus
Kendall's τ (monotonic association). The selected date's value is also shown
with its in-window z. A flat window reports a robust SD of zero and no z.

### 4.5 Flags
- **Flags** toggle: derived warn/bad flags (unrestored, HRV below band,
  respiration up, ADI, non-dipping HR).
- **Context** toggle: outdoor heat, pressure swings.
- **Diagnostic** toggle, on by default: flags about the data, such as `no_stress`
  (Day↔Night boundary). Square markers; left out on multi-year ranges, as warn flags are.
- Flags, era changes and logged events sit on the Source line at their date. Where
  the line has no value that day (before it starts, or in a gap), they sit in a
  lane along the bottom of the chart, still on their own date. Labels show
  on ranges up to 100 days; zoom in on longer ranges to read them.

---

## 5. Review page statistics

### 5.1 Signals panel (robust z)
Every derived metric vs **its own prior 28 days** (today excluded): z =
(value − median) / (1.4826·MAD). Core metrics are always shown; the rest
appear when |z| ≥ 1.5 (outliers, ~90th/10th percentile under normality; signals.js threshold). Colors follow `better` direction: green when
the deviation is in your favor, symptom-red when it's against you (amber for unusual deviation on a metric with no better direction). This is the
morning "what's off" triage.

### 5.2 Correlate panel (lag-aware Spearman)
Pick y (outcome) and x (suspected driver). The panel computes **Spearman rank
correlation** — robust to outliers and monotonic nonlinearities — over a
-3..+3 day lag strip. Lag +1 means *x one day before y*.

- **Values = Anomaly**: each series is first expressed as deviation from its
  own ±14-day running median. This removes slow drifts and seasonality across
  retrospective time series — "when x is unusually high, is y unusually high 1–2 days later?"
  *Contrast with Daytime Lab*: Correlate uses centered ±14d medians for retrospective exploration;
  Daytime Lab uses strictly trailing prior-only 28d medians through D−1 to prevent future leakage.
  The deviation is rounded to one billionth before it is ranked. Subtracting decimal readings leaves
  floating-point noise, and without the rounding days with the same deviation would get different ranks
  instead of sharing their average rank. The Daytime Lab rounds its prior-only deviations the same way.
- **Values = Raw**: plain values; use when you *mean* the level, not the
  deviation (e.g. age-of-data effects, season).
- **Window**: running mean of N days per point, trading responsiveness for
  noise.
- The pair summary shows **n_eff**: effective sample size after
  autocorrelation adjustment (adjacent days are similar, so they count for
  less). Lag-1 rank autocorrelation is calculated only from actual consecutive calendar-day
  pairs ($D$ and $D+1$); non-consecutive calendar gaps are never compressed to lag 1.
  If fewer than three consecutive calendar-day pairs exist, or adjacent subsets are constant,
  autocorrelation is unavailable and inference is withheld ($p = 1$). Inference uses n_eff, not n.

### 5.3 The FDR scan
The scan table ranks candidate x (derived metrics + raw extract series, minus mechanical exclusions)
against the chosen y and lag across tested candidates meeting $n \ge 20$. **q (BH)**
is the Benjamini–Hochberg adjusted p across all tested pairings — the expected
share of discoveries that are false. **q < 0.1 is a reasonable discovery bar**,
not proof. Candidates from the same measurement family as y (e.g. other HRV
metrics against `hrv7`) are excluded as mechanical, and so are direct
re-derivations (the same underlying series).
*Contrast with Daytime Lab*: Correlate adjusts across all testable pairings ($n \ge 20$) in the exploratory series set,
whereas Daytime Lab controls FDR over a fixed predeclared family of 14 candidates × 3 lags = 42 tests with untestable rows preserved at $p = 1$.

### 5.4 Nightly rail & event log
The left rail is one row per wake date: metrics as mini-bars with warn ticks,
flags, and your logged events (meals, hydration, caffeine, bowel movements,
symptom scales, environment). The event form's 0–10 scales only work if
the same number means the same thing to you over months — consistency is the
whole value. Bristol: 1 = hard lumps … 7 = liquid; Ease: 1 = strained …
5 = effortless.

### 5.5 Daytime lab
The **Daytime lab** panel appears additively in Day view and Full-day view (not Night view), providing disciplined baseline inspection and lag-aware association scanning for the 14 daytime derived candidates (`x_sed_bouts_*`, `x_sed_min_*`, `x_hr_rec_*`, `x_hr_wake`, `x_hr_morn_*`).

- **Architecture seam**: Analytical math is decoupled into `daytime_analysis.js` (`DaytimeAnalysis.baseline`, `.scan`, `.suggestOutcomes`, `.hints`), driven by declaratively configured rules in `daytime_rules.json` (versioned separately in preparation for future rule management). UI rendering and interaction live in `daytime_panel.js` and `daytime_panel.css`.
- **Baseline inspector (trailing prior history)**: Evaluates a metric against its own 28, 60, and 90-day prior calendar-date baselines. Crucially, baselines use *strictly prior* dates ($D - \text{days} \dots D - 1$), excluding the current day and any future observations. Baselines require at least $\max(14, \lceil \text{days}/2 \rceil)$ finite points. States are explicitly categorized as `ok`, `insufficient` (coverage below threshold), `missing` (current day unmeasured), or `zero_mad` (zero median absolute deviation, yielding an undefined robust z rather than zero).
- **Rules suggested outcomes**: Automatically inspects trailing 180-day observation counts for predeclared outcomes (`symptom.energy`, `symptom.fog`, `symptom.pain`, `symptom.spasticity`, `x_sleep_eff`, `x_ln_rmssd`) and displays eligibility (`n >= 20`) alongside declarative rationale. Suggestions never automatically select an outcome; the user explicitly chooses an outcome from the selector or by clicking an eligible suggestion card.
- **Outcome association scan**: Scans all 14 daytime candidate metrics against the selected outcome across lags [0, 1, 2] over the trailing 180 days as of the selected date. In **Prior-only mode**, deviations subtract strictly prior medians (unlike the centered $\pm 14\text{d}$ anomalies in the exploratory Correlate panel). Benjamini–Hochberg FDR correction ($q$) includes every predeclared nonmechanical candidate × lag slot (usually 42); untestable rows remain with p = 1. Spearman uses midranks for ties; deviations are rounded to one billionth first, so equal deviations are ties. Fisher-z p-values use the existing panel's approximation, with lag-1 rank autocorrelation estimated only from actual adjacent calendar-day pairs. Fewer than three such pairs, or constant adjacent subsets, yield `autocorr_unavailable`; fewer than 20 paired days, constant paired series, or effective n below 10 also withhold inference. These are exploratory approximations, not calibrated clinical tests. Highlights and association hints share a single policy: q < 0.10 and |rho| >= 0.30. Manually inspecting multiple outcomes/settings is not covered by that single-scan correction.
- **Temporal grain & alignment**: Daytime metrics reflect the local calendar day $D$ ($00:00\text{--}24:00\text{ ET}$), NOT noon-to-noon aggregates, even in Full-day view. For night outcomes keyed by wake date, lag 0 night woke on the morning of day $D$ (preceding most of day $D$), while lag +1 is the following night.
- **Explainable hints & boundaries**: Engine hints surface notable statistical signals (unusual z-scores or significant association hypotheses) with plain-text rationale. These statistical signals are hypotheses for exploration, never automated health/unhealthy classifications or medical advice.

---

## 6. Suggested workflows

**Morning glance (1 min)** — Review page, last 30d: any red signals? Did the
Signals panel's z outliers line up with anything you logged yesterday
(alcohol, late caffeine, `h_presleep_msgs`, heat)?

**Weekly (5 min)** — Chart page: `hrv7` vs its baseline band; `sleep_debt7`
trend; `hr_amp` and `hr_pr` for rhythm strength; `bb_drain` vs `bb_peak`
envelope. Then Review → scan a symptom scale or `ln_rmssd` as y and see what
survives q < 0.1.

**Symptom episode** — When something flares: log symptom scales daily (0–10, be
consistent), then correlate that scale against autonomic + weather + load
candidates at lags 0–3. A heat-sensitivity pattern shows as `app_tmax_c`-linked
symptom elevation at lag 0–1; a sleep-driven pattern links to `unrestored` /
`sleep_debt7` the night before.

**Illness early warning** — `adi` ≥ 1.5 plus `resp_dev` persistence is the
composite to watch; both are computed vs your own baselines so a summer cold
and a winter one compare fairly.

---

*Verification: every formula in this document was independently re-implemented
and checked against the exported payloads and the raw Garmin DB
(`verify_math.py`, 100 checks, all passing) — including the daytime derived
families (sedentary bouts, post-spike HR recovery, morning HR), the nap rule
and nap metrics (section N: nap segments rebuilt by a boundary sweep, nap
totals checked against Garmin's own daily nap total), the chart studies, the
scan statistics, and DST handling across 2021–2026.*
