#!/usr/bin/env python3
"""Sanity probes: sentinel values, tz offsets, Agent schema, current export contents."""
import json
import os
import sqlite3

from sources import GARMIN_DB, AGENT_DB, ro

G = sqlite3.connect(ro(GARMIN_DB), uri=True)
g = G.cursor()
print("== value ranges / sentinels")
for t in ("stress", "body_battery", "heart_rate", "respiration", "spo2", "hrv", "breathing_disruption", "sleep_restless_moment"):
    mn, mx, neg, zero, n = g.execute(
        f"SELECT MIN(value), MAX(value), SUM(value<0), SUM(value=0), COUNT(*) FROM {t}").fetchone()
    print(f"  {t:<22} min={mn} max={mx} neg={neg} zero={zero} n={n}")
print("  stress negative breakdown:", g.execute("SELECT value, COUNT(*) FROM stress WHERE value<0 GROUP BY 1").fetchall())
print("  sample spacing (s) heart_rate:", g.execute(
    "SELECT (julianday(MAX(timestamp))-julianday(MIN(timestamp)))*86400/COUNT(*) FROM heart_rate").fetchone())
print("  steps activity_level:", g.execute("SELECT activity_level, COUNT(*) FROM steps GROUP BY 1").fetchall())
print("  sleep tz offsets:", g.execute("SELECT timezone_offset_hours, COUNT(*) FROM sleep GROUP BY 1").fetchall())
print("  sleep_level stages:", g.execute("SELECT stage, stage_label, COUNT(*) FROM sleep_level GROUP BY 1,2").fetchall())
print("  breathing_disruption values:", g.execute("SELECT value, COUNT(*) FROM breathing_disruption GROUP BY 1 ORDER BY 1 LIMIT 12").fetchall())
print("  readiness per day max:", g.execute("SELECT MAX(c) FROM (SELECT date(timestamp) d, COUNT(*) c FROM training_readiness GROUP BY 1)").fetchone())
print("  activity_ts_metric names:", g.execute("SELECT name, COUNT(*) FROM activity_ts_metric GROUP BY 1 ORDER BY 2 DESC LIMIT 15").fetchall())
print("  activity locations:", g.execute("SELECT ROUND(start_latitude,2), ROUND(start_longitude,2), COUNT(*) FROM activity WHERE start_latitude IS NOT NULL GROUP BY 1,2 ORDER BY 3 DESC LIMIT 5").fetchall())
print("  hrv-night count by month:", g.execute("SELECT substr(calendar_date,1,7), COUNT(avg_overnight_hrv) FROM sleep WHERE calendar_date>=date('now','-180 day') GROUP BY 1").fetchall())
print("  nap seconds >0 nights:", g.execute("SELECT COUNT(*) FROM sleep WHERE nap_time_seconds>0").fetchone())

print("\n== Agent state.db")
if not (AGENT_DB and os.path.exists(AGENT_DB)):
    print("  not configured (CONSTELLATION_AGENT_DB unset or absent): skipped")
else:
    H = sqlite3.connect(ro(AGENT_DB), uri=True)
    h = H.cursor()
    for t in [r[0] for r in h.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY 1")]:
        cols = [c[1] for c in h.execute(f"PRAGMA table_info('{t}')")]
        n = h.execute(f"SELECT COUNT(*) FROM '{t}'").fetchone()[0]
        if t.startswith("sqlite_") or "fts" in t:
            continue
        print(f"  {t} rows={n} cols={cols}")
    for q in ("SELECT MIN(started_at), MAX(started_at) FROM sessions",
              "SELECT MIN(timestamp), MAX(timestamp) FROM messages"):
        try:
            print("  ", q, "->", h.execute(q).fetchone())
        except Exception as e:
            print("  ", q, "ERR", e)

print("\n== current chart export")
d = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "constellation-chart-data.json"), encoding="utf-8"))
print("  keys:", list(d.keys()))
print("  nights:", len(d["nights"]), "agent days:", len(d.get("agent", {})), "intra:", {k: len(v) for k, v in d.get("intra", {}).items()})
agent = d.get("agent", {})
print("  agent date span:", min(agent) if agent else None, max(agent) if agent else None)
