# Canonical store (MongoDB)

The canonical pool for Constellation — where adapters write and every query
reads. The Garmin SQLite warehouse (`data/garmin/garmin_data.db`) is a
*source extract*, read-only; nothing writes back into it.

## Location

- **Primary MongoDB on the LAN host** — `192.168.1.60:27017` (standalone
  container).
- Connection string: `MONGO_URI` in the environment (the URI carries no credentials).
- A cloud-hosted MongoDB is *not* the default for this dataset (health/event
  payloads); only if later explicitly opted in.

## Database and collections

Database: **`constellation`**.

| Collection     | Contents                                                                                                                                     | Indexes                                                        |
|----------------|----------------------------------------------------------------------------------------------------------------------------------------------|----------------------------------------------------------------|
| `observations` | Regular facts: subject, metric, ts_utc, local_date, value, unit, resolution, source, provenance. Derived series carry `method` + `version`. | `metric_ts` (metric, ts_utc desc), `localdate_metric` (local_date, metric) |
| `events`       | Ragged documents: manual logs, presence, comments — ts_utc, local_date, kind, tags, payload, extra, source                                    | `localdate_ts` (local_date, ts_utc)                              |
| `field_defs`   | User-defined keys (type/unit/enum) so the UI can grow fields without a migration                                                              | `name_1` (unique)                                                |
| `dimensions`   | Entities with attributes (person, device, location, activity)                                                                                  | —                                                                |
| `ingest_runs`  | Provenance bookkeeping per adapter run                                                                                                         | `source_started` (source, started desc)                          |
| `days`         | Per-`local_date` rollups and daily derived metrics                                                                                             | `local_date_1` (unique)                                          |

**`days` is a materialized collection**: one
document per local date, upserted idempotently by the derive step — recomputes
are safe, and derived values can carry `method`/`version`. Reversible later by
dropping the collection and defining an aggregation view instead.

## Conventions

- Logbook events use `source` (`manual`, `assistant`, `garmin`), `status` (`inferred`,
  `confirmed`), and an integer `revision` for optimistic concurrency. Legacy Garmin
  entries without a revision read as revision 0. `manual_edited` preserves an override,
  `payload.garmin_original`/`garmin_latest` retain vendor values, and `deleted_at` is a
  tombstone respected by sync. Missing logs are unknown; inferred drafts are not analysis data.
- `nap` events are Garmin's nap windows: `ts_utc` is the nap start, and the payload holds
  `end_ts`, `duration_seconds`, `calendar_date` (Garmin's label, the local day the nap started),
  `source` and `feedback`. They are telemetry, not logbook entries. They mirror the warehouse's
  optional `nap` table: a full load removes a nap event whose warehouse row is gone, because a nap
  can be edited or deleted in Garmin Connect.
- `stress_unmeasured_code` observations are Garmin's codes for the 3-minute slots it gives no stress
  level for: `-1` not enough data to detect stress, `-2` too much motion (Garmin Health API
  documentation). The value is the code as delivered, and `ts_utc` is the slot start on the grid of
  `stress`, so a slot has a `stress` observation or a code, never both. They mirror the warehouse's
  optional `stress_unmeasured` table, which the Garmin workspace's `stress_unmeasured_load.py` fills
  from the archived STRESS payloads (the extract drops the codes): a full load removes a code whose
  warehouse row is gone, because a slot can get a level on a later pull. A mean over this metric
  means nothing; count the slots (`n` of a bucket) or read them raw.
- Canonical timestamps are UTC (`ts_utc`); `local_date` is the
  America/New_York calendar day used for day-keyed reads (night-keyed series
  keep Garmin's `calendar_date` as their own field).
- Adapters copy *out* of source stores (Garmin warehouse, Open-Meteo, the optional
  agent session store) and record an `ingest_runs` document per run.
- `days` is recomputed, never hand-edited; every derived value is traceable to
  the definition that produced it.
