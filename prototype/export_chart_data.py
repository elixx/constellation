#!/usr/bin/env python3
"""Export Garmin + Agent series for the constellation chart prototype."""
import json
import os
import sqlite3

import ettime
from sources import GARMIN_DB, AGENT_DB, ro
from collections import defaultdict
from datetime import datetime, timedelta, timezone

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "constellation-chart-data.json")
GARMIN = ro(GARMIN_DB)
AGENT = ro(AGENT_DB)


def utc_epoch(ts: str) -> int:
    raw = (ts or "")[:19]
    dt = datetime.strptime(raw, "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
    return int(dt.timestamp())


def floor_bucket(epoch: int, seconds: int) -> int:
    return epoch - (epoch % seconds)


def daily_from_ts(g, table, value_expr):
    q = f"""
    SELECT et_date(timestamp) AS d,
           ROUND(AVG({value_expr}), 2) AS avg_v,
           ROUND(MIN({value_expr}), 2) AS min_v,
           ROUND(MAX({value_expr}), 2) AS max_v,
           COUNT(*) AS n
    FROM {table}
    GROUP BY 1 ORDER BY 1
    """
    out = {}
    for d, avg_v, min_v, max_v, n in g.execute(q):
        if d:
            out[d] = {"avg": avg_v, "min": min_v, "max": max_v, "n": n}
    return out


def intra(g, table, value_expr, since, bucket_s=300):
    q = f"""
    SELECT timestamp, {value_expr}
    FROM {table}
    WHERE timestamp >= ?
    ORDER BY timestamp
    """
    buckets = {}
    counts = {}
    for ts, val in g.execute(q, (since,)):
        if val is None:
            continue
        e = floor_bucket(utc_epoch(ts), bucket_s)
        buckets[e] = buckets.get(e, 0.0) + float(val)
        counts[e] = counts.get(e, 0) + 1
    return [{"t": t, "v": round(buckets[t] / counts[t], 2)} for t in sorted(buckets)]


def intra_steps(g, since, bucket_s=900):
    q = """
    SELECT timestamp, value
    FROM steps
    WHERE timestamp >= ? AND activity_level IS NOT NULL AND activity_level != 'none'
    ORDER BY timestamp
    """
    buckets = {}
    for ts, val in g.execute(q, (since,)):
        if val is None:
            continue
        e = floor_bucket(utc_epoch(ts), bucket_s)
        buckets[e] = buckets.get(e, 0) + int(val)
    return [{"t": t, "v": buckets[t]} for t in sorted(buckets)]


def main():
    gcon = ettime.install(sqlite3.connect(GARMIN, uri=True))
    gcon.row_factory = sqlite3.Row
    g = gcon.cursor()

    coverage = {}
    for name, sql in [
        ("sleep", "SELECT COUNT(*), MIN(calendar_date), MAX(calendar_date) FROM sleep"),
        ("hrv_nights", "SELECT COUNT(*), MIN(calendar_date), MAX(calendar_date) FROM sleep WHERE avg_overnight_hrv IS NOT NULL"),
        ("hrv_samples", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM hrv"),
        ("heart_rate", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM heart_rate"),
        ("stress", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM stress"),
        ("body_battery", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM body_battery"),
        ("respiration", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM respiration"),
        ("steps", "SELECT COUNT(*), MIN(timestamp), MAX(timestamp) FROM steps"),
    ]:
        n, a, b = g.execute(sql).fetchone()
        coverage[name] = {"n": n, "min": a, "max": b}
        print(name, n, a, b)

    nights = []
    for r in g.execute(
        """
        SELECT calendar_date,
          ROUND((COALESCE(deep_sleep_seconds,0)+COALESCE(light_sleep_seconds,0)+COALESCE(rem_sleep_seconds,0))/3600.0,2) AS sleep_h,
          ROUND(COALESCE(deep_sleep_seconds,0)/60.0,0) AS deep_min,
          ROUND(COALESCE(rem_sleep_seconds,0)/60.0,0) AS rem_min,
          ROUND(COALESCE(light_sleep_seconds,0)/60.0,0) AS light_min,
          ROUND(COALESCE(awake_sleep_seconds,0)/60.0,0) AS awake_min,
          score_overall_value AS sleep_score,
          avg_overnight_hrv AS hrv_ms,
          hrv_status,
          resting_heart_rate AS rhr,
          avg_sleep_stress,
          body_battery_change,
          average_spo2, lowest_spo2,
          average_respiration,
          start_ts, end_ts, timezone_offset_hours
        FROM sleep
        ORDER BY calendar_date
        """
    ):
        nights.append({k: r[k] for k in r.keys()})

    hrv_series = [(n["calendar_date"], n["hrv_ms"]) for n in nights if n["hrv_ms"] is not None]
    for n in nights:
        if n["hrv_ms"] is None:
            n["hrv_baseline_21d"] = None
            n["hrv_true_high"] = False
            continue
        d0 = (datetime.strptime(n["calendar_date"], "%Y-%m-%d") - timedelta(days=21)).strftime("%Y-%m-%d")
        window = [v for d, v in hrv_series if d0 <= d < n["calendar_date"]]
        n["hrv_baseline_21d"] = round(sum(window) / len(window), 1) if window else None
        n["hrv_true_high"] = n["hrv_ms"] >= 55

    daily = {
        "stress": daily_from_ts(g, "stress", "value"),
        "hr": daily_from_ts(g, "heart_rate", "value"),
        "body_battery": daily_from_ts(g, "body_battery", "value"),
        "respiration": daily_from_ts(g, "respiration", "value"),
        "steps": {
            r[0]: r[1]
            for r in g.execute(
                """
                SELECT et_date(timestamp) AS d, SUM(value)
                FROM steps GROUP BY 1
                HAVING SUM(activity_level IS NOT NULL AND activity_level != 'none') > 0
                ORDER BY 1
                """
            )
            if r[0]
        },
    }

    last_ts = g.execute("SELECT MAX(timestamp) FROM heart_rate").fetchone()[0]
    if not last_ts:
        last_ts = g.execute("SELECT MAX(timestamp) FROM stress").fetchone()[0]
    since = None
    if last_ts:
        last_dt = datetime.strptime(last_ts[:19], "%Y-%m-%d %H:%M:%S")
        since = (last_dt - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
    print("intra since", since)

    intra_payload = {}
    if since:
        intra_payload = {
            "heart_rate": intra(g, "heart_rate", "value", since),
            "stress": intra(g, "stress", "value", since),
            "body_battery": intra(g, "body_battery", "value", since),
            "respiration": intra(g, "respiration", "value", since),
            "hrv": intra(g, "hrv", "value", since),
            "steps": intra_steps(g, since),
        }
        for k, v in intra_payload.items():
            print("intra", k, len(v))

    agent_days = {}
    if os.path.exists(AGENT_DB):
        hcon = sqlite3.connect(AGENT, uri=True)
        hcon.row_factory = sqlite3.Row
        h = hcon.cursor()
        for r in h.execute(
            """
            SELECT date(first_seen, 'unixepoch', 'localtime') AS d,
              COUNT(DISTINCT session_id) AS sessions,
              SUM(api_call_count) AS calls,
              SUM(input_tokens) AS input_tok,
              SUM(output_tokens) AS output_tok,
              SUM(COALESCE(reasoning_tokens,0)) AS reasoning_tok,
              SUM(COALESCE(estimated_cost_usd,0)) AS est_cost
            FROM session_model_usage
            GROUP BY 1 ORDER BY 1
            """
        ):
            agent_days[r["d"]] = {
                "sessions": r["sessions"] or 0,
                "calls": r["calls"] or 0,
                "input_tok": r["input_tok"] or 0,
                "output_tok": r["output_tok"] or 0,
                "reasoning_tok": r["reasoning_tok"] or 0,
                "est_cost": round(r["est_cost"] or 0, 4),
                "tokens": (r["input_tok"] or 0) + (r["output_tok"] or 0),
            }
        for r in h.execute(
            """
            SELECT date(started_at, 'unixepoch', 'localtime') AS d,
                   COUNT(*) AS n,
                   SUM(COALESCE(message_count,0)) AS msgs,
                   SUM(COALESCE(tool_call_count,0)) AS tools
            FROM sessions
            GROUP BY 1 ORDER BY 1
            """
        ):
            agent_days.setdefault(r["d"], {})
            agent_days[r["d"]]["sessions_started"] = r["n"]
            agent_days[r["d"]]["messages"] = r["msgs"] or 0
            agent_days[r["d"]]["tools"] = r["tools"] or 0
        print("agent days", len(agent_days))

    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "timezone": "America/New_York",
        "coverage": coverage,
        "nights": nights,
        "daily": daily,
        "intra": intra_payload,
        "agent": agent_days,
        "truth_rules": {
            "primary": ["hrv_ms", "deep_min", "rem_min", "rhr"],
            "hrv_true_high_ms": 55,
            "noise": ["sleep_score", "hrv_status"],
        },
    }
    with open(OUT, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("wrote", OUT, os.path.getsize(OUT), "nights", len(nights))


if __name__ == "__main__":
    main()
