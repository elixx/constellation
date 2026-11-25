# Constellation server API

Serves the review and chart pages and the JSON they read. Runs from the project
venv, or in the compose container.

## Run

```
docker compose up -d                   # the container: pages and API on port 8765
CONSTELLATION_API_HOST=127.0.0.1 docker compose up -d   # the container, loopback only
.venv/Scripts/python.exe -m api        # development on the host: 127.0.0.1:8766
```

Environment: `CONSTELLATION_API_HOST` (default `127.0.0.1`; the container uses `0.0.0.0`, and
compose passes the variable through, so `127.0.0.1` makes the container loopback only),
`CONSTELLATION_API_PORT` (default `8766`; the container uses `8765`), `CONSTELLATION_ALLOWED_HOSTS`
(comma-separated extra Host names), `CONSTELLATION_MONGO_URI` (see `store/__init__.py`).

The container uses host networking (`network_mode: host`), so the server binds the host's own
interfaces and there is no port publishing. The analyst needs Ollama at `127.0.0.1:11434` on the
host: a bridge network can't reach the host's loopback.

The container serves on 8765 to preserve the established browser origin, including migration of
legacy per-origin browser logs into the central store. The container's local time is
America/New_York: the exports bucket Agent usage by local day.

## Access

No authentication. A request is served only when its `Host` header names loopback,
`constellation.local`, or an entry in `CONSTELLATION_ALLOWED_HOSTS`. Other hosts get `403`. Page
requests to `localhost` redirect to `constellation.local`, so the pages have one origin. The data is
personal health data, so keep the API on loopback or the LAN.

## Pages

| Path | Notes |
|---|---|
| `/` | Redirects to the review page |
| `/constellation-review.html`, `/constellation-chart.html` | Page shells, not cached |
| `/assets/lightweight-charts.js` | The chart library, pinned by `prototype/refresh.py` |

A shell is the page template assembled as in the static build (`prototype/build.py`), with the data
left out. A loader fetches `/api/page/<page>`, sets the `DATA` and `DERIVED` globals, then runs the
page scripts. The review page then fetches intraday windows on demand from `/api/intraday`: the
selected day plus the 28 days before it, which are the baseline pool for its bands. The static build
(`refresh.py`) still works and keeps its embedded 7-day window.

Responses of 1 KB and more are gzip-compressed when the client accepts it.

Page data has two parts:

- The cached snapshot: the export JSON in `prototype/` (nights, daily rollups, activities, Agent
  usage, derived statistics). Historical statistics stay cached and are regenerated on backfill.
  Refresh, the Garmin sync jobs, and `refresh.py` rebuild it.
- Intraday, live from the store, at the buckets the pages use. These match the export's arrays bucket
  for bucket.

## Endpoints

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `200` when the store answers, `503` otherwise |
| GET | `/api/metrics` | Catalogue: `metric`, `unit`, `resolution`, `count`, `first`, `last`. Cached 10 minutes |
| GET | `/api/series/{metric}` | Points for one day or one range |
| GET | `/api/intraday` | The pages' intraday buckets for ET days `start` to `end` |
| GET | `/api/page/{review,chart}` | Page data: the snapshot plus the latest 8 days of intraday. `ETag`, revalidate with `If-None-Match` |
| GET | `/api/status` | Refresh status: `state` (`idle`, `running`, `ok`, `error`), step, log |
| POST | `/api/refresh` | Start Refresh. Needs `X-Constellation: refresh` and, when sent, a same-origin `Origin`. `202` started, `409` already running |

### `/api/series/{metric}` parameters

- `day=YYYY-MM-DD`: an America/New_York calendar day (23 h on spring-forward, 25 h on fall-back).
- `start=`, `end=`: ISO 8601 with an explicit offset or `Z`. `start` is inclusive, `end` exclusive. Give
  `day` or both `start` and `end`, not both.
- `bucket=`: width in seconds, one of `60 120 300 600 900 1800 3600`. Omit for raw points.
- `agg=`: `mean` (default with a bucket), `sum`, `min` or `max`. Not valid without a bucket.

Limits: at most 20,000 raw points (use `bucket`), at most 20,000 buckets, and a 10-year sanity bound on
the span. Over-limit requests return `413`. The point and bucket caps do the real limiting, so a
multi-year range of a nightly series (one point per night) is allowed.

### `/api/series` response

```json
{
  "metric": "heart_rate_bpm", "unit": "bpm", "resolution": "sample", "timezone": "America/New_York",
  "window": {"start": "2026-11-03T00:00:00-05:00", "end": "2026-11-04T00:00:00-05:00"},
  "bucket_s": 3600, "agg": "mean",
  "points": [{"t": "2026-11-03T00:00:00-05:00", "value": 48.2333, "n": 30}]
}
```

Raw points have `bucket_s: null`, `agg: "raw"` and `n: 1`. A bucket's `t` is its start. Buckets are
aligned to UTC multiples of their width. Every width divides an hour, so labels fall on whole ET hours.

### `/api/intraday` parameters and response

- `start=YYYY-MM-DD`, `end=YYYY-MM-DD`: America/New_York days, `end` exclusive. At most 62 days
  without `bucket`.
- `keys=`: a comma-separated subset of `heart_rate stress body_battery respiration hrv steps`
  (default all).
- `bucket=`: `300`, `900`, `1800`, `3600`, `7200` or `86400` seconds. Every series is widened to
  at least that width, with its own aggregate; a series never goes below its own width, so `steps`
  stays at 900 for `bucket=300`. With `bucket` the span limit is 20,000 buckets instead of 62 days:
  69 days at 5 minutes, 416 at 30 minutes, any span the store holds at a day. Widths up to two hours
  sit on the UTC epoch grid, so their edges are whole ET hours. `86400` is the America/New_York
  calendar day (23, 24 or 25 hours), and its point is stamped with that day's ET midnight.

| Key | Store metric | Bucket |
|---|---|---|
| `heart_rate` | `heart_rate_bpm` | 5-minute mean |
| `stress` | `stress` | 5-minute mean |
| `body_battery` | `body_battery` | 5-minute mean |
| `respiration` | `respiration_brpm` | 5-minute mean |
| `hrv` | `hrv_sample_ms` | 5-minute mean |
| `steps` | `steps` | 15-minute sum |

```json
{"start": "2026-11-05", "end": "2026-11-06", "timezone": "America/New_York",
 "series": {"heart_rate": {"metric": "heart_rate_bpm", "bucket_s": 300, "agg": "mean",
                           "points": [[1762318800, 52.5], [1762319100, 51.0]]}}}
```

Points are `[bucket start in UTC epoch seconds, value]`. Means are rounded to 2 decimals, as the export
rounds.

### Refresh

A run reloads the store from the Garmin warehouse (idempotent upserts), then runs `prototype/refresh.py`:
exports, derived statistics, and the static pages. The container mounts the warehouse read-only for it; the
agent database mount is optional and lives in the `docker-compose.agent.yml` override
(`docker compose -f docker-compose.yml -f docker-compose.agent.yml up -d`). The Garmin sync jobs run the same two steps on the host after each pull.

### Errors

| Status | When |
|---|---|
| 400 | Bad metric name, bad day, naive time, bad bucket, agg or keys, `end` not after `start` |
| 403 | Host not allowed; Refresh without the header or cross-origin |
| 404 | Metric not in the catalogue; unknown page |
| 413 | Too many raw points or buckets; intraday span over 62 days without `bucket` |
| 422 | Non-integer `bucket` (from the framework) |
| 503 | Store unreachable (`{"detail": "store unavailable"}`); snapshot not built yet |

## Logbook

`GET /api/events?date=YYYY-MM-DD` lists logbook entries for an Eastern calendar day. Without `date`,
it lists the history (not activity or sleep-stage telemetry). Responses contain `events` and
`next_cursor`; follow `cursor=` until it is null. Pages are at most 500 entries. Dates and timestamps
on every event come from `ts_utc`, not the browser's timezone.

- `POST /api/events` creates a retry-stable event or updates one with its current `revision`.
  Fields: `id`, `kind`, `ts_local` or offset-aware `ts_utc`, `payload`, optional `extra`, `tags`,
  `source`, `status`, and `revision` for edits. A naive `ts_local` explicitly means America/New_York.
  Nonexistent DST wall times are rejected; use an offset to identify a repeated fall-back hour.
  Future-day entries and timestamp/day disagreements are rejected.
- `POST /api/events/import` takes `{"events": [...]}` (at most 100) for browser-local migration.
  It inserts missing IDs only. Retrying cannot replace a newer central edit or resurrect a deletion.
  Existing browser copies should be retained as a backup until acknowledged and never used as an
  ongoing server cache to re-import on each save.
- `DELETE /api/events/{id}?revision=N` hides an entry with a tombstone, not a physical deletion.
  The source adapter respects it. Stale edits/deletes return `409` instead of overwriting other work.
- `GET /api/field_defs` lists custom fields; `POST /api/field_defs` creates a definition by stable key.
  Existing keys win over stale browser copies.

All logbook writes require `X-Constellation: events` and a same-origin `Origin` when one is sent.
The host guard still applies, no CORS is granted, and JSON bodies are bounded at 64 KiB. The API is
still LAN-only, unauthenticated: every permitted LAN client has access, including write access.

Sources are `manual`, `assistant`, and `garmin`. New assistant suggestions must start as
`status: inferred`; confirmation is a separate revision-checked edit. Manual/assistant creations
cannot take a `garmin|` ID. BSON timestamps are normalized to milliseconds for retry equality.
The sidebar offers confirm/edit/delete, and unconfirmed inferences are excluded from numeric
series, chart markers and symptom-context comparisons. An entry's source cannot be changed by an
edit. Garmin edits retain provenance and the original vendor payload; later syncs preserve the
manual edit and record the latest vendor value separately.

Logging is optional: plain notes, unselected qualitative comparisons (better/same/worse by area and
region), and presence-only GI symptoms. Old numeric logs remain readable; qualitative answers are
not silently converted to numeric severity. A missing log means unknown. The workbench's symptom
context is descriptive: flagged days versus **other measured days**, with medians/counts and a
selection-bias warning, no significance or causal claim.

`python -m api.log_entry --input PRIVATE.json --base http://127.0.0.1:8765` submits a prepared
assistant-inferred draft with a stable ID and reads it back. `--dry-run` validates without writing.
This is an explicit entry helper, not a background conversation scanner. Never supply a transcript
or infer current symptoms from hypothetical examples; announce each actual entry to the owner.

Served shells advertise `CONSTELLATION_LOGBOOK_API`; older running servers do not, keeping the
browser-only fallback usable until the API is redeployed. Static builds retain browser-local entry
with an explicit local-only status, not a false claim of central persistence.

Central-mode saves wait for acknowledgement before changing the saved event list. On failure,
the form is retained as a browser-local draft and restored on reopening. Confirm/delete failures
leave the canonical entry unchanged; use Reload store to resolve a stale revision before retrying.
The server cache is separate from the immutable legacy import backup. There are no daily logging
requirements or background conversation-mining jobs. Garmin raw values are shown/edited in their
original units (caffeine servings are not guessed mg), with latest vendor corrections visible beside
manual overrides. Soft-delete recovery is currently an administrative operation, not an Undo button.

## Finding annotations

`GET /api/finding_annotations?cursor=<key>` lists every shared noteworthy-finding annotation as
`{"annotations": [...], "next_cursor": null|"<key>"}`. Pages hold at most 200 annotations, sorted
by opaque key; follow `cursor=` until `next_cursor` is null. Nothing is silently truncated: if
more rows exist, `next_cursor` is set. `Cache-Control: no-store` applies to GET and POST.

`POST /api/finding_annotations` saves one annotation and returns `{"annotation": {...}}` with
`key, id, evidence_key, rule_version, category, metric, start, end, title, bookmarked, dismissed,
note, revision, updated_at`. The request body is a strict allowlist — every field is required,
there are no defaults (bools and `note` must be sent explicitly, `note` may be `""`), unknown
fields are rejected, and the body is streamed with a 64 KiB bound:

| Field | Rules |
|---|---|
| `id` | string, ≤512 chars, no control characters |
| `evidence_key` | string, ≤32768 chars, valid JSON **object** with no non-finite numbers |
| `rule_version` | string, ≤80 chars, non-empty |
| `category` | one of `unusual`, `sustained`, `association`, `coverage` |
| `metric` | string, ≤100 chars |
| `start`, `end` | `YYYY-MM-DD` calendar days, end not before start |
| `title` | string, ≤200 chars |
| `bookmarked`, `dismissed` | explicit booleans |
| `note` | string, ≤4000 chars |
| `revision` | safe non-negative integer `< 2^53 - 1`: `0` creates, `>0` edits at that revision |

The stored key is `sha256(id + "\0" + evidence_key)` hex — opaque, never truncated, so no two
identities collide by length. The evidence key is the canonical JSON of the exact calculation
inputs/outputs that produced the finding; the server validates its shape and bounds but never
evaluates it. Because identity is `(id, evidence_key)`, a finding recomputed under a new rule
version or evidence is a **distinct** annotation: notes and bookmarks are never transferred from
the previous one. `id`, `evidence_key`, rule version, category, metric, period and title are
supplied at creation and immutable thereafter; only `bookmarked`, `dismissed` and `note` may
change. The computed `key` and timestamps are server-owned and cannot be supplied through
the body. All string fields must be valid UTF-8. This validates identity and persistence, not
the scientific truth of client-supplied evidence; existing trusted-LAN access rules still apply.

`revision` makes saves safe to retry. Creates are `revision: 0`; an edit sends the current
`revision` and is applied atomically (`find_one_and_update` conditioned on that revision) to
become `revision + 1`. A stale or wrong revision returns `409` and overwrites nothing. An
outdated-revision retry still succeeds **only** when the complete desired annotation already
matches what is saved (an exact retry of an applied create or edit); otherwise it is a conflict.

Annotations live only in the `finding_annotations` collection (`subject: "self"`); events,
logbook and field definitions are never touched. Writes need `X-Constellation: findings` (not the
logbook's `events` value) plus a same-origin `Origin` when one is sent, under the same host guard
as everything else. Like the logbook, the API is unauthenticated on the trusted LAN, and notes are
shared across devices and clients — there is no per-user or per-device annotation. Keep the server
on loopback or the LAN.

Tests: `tests/test_finding_annotations.py` (pure validation and guards run in CI; the live classes
need `CONSTELLATION_TEST_MONGO=1` and use a fresh `constellation_test_findings_<uuid>` database
that they drop, never production collections).

## Tests

- `tests/test_api_windows.py`, `tests/test_api_app.py`, `tests/test_api_pages.py`: no database. They
  run in CI.
- `tests/test_api_live.py`: reads the real store. Run with `CONSTELLATION_TEST_MONGO=1`.
- `tests/test_logbook_api.py`, `tests/test_lifestyle_adapter.py`: live write tests use fresh disposable
  `constellation_test_*` databases and drop only those databases. The normal suite also covers pure
  validation, source mapping and merge policy.
- `node --test prototype/tests_logbook_vm.mjs prototype/test_event_context.cjs`: sidebar state,
  failed writes/drafts, migration retries, sparse event semantics and unit preservation.
- `python prototype/verify_logbook.py --existing`: isolated browser contexts, real API round-trips,
  manual Garmin override followed by a real adapter resync, mobile layout, existing page regressions.
  Canonical telemetry is read-only; synthetic logbook events stay in a disposable database.
- `prototype/verify_served.py`: headless checks of the served pages (needs the store, Node and Chrome).
  `--base http://127.0.0.1:8765` checks a running server.
