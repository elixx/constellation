"""The pages' Refresh job, served by the API. Ported from prototype/serve.py, same status shape.

A run reloads the canonical store from the Garmin warehouse (idempotent upserts), then rebuilds the
cached snapshot with prototype/refresh.py: exports, derived statistics, and the static pages. The
served pages read the rebuilt files on their next load. One run at a time.
"""
from __future__ import annotations

import os
import subprocess
import sys
import threading
from datetime import datetime

from .pages import ROOT, proto_module


def _now():
    return datetime.now().isoformat(timespec="seconds")


class RefreshJob:
    def __init__(self, root=ROOT):
        self.root = root
        self._lock = threading.Lock()
        self._status = {"run": 0, "state": "idle", "index": 0, "total": 0, "step": None,
                        "started_at": None, "finished_at": None, "error": None, "log": []}

    def status(self):
        with self._lock:
            return dict(self._status, log=list(self._status["log"]))

    def _log(self, line):
        print(line, flush=True)
        with self._lock:
            self._status["log"] = (self._status["log"] + [line])[-200:]

    def _store_load(self, refresh):
        def step(log):
            env = dict(os.environ, PYTHONIOENCODING="utf-8", PYTHONUTF8="1")
            p = subprocess.run([sys.executable, "-m", "adapters.garmin.load"], cwd=self.root, env=env,
                               capture_output=True, text=True, encoding="utf-8", errors="replace")
            for line in (p.stdout + p.stderr).splitlines():
                if line.strip():
                    log("  " + line)
            if p.returncode:
                raise refresh.RefreshError("store load", f"exit {p.returncode}")
        return step

    def plan(self):
        # Re-read refresh.py on every run: under the docker bind mount the tree can change beneath a
        # long-running server (the same reason serve.py reloads it).
        refresh = proto_module("refresh", fresh=True)
        return refresh, [("store load", self._store_load(refresh))] + refresh.plan(verify=False)

    def start(self):
        """Start a run. Returns (run id, started); started is False when a run is already going."""
        with self._lock:
            if self._status["state"] == "running":
                return self._status["run"], False
            self._status.update(run=self._status["run"] + 1, state="running", index=0, total=0, step=None,
                                started_at=_now(), finished_at=None, error=None, log=[])
            run_id = self._status["run"]
        threading.Thread(target=self._work, daemon=True).start()
        return run_id, True

    def _work(self):
        state, err = "ok", None
        try:
            refresh, steps = self.plan()
            for i, (name, fn) in enumerate(steps, 1):
                with self._lock:
                    self._status.update(index=i, total=len(steps), step=name)
                self._log(f"[{i}/{len(steps)}] {name}")
                try:
                    fn(self._log)
                except refresh.RefreshError as e:
                    state, err = "error", f"{e.step}: {e.detail}"
                    break
        except Exception as e:  # keep the server alive and report it
            state, err = "error", f"{type(e).__name__}: {e}"
        if err:
            self._log("FAILED " + err)
        with self._lock:
            self._status.update(state=state, error=err, finished_at=_now())
