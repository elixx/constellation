#!/usr/bin/env python3
"""Local launcher: serves both pages and runs refresh.py when a page's Refresh button asks.

    python3 serve.py [--host 0.0.0.0] [--port 8765] [--open]

Binds to 0.0.0.0 by default (use --host 127.0.0.1 for a loopback-only dev server).
Requests must carry an allowed Host header (blocks DNS rebinding): 127.0.0.1/localhost/
constellation.local plus any comma-separated names in CONSTELLATION_ALLOWED_HOSTS (the
docker-compose sets it to the host LAN IP so phones can use the IP form directly), and
POST /api/refresh needs the X-Constellation header (a cross-site page can't send it
without a CORS preflight, which this server never grants).
"""
import argparse
import importlib
import json
import os
import socket
import sys
import threading
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import refresh

PAGES = ("constellation-review.html", "constellation-chart.html")
DEFAULT_PORT = int(os.environ.get("CONSTELLATION_PORT", "8765"))
DEFAULT_HOST = os.environ.get("CONSTELLATION_HOST", "0.0.0.0")

# Host-header allowlist (DNS-rebinding guard). Extra names/IPs via comma-separated
# CONSTELLATION_ALLOWED_HOSTS — docker-compose sets the host LAN IP so phones that
# resolve mDNS poorly can use the IP form directly.
_EXTRA_HOSTS = tuple(h.strip().lower() for h in os.environ.get("CONSTELLATION_ALLOWED_HOSTS", "").split(",") if h.strip())
ALLOWED_HOSTS = ("127.0.0.1", "localhost", "constellation.local") + _EXTRA_HOSTS

_lock = threading.Lock()
_status = {"run": 0, "state": "idle", "index": 0, "total": 0, "step": None,
           "started_at": None, "finished_at": None, "error": None, "log": []}


def _now():
    return datetime.now().isoformat(timespec="seconds")


def start_refresh():
    """Start a background rebuild. Returns (run_id, started); started is False if one is already running."""
    with _lock:
        if _status["state"] == "running":
            return _status["run"], False
        _status.update(run=_status["run"] + 1, state="running", index=0, total=0, step=None,
                       started_at=_now(), finished_at=None, error=None, log=[])
        run_id = _status["run"]

    def log(line):
        print(line, flush=True)
        with _lock:
            _status["log"] = (_status["log"] + [line])[-200:]

    def on_step(i, n, name):
        with _lock:
            _status.update(index=i, total=n, step=name)

    def work():
        try:
            # Re-read refresh.py on every run: under the docker bind mount the tree can change
            # beneath a long-running server, and a stale step list calls scripts that are gone.
            importlib.reload(refresh).refresh(verify=False, log=log, on_step=on_step)
            state, err = "ok", None
        except refresh.RefreshError as e:
            state, err = "error", f"{e.step}: {e.detail}"
        except Exception as e:  # keep the server alive and report it
            state, err = "error", f"{type(e).__name__}: {e}"
        if err:
            log("FAILED " + err)
        with _lock:
            _status.update(state=state, error=err, finished_at=_now())

    threading.Thread(target=work, daemon=True).start()
    return run_id, True


class Handler(BaseHTTPRequestHandler):
    server_version = "constellation"

    def _host_ok(self):
        host = (self.headers.get("Host") or "").lower()
        port = self.server.server_address[1]
        return host in tuple(f"{h}:{port}" for h in ALLOWED_HOSTS)

    def _send(self, code, body=b"", ctype="text/plain; charset=utf-8", extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, code, obj):
        self._send(code, json.dumps(obj).encode(), "application/json")

    def do_GET(self):
        if not self._host_ok():
            return self._send(403, b"forbidden host\n")
        path = self.path.split("?", 1)[0]
        port = self.server.server_address[1]
        if self.headers.get("Host", "").lower().startswith("localhost:"):
            # One origin only: localStorage (logged events) is per origin.
            return self._send(308, extra={"Location": f"http://constellation.local:{port}{self.path}"})
        if path in ("/", "/index.html"):
            return self._send(302, extra={"Location": "/" + PAGES[0]})
        if path == "/favicon.ico":
            return self._send(204)
        if path == "/api/status":
            with _lock:
                return self._json(200, dict(_status))
        name = path.lstrip("/")
        if name in PAGES:
            f = refresh.BASE / name
            if f.exists():
                return self._send(200, f.read_bytes(), "text/html; charset=utf-8")
            start_refresh()
            return self._send(503, b"<!doctype html><meta http-equiv=refresh content=5><title>Building</title>"
                                   b"<p style='font:14px sans-serif'>Building the page from the sources; this reloads every 5 s.</p>",
                              "text/html; charset=utf-8")
        return self._send(404, b"not found\n")

    do_HEAD = do_GET

    def do_POST(self):
        port = self.server.server_address[1]
        origin = self.headers.get("Origin")
        allowed_origins = tuple(f"http://{h}:{port}" for h in ALLOWED_HOSTS)
        if not self._host_ok() or (origin and origin not in allowed_origins):
            return self._send(403, b"forbidden\n")
        if self.path != "/api/refresh":
            return self._send(404, b"not found\n")
        if self.headers.get("X-Constellation") != "refresh":
            return self._send(403, b"missing X-Constellation header\n")
        run_id, started = start_refresh()
        self._json(202 if started else 409, {"run": run_id, "started": started})

    def log_message(self, format, *args):  # noqa: A002 (base-class name)
        if not self.path.startswith("/api/status"):
            sys.stderr.write("%s %s\n" % (self.log_date_time_string(), format % args))


class Server(ThreadingHTTPServer):
    # HTTPServer sets SO_REUSEADDR, which on Windows lets a second server bind a port that is
    # already in use. Bind exclusively so a second launch fails over to "already running".
    allow_reuse_address = sys.platform != "win32"
    daemon_threads = True

    def server_bind(self):
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def main():
    ap = argparse.ArgumentParser(description="Serve the Constellation prototype.")
    ap.add_argument("--host", default=DEFAULT_HOST, help=f"bind address (default {DEFAULT_HOST}; use 127.0.0.1 for loopback-only)")
    ap.add_argument("--port", type=int, default=DEFAULT_PORT)
    ap.add_argument("--open", action="store_true", help="open the review page in the default browser")
    args = ap.parse_args()
    url = f"http://127.0.0.1:{args.port}/{PAGES[0]}"
    try:
        httpd = Server((args.host, args.port), Handler)
    except OSError:
        with socket.socket() as s:
            in_use = s.connect_ex(("127.0.0.1", args.port)) == 0
        if not in_use:
            raise
        print(f"Port {args.port} is already serving; assuming Constellation is running: {url}")
        if args.open:
            webbrowser.open(url)
        return
    if not all((refresh.BASE / p).exists() for p in PAGES):
        print("Pages not built yet; building now.")
        start_refresh()
    print(f"Constellation at http://{args.host}:{args.port}/{PAGES[0]}  (Ctrl+C to stop)", flush=True)
    if args.open:
        webbrowser.open(url)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()


if __name__ == "__main__":
    main()
