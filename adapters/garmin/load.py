"""Load the Garmin warehouse into the canonical store.

  python -m adapters.garmin.load --dry-run              # build docs and reconcile; write nothing
  python -m adapters.garmin.load                        # write to Mongo (database 'constellation')
  python -m adapters.garmin.load --tables sleep hrv     # subset; reconciliation still runs per table
  python -m adapters.garmin.load --limit 500            # first N source rows per table (smoke test)

Environment: CONSTELLATION_GARMIN_DB (warehouse path), CONSTELLATION_MONGO_URI (default
mongodb://localhost:27017/?directConnection=true). Writes are idempotent: _id is deterministic and writes are upserts.

Logbook events (hydration, nutrition, caffeine, lifestyle) are the one exception to the
plain replace: they are written through an atomic aggregation-update pipeline that
preserves manual edits (payload, date, kind, tags, status), deleted_at tombstones and
the revision CAS (transform.merge_logbook_event is the readable spec).

Optional tables (registry.OPTIONAL: `nap`, `stress_unmeasured`) are skipped when the warehouse lacks
them. Mirrored tables (registry.MIRRORED for event kinds, today nap events; registry.MIRRORED_METRICS
for observations, today the stress codes) are pruned after a full load of their table: a document the
run did not write is a row the warehouse no longer has.

Exit codes: 0 ok, 2 registry does not match the warehouse, 3 reconciliation mismatch, 4 pending
table has rows.
"""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import os
import sqlite3
import sys
import uuid

from store import DB_NAME as MONGO_DB
from store import MONGO_URI

from . import registry as R
from .transform import (SOURCE, UTC, clean_value, event, join_key, key_time,
                        local_midnight_utc, logbook_merge_pipeline, observation, parse_gmt, plain)

GARMIN_DB = os.environ.get("CONSTELLATION_GARMIN_DB", "data/garmin/garmin_data.db")
BATCH = 5000


def q(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def open_db(path: str) -> sqlite3.Connection:
    con = sqlite3.connect(f"file:{path}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    return con


def columns(con, table):
    return {r[1] for r in con.execute(f"PRAGMA table_info({q(table)})")}


def warehouse_tables(con) -> set[str]:
    return {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def absent_optional(con) -> set[str]:
    """Optional registry tables this warehouse does not have. They are skipped, not an error."""
    return set(R.OPTIONAL) - warehouse_tables(con)


def table_errors(tables) -> list[str]:
    """Warehouse tables the registry does not place, and required registry tables the warehouse lacks."""
    reg = R.all_registry_tables()
    return ([f"unmapped warehouse table: {t}" for t in sorted(set(tables) - reg)]
            + [f"registry names a table not in the warehouse: {t}" for t in sorted(reg - set(tables) - R.OPTIONAL)])


def stale_events_filter(kind: str, run_id: str) -> dict:
    """Store events of a mirrored kind that this run did not write: their warehouse row is gone."""
    return {"source": SOURCE, "kind": kind, "provenance.run": {"$ne": run_id}}


def stale_observations_filter(metric: str, run_id: str) -> dict:
    """Store observations of a mirrored metric that this run did not write: their warehouse row is gone."""
    return {"source": SOURCE, "metric": metric, "provenance.run": {"$ne": run_id}}


def fully_loaded(stats, want, limit, mismatches) -> set:
    """Tables this run read completely and reconciled. Only then is a document the run did not write
    a row the warehouse no longer has: a row limit, a table left out, or any mismatch prunes nothing."""
    if limit or mismatches:
        return set()
    return {t for t in stats if want(t)}


def prune_plan(run_id: str, loaded) -> list:
    """(collection, kind or metric, filter) deletes that make the store mirror the mirrored tables in `loaded`."""
    plan = [("events", kind, stale_events_filter(kind, run_id))
            for table, kind in R.MIRRORED.items() if table in loaded]
    plan += [("observations", metric, stale_observations_filter(metric, run_id))
             for table, metrics in R.MIRRORED_METRICS.items() if table in loaded for metric in metrics]
    return plan


def validate(con) -> list[str]:
    """Registry vs warehouse. Any mismatch stops the load before a row is read."""
    errors = table_errors(warehouse_tables(con))
    skip = absent_optional(con)
    for s in R.WIDE:
        if s.table in skip:
            continue
        need = {s.time} | {c.col for c in s.cols} | set(s.keys) | ({s.night_col} if s.night_col else set())
        errors += [f"{s.table}: missing column {c}" for c in sorted(need - columns(con, s.table))]
    for e in R.EVENTS + R.LOGBOOK_EVENTS:
        if e.table in skip:
            continue
        need = R.payload_cols(e.payload) | {k for k in e.key if k != "rowid"}
        if e.time != "join":
            need.add(e.time)
        errors += [f"{e.table}: missing column {c}" for c in sorted(need - columns(con, e.table))]
    for s in R.LONG:
        need = {s.name, s.value} | set(s.keys) | ({s.units} if s.units else set())
        if s.time != "join":
            need.add(s.time)
        errors += [f"{s.table}: missing column {c}" for c in sorted(need - columns(con, s.table))]
    for d in R.DIMENSIONS:
        need = {d["key"], *d["attributes"]}
        errors += [f"{d['table']}: missing column {c}" for c in sorted(need - columns(con, d["table"]))]
    for t, reason in R.PENDING.items():
        n = con.execute(f"SELECT COUNT(*) FROM {q(t)}").fetchone()[0]
        if n:
            errors.append(f"pending table {t} now has {n} rows; it needs a mapping ({reason})")
    return errors


def source_rows(con, table, time_col, where="", join=False, limit=0):
    """Yield dict rows with _time (source time text) and _rowid. Join tables take activity start_ts."""
    if join:
        sql = (f"SELECT t.*, t.rowid AS _rowid, a.start_ts AS _time "
               f"FROM {q(table)} t JOIN {q('activity')} a ON a.activity_id = t.activity_id")
    else:
        sql = f"SELECT *, rowid AS _rowid, {q(time_col)} AS _time FROM {q(table)}"
    if where:
        sql += f" WHERE {where}"
    if limit:
        sql += f" LIMIT {int(limit)}"
    for row in con.execute(sql):
        yield dict(row)


# ---- document builders, one per family -------------------------------------------------

def wide_docs(con, s, run_id, st, limit):
    prov_base = {"table": s.table, "transform": "direct", "run": run_id}
    for row in source_rows(con, s.table, s.time, s.where, limit=limit):
        st["rows"] += 1
        t = row["_time"]
        if t is None:
            st["skipped"]["no time"] += 1
            continue
        if s.time_kind == "date":
            ts = local_midnight_utc(t)
            night = None
        else:
            ts = parse_gmt(t)
            night = row[s.night_col] if s.night_col else None
        keys = {k: plain(row[k]) for k in s.keys}
        key = join_key([key_time(ts)] + [keys[k] for k in s.keys])
        prov = dict(prov_base, keys=keys)
        for c in s.cols:
            v = clean_value(row[c.col])
            if v is None:
                st["skipped"][f"null {c.col}"] += 1
                continue
            st["docs"] += 1
            yield ("observations", observation(c.metric, ts, v, c.unit, s.resolution, key, prov,
                                               night_date=night, vendor=c.vendor))


def event_docs(con, e, run_id, st, limit):
    join = e.time == "join"
    prov_base = {"table": e.table, "transform": "join:activity.start_ts" if join else "direct", "run": run_id}
    for row in source_rows(con, e.table, None if join else e.time, e.where, join=join, limit=limit):
        st["rows"] += 1
        t = row["_time"]
        if t is None:
            st["skipped"]["no time"] += 1
            continue
        ts = local_midnight_utc(t) if e.time_kind == "date" else parse_gmt(t)
        keyvals = [row["_rowid"] if k == "rowid" else plain(row[k]) for k in e.key]
        key = join_key([key_time(ts)] + keyvals)
        payload = {}
        for p in e.payload:
            col, name = p if isinstance(p, tuple) else (p, p)
            payload[name] = row[col]
        st["docs"] += 1
        yield ("events", event(e.kind, ts, payload, key, dict(prov_base), logbook=e.logbook))
    if join:
        orphans = con.execute(
            f"SELECT COUNT(*) FROM {q(e.table)} t LEFT JOIN {q('activity')} a ON a.activity_id = t.activity_id "
            "WHERE a.activity_id IS NULL").fetchone()[0]
        if orphans:
            st["skipped"]["no matching activity"] += orphans


def long_docs(con, s, run_id, st, limit):
    join = s.time == "join"
    allow = set(s.allow)
    prov_base = {"table": s.table, "transform": "join:activity.start_ts" if join else "direct", "run": run_id}
    for row in source_rows(con, s.table, None if join else s.time, "", join=join, limit=limit):
        st["rows"] += 1
        name = row[s.name]
        if name not in allow:
            st["skipped"][f"not allowed: {name}"] += 1
            continue
        t = row["_time"]
        if t is None:
            st["skipped"]["no time"] += 1
            continue
        v = clean_value(row[s.value])
        if v is None:
            st["skipped"]["null value"] += 1
            continue
        ts = parse_gmt(t)
        keys = {k: plain(row[k]) for k in s.keys}
        key = join_key([key_time(ts)] + [keys[k] for k in s.keys])
        unit = row[s.units] if s.units else ""
        st["docs"] += 1
        yield ("observations", observation(s.prefix + name, ts, v, unit or "", s.resolution, key,
                                           dict(prov_base, keys=keys)))
    if join:
        orphans = con.execute(
            f"SELECT COUNT(*) FROM {q(s.table)} t LEFT JOIN {q('activity')} a ON a.activity_id = t.activity_id "
            "WHERE a.activity_id IS NULL").fetchone()[0]
        if orphans:
            st["skipped"]["no matching activity"] += orphans


def dim_docs(con, d, run_id, st, limit):
    cols = (d["key"],) + tuple(d["attributes"])
    sql = f"SELECT {', '.join(q(c) for c in cols)} FROM {q(d['table'])}"
    if limit:
        sql += f" LIMIT {int(limit)}"
    for row in con.execute(sql):
        st["rows"] += 1
        st["docs"] += 1
        key = plain(row[d["key"]])
        yield ("dimensions", {
            "_id": f"{SOURCE}|profile|{key}",
            "subject": "self",
            "kind": "profile",
            "attributes": {c: plain(row[c]) for c in d["attributes"]},
            "source": SOURCE,
            "provenance": {"table": d["table"], "keys": {d["key"]: key}, "transform": "direct", "run": run_id},
        })


# ---- expected counts, computed independently of the builders ---------------------------

def expected_counts(con, limit, skip=()):
    exp = {}
    for s in R.WIDE:
        if s.table in skip:
            continue
        total = 0
        for c in s.cols:
            pred = f"{c.col} IS NOT NULL" + (f" AND {s.where}" if s.where else "")
            total += con.execute(f"SELECT COUNT(*) FROM {q(s.table)} WHERE {pred}").fetchone()[0]
        exp[s.table] = total
    for e in R.EVENTS:
        if e.table in skip:
            continue
        if e.time == "join":
            n = con.execute(f"SELECT COUNT(*) FROM {q(e.table)} t JOIN {q('activity')} a "
                            "ON a.activity_id = t.activity_id").fetchone()[0]
        else:
            n = con.execute(f"SELECT COUNT(*) FROM {q(e.table)}"
                            + (f" WHERE {e.where}" if e.where else "")).fetchone()[0]
        exp[e.table] = n
    for e in R.LOGBOOK_EVENTS:
        # these tables also feed observations (R.WIDE): the logbook events add to them
        n = con.execute(f"SELECT COUNT(*) FROM {q(e.table)}"
                        + (f" WHERE {e.where}" if e.where else "")).fetchone()[0]
        exp[e.table] = exp.get(e.table, 0) + n
    for s in R.LONG:
        names = ",".join("'" + n.replace("'", "''") + "'" for n in s.allow)
        base = (f"FROM {q(s.table)} t JOIN {q('activity')} a ON a.activity_id = t.activity_id"
                if s.time == "join" else f"FROM {q(s.table)}")
        exp[s.table] = con.execute(
            f"SELECT COUNT(*) {base} WHERE {s.name} IN ({names}) AND {s.value} IS NOT NULL").fetchone()[0]
    for d in R.DIMENSIONS:
        exp[d["table"]] = con.execute(f"SELECT COUNT(*) FROM {q(d['table'])}").fetchone()[0]
    return exp


# ---- writing ----------------------------------------------------------------------------

def is_logbook_event(coll, doc) -> bool:
    """Garmin logbook events get the merge-preserving write policy; everything else
    stays a plain idempotent replace."""
    return coll == "events" and doc.get("logbook") is True and doc.get("source") == SOURCE


class Writer:
    def __init__(self):
        import pymongo  # imported here so the pure modules stay dependency-free

        self.client = pymongo.MongoClient(MONGO_URI, serverSelectionTimeoutMS=8000)
        self.client.admin.command("ping")
        self.db = self.client[MONGO_DB]
        self.pending = collections.defaultdict(list)
        self.attempted = collections.Counter()
        self.written = collections.Counter()

    def add(self, coll, doc):
        import pymongo

        if is_logbook_event(coll, doc):
            # One atomic server-side update (aggregation pipeline, MongoDB >= 4.2):
            # manual edits, tombstones and the revision CAS survive a sync; see
            # transform.merge_logbook_event for the exact policy.
            op = pymongo.UpdateOne({"_id": doc["_id"]}, logbook_merge_pipeline(doc), upsert=True)
        else:
            op = pymongo.ReplaceOne({"_id": doc["_id"]}, doc, upsert=True)
        self.pending[coll].append(op)
        if len(self.pending[coll]) >= BATCH:
            self.flush(coll)

    def flush(self, coll=None):
        for name in ([coll] if coll else list(self.pending)):
            ops = self.pending.get(name)
            if not ops:
                continue
            res = self.db[name].bulk_write(ops, ordered=False)
            self.attempted[name] += len(ops)
            self.written[name] += res.upserted_count + res.matched_count
            self.pending[name] = []

    def close(self):
        self.flush()
        self.client.close()


def sink(writer, coll, doc):
    if writer is not None:
        writer.add(coll, doc)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dry-run", action="store_true", help="build and reconcile; write nothing")
    ap.add_argument("--tables", nargs="*", help="only these warehouse tables")
    ap.add_argument("--limit", type=int, default=0, help="first N source rows per table (smoke test)")
    ap.add_argument("--db", default=GARMIN_DB)
    args = ap.parse_args(argv)

    con = open_db(args.db)
    try:
        return run(con, args)
    finally:
        con.close()


def run(con, args) -> int:
    errors = validate(con)
    if errors:
        print("REGISTRY / WAREHOUSE MISMATCH (nothing loaded):")
        for e in errors:
            print("  -", e)
        return 4 if any("pending table" in e for e in errors) else 2

    selected = set(args.tables) if args.tables else None
    skip = absent_optional(con)
    for t in sorted(skip):
        print(f"optional table {t} is not in this warehouse; skipped")
    run_id = uuid.uuid4().hex
    started = dt.datetime.now(UTC)
    stats = collections.defaultdict(lambda: {"rows": 0, "docs": 0, "skipped": collections.Counter()})
    writer = None if args.dry_run else Writer()

    def want(table):
        return table not in skip and (selected is None or table in selected)

    for s in R.WIDE:
        if want(s.table):
            for coll, doc in wide_docs(con, s, run_id, stats[s.table], args.limit):
                sink(writer, coll, doc)
    for e in R.EVENTS:
        if want(e.table):
            for coll, doc in event_docs(con, e, run_id, stats[e.table], args.limit):
                sink(writer, coll, doc)
    for e in R.LOGBOOK_EVENTS:
        if want(e.table):
            for coll, doc in event_docs(con, e, run_id, stats[e.table], args.limit):
                sink(writer, coll, doc)
    for s in R.LONG:
        if want(s.table):
            for coll, doc in long_docs(con, s, run_id, stats[s.table], args.limit):
                sink(writer, coll, doc)
    for d in R.DIMENSIONS:
        if want(d["table"]):
            for coll, doc in dim_docs(con, d, run_id, stats[d["table"]], args.limit):
                sink(writer, coll, doc)

    exp = expected_counts(con, args.limit, skip) if not args.limit else {}
    print(f"run {run_id} {'DRY RUN' if args.dry_run else 'WRITE'}; {len(stats)} tables")
    print(f"{'table':32s} {'rows':>8s} {'docs':>9s} {'expected':>9s}  status")
    mismatches = []
    for table in sorted(stats):
        st = stats[table]
        e = exp.get(table)
        status = "ok" if (e is None or e == st["docs"]) else "MISMATCH"
        if status != "ok":
            mismatches.append(table)
        skipped = ", ".join(f"{k}={v}" for k, v in sorted(st["skipped"].items()))
        print(f"{table:32s} {st['rows']:8d} {st['docs']:9d} {'' if e is None else e:>9}  {status}"
              + (f"  skipped: {skipped}" if skipped else ""))

    if writer is not None:
        writer.flush()
        ingest = {
            "_id": run_id,
            "source": SOURCE,
            "started_at": started,
            "finished_at": dt.datetime.now(UTC),
            "tables": {t: {"rows": st["rows"], "docs": st["docs"], "skipped": dict(st["skipped"])}
                       for t, st in stats.items()},
            "written": dict(writer.written),
            "excluded": R.EXCLUDED,
            "excluded_columns": {t: list(c) for t, c in R.EXCLUDED_COLUMNS.items()},
            "pending": R.PENDING,
        }
        writer.db["ingest_runs"].replace_one({"_id": run_id}, ingest, upsert=True)
        print("written:", dict(writer.written))
        for coll in sorted(writer.attempted):
            in_db = writer.db[coll].count_documents({"provenance.run": run_id})
            ok = in_db == writer.attempted[coll]
            print(f"  {coll}: attempted {writer.attempted[coll]}, in store for this run {in_db} "
                  f"{'ok' if ok else 'MISMATCH'}")
            if not ok:
                mismatches.append(f"store:{coll}")
        # Only after a complete, reconciled load of a mirrored table: then anything this run did not
        # write is a row the warehouse no longer has.
        for coll, name, flt in prune_plan(run_id, fully_loaded(stats, want, args.limit, mismatches)):
            gone = writer.db[coll].delete_many(flt).deleted_count
            print(f"  {name}: {gone} store {coll} removed (no longer in the warehouse)")
        writer.close()

    if mismatches:
        print("RECONCILIATION MISMATCH:", ", ".join(mismatches))
        return 3
    return 0


if __name__ == "__main__":
    sys.exit(main())
