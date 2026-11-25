# Prototype: day review + time-series console

Working prototype for the input surface and the day-review layout. It reads the sources read-only and builds two self-contained HTML pages. It does not touch the canonical store yet.

## Launch

**Double-click `prototype\launch.cmd`.** It starts a small local server and opens the day review at <http://127.0.0.1:8765/constellation-review.html>. The chart is at <http://127.0.0.1:8765/constellation-chart.html>, and each page links to the other in its header. Keep the console window open while you use the pages. Closing it (or pressing Ctrl+C in it) stops the server.

Equivalent from a terminal (Git Bash, PowerShell or cmd):

```sh
cd <repo>/prototype
py -3 serve.py --open          # or: python3 serve.py --open
```

If the pages don't exist yet, the first launch builds them. If the server is already running, launching again just opens the page. Use `--port N` (or set `CONSTELLATION_PORT`) for another port.

## Refresh button

**Refresh** (top right of both pages) re-exports from Garmin, Agent and Open-Meteo, rebuilds both pages and reloads. While it runs, the button counts through the eight steps (`Refreshing 3/8`). A full refresh takes a few seconds. The `built MM-DD HH:MM` stamp next to the button shows when the data was exported and turns green after a refresh.

- **If a step fails,** the page shows which step it was and the last log lines, and keeps showing the previous build. The full log is in the console window.
- **Clicking again during a run** doesn't start a second run; the page waits for the one in progress.
- **Logged events** (meals, symptoms, custom fields) live in the browser's `localStorage` and survive refreshes.

## Opening the HTML files directly

Double-clicking `constellation-review.html` or `constellation-chart.html` shows the last build without the server. Refresh can't rebuild from there because a `file://` page can't run programs. Clicking it explains how to start `launch.cmd` instead.

**Events are stored per address.** Events logged on a `file://` copy don't show up at `http://127.0.0.1:8765`, and vice versa. If a `file://` copy holds events, the Refresh notice adds an "Open the served page with them" link. It copies the events across and skips duplicates.

## Rebuilding without the browser

```sh
py -3 refresh.py               # export, derive, build and inject both pages (same steps as the button)
py -3 refresh.py --verify      # ...then headless-check both pages
bash run.sh                    # same as refresh.py --verify
```

To work on page layout without re-exporting, run `py -3 build.py` (or `py -3 build.py chart` / `review`). Edit the sources in `chart/`, `review/` and `shared/`, never the generated `constellation-*.html`.

## Requirements

- **Python 3.9+ with time-zone data,** standard library only. On Windows, `zoneinfo` needs the `tzdata` package; the `py` install-manager Python on this host has it. `launch.cmd` checks for it and prints the fix if it's missing (`py -3 -m pip install tzdata`).
- **Node 22+ and Google Chrome,** only for `--verify` and the headless checks.
- **The Garmin warehouse** at the path under Sources; the agent session store is optional (see Sources).

## Troubleshooting

| Symptom | Fix |
|---|---|
| Refresh says to start `launch.cmd` | The page was opened as a file, or the server isn't running. Double-click `launch.cmd` and use the page it opens. |
| "Can't reach the local server" / "stopped responding" | The console window was closed. Run `launch.cmd` again. |
| "Refresh failed at export_…: exit 1" | Read the log lines in the notice or console. `unable to open database file` means a source path is wrong (see Sources). |
| `Port 8765 is already serving` | Constellation is already running, so the page opens on the existing server. If another program holds the port, use `py -3 serve.py --port 8766 --open`. |
| Page says "Building…" | Expected on the very first launch. It reloads itself when the build finishes. |
| `sha256 mismatch` for lightweight-charts | Delete `lightweight-charts.standalone.production.js`. The next refresh downloads it again. |

## Chart lines

The chart page keeps plotted lines apart and lets you restyle them:

- **Legend bar** above the chart: every plotted line in the order it was selected, then one entry per study. The Source is in bold; an entry is dimmed when the line has nothing to draw in the window. **×** removes a line.
- **Automatic colours.** A line keeps its metric's default colour unless a line selected before it already looks the same (several defaults are identical or near-identical). It then takes the first free colour of a fixed palette, and a dash once the colours run out. Adding a line never changes the lines already there.
- **Look editor.** Click a line's swatch, in the legend or on its rail row, to set colour, dash and width. A look you set always wins over the automatic one. **Reset** returns the line to its default; **Reset all lines** does so for every line. Looks are saved in this browser under `constellation.chart.styles.v1`, apart from the rest of the chart settings.
- **Spotlight.** Pointing at a legend entry or a rail row dims every other line. On the chart, the line the hover tooltip names is drawn one step thicker and its legend entry and rail row are outlined.
- **None glyph** beside the rail filter: deselects every metric; clicking it again brings them back (until the page is reloaded). Studies follow the Source even when it is not plotted, so they stay on the chart.
- **Era clock glyph.** Garmin ages raw intraday samples (stress, HR, HRV, respiration, body battery) off its servers after a few months, so those series — and every derived metric computed from them — exist only from the watch era (2026-07-01) onward, while nightly/daily summaries reach back years. Metrics whose own first data point falls inside the watch era keep their normal rail group but carry a small clock glyph after their label; hover it for the story and the boundary date. The boundary is derived from the data itself (`ln_rmssd` coverage), never hardcoded, and logged-event groups (Agent, Events, Noise, Environment) never carry the glyph — short history there is logging, not Garmin roll-off.
- **Plotted group.** The rail's first group, **Plotted**, holds exactly the metrics on the chart, pulled out of their natural groups; everything else follows in the usual group order. Unplotting a row returns it to its natural group, and the group is collapsible like the others. The filter still matches each metric's natural group words, so a plotted Agent row stays findable by "agent".

`chart/style.js` holds the palette, the closeness thresholds and `resolveStyles`; `node --test test_chart_style.cjs` covers it. The page behaviour is gated in `steps_chart.mjs`.

### Intraday lines on every range

- **Where the samples come from.** Heart rate, Stress, Body battery, Respiration, Overnight HRV samples and Steps (15m) draw on 4H, 1D and 7D from the week of samples the page arrives with. On 1M and longer the served page asks `/api/intraday` for the window on screen, studies' warm-up included, and keeps the answer for the session. A static `file://` page cannot ask, so there these lines draw on 4H, 1D and 7D only and the legend says so.
- **The bucket follows the range** (`autoBucket`): 30 minutes for a month, 2 hours for three months, one ET calendar day beyond. The legend shows it beside the name. A day bucket sits on the same calendar noon as the nightly and daily series. The interval buttons act on 4H, 1D and 7D.
- **Holes stay open.** An intraday line stops where buckets are missing (stress withheld, watch off) and starts again after the hole, and the hole is as wide on the time axis as the time it lasted. A bucket with a hole on both sides is a short stroke. Lightweight Charts 4.2 joins any two consecutive values of a line and ignores points without a value when drawing, so `withBreaks` clears the colour of the stroke out of the last point before a hole and fills the missing buckets with points without a value. The study lines of an intraday Source break with it. Nightly and daily lines are joined across missing days as before.
- **A line is drawn only from a window that covers the view.** While the request runs, and when it fails, the line is absent and the readout and the legend say which.

### Browsing through time

- **The window is the user's to move.** A drag moves it through time and the wheel zooms it. When the gesture has settled, the page takes the window the chart shows as its own (`state.view`, for the session only) and redraws for it once. Programmatic changes of the chart's range are not taken over, and nothing is redrawn while a button is held.
- **Drawn beyond the window.** Lines, studies and markers are drawn one span beyond the window on both sides, so a drag shows data at once. Scales (0–100, robust z), window statistics and change points are still those of the window itself.
- **The mode follows the span.** A window of at most 8 days is in short mode (interval buttons, intraday grain) whichever range button was pressed last; a longer one is in long mode.
- **Intraday lines follow the window (served page).** What the window needs, studies' warm-up included, is compared with what is loaded for that bucket; only when it is not all there does the page ask the store, for the window and one span more on each side, so a drag inside that asks nothing. While the answer is on its way, and after a failure, what is loaded stays drawn and the legend marks the line `loading…` or `incomplete`. A window of days that lies before the embedded week is loaded at 5 minutes and put through the interval buttons like the embedded samples. The static page has the embedded week only.
- **Range buttons are span presets.** Chosen after browsing, a range keeps the window's right edge; **Latest** returns to the newest data. A button is lit only while the window has its span. A new chart size keeps the window.
- **Flags stay in short mode.** A window of at most 8 days does not drop its flags: one about a stretch of the evening (a pre-sleep gap) draws as a flat bar on the marker lane covering exactly that stretch, on the evening the night's pre-sleep window sat (`ChartMarkers.wallUnix`/`eveningYmd`); a day-level one keeps its marker on the night's day bucket. Era changes stay on the daily view, whose scale they belong to.

`chart/view.js` holds this; its arithmetic is covered by `node --test test_chart_view.cjs`, and the gestures are driven with real pointer and wheel input in `steps_chart.mjs` (`drag` and `wheel` steps of `verify_page.mjs`).

`chart/intraday.js` holds the intraday lines; its pure part (`autoBucket`, `withBreaks`, `axisPoints`) is covered by `node --test test_chart_intraday.cjs`. That the library leaves a hole open is read back from the picture in `steps_chart.mjs`; loading on the long ranges is gated against a store in `steps_served_chart.mjs` (`verify_served.py`).

## Local server

`serve.py` listens on 127.0.0.1 only. It serves the two pages, `/api/status` and `POST /api/refresh`, and nothing else. It also guards the refresh endpoint against other websites:

- Requests with any other `Host` header are rejected (protects against DNS rebinding), as are cross-origin `Origin` values.
- Refresh requests need an `X-Constellation: refresh` header. Another website can't add that header without a CORS preflight, and the server never answers preflights.
- `localhost` redirects to `127.0.0.1`, so events stay under one address.

Each Refresh re-reads `refresh.py`, so pipeline changes apply without a restart. Changes to `serve.py` itself need one (`docker compose restart` for the container).

## Sources

Paths come from `sources.py`. Environment variables override them; set those before running `launch.cmd` or `serve.py`. Every database is opened read-only (`?mode=ro`).

| Variable | Default | Used for |
|---|---|---|
| `CONSTELLATION_GARMIN_DB` | `data/garmin/garmin_data.db` | sleep, HRV, HR, stress, Body Battery, SpO2, respiration, steps, activities |
| `CONSTELLATION_AGENT_DB` | (empty) | Agent usage (optional): set to a SQLite session store for messages/tokens per day; unset, the source is skipped |
| `CONSTELLATION_WX_PLACE` | (empty) | Garmin `location_name` prefix whose activity starts set the weather location; unset, no weather location is inferred from Garmin activities |

Weather comes from the Open-Meteo ERA5 archive (no key) and is cached in `openmeteo-daily.json`.

Nap windows come from the warehouse table `nap`. The Garmin extract keeps only a daily nap total, so the Garmin workspace's `nap_load.py` fills that table from the archived SLEEP payloads after each sleep pull. A warehouse without the table still exports: naps are then unknown, nothing is excluded from the awake-state metrics, and the nap metrics stay empty.

Garmin's codes for slots without a stress level come from the warehouse table `stress_unmeasured`, which the Garmin workspace's `stress_unmeasured_load.py` fills from the archived STRESS payloads after each pull. The derived export reads them to say why a gap in the pre-sleep stress samples has no value. A warehouse without the table still exports: the gap is flagged, and a stretch with less than half of its minutes on heart rate still says no heart rate recorded (the watch was off); only Garmin's own reason needs the table.

### The canonical pool

The review page's former **Schema** button printed a note about the store. The maintained descriptions are [`docs/store.md`](../docs/store.md) for the collections and [`docs/architecture.md`](../docs/architecture.md) for the layering; the note's content, checked against them:

| Collection | Contents |
|---|---|
| `observations` | Regular facts: subject, metric, ts_utc, local_date, value, unit, resolution, source, provenance. Derived series also carry `method` and `version`. |
| `events` | Ragged documents (manual logs, naps, presence): ts_utc, local_date, kind, tags, payload, extra, source |
| `field_defs` | User-defined keys (type, unit, enum), so the UI can grow fields without a migration |
| `dimensions` | Entities with attributes: person, device, location, activity |
| `ingest_runs` | Provenance per adapter run: source, started, counts, cursor |
| `days` | Per-`local_date` rollups and daily derived metrics |

The pool is the `constellation` database in MongoDB on the LAN, not `garmin_data.db` and not the cloud cluster by default. Only the Garmin adapter (`adapters/garmin/load.py`) loads it today; the note also sketched Agent, weather, log-aggregator presence and indoor T/H adapters, which this repository does not have.

**Generated files stay out of git.** The pages, JSON exports, weather cache, logs and screenshots all contain personal health data, so `.gitignore` excludes them.

## Files

| File | Role |
|---|---|
| `launch.cmd` | Double-click launcher: finds Python, checks time-zone data, runs `serve.py --open` |
| `serve.py` | Local server for the pages and the Refresh API |
| `refresh.py` | The rebuild pipeline (used by the button, `run.sh` and the command line) |
| `export_constellation_data.py` | 90-day nights, stages, activities, Agent days -> `constellation-data.json` |
| `export_chart_data.py` | Full-history daily rollups + 7-day intraday -> `constellation-chart-data.json` |
| `export_derived.py` | Derived metrics, flags, change points, weather -> `constellation-derived.json` |
| `ettime.py` | DST-correct America/New_York bucketing for SQLite |
| `build.py` | Assembles a page from real sources: `<page>/index.html` + its CSS/JS files, inlined in order, then the data and chart library are injected |
| `chart/` | Chart page sources: `index.html`, `chart.css`, and the script modules `state`, `data`, `stats`, `markers`, `intraday`, `view`, `style`, `plot`, `legend`, `ui`, `boot` (concatenated into one script, in that order). `style` is pure (colour, dash and width of each plotted line); `intraday` loads intraday lines for long ranges and leaves holes open; `legend` holds the legend bar, the hover spotlight and the line-look editor |
| `review/` | Review page sources: `index.html`, `review.css`, and the script modules `state`, `derived`, `correlate`, `signals`, `intraday`, `fullday`, `families`, then the daytime engine/rules/panel, then `rail`, `stage`, `ops`, `boot` (one script, in that order) |
| `shared/refresh.css`, `shared/refresh.js` | Header controls shared by both pages: built stamp, Refresh button and its notices |
| `shared/core.js` | Helpers both pages use: `pad`, `esc`, `loadJSON`/`saveJSON`, America/New_York offset (`etOffset`/`etShift`), and °C→°F display helpers (`tempKind`/`displayValue`/`displaySpread`/`displayUnit`, plus `cToF`/`dCToF`/`fToC`/`tempFText`). Loaded first |
| `correlate_families.json` | Single source of truth for Correlate mechanical-exclusion families (`families`, `linked`), inlined into Review as `CORRELATE_FAMILIES` by `build.py` and loaded by `vmath/inpage.py` |
| `shared/logbook.js`, `shared/logbook.css` | The event-logging drawer on both pages: event pool and field defs in localStorage, kinds, form, `renderLogbook(root, {date, top, onSaved})`. An event's `local_date` comes from its own timestamp |
| `verify_page.mjs`, `steps_*.mjs` | Headless checks and screenshots into `shots/`; step code is plain JS functions run in the page. `step_fns.mjs` holds step bodies several files share (`markupScan`: no attribute text leaked into any rendered view, with a planted-leak self-test). The static counterpart for `*/index.html` is `tests/test_page_sources.py` |
| `verify_math.py`, `vmath/`, `steps_math_*.mjs` | Independent re-implementation of every formula (derived metrics, chart studies, scan statistics) checked against the payloads and the DB. `verify_math.py` runs sections A-D and N from `vmath/` (`formulas`, `payloads`, `inpage`, `dst`, `naps`; shared helpers in `common`). Section N rebuilds the nap segments and the nap-aware metrics from the warehouse. Section C needs fresh dumps: `node verify_page.mjs constellation-review.html steps_math_review.mjs shots/rm`, `node verify_page.mjs constellation-chart.html steps_math_chart.mjs shots/cm`, then `py -3 verify_math.py --dumps shots`. Without `--dumps` it skips C |
| `schema_dump.py`, `probe_sanity.py` | Garmin schema/coverage dump and value-range probes (output to stdout) |
| `daytime_analysis.js` | Pure daytime engine: baselines, lag scan, suggestOutcomes, hints (no DOM/health claims) |
| `daytime_rules.json` | Declarative rules config (candidates, suggested outcomes, windows, thresholds) |
| `daytime_panel.js`, `daytime_panel.css` | Daytime Lab UI panel for Day and Full-day views |
| `steps_daytime.mjs` | Headless verification steps for Daytime Lab UI, selections, scans, overflow, and dumps |
| `test_daytime_analysis.cjs` | Pure unit tests for DaytimeAnalysis engine |
| `verify_daytime.py` | Independent Python audit for daytime baselines, scan math, and waking-HR reconstruction |

Outputs:

- `constellation-chart.html`: time-series console with SMA/EMA/Bollinger/highest-lowest/median studies
- `constellation-review.html`: day review, Signals, and a lag-aware Spearman + Benjamini-Hochberg scan

**Metric reference:** [`METRICS.md`](METRICS.md) documents every metric,
calculation, study and statistic — definition, purpose, use-case and known
caveats. The same one-line summaries appear as tooltips across both pages.

## Tests

`refresh.py --verify` runs the `file://` checks in `steps_chart.mjs`, `steps_review.mjs` and `steps_daytime.mjs` and requires 0 FAIL and 0 page errors. To test the button end to end against a running server:

```sh
node verify_page.mjs http://127.0.0.1:8765/constellation-review.html steps_serve.mjs shots/serve
```

This clicks Refresh and waits for the rebuild and reload. It then checks that the build stamp moved and that a seeded event survived.

`steps_serve_fail.mjs` checks the failure notice. Run it against a server started with a bad source path, e.g. `CONSTELLATION_GARMIN_DB=./nope.db py -3 serve.py --port 8766`.

### Daytime Lab tests

- **Engine unit tests:**
  ```sh
  node test_daytime_analysis.cjs
  ```
- **Daytime Lab UI verification:**
  ```sh
  node verify_page.mjs ./constellation-review.html steps_daytime.mjs shots/daytime
  ```
- **Independent Python audit against real DB and exports:**
  ```sh
  py -3 verify_daytime.py --page-prefix shots/daytime
  ```

`refresh.py --verify` includes the Daytime lab headless checks automatically. Build integration: `py -3 -m unittest test_daytime_build.py`.

### Inspector tests

- **Correlate math (calendar-gap aware autocorrelation, withheld inference):** `node test_correlate_math.cjs`
- **Inspector behaviour (baselines, provenance, finding fidelity, focus, chart window):** `node test_inspector_vm.cjs`
- **Cross-page navigation (Chart ↔ Review ↔ Correlate series mapping):** `node test_inspector_nav.cjs`
- All three, plus the synthetic formula audits (section A), also run from `python -m unittest discover -s tests -t .` when `node` is on PATH; CI's Python image has no Node, so there they skip and only section A runs.
- Served pages, against a running server: `node verify_page.mjs http://127.0.0.1:8765/constellation-review.html steps_served_review.mjs shots/served-review` (and `constellation-chart.html` with `steps_served_chart.mjs`).

### Noteworthy findings

Review's on-demand feed groups unusual values, sustained deviations, exploratory associations and coverage changes, with expandable evidence and server-backed bookmarks/dismissals/notes. See [the rule and identity contract](../docs/noteworthy.md).

- From the repository root, `python -m unittest tests.test_noteworthy` runs the JS engine/UI/link suites (when Node is available) and independent Python baseline checks.
- `CONSTELLATION_TEST_MONGO=1 python -m unittest tests.test_finding_annotations` tests revision-guarded persistence in a fresh disposable database only.
- `python prototype/verify_noteworthy.py` exercises the served UI against fully synthetic snapshots and a disposable database, including reload/refresh persistence, 390px, source-store isolation and the fast-response loader race. Set `TMPDIR` to the managed scratch directory; no production data is read by this verifier.

*Rule management note:* `daytime_rules.json` isolates configurable candidates, baseline windows, suggestion criteria, and FDR thresholds as a declarative rule seam, prepared for future user rule editing.

## Conventions

- The night key is Garmin's `calendar_date` (the wake date). The day key is the America/New_York local date, DST-correct. Day D's exposure compared with the following night is lag +1.
- There are two grains: nightly/daily rollups for the month-to-all views, and intraday samples for 4H-7D.
- Pre-watch steps rows are zero-filled placeholders (`activity_level='none'`) and are dropped.
- Logged events live in browser `localStorage` until the canonical store exists.
- Temperatures are stored and computed in °C (Open-Meteo, logged payloads, derived JSON, page state and in-page statistics) and shown in °F only at display time. The conversions live in `shared/core.js` (`tempKind`, `displayValue`, `displaySpread`, `displayUnit`, plus `cToF`/`dCToF`/`fToC`/`tempFText` for the logbook form). Derived metrics and logged indoor temperature stay in °C in `DX.daily`, `dailyMaps` and `seriesValue`; every display site converts through the helpers, with differences (`t_range_c`, `tmax_d24`), spreads, slopes and anomalies scaling by 9/5 with no +32 offset. A custom logbook field declared with unit `°C` is displayed the same way, although its entry form takes the stored value as typed.
- Metric methods and thresholds are written up in `METRICS.md`.

## Docker

Run from the repo root:

```sh
docker compose build
docker compose up -d
```

The base compose file mounts the Garmin warehouse but no agent database; agent usage is
optional. To mount a session store, use the override file:

```sh
docker compose -f docker-compose.yml -f docker-compose.agent.yml up -d
```

Open <http://127.0.0.1:8765/constellation-review.html> (or <http://127.0.0.1:8765/constellation-chart.html>). Stop with `docker compose down`.

