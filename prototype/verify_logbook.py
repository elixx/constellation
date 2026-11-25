"""Browser logbook integration without putting synthetic events into the owner's history.

Real canonical telemetry is read-only. Source events are copied into a fresh disposable DB; all
logbook writes go there. The browser contexts run independently against the same disposable store.
No Garmin API calls, rebuilds, service restarts, or source writes.
"""
import argparse
import datetime as dt
import json
import re
import shutil
import subprocess
import sys
import threading
import time
import uuid
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE.parent))

import uvicorn

import store
from api.app import create_app
from api.log_entry import submit
from api.logbook import KINDS, save_event
from adapters.garmin.transform import event, logbook_merge_pipeline, ET, UTC
from verify_served import free_port


class SandboxDatabase:
    def __init__(self, canonical, sandbox):
        self.observations = canonical.observations
        self.events = sandbox.events
        self.field_defs = sandbox.field_defs


class SandboxClient:
    def __init__(self, mongo, database):
        self.admin = mongo.admin
        self.database = database

    def __getitem__(self, name):
        return self.database


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--existing", action="store_true", help="also run the existing served-page regressions")
    args = parser.parse_args()
    node = shutil.which("node")
    if not node:
        print("Node is required")
        return 2
    client = store.connect()
    name = "constellation_test_browser_" + uuid.uuid4().hex
    sandbox = client[name]
    server = None
    thread = None
    try:
        canonical = client[store.DB_NAME]
        seed = list(canonical.events.find({"kind": {"$in": sorted(KINDS | {"sleep_stage"})}}))
        if seed:
            sandbox.events.insert_many(seed)
        last_day = json.loads((BASE / "constellation-data.json").read_text(encoding="utf-8"))["nights"][-1]["calendar_date"]
        fixture = event("caffeine", dt.datetime.fromisoformat(last_day + "T12:15").replace(tzinfo=ET).astimezone(UTC),
                        {"amount": 2, "sub_type_name": "COFFEE", "behaviour_name": "LBTEST caffeine"},
                        "browser_fixture", {"table": "caffeine", "run": "browser_fixture"}, logbook=True)
        sandbox.events.insert_one(fixture)
        # Match the real custom-field identity constraint.
        sandbox.field_defs.create_index("name", unique=True)
        save_event(sandbox, {"id": "e_cross_context_fixture", "kind": "note", "ts_local": "2026-07-10T12:00",
                             "payload": {"notes": "Sandbox cross-context fixture"}})
        proxy = SandboxClient(client, SandboxDatabase(canonical, sandbox))
        port = free_port()
        server = uvicorn.Server(uvicorn.Config(create_app(client=proxy), host="127.0.0.1", port=port, log_level="warning"))
        thread = threading.Thread(target=server.run, daemon=True)
        thread.start()
        for _ in range(100):
            if server.started:
                break
            time.sleep(0.1)
        if not server.started:
            raise RuntimeError("sandbox API did not start")
        base = f"http://127.0.0.1:{port}"
        draft = submit(base, {"id": "e_assistant_context_fixture", "kind": "symptom", "ts_local": "2026-07-10T12:00",
                              "payload": {"changes": {"spasticity": {"regions": {"legs_feet": "worse"}}},
                                          "notes": "Synthetic assistant test fixture"}})
        assert draft["status"] == "inferred" and sandbox.events.find_one({"_id": draft["id"]})["source"] == "assistant"
        print("assistant helper: POST + API read-back + direct sandbox read-back OK", flush=True)
        checks = [("review", "steps_logbook.mjs", "logbook-review"),
                  ("review", "steps_logbook_cross.mjs", "logbook-review-cross"),
                  ("chart", "steps_logbook_cross.mjs", "logbook-chart-cross")]
        if args.existing:
            checks += [("review", "steps_served_review.mjs", "logbook-regression-review"),
                       ("chart", "steps_served_chart.mjs", "logbook-regression-chart")]
        (BASE / "shots").mkdir(exist_ok=True)
        failures = 0
        for page, steps, prefix in checks:
            command = [node, "verify_page.mjs", f"{base}/constellation-{page}.html", steps, f"shots/{prefix}"]
            result = subprocess.run(command, cwd=BASE, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=300)
            out = result.stdout + result.stderr
            print(f"== {page}: {steps}\n{out}", flush=True)
            errors = re.search(r"--- page errors: (\d+)", out)
            if result.returncode or not errors or int(errors.group(1)):
                failures += 1
            if steps == "steps_logbook.mjs" and result.returncode == 0:
                incoming = dict(fixture, payload=dict(fixture["payload"], amount=4))
                sandbox.events.update_one({"_id": fixture["_id"]}, logbook_merge_pipeline(incoming), upsert=True)
                actual = sandbox.events.find_one({"_id": fixture["_id"]})
                assert actual["payload"]["amount"] == 3
                assert actual["payload"]["garmin_original"]["amount"] == 2
                assert actual["payload"]["garmin_latest"]["amount"] == 4
                print("browser Garmin edit survived real adapter resync; original + latest retained OK", flush=True)
        print("sandbox browser integration:", "FAILED" if failures else "OK", flush=True)
        return int(bool(failures))
    finally:
        if server:
            server.should_exit = True
        if thread is not None:
            thread.join(timeout=10)
        client.drop_database(name)
        client.close()
        print("disposable logbook database removed; production history untouched", flush=True)


if __name__ == "__main__":
    raise SystemExit(main())
