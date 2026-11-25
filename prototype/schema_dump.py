#!/usr/bin/env python3
"""Dump full Garmin schema + coverage + sample rows (read-only)."""
import sqlite3

from sources import GARMIN_DB, ro

DB = ro(GARMIN_DB)
con = sqlite3.connect(DB, uri=True)
cur = con.cursor()
tables = [r[0] for r in cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
for t in tables:
    cols = cur.execute(f"PRAGMA table_info('{t}')").fetchall()
    n = cur.execute(f"SELECT COUNT(*) FROM '{t}'").fetchone()[0]
    names = [c[1] for c in cols]
    rng = ""
    for cand in ("timestamp", "calendar_date", "start_time", "date", "start_ts"):
        if cand in names:
            a, b = cur.execute(f"SELECT MIN({cand}), MAX({cand}) FROM '{t}'").fetchone()
            rng = f" [{cand}: {a} -> {b}]"
            break
    print(f"\n## {t}  rows={n}{rng}")
    for c in cols:
        nn = cur.execute(f"SELECT COUNT(\"{c[1]}\") FROM '{t}'").fetchone()[0]
        print(f"   {c[1]:<38} {c[2]:<10} nonnull={nn}")
    if n:
        row = cur.execute(f"SELECT * FROM '{t}' ORDER BY rowid DESC LIMIT 1").fetchone()
        sample = {k: (str(v)[:60] if v is not None else None) for k, v in zip(names, row)}
        print("   sample:", sample)
