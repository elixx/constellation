# Architecture sketch

## Layers

1. **Ingest adapters** (one per source) — extract from a source (API, DB, file, log stream) and normalize into the canonical model. An adapter owns ALL knowledge of its source's schema and quirks (e.g. Garmin stores GMT timestamps and returns empty skeleton files for device-less days). Nothing downstream knows the vendor.
2. **Canonical store** — SQLite, source-agnostic. Draft core entities:
   - `observation` — the universal fact row: (subject, metric, ts_utc, value, unit, resolution, source, provenance). A 5-minute HRV sample and a nightly sleep score are both observations at different resolutions.
   - `dimension` — entities with attributes (person, device, location, activity), joined to observations by keys.
   - `event` — user-logged or system occurrences with timestamps, tags and arbitrary JSON payloads.
   - `source` / `ingest_run` — provenance bookkeeping.
3. **Correlation layer** — SQL views plus DuckDB/pandas for cross-source joins on time windows and dimensions. This is where "sleep HRV vs. previous-day weather" gets asked.
4. **Models & heuristics** — Python modules: personal baselines, anomaly flags, trend detection; simple regressors before anything fancier.
5. **Visualization & reports** — generated HTML/PNG reports and chat-embedded widgets; standing dashboards only when a real need appears.

## Design decisions (living)

- The Garmin warehouse stays as-is; the Garmin adapter reads it **read-only** rather than re-pulling from APIs.
- All canonical timestamps are UTC; presentation converts.
- Resolution is explicit (raw sample vs. daily rollup) so mixed-resolution joins are deliberate, not accidental.
- New sources = new adapters; canonical-model changes are the only cross-cutting change.

## Open questions

- Final shape of the canonical model (observation/event/dimension split, resolution handling)
- Where the store lives (own DB file vs. shared with a source)
- Weather source choice (Open-Meteo historical archive is the current candidate — free, no key)
- Event input interface (chat command / CLI / small web form)
