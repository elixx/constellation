"""Connection settings for the canonical store (MongoDB, database 'constellation').

Clients on other hosts may not resolve the name the server advertises, so
connections use directConnection=true.
"""
import os

import pymongo

MONGO_URI = os.environ.get("CONSTELLATION_MONGO_URI", "mongodb://localhost:27017/?directConnection=true")
DB_NAME = "constellation"


def connect(timeout_ms=5000):
    """A lazy client. tz_aware=True: stored instants are UTC and come back as aware datetimes."""
    return pymongo.MongoClient(MONGO_URI, serverSelectionTimeoutMS=timeout_ms, tz_aware=True)
