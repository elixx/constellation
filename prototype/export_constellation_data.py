#!/usr/bin/env python3
import json
import os
import sqlite3
from collections import defaultdict
from datetime import datetime, timedelta

import ettime
from sources import GARMIN_DB, AGENT_DB, ro

OUT_DIR = os.path.dirname(os.path.abspath(__file__))


def baseline_21(date, series):
    start = (datetime.strptime(date, "%Y-%m-%d") - timedelta(days=21)).strftime("%Y-%m-%d")
    window = [v for d, v in series if start <= d < date and v is not None]
    if not window:
        return None
    return round(sum(window) / len(window), 1)


def daily_metric(g, table, value_expr):
    # Window anchored to the table's own latest sample (deterministic across
    # rebuilds) — NOT datetime('now'), which is UTC wall-clock and shifted the
    # oldest day's aggregates with the time of day the export ran.
    q = f"""
    SELECT et_date(timestamp) AS d,
           ROUND(AVG({value_expr}), 1) AS avg_v,
           ROUND(MIN({value_expr}), 1) AS min_v,
           ROUND(MAX({value_expr}), 1) AS max_v,
           COUNT(*) AS n
    FROM {table}
    WHERE timestamp >= (SELECT datetime(MAX(timestamp), '-90 day') FROM {table})
    GROUP BY 1 ORDER BY 1
    """
    return {
        r[0]: {"avg": r[1], "min": r[2], "max": r[3], "n": r[4]}
        for r in g.execute(q)
    }


def agent_days_from(path):
    """Per-day agent usage from the optional session store. Empty when it is not configured or absent."""
    if not path or not os.path.exists(path):
        return {}
    hcon = sqlite3.connect(ro(path), uri=True)
    hcon.row_factory = sqlite3.Row
    h = hcon.cursor()

    agent_days = {}
    for r in h.execute(
        """
        SELECT
          date(first_seen, 'unixepoch', 'localtime') AS d,
          COUNT(DISTINCT session_id) AS sessions,
          SUM(api_call_count) AS calls,
          SUM(input_tokens) AS input_tok,
          SUM(output_tokens) AS output_tok,
          SUM(COALESCE(reasoning_tokens,0)) AS reasoning_tok,
          SUM(CASE WHEN billing_base_url LIKE '%11434%' OR billing_provider='custom' THEN 1 ELSE 0 END) AS local_rows,
          COUNT(*) AS model_rows,
          SUM(COALESCE(estimated_cost_usd,0)) AS est_cost
        FROM session_model_usage
        WHERE first_seen >= strftime('%s','now','-90 day')
        GROUP BY 1 ORDER BY 1
        """
    ):
        agent_days[r["d"]] = {
            "sessions": r["sessions"],
            "calls": r["calls"] or 0,
            "input_tok": r["input_tok"] or 0,
            "output_tok": r["output_tok"] or 0,
            "reasoning_tok": r["reasoning_tok"] or 0,
            "local_rows": r["local_rows"] or 0,
            "model_rows": r["model_rows"] or 0,
            "est_cost": round(r["est_cost"] or 0, 4),
        }

    for r in h.execute(
        """
        SELECT date(started_at, 'unixepoch', 'localtime') AS d,
               COUNT(*) AS n,
               SUM(COALESCE(message_count,0)) AS msgs,
               SUM(COALESCE(tool_call_count,0)) AS tools
        FROM sessions
        WHERE started_at >= strftime('%s','now','-90 day')
        GROUP BY 1 ORDER BY 1
        """
    ):
        agent_days.setdefault(
            r["d"],
            {
                "sessions": 0,
                "calls": 0,
                "input_tok": 0,
                "output_tok": 0,
                "reasoning_tok": 0,
                "local_rows": 0,
                "model_rows": 0,
                "est_cost": 0,
            },
        )
        agent_days[r["d"]]["sessions_started"] = r["n"]
        agent_days[r["d"]]["messages"] = r["msgs"] or 0
        agent_days[r["d"]]["tools"] = r["tools"] or 0
    hcon.close()
    return agent_days


def main():
    os.makedirs(OUT_DIR, exist_ok=True)

    gcon = ettime.install(sqlite3.connect(ro(GARMIN_DB), uri=True))
    gcon.row_factory = sqlite3.Row
    g = gcon.cursor()

    nights = []
    rows = g.execute(
        """
        SELECT calendar_date,
          sleep_id,
          ROUND((COALESCE(deep_sleep_seconds,0)+COALESCE(light_sleep_seconds,0)+COALESCE(rem_sleep_seconds,0))/3600.0,2) AS sleep_h,
          ROUND(COALESCE(deep_sleep_seconds,0)/60.0,0) AS deep_min,
          ROUND(COALESCE(rem_sleep_seconds,0)/60.0,0) AS rem_min,
          ROUND(COALESCE(light_sleep_seconds,0)/60.0,0) AS light_min,
          ROUND(COALESCE(awake_sleep_seconds,0)/60.0,0) AS awake_min,
          ROUND(COALESCE(sleep_time_seconds,0)/60.0,0) AS sleep_min,
          score_overall_value AS sleep_score,
          avg_overnight_hrv AS hrv_ms,
          hrv_status,
          resting_heart_rate AS rhr,
          avg_sleep_stress,
          body_battery_change,
          average_spo2, lowest_spo2,
          average_respiration,
          timezone_offset_hours,
          start_ts, end_ts,
          datetime(start_ts, printf('%+d hours', CAST(timezone_offset_hours AS INT))) AS local_bed,
          datetime(end_ts,   printf('%+d hours', CAST(timezone_offset_hours AS INT))) AS local_wake,
          awake_count, restless_moments_count
        FROM sleep
        WHERE calendar_date >= date('now','-90 day')
        ORDER BY calendar_date ASC
        """
    ).fetchall()
    for r in rows:
        nights.append({k: r[k] for k in r.keys()})

    stage_nights = [n["sleep_id"] for n in nights][-14:]
    stages = defaultdict(list)
    if stage_nights:
        q = (
            "SELECT sleep_id, stage_label, start_ts, end_ts FROM sleep_level "
            "WHERE sleep_id IN ({}) ORDER BY start_ts"
        ).format(",".join("?" * len(stage_nights)))
        for r in g.execute(q, stage_nights):
            stages[str(r["sleep_id"])].append(
                {"stage": r["stage_label"], "start": r["start_ts"], "end": r["end_ts"]}
            )

    # Garmin nap windows for the same 90 days, keyed by Garmin's nap date: the local day the nap
    # started. The Garmin workspace's nap_load.py writes the table; a warehouse without it has no naps.
    naps = defaultdict(list)
    if g.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='nap'").fetchone():
        for r in g.execute(
            """
            SELECT calendar_date, start_ts, end_ts, source, feedback FROM nap
            WHERE calendar_date >= date('now','-90 day') AND start_ts IS NOT NULL AND end_ts IS NOT NULL
            ORDER BY start_ts
            """
        ):
            naps[r["calendar_date"]].append(
                {"start": r["start_ts"], "end": r["end_ts"], "source": r["source"], "feedback": r["feedback"]}
            )

    daily_stress = daily_metric(g, "stress", "value")
    daily_hr = daily_metric(g, "heart_rate", "value")
    daily_bb = daily_metric(g, "body_battery", "value")
    daily_resp = daily_metric(g, "respiration", "value")
    daily_steps = {
        r[0]: r[1]
        for r in g.execute(
            """
            SELECT et_date(timestamp) AS d, SUM(value) AS steps
            FROM steps WHERE timestamp >= (SELECT datetime(MAX(timestamp), '-90 day') FROM steps)
            GROUP BY 1
            HAVING SUM(activity_level IS NOT NULL AND activity_level != 'none') > 0
            ORDER BY 1
            """
        )
    }

    acts = []
    for r in g.execute(
        """
        SELECT CASE WHEN timezone_offset_hours IS NULL THEN et_date(start_ts)
                    ELSE date(datetime(start_ts, printf('%+d hours', CAST(timezone_offset_hours AS INT)))) END AS local_date,
          activity_type_key, duration, distance, average_hr, calories, start_ts
        FROM activity
        WHERE start_ts >= (SELECT datetime(MAX(start_ts), '-90 day') FROM activity)
        ORDER BY start_ts
        """
    ):
        acts.append({k: r[k] for k in r.keys()})

    hrv_all = list(
        g.execute(
            """
            SELECT calendar_date, avg_overnight_hrv FROM sleep
            WHERE avg_overnight_hrv IS NOT NULL AND calendar_date >= date('now','-120 day')
            ORDER BY calendar_date
            """
        )
    )
    series = [(r[0], r[1]) for r in hrv_all]
    for n in nights:
        n["hrv_baseline_21d"] = (
            baseline_21(n["calendar_date"], series) if n.get("hrv_ms") is not None else None
        )
        n["hrv_true_high"] = n["hrv_ms"] is not None and n["hrv_ms"] >= 55

    cov = {
        "sleep": dict(
            zip(
                ["n", "min", "max"],
                g.execute("SELECT COUNT(*), MIN(calendar_date), MAX(calendar_date) FROM sleep").fetchone(),
            )
        ),
        "hrv_nights": dict(
            zip(
                ["n", "min", "max"],
                g.execute(
                    "SELECT COUNT(*), MIN(calendar_date), MAX(calendar_date) FROM sleep WHERE avg_overnight_hrv IS NOT NULL"
                ).fetchone(),
            )
        ),
    }

    agent_days = agent_days_from(AGENT_DB)

    payload = {
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "timezone": "America/New_York",
        "coverage": cov,
        "truth_rules": {
            "primary": ["hrv_ms", "deep_min", "rem_min", "rhr"],
            "hrv_true_high_ms": 55,
            "secondary": ["sleep_h", "avg_sleep_stress", "day_stress"],
            "noise": ["sleep_score", "hrv_status"],
        },
        "nights": nights,
        "stages": stages,
        "naps": naps,
        "daily": {
            "stress": daily_stress,
            "hr": daily_hr,
            "body_battery": daily_bb,
            "respiration": daily_resp,
            "steps": daily_steps,
        },
        "activities": acts,
        "agent": agent_days,
    }

    path = os.path.join(OUT_DIR, "constellation-data.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))
    print("nights", len(nights))
    print("stages", len(stages))
    print("nap days", len(naps), "naps", sum(len(v) for v in naps.values()))
    print("acts", len(acts))
    print("agent_days", len(agent_days))
    print("wrote", path, os.path.getsize(path))
    if nights:
        print("range", nights[0]["calendar_date"], nights[-1]["calendar_date"])
        print("last", {k: nights[-1][k] for k in ("calendar_date", "hrv_ms", "deep_min", "rem_min", "sleep_h", "sleep_score")})
    if agent_days:
        print("agent", min(agent_days), max(agent_days))


if __name__ == "__main__":
    main()
