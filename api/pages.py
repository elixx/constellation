"""Pages served by the API: the review and chart pages as clients of the API.

Each page is assembled from its template the same way as the static build (prototype/build.py
`inline`), then changed in three ways:

- The DATA/DERIVED placeholder block becomes a loader. It fetches /api/page/<page>, sets the DATA and
  DERIVED globals, then runs the page's scripts. Those are marked deferred, and the loader re-inserts
  them in order, so they run in global scope exactly as in the static page.
- The chart's inlined Lightweight Charts block becomes a reference to /assets/lightweight-charts.js.
- window.CONSTELLATION_SERVED = true tells the page it may fetch intraday windows on demand.

Page data has two parts:

- The cached snapshot: the export JSON in prototype/ (nights, daily rollups, activities, Agent usage,
  derived statistics). Historical statistics stay cached and are
  regenerated when old data is backfilled or edited. Refresh regenerates them.
- Intraday windows, live from the store, at the buckets the pages use: 5-minute means, and steps in
  15-minute sums. They match the export's arrays bucket for bucket.
- Sleep stages for the review page's nights (the hypnograms), live from the store's sleep_stage events.
  The export carries only the last 14 nights. A night's stages are the events inside its sleep window;
  that matches the warehouse's sleep_id join exactly.
"""
from __future__ import annotations

import datetime as dt
import hashlib
import importlib.util
import json
import os
import re
import sys
import threading
from pathlib import Path

from . import queries
from .windows import ET, MAX_BUCKETS, TZ_NAME, UTC, WindowError, et_midnight_utc, parse_day

ROOT = Path(__file__).resolve().parents[1]
PROTO = ROOT / "prototype"

# page key -> (store metric, bucket seconds, aggregate). Matches export_chart_data.py's intra arrays.
INTRADAY = {
    "heart_rate": ("heart_rate_bpm", 300, "mean"),
    "stress": ("stress", 300, "mean"),
    "body_battery": ("body_battery", 300, "mean"),
    "respiration": ("respiration_brpm", 300, "mean"),
    "hrv": ("hrv_sample_ms", 300, "mean"),
    "steps": ("steps", 900, "sum"),
}
MAX_INTRADAY_DAYS = 62  # without a bucket parameter: every series at its own width
# Widths a request may ask for. Up to two hours they sit on the UTC epoch grid, so their edges are
# whole hours on the ET clock. A day is the America/New_York calendar day, not 86,400 s on that grid.
DAY_S = 86400
INTRADAY_BUCKETS = (300, 900, 1800, 3600, 7200, DAY_S)
SNAPSHOT_DAYS = 8  # the page's first paint: the latest day and the 7 before it, as the static pages had
ANCHOR_METRIC = "heart_rate_bpm"

PAGES = {
    "review": {"file": "constellation-data.json", "stages": True,
               "derived": ("generated_at", "conventions", "location", "defs", "daily", "adi_parts", "flags",
                           "findings", "null_reasons")},
    "chart": {"file": "constellation-chart-data.json", "stages": False,
              "derived": ("generated_at", "conventions", "location", "defs", "daily", "flags", "findings")},
}
DERIVED_FILE = "constellation-derived.json"
LWC_FILE = "lightweight-charts.standalone.production.js"
STAGE_KIND = "sleep_stage"

DATA_BLOCK = re.compile(r"<script>\s*const DATA = null; //__DATA__\s*const DERIVED = null; //__DERIVED__\s*</script>")
LWC_BLOCK = "<script>/*__LWC__*/</script>"
DEFERRED = '<script type="text/x-constellation-deferred">'

LOADER = """<script>
    // Served page: fetch the page data, then run the page scripts in order.
    window.CONSTELLATION_SERVED = true;
    window.CONSTELLATION_LOGBOOK_API = true;
    (async () => {
      const fail = why => {
        const el = document.getElementById("stage") || document.querySelector(".stage") || document.body;
        el.innerHTML = '<p style="padding:16px">Could not load the page data from the API: ' +
          String(why).replace(/[&<>"]/g, "") + '. Check <a href="/api/health">/api/health</a>.</p>';
      };
      let payload;
      try {
        const r = await fetch("/api/page/__PAGE__", { cache: "no-cache" });
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || "HTTP " + r.status);
        payload = await r.json();
      } catch (e) {
        fail(e.message || e);
        return;
      }
      // A warm/fast API response can arrive while the HTML parser is still filling the
      // deferred script elements. Never execute a partial script body on reload.
      if (document.readyState === "loading") {
        await new Promise(resolve => document.addEventListener("DOMContentLoaded", resolve, { once: true }));
      }
      window.DATA = payload.data;
      window.DERIVED = payload.derived;
      for (const old of [...document.querySelectorAll('script[type="text/x-constellation-deferred"]')]) {
        const s = document.createElement("script");
        s.textContent = old.textContent;
        old.replaceWith(s);
      }
      document.documentElement.dataset.ready = "1";
    })();
  </script>"""


class SnapshotMissing(RuntimeError):
    """The cached export files are not built yet (run Refresh)."""


def proto_module(name, fresh=False):
    """Import prototype/<name>.py by path (prototype/ is a script directory, not a package). `fresh`
    executes the file again, for code that can change under a long-running server (importlib.reload
    can't re-find a module loaded by path)."""
    key = "constellation_proto_" + name
    if key in sys.modules and not fresh:
        return sys.modules[key]
    spec = importlib.util.spec_from_file_location(key, PROTO / f"{name}.py")
    if spec is None or spec.loader is None:
        raise ImportError(f"prototype/{name}.py not found")
    mod = importlib.util.module_from_spec(spec)
    if str(PROTO) not in sys.path:
        sys.path.insert(0, str(PROTO))  # the prototype modules import their siblings (sources, ettime)
    spec.loader.exec_module(mod)
    sys.modules[key] = mod
    return mod


def defer_scripts(html):
    """Mark every inline <script> element in `html` deferred. Scans tags, so a "<script>" string inside
    a script body (a comment, a template literal) is left alone: a body can't contain "</script"."""
    out, pos, n = [], 0, 0
    while True:
        i = html.find("<script>", pos)
        if i < 0:
            out.append(html[pos:])
            return "".join(out), n
        j = html.find("</script", i)
        if j < 0:
            raise ValueError("unterminated <script> element")
        out.append(html[pos:i])
        out.append(DEFERRED)
        out.append(html[i + len("<script>"):j])
        pos, n = j, n + 1


def served_shell(template, page):
    """The page template (build.inline output) changed for serving; see the module docstring."""
    m = DATA_BLOCK.search(template)
    if not m:
        raise ValueError(f"{page}: DATA/DERIVED placeholder block not found")
    head, tail = template[:m.start()], template[m.end():]
    head = head.replace(LWC_BLOCK, '<script src="/assets/lightweight-charts.js"></script>', 1)
    tail, _ = defer_scripts(tail)
    return head + LOADER.replace("__PAGE__", page) + tail


def render_shell(page):
    build = proto_module("build")
    setattr(build, "PORT", os.environ.get("CONSTELLATION_API_PORT", "8766"))  # refresh.js: file:// hint
    return served_shell(build.inline(page), page)


def _value(row, agg):
    v = round(float(row["v"] if agg == "mean" else row["s"]), 2)
    return int(v) if v.is_integer() and agg == "sum" else v


def shape_day_points(rows, agg):
    """day_bucket_pipeline rows -> [[ET midnight of the day in epoch seconds UTC, value], ...]."""
    return [[int(et_midnight_utc(parse_day(r["_id"])).timestamp()), _value(r, agg)] for r in rows]


def shape_points(rows, agg):
    """bucket_pipeline rows -> [[bucket start in epoch seconds UTC, value], ...]. Means are rounded to
    2 decimals (as the export rounds); whole sums are integers."""
    return [[int(r["_id"]) // 1000, _value(r, agg)] for r in rows]


def parse_keys(text):
    if not text:
        return list(INTRADAY)
    keys = [k.strip() for k in text.split(",") if k.strip()]
    bad = [k for k in keys if k not in INTRADAY]
    if bad or not keys:
        raise WindowError("keys must be a comma-separated subset of " + ",".join(INTRADAY))
    return keys


def parse_bucket(bucket):
    """None (every series at its own width) or one of INTRADAY_BUCKETS. Raises WindowError (400)."""
    if bucket is None:
        return None
    if bucket not in INTRADAY_BUCKETS:
        raise WindowError("bucket must be one of " + ", ".join(str(b) for b in INTRADAY_BUCKETS) + " seconds")
    return bucket


def resolve_days(start, end, bucket=None):
    """ET calendar days [start, end); end exclusive. Without a bucket the span is at most
    MAX_INTRADAY_DAYS; with one, at most MAX_BUCKETS buckets. Raises WindowError (400/413)."""
    bucket = parse_bucket(bucket)
    if not start or not end:
        raise WindowError("give start and end as YYYY-MM-DD (end exclusive)")
    s, e = parse_day(start), parse_day(end)
    if e <= s:
        raise WindowError("end must be after start")
    if bucket is None and (e - s).days > MAX_INTRADAY_DAYS:
        raise WindowError(f"at most {MAX_INTRADAY_DAYS} days per request; give a bucket for a longer span", status=413)
    if bucket is not None and (e - s).days * DAY_S / bucket > MAX_BUCKETS:
        raise WindowError("too many buckets for this span; use a wider bucket or a shorter span", status=413)
    return s, e


def intraday_window(db, start_day, end_day, keys, bucket=None):
    """Bucketed intraday series for ET days [start_day, end_day), computed in the store. `bucket` widens
    every series to at least that many seconds; a series never goes below its own width (INTRADAY)."""
    s, e = et_midnight_utc(start_day), et_midnight_utc(end_day)
    series = {}
    for k in keys:
        metric, own, agg = INTRADAY[k]
        width = own if bucket is None else max(own, bucket)
        if width >= DAY_S:
            points = shape_day_points(db.observations.aggregate(queries.day_bucket_pipeline(metric, s, e, TZ_NAME)), agg)
        else:
            points = shape_points(db.observations.aggregate(queries.bucket_pipeline(metric, s, e, width)), agg)
        series[k] = {"metric": metric, "bucket_s": width, "agg": agg, "points": points}
    return {"start": start_day.isoformat(), "end": end_day.isoformat(), "timezone": "America/New_York",
            "series": series}


def latest_day(db, today=None):
    """ET day of the newest heart-rate sample; today (ET) when the store has none."""
    doc = db.observations.find_one({"metric": ANCHOR_METRIC}, {"ts_utc": 1}, sort=[("ts_utc", -1)])
    if doc and doc.get("ts_utc"):
        t = doc["ts_utc"]
        t = t if t.tzinfo else t.replace(tzinfo=UTC)
        return t.astimezone(ET).date()
    return today or dt.datetime.now(ET).date()


def _gmt(ts):
    """A warehouse GMT timestamp string ('YYYY-MM-DD HH:MM:SS[.ffffff]') as a UTC datetime."""
    return dt.datetime.strptime(ts[:19], "%Y-%m-%d %H:%M:%S").replace(tzinfo=UTC)


def night_stages(db, nights):
    """Sleep-stage intervals per night, keyed by sleep_id, in the export's shape
    ({"stage", "start", "end"}, GMT strings). A night's stages are the sleep_stage events inside its sleep
    window [start_ts, end_ts). Nights without stages are left out, as in the export."""
    wins = []
    for n in nights:
        try:
            wins.append((str(n["sleep_id"]), _gmt(n["start_ts"]), _gmt(n["end_ts"])))
        except (KeyError, TypeError, ValueError):
            continue
    if not wins:
        return {}
    lo, hi = min(w[1] for w in wins), max(w[2] for w in wins)
    events = []
    for v in db.events.find({"kind": STAGE_KIND, "ts_utc": {"$gte": lo, "$lt": hi}},
                            {"_id": 0, "ts_utc": 1, "payload": 1}).sort("ts_utc", 1):
        t = v["ts_utc"] if v["ts_utc"].tzinfo else v["ts_utc"].replace(tzinfo=UTC)
        events.append((t.astimezone(UTC), v.get("payload") or {}))
    out = {}
    for sid, s, e in wins:
        rows = [{"stage": p.get("stage_label"), "start": t.strftime("%Y-%m-%d %H:%M:%S.%f"), "end": p.get("end_ts")}
                for t, p in events if s <= t < e]
        if rows:
            out[sid] = rows
    return out


class JsonCache:
    """Parsed JSON per file, re-read when the file's mtime or size changes. A refresh rewrites the
    files in place; a half-written file fails to parse, and the last good copy is served meanwhile."""

    def __init__(self):
        self._c = {}
        self._lock = threading.Lock()

    def load(self, path):
        try:
            st = path.stat()
        except FileNotFoundError:
            raise SnapshotMissing(f"{path.name} is not built yet; use Refresh")
        sig = (st.st_mtime_ns, st.st_size)
        with self._lock:
            hit = self._c.get(path)
        if hit and hit[0] == sig:
            return hit[1], sig
        try:
            obj = json.loads(path.read_text(encoding="utf-8"))
        except json.JSONDecodeError:
            if hit:
                return hit[1], hit[0]
            raise SnapshotMissing(f"{path.name} is being rebuilt; try again shortly")
        with self._lock:
            self._c[path] = (sig, obj)
        return obj, sig


def build_payload(page, data, derived, window, stages=None):
    """The JSON the page loader receives: snapshot data with intraday (and, for the review page, sleep
    stages) replaced by the store's."""
    spec = PAGES[page]
    out = dict(data)
    out["intra"] = {k: [{"t": t, "v": v} for t, v in s["points"]] for k, s in window["series"].items()}
    out["intra_window"] = {"start": window["start"], "end": window["end"], "source": "store"}
    if stages is not None:
        out["stages"] = stages
        out["stages_source"] = "store"
    return {"page": page, "data": out, "derived": {k: derived[k] for k in spec["derived"] if k in derived}}


class Pages:
    """Page shells and page data. One instance per app."""

    def __init__(self, proto_dir=PROTO):
        self.proto = Path(proto_dir)
        self.cache = JsonCache()
        self._body = {}  # page -> (etag, bytes)
        self._lock = threading.Lock()

    def payload(self, page, db):
        """(etag, body bytes). The etag covers the snapshot files and the intraday window content."""
        if page not in PAGES:
            raise KeyError(page)
        data, sig_d = self.cache.load(self.proto / PAGES[page]["file"])
        derived, sig_x = self.cache.load(self.proto / DERIVED_FILE)
        anchor = latest_day(db)
        window = intraday_window(db, anchor - dt.timedelta(days=SNAPSHOT_DAYS - 1), anchor + dt.timedelta(days=1),
                                 list(INTRADAY))
        stages = night_stages(db, data.get("nights") or []) if PAGES[page]["stages"] else None
        h = hashlib.sha1(json.dumps([page, sig_d, sig_x, window, stages], separators=(",", ":")).encode())
        etag = '"' + h.hexdigest()[:20] + '"'
        with self._lock:
            hit = self._body.get(page)
        if hit and hit[0] == etag:
            return hit
        body = json.dumps(build_payload(page, data, derived, window, stages), ensure_ascii=False,
                          separators=(",", ":")).encode("utf-8")
        with self._lock:
            self._body[page] = (etag, body)
        return etag, body

    def lwc_path(self):
        p = self.proto / LWC_FILE
        if not p.exists():
            raise SnapshotMissing(f"{LWC_FILE} is not fetched yet; use Refresh")
        return p
