"""Submit an explicitly prepared assistant draft to the local/LAN API and read it back.

    python -m api.log_entry --input PATH.json --base http://127.0.0.1:8765

Input is one event: stable id, kind, timestamp, and a short paraphrase/structured payload.
Never supply a transcript. No automatic conversation scanning and no actual logging on --dry-run.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from .logbook import normalize
from .windows import WindowError


def prepare(body):
    if not isinstance(body, dict) or not body.get("id"):
        raise WindowError("supply a stable event id; reuse it on retries")
    if body.get("source", "assistant") != "assistant" or body.get("status", "inferred") != "inferred":
        raise WindowError("this helper creates only assistant-inferred drafts; confirmation belongs in the sidebar")
    if body.get("revision") is not None:
        raise WindowError("this helper creates drafts only; edit existing entries in the sidebar")
    body = dict(body, source="assistant", status="inferred")
    normalize(body)
    return body


def request_json(base, path, body=None):
    headers = {"Accept": "application/json"}
    data = None
    if body is not None:
        data = json.dumps(body, allow_nan=False).encode("utf-8")
        headers.update({"Content-Type": "application/json", "X-Constellation": "events"})
    request = Request(base + path, data=data, headers=headers)
    with urlopen(request, timeout=15) as response:
        return json.load(response)


def private_origin(base):
    parsed = urlsplit(base)
    if parsed.scheme != "http" or not parsed.hostname or parsed.username or parsed.password or parsed.path not in {"", "/"} or parsed.query or parsed.fragment:
        raise WindowError("base must be an HTTP loopback/LAN API origin, without credentials or path")
    host = parsed.hostname.lower()
    if host not in {"localhost", "constellation.local"}:
        try:
            address = ipaddress.ip_address(host)
        except ValueError:
            raise WindowError("use a loopback or private LAN address, or constellation.local") from None
        private_v4 = (ipaddress.ip_network("10.0.0.0/8"), ipaddress.ip_network("172.16.0.0/12"),
                      ipaddress.ip_network("192.168.0.0/16"))
        if not address.is_loopback and not any(address in net for net in private_v4):
            raise WindowError("health entries cannot be submitted to a public address")
    return base.rstrip("/")


def submit(base, body):
    base = private_origin(base)
    body = prepare(body)
    saved = request_json(base, "/api/events", body)["event"]
    query = {"date": saved["local_date"]}
    while True:
        page = request_json(base, "/api/events?" + urlencode(query))
        actual = next((e for e in page["events"] if e["id"] == saved["id"]), None)
        if actual is not None:
            if actual != saved:
                raise RuntimeError("entry changed during read-back; inspect it in the sidebar")
            return actual
        cursor = page.get("next_cursor")
        if not cursor:
            raise RuntimeError("entry was not found on read-back; inspect before retrying")
        query["cursor"] = cursor


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="private JSON file containing a short event, never a transcript")
    parser.add_argument("--base", default="http://127.0.0.1:8765")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    try:
        body = prepare(json.loads(Path(args.input).read_text(encoding="utf-8")))
        if args.dry_run:
            print(json.dumps({"validated": True, "id": body["id"], "status": "inferred", "written": False}))
        else:
            actual = submit(args.base, body)
            print(json.dumps({"id": actual["id"], "local_date": actual["local_date"],
                              "source": actual["source"], "status": actual["status"], "verified": True}))
    except (WindowError, ValueError, OSError, RuntimeError, HTTPError, URLError) as exc:
        # Do not echo health payloads or HTTP response bodies into shell logs.
        print(f"Entry not verified: {type(exc).__name__}. Inspect the sidebar before retrying.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
