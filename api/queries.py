"""Query shapes for the observations collection. Plain dicts, so they are testable without a server.

Bucketing runs in Mongo: a day of heart rate (720 samples) becomes 24 hourly rows before anything
crosses the wire. Index use: observations has (metric, ts_utc desc) and (local_date, metric).
"""


def raw_query(metric, start, end):
    return ({"metric": metric, "ts_utc": {"$gte": start, "$lt": end}},
            {"_id": 0, "ts_utc": 1, "value": 1})


def bucket_pipeline(metric, start, end, bucket_s):
    width_ms = bucket_s * 1000
    return [
        {"$match": {"metric": metric, "ts_utc": {"$gte": start, "$lt": end}}},
        {"$group": {
            "_id": {"$multiply": [{"$floor": {"$divide": [{"$toLong": "$ts_utc"}, width_ms]}}, width_ms]},
            "v": {"$avg": "$value"},
            "s": {"$sum": "$value"},
            "mn": {"$min": "$value"},
            "mx": {"$max": "$value"},
            "n": {"$sum": 1},
        }},
        {"$sort": {"_id": 1}},
    ]


def day_bucket_pipeline(metric, start, end, tz):
    """One bucket per calendar day in `tz`. `_id` is the local date as YYYY-MM-DD, so a day is 23, 24 or
    25 hours long as the clock in `tz` has it. Same value fields as bucket_pipeline."""
    return [
        {"$match": {"metric": metric, "ts_utc": {"$gte": start, "$lt": end}}},
        {"$group": {
            "_id": {"$dateToString": {"format": "%Y-%m-%d", "date": "$ts_utc", "timezone": tz}},
            "v": {"$avg": "$value"},
            "s": {"$sum": "$value"},
            "mn": {"$min": "$value"},
            "mx": {"$max": "$value"},
            "n": {"$sum": 1},
        }},
        {"$sort": {"_id": 1}},
    ]


def catalog_pipeline():
    return [
        {"$group": {
            "_id": "$metric",
            "n": {"$sum": 1},
            "first": {"$min": "$ts_utc"},
            "last": {"$max": "$ts_utc"},
            "unit": {"$first": "$unit"},
            "resolution": {"$first": "$resolution"},
        }},
        {"$sort": {"_id": 1}},
    ]
