# Constellation Usage Guide

## Review Page Navigation

The review page organizes daily telemetry and tools for a selected date.

**Navigate dates and views**
1. In **Review view mode** (#viewToggle), click **☾ Night** (#btnViewNight), **◐ Full day** (#btnViewFull), or **☀ Day** (#btnViewDay).
2. Step dates with **Previous day** (#btnPrevDay) and **Next day** (#btnNextDay), or click a date on rail (#rail). The rail lists every date in the raw extract (it reaches 90 days back), newest first, and scrolls to keep the selected date in view; there is no range switch. The arrow keys do the same: left steps back and right steps forward, unless a field has focus.
3. In **☾ Night** view, the chips **Sleep score** and **Garmin HRV status** are Garmin's own vendor scores, shown quietly as context.

**Open tools**
1. Click **Refresh** (#btnRefresh) to re-export, or **Chart →** for time-series.
2. Click **Collapse or expand the right data drawer** (#btnOps) for logbook, or **Ask** (#btnAnalyst) for analyst.

**What to look at**
- Active view layout, date highlighting, notification region (#rfMsg); refer to METRICS.md for cutoffs.
- In **☀ Day** view, the **Naps** block under Daytime physiology (#dayFamilies) lists Garmin's nap windows for the date with nap time, count, last nap end and sleep including naps. Naps are shaded on the Day and Full day lanes. A nap is sleep, so it is not counted in the awake stress, stillness or HR-recovery metrics (METRICS.md §3.12).
## Nightly Rail and Event Logging

The left rail displays past dates; the right drawer tracks symptoms, meals, and notes.

**Log a symptom with notes**
1. Open drawer with **Collapse or expand the right data drawer** (#btnOps).
2. In **Kind** (#kinds), choose **symptom** or **GI**; set **When (ET)** (#when).
3. For symptom, tap direction chips (**better**, **same**, **worse**), **+ regions** / **− regions**, and symptom chips. For GI, pick Bristol (#gbristol).
4. Enter context in **Notes** (#fnotes) and click **Save entry**.

**Manage entries and custom fields**
1. In **Kind** (#kinds), pick **Meal**, **Hydration**, **Caffeine**, **Indoor T/H**, **Note**, or **Custom**; fill inputs (**What** #mealwhat, **ml** #ml, **mg** #mg, **Indoor °F** #tempc); click **Save entry**.
2. Click dates on rail (#rail) to load sparklines; click **edit**, **cancel** (#cancelEdit), **delete**, or **confirm**.
3. Under **Add a field** (#fieldform), enter **Key** (#fkey), **Label** (#flabel), **Type** (#ftype), **Unit** (#funit); click **Add field definition**.

**What to look at**
- Form hints (#formhint) confirm saves; provenance badges track source (refer to METRICS.md).
## Signals Panel

The Signals panel (#signals, titled Signals · derived, vs own prior 28 days) benchmarks metrics against rolling baselines.

**Read and filter daily signals**
1. Browse metric rows (Composite, Autonomic, Respiratory, Sleep, Circadian, Day/Night, Day load, Movement, Body).
2. Read observed value, unit, rolling 28-day median, and robust z badge (green favorable, red unfavorable, amber unusual).
3. Click **Show X more in-range signals** (#sigAll) to expand metrics, or **Core + outliers only** (#sigAll) to collapse.

**Inspect details and regimes**
1. Click any row to open modal inspector (#metricInspector).
2. Review ADI parts: resting HR (RHR), respiration (resp), HRV, sleep stress.
3. Under Regime on this date · mean-shift change-points, inspect baseline shifts and tags.

**What to look at**
- Robust z-score (|z| >= 1.5; refer to METRICS.md); ADI parts reflect autonomic strain; regime change-points mark baseline shifts.
## Correlate Panel

The Correlate panel (#correlate, titled Correlate · lag-aware Spearman) evaluates rank correlations and temporal ordering.

**Set up and evaluate a correlation pair**
1. Select outcome in **Outcome y** (#cy) and driver in **Exposure x** (#cxk).
2. In **Values** (#cmode), select **Anomaly vs ±14d median** or **Raw**.
3. In **Window** (#cwin), select **90 days**, **365 days**, or **All history**; set lag with **lag -3** to **lag +3**.
4. Read summary (#cxSummary) for direction, order, Spearman rho, paired days n, effective sample size n_eff, p-value.
5. Scatter plot shows paired days (orange dot highlights selected day as exposure x).

**Compare descriptive symptom context**
1. Under **Logged symptom context · descriptive** (#eventContext), select symptom in **Flag** (#cmarker) to compare measured days and medians in contrast table.

**What to look at**
- Spearman rho and n_eff (refer to METRICS.md). Lag +1 pairs exposure on day D with outcome on day D+1; flag contrast lacks p-values.
## FDR Scan

The False Discovery Rate (FDR) scan systematically tests candidate relationships across multiple lags.

**Run an FDR scan**
1. In Correlate, select series in **Outcome y** (#cy) or **Exposure x** (#cxk).
2. In **Scan** (#cdir), choose **exposures for outcome y** or **outcomes for exposure x**.
3. In **Values** (#cmode), choose **Anomaly vs ±14d median** or **Raw**; pick span in **Window** (#cwin). Tests lags 0, 1, 2 (n >= 20, excluding same-family series).

**Read the scan table**
1. Check summary (#scanSummary) for tests m, discoveries (q < 0.10), excluded series, skipped.
2. Review table: candidate label, **Pairing**, Spearman **ρ**, paired days **n**, **n_eff**, and adjusted **q (BH)**. Discoveries with q < 0.10 highlight green.
3. Click a row body to load candidate and lag into Correlate; click **Inspect** for inspector.

**What to look at**
- Benjamini-Hochberg q (BH) < 0.10 indicates candidate discovery; n_eff confirms correlation is not inflated by autocorrelation (refer to METRICS.md).
## Daytime Lab

The Daytime lab (#daytimeLab, titled Daytime lab) scans candidate daytime metrics against prior-only baselines.

**Compare a metric to its baseline in Daytime lab**
1. Switch view to **☀ Day** (#btnViewDay) or **◐ Full day** (#btnViewFull).
2. In Daytime lab (#daytimeLab), select metric in **Metric:** (#labMetric); read observed value in summary (#labSummary).
3. In baseline table (#labBaselines), review windows (**28d**, **60d**, **90d**): valid days, coverage %, median, robust SD, robust z, Status.

**Run candidate scans in Daytime lab**
1. Under **Rules suggested outcomes** (#labSuggestions), click **Select** on a card, or choose **Outcome:** (#labOutcome).
2. In **Transform:** (#labMode), choose **Prior-only deviations (no future data)** or **Raw values**; select window in **Baseline window:** (#labBaseline).
3. Review scan table: Candidate, Lag & Order, Spearman ρ, p-value, q (FDR), n, n_eff, Status; check **Rule hints** (#labHints); click **Inspect** for inspector.

**What to look at**
- Baseline Status (ok, insufficient, zero_mad) and candidate highlight (q < 0.10, |ρ| >= 0.30; refer to METRICS.md). Daytime metrics cover day D (00:00–24:00 ET).
## Noteworthy Findings

The Noteworthy findings panel (#noteworthy, titled Noteworthy findings · on demand) generates a feed of unusual deviations, runs, and associations.

**Generate and filter findings**
1. In **Outcome y** (#nwOutcome), select outcome; in **Values** (#nwMode), select **Anomaly vs ±14d median** or **Raw**; in **Window** (#nwWin), choose **90 days**, **365 days**, or **All history**.
2. Click **Generate findings** (#nwGenerate) to run generation (or **Refresh findings** #nwGenerate / **Refresh now**). Track status in #nwStatus.
3. Filter with chips **Active**, **Saved**, **Dismissed**, or **Stale**; click **Show more** for variants.

**Inspect and manage finding cards**
1. On any card, expand **Why this appears · evidence & limits**; click **Inspect pair** or **Inspect metric**.
2. Click **Day YYYY-MM-DD** to navigate to date; click **Bookmark** for Saved, or **Dismiss** for Active.
3. Expand **Add a note · shared on this server** (or **Your saved note · shared on this server**), enter text, click **Save note** (or **Reload annotations** on conflict).

**What to look at**
- Categories: unusual (|z| >= 3), sustained (runs), association (FDR-adjusted), coverage (shifts) (refer to noteworthy.md); bookmarks and notes require a server.
## Metric and Finding Inspector

The modal inspector (#metricInspector) provides baseline distributions, sensor provenance, literature citations, and navigation.

**Open the inspector**
1. From Signals (#signals), click any metric row.
2. From Correlate or Daytime lab, click **Inspect** on any scan row.
3. From Noteworthy findings, click **Inspect pair** or **Inspect metric** on any card.

**Read inspector details and navigate**
1. Read metric label, category, grain badge, observed value, robust z, direction in header.
2. Under **Comparison Baseline**, review trailing 28 days: window dates, valid days count, rolling median, robust SD (1.4826 · MAD), robust z.
3. Review **Source, Method & Scientific Citations** for formulas and citations; expand **Expand technical details** for keys.
4. Click **View in Chart →** for chart page, **View in Review →** for review view, or **Examine in Correlate** (#btnInspectCorrelate) to load into Correlate as Exposure x.
5. Dismiss with **Close inspector** (#inspectorCloseBtn, glyph ×), backdrop, or Escape.

**What to look at**
- Baseline Status (ok, sparse, zero_mad, no_data; refer to METRICS.md) and peer-reviewed citations.
## Chart Page

The chart page (constellation-chart.html) plots telemetry with configurable studies and scale modes.

**Select series and time ranges**
1. In left rail (#rail), filter series in **Filter metrics** (#mfilter); toggle series.
2. In toolbar (#toolbar), select primary series in **Source** (#source); active studies compute on this series.
3. Choose zoom: **4H**, **1D**, **7D**, **1M**, **3M**, **1Y**, or **ALL** (bins **5m**, **15m**, **1h**, **1D**).
4. Drag the chart to move through time, or zoom with the wheel; **Latest** (#btnLatest) returns to the newest data.
5. Intraday lines (Heart rate, Stress and the like) draw on every range. On **1M** and longer they load from the store; the range sets their bucket, shown beside the name in the legend. A line breaks where samples are missing.

**Configure studies and tools**
1. Toggle studies: **SMA** (#smaN), **EMA** (#emaN), **BB** (#bbN, #bbK), **H/L**, **Med** (#winN), **Base** (#baseN, #baseK), **CP** (#cpMin).
2. In **Scale** (#scale), select **raw units**, **0–100 (window)**, or **robust z (window)**; toggle **Flags**, **Context** and **Diagnostic** (flags about the data, on by default).
3. Click **Review →** to return, **Refresh** (#btnRefresh) to re-export, or **Collapse or expand the right data drawer** (#btnOps) for drawer.

**Tell lines apart**
1. Legend (#legend) above the chart lists every plotted line and study. Point at an entry or a rail row to dim the others; **×** removes a line.
2. Click a line's swatch (legend or rail) to set its colour, dash and width, or **Reset** it. Saved in this browser. Look-alike default colours are separated automatically.
3. **Deselect all metrics** (#btnNone, beside the filter) clears the chart; clicking it again restores the lines.

**What to look at**
- Crosshair readout (#readout) and hover tooltip for values/studies. Base excursions highlight amber; CP marks change-points (refer to METRICS.md).
## Ask Analyst Panel

The Ask the analyst panel (#analyst, titled Ask the analyst) provides AI guidance on metrics, methodologies, and section data.

**Open panel, select model, and ask questions**
1. Click **Ask** (#btnAnalyst) in review header toolbar to open the panel.
2. In **Provider** (#analystProvider), select inference provider; in **Model** (#analystModel), select local model.
3. Type inquiry into **Question** (#analystQuestion) and click **Send** (#analystSend) or press Ctrl+Enter. Follow status in #analystStatus.
4. Read turns in #analystTurns; inspect citations (M-, N-, D-, R-, G-); follow highlighted controls.
5. Click **Export Markdown** (#analystExportMarkdown) or **Export JSON** (#analystExportJSON) to download transcript.
6. Click **Clear** (#analystClear) to reset session, or click **Close** (#analystClose) / press Escape to dismiss panel.

**Get a "What stands out?" digest**
1. Click **What stands out?** (#analystInsights) beside **Explain a section** (#analystPick); with a local provider, the panel gathers the page's computed signals, findings, logbook entries and coverage into one bundle and asks the fixed question.
2. Read the digest in #analystTurns: the overview, stand-outs with strength badges (strong, moderate, weak), and suggestions labelled in-app or habit; click **Show me** to scroll to a cited item and flash it.
3. Ask follow-ups in **Question**; they reuse the bundle while the insights chip (#analystInsightsChip, "Insights: last N nights · N items") is shown. Click its **Clear** (#analystInsightsClear) to leave insights mode; picking a section clears it too.

**What to look at**
- Explain mode (docs only, no health data) vs Page mode (local model inspects active section/controls); verified citations validate adherence to code; medical advice is declined.
- Insights mode (#analystInsights) sends your own computed values to the named local provider (privacy line under the chip); exports carry the digest, never the bundle.
