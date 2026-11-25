"""Read-only source locations. Override with environment variables.

Garmin is the core source. The agent-usage store and the weather place anchor are optional:
leave them unset and the stats build without them.
"""
import os

GARMIN_DB = os.environ.get("CONSTELLATION_GARMIN_DB", "data/garmin/garmin_data.db")
# Optional SQLite session store for agent usage. Empty (the default): the source is skipped.
AGENT_DB = os.environ.get("CONSTELLATION_AGENT_DB", "").replace("\\", "/")
# Activities whose Garmin location_name starts with this place anchor the weather location.
# Empty (the default): no weather location is inferred and outdoor-weather metrics are skipped.
WX_PLACE = os.environ.get("CONSTELLATION_WX_PLACE", "")


def ro(path):
    """SQLite URI that opens the file read-only (pass uri=True)."""
    return "file:" + path + "?mode=ro"
