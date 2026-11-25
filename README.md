# Constellation

Vendor-agnostic personal analytics platform. Correlate data from arbitrary services and formats — health wearables, user metadata, system logs, historical weather, manually logged events — to build models, heuristics, visualizations and reports that surface connections between datapoints and identify new trends.

## Principles

- **Source-agnostic by contract.** Every source lands through an adapter that normalizes into the canonical model; vendor schemas never leak into the core. Swapping Garmin for another vendor means writing a new adapter — nothing else changes.
- **Plain data, no infrastructure.** SQLite + files + Python until a real need says otherwise. Everything stays queryable with SQL.
- **Provenance everywhere.** Every row records its source, fetch time and transform path.
- **Insights over dashboards.** The deliverable is correlations, models and reports people actually read.

## Status

Base being stood up. First data source: the Garmin warehouse at `data/garmin/garmin_data.db` (sleep, HRV, stress, heart rate, activities — synced daily).

Prototype: `prototype/` builds a day-review page and a time-series console from the Garmin warehouse, the optional agent session store and Open-Meteo, all read-only. Canonical store direction: a MongoDB instance on the LAN, with the Garmin SQLite as a read-only source.

## Layout

- `docs/architecture.md` — layered design and canonical model sketch
- `prototype/` — day review + time-series console. Launch: double-click `prototype/launch.cmd` (serves http://127.0.0.1:8765/; the pages' Refresh button rebuilds from the sources). See `prototype/README.md`.

## Sources

| Source | State |
|---|---|
| Garmin Connect (health) | live local warehouse, daily sync |
| Historical weather (Open-Meteo archive) | prototype |
| Agent usage (optional: `CONSTELLATION_AGENT_DB`) | prototype (skipped when unset) |
| System logs (log aggregator) | planned |
| User-logged events (manual input) | prototype (browser localStorage) |
| User metadata (misc services) | planned |
