"""Garmin warehouse -> canonical store: which tables map to what.

Every table in the warehouse is in exactly one of:
  WIDE / EVENTS / LONG / DIMENSIONS  - mapped to a store family (in scope)
  PENDING                            - in scope, no rows yet; the loader fails if rows appear
  EXCLUDED                           - deliberately excluded, never loaded

A table in OPTIONAL may be missing from a warehouse (it is written by a separate loader); every
other registry table must exist.

Columns that are not listed are not loaded. GPS coordinates are excluded by construction:
they never appear in an allow-list below (activity start/end latitude and longitude,
activity_ts_metric position_lat/position_long, lap start/end position).

Vendor scores (Garmin-computed composites: Body Battery, Intensity Minutes, sleep score,
training status, readiness, ACWR, sleep need) carry vendor=True in provenance.
Units marked '' were not verified against the data.
"""
from dataclasses import dataclass


@dataclass(frozen=True)
class Col:
    col: str
    metric: str
    unit: str = ""
    vendor: bool = False


@dataclass(frozen=True)
class Wide:
    """Numeric columns of one row become observations, one per column.

    time_kind: 'gmt' (time column is GMT text), 'date' (time column is YYYY-MM-DD local day),
    'night' (time is start_ts; night_col holds Garmin's calendar_date night label).
    """
    table: str
    time: str
    time_kind: str
    cols: tuple
    resolution: str
    keys: tuple = ()
    where: str = ""
    night_col: str = ""


@dataclass(frozen=True)
class Long:
    """One row per (key, name, value). Allowed names become observations `prefix + name`.

    time='join' takes the activity start_ts (lap, split and supplemental metrics carry no time).
    """
    table: str
    name: str
    value: str
    allow: tuple
    prefix: str
    resolution: str
    keys: tuple
    time: str = "timestamp"
    units: str = ""


@dataclass(frozen=True)
class Ev:
    """Rows become events. time='join' takes the activity start_ts. key 'rowid' is allowed.

    payload entries are column names, or (column, payload_key) pairs to rename
    (e.g. hydration value_ml is served as payload ml). logbook=True marks the
    logbook kinds the API serves (status confirmed, logbook flag, merge-preserving
    writes in load.Writer).
    """
    table: str
    time: str
    time_kind: str
    kind: str
    payload: tuple
    key: tuple
    where: str = ""
    logbook: bool = False


def payload_cols(payload) -> set:
    """Source columns behind a payload spec (entries are names or (col, key) pairs)."""
    return {p[0] if isinstance(p, tuple) else p for p in payload}


# ---- sleep ------------------------------------------------------------------------------

SLEEP = Wide(
    table="sleep", time="start_ts", time_kind="night", night_col="calendar_date",
    resolution="night", keys=("sleep_id",),
    cols=(
        Col("sleep_time_seconds", "sleep_total_s", "s"),
        Col("deep_sleep_seconds", "sleep_deep_s", "s"),
        Col("light_sleep_seconds", "sleep_light_s", "s"),
        Col("rem_sleep_seconds", "sleep_rem_s", "s"),
        Col("awake_sleep_seconds", "sleep_awake_s", "s"),
        Col("nap_time_seconds", "nap_s", "s"),
        Col("avg_overnight_hrv", "overnight_hrv_ms", "ms"),
        Col("resting_heart_rate", "resting_hr_bpm", "bpm"),
        Col("average_spo2", "spo2_avg_pct", "%"),
        Col("lowest_spo2", "spo2_low_pct", "%"),
        Col("average_respiration", "respiration_avg_brpm", "brpm"),
        Col("avg_sleep_stress", "sleep_stress_avg", ""),
        Col("body_battery_change", "body_battery_change", "", vendor=True),
        Col("score_overall_value", "sleep_score", "", vendor=True),
        Col("sleep_need_actual", "sleep_need_min", "min", vendor=True),
        Col("restless_moments_count", "restless_moments", "count"),
        Col("awake_count", "awake_count", "count"),
    ),
)

HRV = Wide("hrv", "timestamp", "gmt", (Col("value", "hrv_sample_ms", "ms"),), "sample", ("sleep_id",))
SPO2 = Wide("spo2", "timestamp", "gmt", (Col("value", "spo2_pct", "%"),), "sample", ("sleep_id",))
SLEEP_MOVEMENT = Wide("sleep_movement", "timestamp", "gmt",
                      (Col("activity_level", "sleep_movement_level", ""),), "sample", ("sleep_id",))
SLEEP_RESTLESS = Wide("sleep_restless_moment", "timestamp", "gmt",
                      (Col("value", "sleep_restless_value", ""),), "sample", ("sleep_id",))
BREATHING = Wide("breathing_disruption", "timestamp", "gmt",
                 (Col("value", "breathing_disruption_severity", ""),), "sample", ("sleep_id",))

# ---- daytime series ---------------------------------------------------------------------

HEART_RATE = Wide("heart_rate", "timestamp", "gmt", (Col("value", "heart_rate_bpm", "bpm"),), "sample")
STRESS = Wide("stress", "timestamp", "gmt", (Col("value", "stress", ""),), "sample", where="value >= 0")
BODY_BATTERY = Wide("body_battery", "timestamp", "gmt",
                    (Col("value", "body_battery", "", vendor=True),), "sample")
RESPIRATION = Wide("respiration", "timestamp", "gmt", (Col("value", "respiration_brpm", "brpm"),), "sample")
STEPS = Wide("steps", "timestamp", "gmt", (Col("value", "steps", "steps"),), "bin15",
             keys=("activity_level",), where="activity_level IS NOT NULL AND activity_level != 'none'")
FLOORS = Wide("floors", "timestamp", "gmt",
              (Col("ascended", "floors_ascended", "floors"), Col("descended", "floors_descended", "floors")),
              "bin15")
INTENSITY = Wide("intensity_minutes", "timestamp", "gmt",
                 (Col("value", "intensity_minutes", "min", vendor=True),), "sample")

# Slots without a stress value. Garmin delivers a stress level for every 3-minute slot, and a
# negative code where it gives none: -1 not enough data to detect stress, -2 too much motion (Health
# API documentation). garmin-health-data drops the codes at load, so `stress` holds values only. The
# Garmin workspace's stress_unmeasured_load.py writes them to the warehouse table `stress_unmeasured`
# from the archived STRESS payloads. The observation's value is the code as delivered; a slot is in
# `stress` or here, never in both. A mean over this metric means nothing: count it, or read it raw.
STRESS_UNMEASURED = Wide("stress_unmeasured", "timestamp", "gmt",
                         (Col("code", "stress_unmeasured_code", "code"),), "sample")

# ---- training, readiness, fitness ------------------------------------------------------

TRAINING_LOAD = Wide("training_load", "date", "date", (
    Col("acwr_percent", "acwr_percent", "%", vendor=True),
    Col("daily_training_load_acute", "training_load_acute", "", vendor=True),
    Col("daily_training_load_chronic", "training_load_chronic", "", vendor=True),
    Col("daily_acute_chronic_workload_ratio", "acute_chronic_ratio", "", vendor=True),
    Col("monthly_load_aerobic_low", "monthly_load_aerobic_low", "", vendor=True),
    Col("monthly_load_aerobic_high", "monthly_load_aerobic_high", "", vendor=True),
    Col("monthly_load_anaerobic", "monthly_load_anaerobic", "", vendor=True),
    Col("training_status", "training_status_code", "code", vendor=True),
    Col("total_intensity_minutes", "intensity_minutes_total", "min"),
    Col("moderate_minutes", "moderate_minutes", "min"),
    Col("vigorous_minutes", "vigorous_minutes", "min"),
), "day")

TRAINING_READINESS = Wide("training_readiness", "timestamp", "gmt", (
    Col("score", "readiness_score", "", vendor=True),
    Col("sleep_score_factor_percent", "readiness_sleep_factor", "%", vendor=True),
    Col("recovery_time_factor_percent", "readiness_recovery_factor", "%", vendor=True),
    Col("acwr_factor_percent", "readiness_acwr_factor", "%", vendor=True),
    Col("hrv_factor_percent", "readiness_hrv_factor", "%", vendor=True),
    Col("stress_history_factor_percent", "readiness_stress_factor", "%", vendor=True),
    Col("sleep_history_factor_percent", "readiness_sleep_history_factor", "%", vendor=True),
    Col("recovery_time", "readiness_recovery_time", "min", vendor=True),
    Col("acute_load", "readiness_acute_load", "", vendor=True),
    Col("hrv_weekly_average", "readiness_hrv_weekly_ms", "ms", vendor=True),
), "sample")

VO2_MAX = Wide("vo2_max", "date", "date", (
    Col("vo2_max_generic", "vo2_max_running", "ml/kg/min", vendor=True),
    Col("vo2_max_cycling", "vo2_max_cycling", "ml/kg/min", vendor=True),
), "day")

ACCLIMATION = Wide("acclimation", "date", "date", (
    Col("altitude_acclimation", "altitude_acclimation", "", vendor=True),
    Col("heat_acclimation_percentage", "heat_acclimation_pct", "", vendor=True),
    Col("acclimation_percentage", "acclimation_pct", "", vendor=True),
), "day")

RUNNING_TOLERANCE = Wide("running_tolerance", "date", "date", (
    Col("total_impact_load", "running_impact_load", ""),
    Col("total_distance", "running_tolerance_distance", "m"),
    Col("tolerance", "running_tolerance", "", vendor=True),
), "day")

# ---- body and nutrition -----------------------------------------------------------------

BODY_COMPOSITION = Wide("body_composition", "timestamp", "gmt", (
    Col("weight", "weight_g", "g"),
    Col("bmi", "bmi", ""),
    Col("body_fat", "body_fat_pct", "%", vendor=True),
    Col("body_water", "body_water_pct", "%", vendor=True),
    Col("bone_mass", "bone_mass_g", "g", vendor=True),
    Col("muscle_mass", "muscle_mass_g", "g", vendor=True),
    Col("physique_rating", "physique_rating", "", vendor=True),
    Col("visceral_fat", "visceral_fat", "", vendor=True),
    Col("metabolic_age", "metabolic_age", "years", vendor=True),
), "sample", keys=("sample_pk",))

NUTRITION_DAILY = Wide("nutrition_daily", "calendar_date", "date", (
    Col("calories", "calories_in", "kcal"),
    Col("protein_g", "protein_g", "g"),
    Col("carbs_g", "carbs_g", "g"),
    Col("fat_g", "fat_g", "g"),
    Col("goal_calories", "calories_goal", "kcal"),
    Col("adjusted_goal_calories", "calories_goal_adjusted", "kcal"),
    Col("calories_pct", "calories_pct_of_goal", "%"),
), "day")

HYDRATION = Wide("hydration", "timestamp", "gmt", (
    Col("value_ml", "hydration_ml", "ml"),
    Col("goal_ml", "hydration_goal_ml", "ml"),
), "entry", keys=("calendar_date", "entry_type", "unit"))

WIDE = (SLEEP, HRV, SPO2, SLEEP_MOVEMENT, SLEEP_RESTLESS, BREATHING,
        HEART_RATE, STRESS, STRESS_UNMEASURED, BODY_BATTERY, RESPIRATION, STEPS, FLOORS, INTENSITY,
        TRAINING_LOAD, TRAINING_READINESS, VO2_MAX, ACCLIMATION, RUNNING_TOLERANCE,
        BODY_COMPOSITION, NUTRITION_DAILY, HYDRATION)

# ---- events -----------------------------------------------------------------------------

SLEEP_LEVEL = Ev("sleep_level", "start_ts", "gmt", "sleep_stage",
                 ("stage", "stage_label", "end_ts"), ("sleep_id", "start_ts"))
ACTIVITY = Ev("activity", "start_ts", "gmt", "activity", (
    "activity_name", "activity_type_key", "duration", "elapsed_duration", "moving_duration",
    "distance", "average_speed", "max_speed", "average_hr", "max_hr", "calories",
    "aerobic_training_effect", "anaerobic_training_effect", "activity_training_load",
    "difference_body_battery", "moderate_intensity_minutes", "vigorous_intensity_minutes",
    "hr_time_in_zone_1", "hr_time_in_zone_2", "hr_time_in_zone_3", "hr_time_in_zone_4",
    "hr_time_in_zone_5", "lap_count", "timezone_offset_hours", "location_name",
), ("activity_id",))
ACTIVITY_EVENT = Ev("activity_event", "timestamp", "gmt", "activity_event",
                    ("event", "event_type", "data_json"), ("activity_id", "event_idx"))
PERSONAL_RECORD = Ev("personal_record", "timestamp", "gmt", "personal_record",
                     ("label", "value", "type_id", "activity_id", "latest"), ("type_id", "timestamp"))
RACE_PREDICTIONS = Ev("race_predictions", "date", "date", "race_prediction",
                      ("time_5k", "time_10k", "time_half_marathon", "time_marathon", "latest"), ("date",))
STRENGTH_EXERCISE = Ev("strength_exercise", "join", "gmt", "strength_exercise",
                       ("exercise_category", "exercise_name", "sets", "reps", "volume", "duration_ms",
                        "max_weight"), ("activity_id", "exercise_name", "sets", "reps", "rowid"))
CAFFEINE = Ev("caffeine", "timestamp", "gmt", "caffeine",
              ("behaviour_name", "sub_type_name", "amount", "category", "log_status", "sleep_related"),
              ("timestamp", "behaviour_name"), logbook=True)
LIFESTYLE_LOG = Ev("lifestyle_log", "timestamp", "gmt", "lifestyle",
                   ("behaviour_name", "category", "measurement_type", "log_status", "amount",
                    "details_json", "sleep_related"), ("timestamp", "behaviour_name"), logbook=True)

# Nap windows. Garmin reports each detected nap in the SLEEP payload (dailyNapDTOS), and
# garmin-health-data drops them at load. The Garmin workspace's nap_load.py writes them to the
# warehouse table `nap`. The end time stays in the payload, as for sleep stages. calendar_date
# is Garmin's label: the local day the nap started on.
NAP = Ev("nap", "start_ts", "gmt", "nap",
         ("end_ts", "duration_seconds", "calendar_date", "source", "feedback"), ("user_id",))

EVENTS = (SLEEP_LEVEL, ACTIVITY, ACTIVITY_EVENT, PERSONAL_RECORD, RACE_PREDICTIONS,
          STRENGTH_EXERCISE, CAFFEINE, LIFESTYLE_LOG, NAP)

# Tables a warehouse may lack: loaded when present, skipped when absent. They are created by the
# Garmin workspace's own loaders (nap_load.py, stress_unmeasured_load.py), not by the Garmin
# extract, so a warehouse those loaders have not run on has none.
OPTIONAL = frozenset({"nap", "stress_unmeasured"})

# table -> event kind for tables the store mirrors: after a full load of the table, events of
# that kind the run did not write are removed. A nap can be edited or deleted in Garmin Connect,
# and nap_load.py drops the row; the store must not keep a nap Garmin no longer reports.
MIRRORED = {"nap": "nap"}

# table -> metrics, the same rule for observations. A slot that gets a stress level on a later
# pull loses its code in the warehouse; the store must not keep the code next to the level.
MIRRORED_METRICS = {"stress_unmeasured": ("stress_unmeasured_code",)}

# Logbook events from tables that also feed observations: the same warehouse rows become
# day-granular logbook events (API kinds hydration/nutrition) next to their observations.
# Hydration carries ml only when known; nutrition carries calories only when positive —
# zero/absent days are not logged, and no macros are invented. Amounts stay in Garmin's
# raw units (caffeine amount is units, not mg; lifestyle keeps its raw scale fields).
HYDRATION_EVENT = Ev("hydration", "timestamp", "gmt", "hydration",
                     (("value_ml", "ml"),), ("timestamp", "calendar_date", "entry_type", "unit"),
                     where="value_ml IS NOT NULL", logbook=True)
NUTRITION_EVENT = Ev("nutrition_daily", "calendar_date", "date", "nutrition",
                     ("calories",), ("calendar_date",), where="calories > 0", logbook=True)

LOGBOOK_EVENTS = (HYDRATION_EVENT, NUTRITION_EVENT)

# ---- long (name, value) tables ----------------------------------------------------------

LAP_ALLOW = ("avg_heart_rate", "avg_temperature", "enhanced_avg_speed", "enhanced_max_altitude",
             "enhanced_max_speed", "enhanced_min_altitude", "max_heart_rate", "max_temperature",
             "min_temperature", "message_index", "total_ascent", "total_calories", "total_descent",
             "total_distance", "total_elapsed_time", "total_fractional_ascent",
             "total_fractional_descent", "total_timer_time", "total_cycles",
             "enhanced_avg_respiration_rate", "enhanced_max_respiration_rate", "wkt_step_index",
             "avg_speed", "max_speed")

SUPPLEMENTAL_ALLOW = ("average_running_cadence_in_steps_per_minute", "avg_stride_length",
                      "elevation_gain", "elevation_loss", "max_elevation", "min_elevation", "avg_elevation",
                      "max_double_cadence", "max_running_cadence_in_steps_per_minute",
                      "max_vertical_speed", "avg_vertical_speed", "min_activity_lap_duration", "steps",
                      "active_sets", "total_reps", "total_sets", "calories_consumed", "water_consumed",
                      "avg_respiration_rate", "max_respiration_rate", "min_respiration_rate", "avg_stress",
                      "max_stress", "start_stress", "end_stress", "difference_stress", "max_temperature",
                      "min_temperature", "avg_depth", "max_depth", "bottom_time", "surface_interval",
                      "floors_descended", "v_o2_max_value", "workout_feel", "workout_rpe")

ACTIVITY_TS = Long("activity_ts_metric", "name", "value",
                   ("heart_rate", "temperature", "current_stress", "enhanced_respiration_rate",
                    "distance", "enhanced_altitude", "enhanced_speed", "cadence"),
                   "activity.", "sample", ("activity_id",), time="timestamp", units="units")
ACTIVITY_LAP = Long("activity_lap_metric", "name", "value", LAP_ALLOW, "lap.", "lap",
                    ("activity_id", "lap_idx"), time="join", units="units")
ACTIVITY_SPLIT = Long("activity_split_metric", "name", "value",
                      ("message_index", "total_elapsed_time", "total_timer_time"),
                      "split.", "split", ("activity_id", "split_idx", "split_type"), time="join", units="units")
SUPPLEMENTAL = Long("supplemental_activity_metric", "metric", "value", SUPPLEMENTAL_ALLOW,
                    "supp.", "activity", ("activity_id",), time="join")

LONG = (ACTIVITY_TS, ACTIVITY_LAP, ACTIVITY_SPLIT, SUPPLEMENTAL)

# ---- dimensions -------------------------------------------------------------------------

USER_PROFILE = {
    "table": "user_profile",
    "key": "user_profile_id",
    "attributes": ("height", "weight", "vo2_max_running", "vo2_max_cycling",
                   "lactate_threshold_speed", "lactate_threshold_heart_rate",
                   "moderate_intensity_minutes_hr_zone", "vigorous_intensity_minutes_hr_zone", "latest"),
}
DIMENSIONS = (USER_PROFILE,)

# ---- pending and excluded ---------------------------------------------------------------

PENDING = {
    "swim_length": "no rows yet; map to events when populated",
    "swimming_agg_metrics": "no rows yet; map to events when populated",
    "running_agg_metrics": "no rows yet; map to events when populated",
    "cycling_agg_metrics": "no rows yet; map to events when populated",
    "activity_hrv": "no rows yet; raw RR intervals (rr_json) need a payload decision first",
    "strength_set": "no rows yet; map to events when populated",
    "meals": "no rows; the API serves no itemized meals",
    "activity_ts_metric_downsampled": "no rows yet; map to observations when populated",
}

EXCLUDED = {
    "activity_path": "GPS paths",
    "user": "not useful (name and birth date)",
    "menstrual_cycle_day": "menstrual data omitted",
    "menstrual_cycle_summary": "menstrual data omitted",
    "menstrual_cycle_tag": "menstrual data omitted",
}

# Columns deliberately not loaded from in-scope tables (for the audit report).
EXCLUDED_COLUMNS = {
    "activity": ("start_latitude", "start_longitude", "end_latitude", "end_longitude"),
    "activity_ts_metric": ("position_lat", "position_long"),
    "activity_lap_metric": ("start_position_lat", "start_position_long",
                            "end_position_lat", "end_position_long"),
    "user_profile": ("gender",),
}


def in_scope_tables():
    names = {s.table for s in WIDE} | {e.table for e in EVENTS} | {s.table for s in LONG}
    names |= {d["table"] for d in DIMENSIONS} | set(PENDING)
    return names


def all_registry_tables():
    return in_scope_tables() | set(EXCLUDED)
