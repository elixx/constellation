#!/usr/bin/env python3
"""Synthetic Garmin-style warehouse, so you can try Constellation without any personal data.

    python demo_data.py                       # writes ../data/demo/garmin_data.db
    CONSTELLATION_GARMIN_DB=../data/demo/garmin_data.db python refresh.py

The numbers are random but seeded, so the same run always gives the same shape of data. The
history ends today, so the default 90-day windows are full. Nothing here comes from a real person.
"""
import argparse
import math
import os
import random
import sqlite3
from datetime import date, datetime, time, timedelta

import ettime

FMT = "%Y-%m-%d %H:%M:%S.000000"
NIGHTS = 365        # nightly sleep, HRV, readiness and activity history
INTRADAY_DAYS = 30  # heart rate, stress, body battery, respiration and steps at full resolution

SCHEMA = """
CREATE TABLE sleep (sleep_id INTEGER PRIMARY KEY, calendar_date TEXT, start_ts TEXT, end_ts TEXT,
  timezone_offset_hours REAL, sleep_time_seconds INTEGER, deep_sleep_seconds INTEGER,
  light_sleep_seconds INTEGER, rem_sleep_seconds INTEGER, awake_sleep_seconds INTEGER,
  awake_count INTEGER, restless_moments_count INTEGER, avg_overnight_hrv REAL,
  resting_heart_rate INTEGER, average_respiration REAL, avg_sleep_stress REAL,
  body_battery_change INTEGER, sleep_need_actual INTEGER, average_spo2 REAL, lowest_spo2 INTEGER,
  update_ts TEXT, score_overall_value INTEGER, hrv_status TEXT);
CREATE TABLE sleep_level (sleep_id INTEGER, stage_label TEXT, start_ts TEXT, end_ts TEXT);
CREATE TABLE nap (user_id INTEGER, calendar_date TEXT, start_ts TEXT, end_ts TEXT, source TEXT,
  feedback TEXT);
CREATE TABLE heart_rate (timestamp TEXT, value REAL);
CREATE TABLE stress (timestamp TEXT, value REAL);
CREATE TABLE stress_unmeasured (timestamp TEXT, code INTEGER);
CREATE TABLE body_battery (timestamp TEXT, value REAL);
CREATE TABLE respiration (timestamp TEXT, value REAL);
CREATE TABLE hrv (timestamp TEXT, value REAL);
CREATE TABLE spo2 (timestamp TEXT, value REAL, sleep_id INTEGER);
CREATE TABLE breathing_disruption (timestamp TEXT, value REAL, sleep_id INTEGER);
CREATE TABLE steps (timestamp TEXT, value REAL, activity_level TEXT);
CREATE TABLE intensity_minutes (timestamp TEXT, value REAL);
CREATE TABLE body_composition (timestamp TEXT, weight REAL);
CREATE TABLE training_readiness (timestamp TEXT, timezone_offset_hours REAL, hrv_weekly_average REAL);
CREATE TABLE activity (start_ts TEXT, duration REAL, activity_training_load REAL, activity_type_key TEXT,
  distance REAL, average_hr REAL, calories REAL, timezone_offset_hours REAL,
  start_latitude REAL, start_longitude REAL, location_name TEXT);
"""


def utc_text(dt):
    return dt.strftime(FMT)


def local_to_utc(local):
    """Naive Eastern wall-clock time -> naive UTC, using the same daylight-time rule as the exporters."""
    guess = local + timedelta(hours=5)
    return local - timedelta(hours=ettime.et_offset(guess))


def offset_hours(local):
    return float(ettime.et_offset(local_to_utc(local)))


def sleep_stages(rng, total_min):
    """Cycle through light, deep, REM and brief awake periods until the night is filled."""
    segments, t, cycle = [], 0, 0
    while t < total_min:
        weights = [50, 20, 25, 5] if cycle < 3 else [45, 8, 35, 12]
        stage = rng.choices(["light", "deep", "rem", "awake"], weights=weights)[0]
        length = min(rng.randint(10, 35), total_min - t)
        segments.append((stage, t, t + length))
        t += length
        cycle += 1
    return segments


def build(path, today):
    rng = random.Random(20260101)
    if os.path.exists(path):
        os.remove(path)
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    con = sqlite3.connect(path)
    con.executescript(SCHEMA)

    first_night = today - timedelta(days=NIGHTS)
    hrv_by_night, sleep_rows, level_rows, nap_rows = [], [], [], []
    for sleep_id, k in enumerate(range(NIGHTS), start=1):
        wake_day = first_night + timedelta(days=k)
        bed = datetime.combine(wake_day - timedelta(days=1), time(23)) + timedelta(minutes=rng.randint(-40, 50))
        total = rng.randint(390, 470)
        wake = bed + timedelta(minutes=total)
        segments = sleep_stages(rng, total)
        by = {"deep": 0, "light": 0, "rem": 0, "awake": 0}
        for stage, a, b in segments:
            by[stage] += (b - a) * 60
            level_rows.append((sleep_id, stage, utc_text(local_to_utc(bed + timedelta(minutes=a))),
                               utc_text(local_to_utc(bed + timedelta(minutes=b)))))
        hrv = max(25.0, min(95.0, 55 + 8 * math.sin(k / 9) + rng.gauss(0, 6)))
        hrv_by_night.append((wake_day, hrv, wake))
        sleep_rows.append((
            sleep_id, wake_day.isoformat(), utc_text(local_to_utc(bed)), utc_text(local_to_utc(wake)),
            offset_hours(wake), total * 60 - by["awake"], by["deep"], by["light"], by["rem"], by["awake"],
            rng.randint(0, 4), rng.randint(12, 30), round(hrv, 1), round(54 + rng.gauss(0, 3)),
            round(14 + rng.gauss(0, 1), 1), round(22 + rng.gauss(0, 4), 1), round(40 + rng.gauss(0, 10)),
            480, round(min(100.0, 96 + rng.gauss(0, 1)), 1), max(84, round(90 + rng.gauss(0, 2))),
            utc_text(local_to_utc(wake)), max(55, min(98, round(78 + rng.gauss(0, 8)))),
            "BALANCED" if 48 <= hrv <= 75 else "UNBALANCED",
        ))
        if rng.random() < 0.25:
            nap_start = datetime.combine(wake_day, time(13)) + timedelta(minutes=rng.randint(0, 90))
            nap_end = nap_start + timedelta(minutes=rng.randint(20, 45))
            nap_rows.append((1, wake_day.isoformat(), utc_text(local_to_utc(nap_start)),
                             utc_text(local_to_utc(nap_end)), "automatic", None))

    con.executemany("INSERT INTO sleep VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", sleep_rows)
    con.executemany("INSERT INTO sleep_level VALUES (?,?,?,?)", level_rows)
    con.executemany("INSERT INTO nap VALUES (?,?,?,?,?,?)", nap_rows)

    # Daily tables over the whole history.
    readiness, weight, intensity = [], [], []
    for i, (wake_day, _, _) in enumerate(hrv_by_night):
        recent = [h for _, h, _ in hrv_by_night[max(0, i - 6): i + 1]]
        readiness.append((utc_text(local_to_utc(datetime.combine(wake_day, time(12)))),
                          offset_hours(datetime.combine(wake_day, time(12))),
                          round(sum(recent) / len(recent), 1)))
        intensity.append((utc_text(datetime.combine(wake_day, time(16))), rng.randint(0, 45)))
        if i % 3 == 0:
            weight.append((utc_text(datetime.combine(wake_day, time(7))), 74000 + rng.gauss(0, 600)))
    con.executemany("INSERT INTO training_readiness VALUES (?,?,?)", readiness)
    con.executemany("INSERT INTO intensity_minutes VALUES (?,?)", intensity)
    con.executemany("INSERT INTO body_composition VALUES (?,?)", weight)

    acts = []
    for i in range(0, NIGHTS, 3):
        if rng.random() < 0.6:
            day = first_night + timedelta(days=i)
            start = datetime.combine(day, time(7)) + timedelta(minutes=rng.randint(0, 600))
            kind = rng.choice(["running", "walking", "strength_training", "cycling"])
            dur = rng.randint(1800, 4200)
            acts.append((utc_text(local_to_utc(start)), dur, rng.randint(40, 150), kind,
                         round(dur * rng.uniform(2.0, 3.2)), round(rng.uniform(115, 155)),
                         round(dur / 60 * rng.uniform(8, 12)), offset_hours(start), 40.71, -74.01, "Demo Park"))
    con.executemany("INSERT INTO activity VALUES (?,?,?,?,?,?,?,?,?,?,?)", acts)

    # Intraday data for the last INTRADAY_DAYS days.
    hrv_by_day = {wake_day: hrv for wake_day, hrv, _ in hrv_by_night}
    sleep_id_by_day = {wake_day: i for i, (wake_day, _, _) in enumerate(hrv_by_night, start=1)}
    intraday_start = datetime.combine(today - timedelta(days=INTRADAY_DAYS), time(0))
    hr, stress, bb, resp, hrv_s, steps, spo2, breath = [], [], [], [], [], [], [], []
    slot = intraday_start
    end = datetime.combine(today, time(0))
    while slot < end:
        local = slot + timedelta(hours=ettime.et_offset(slot))  # slot is UTC; et_offset takes UTC
        asleep = local.hour < 6 or local.hour >= 23
        ts = utc_text(slot)
        if slot.minute % 5 == 0:
            base = 56 if asleep else 66 + 10 * math.sin(local.hour / 3)
            hr.append((ts, round(base + rng.gauss(0, 3), 1)))
            steps.append((ts, 0 if asleep else rng.randint(0, 120),
                          "none" if asleep else ("active" if rng.random() < 0.3 else "sedentary")))
        if slot.minute % 3 == 0:
            stress.append((ts, round(18 + rng.gauss(0, 4) if asleep else 35 + 15 * rng.random(), 1)))
        if slot.minute % 15 == 0:
            bb.append((ts, max(5.0, min(100.0, 60 + 35 * math.sin((local.hour - 6) / 24 * 2 * math.pi)
                                        + rng.gauss(0, 2)))))
            night = local.date() if local.hour < 12 else local.date() + timedelta(days=1)
            if asleep and night in sleep_id_by_day:
                sid = sleep_id_by_day[night]
                hrv_s.append((ts, round(hrv_by_day[night] + rng.gauss(0, 8), 1)))
                spo2.append((ts, round(min(100.0, 96 + rng.gauss(0, 1)), 1), sid))
                if slot.minute == 0:
                    breath.append((ts, round(max(0.0, rng.gauss(4, 2)), 1), sid))
        if slot.minute % 30 == 0:
            resp.append((ts, round(14 + rng.gauss(0, 1.5), 1)))
        slot += timedelta(minutes=1)
    con.executemany("INSERT INTO heart_rate VALUES (?,?)", hr)
    con.executemany("INSERT INTO stress VALUES (?,?)", stress)
    con.executemany("INSERT INTO body_battery VALUES (?,?)", bb)
    con.executemany("INSERT INTO respiration VALUES (?,?)", resp)
    con.executemany("INSERT INTO hrv VALUES (?,?)", hrv_s)
    con.executemany("INSERT INTO spo2 VALUES (?,?,?)", spo2)
    con.executemany("INSERT INTO breathing_disruption VALUES (?,?,?)", breath)
    con.executemany("INSERT INTO steps VALUES (?,?,?)", steps)
    con.commit()
    counts = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
              for t in ("sleep", "sleep_level", "nap", "heart_rate", "stress", "steps", "activity")}
    con.close()
    return counts


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("path", nargs="?", default=os.path.join(here, "..", "data", "demo", "garmin_data.db"))
    args = ap.parse_args()
    counts = build(os.path.abspath(args.path), date.today())
    print("wrote", os.path.abspath(args.path), counts)


if __name__ == "__main__":
    main()
