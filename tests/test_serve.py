"""Tests for the serve.py HTTP surface against a real server on an ephemeral port.

Covers the security-relevant routing: Host-header allowlist (DNS-rebinding
guard), the single-origin localhost redirect, the X-Constellation CSRF gate on
POST /api/refresh, and the plain routing/status endpoints. No databases are
needed — the refresh happy path is intentionally not triggered here (it would
run the full export chain); container startup is covered by the CI smoke job.
"""
import http.client
import importlib
import json
import os
import sys
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "prototype"))

import serve  # noqa: E402


class ServeHarness(unittest.TestCase):
    def setUp(self):
        self.httpd = serve.Server(("127.0.0.1", 0), serve.Handler)
        self.port = self.httpd.server_address[1]
        t = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        t.start()
        self.thread = t

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.thread.join(timeout=5)

    def request(self, method, path, host=None, headers=None):
        """Send a request with an explicit Host header; return (status, headers, body)."""
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        conn.putrequest(method, path, skip_host=True, skip_accept_encoding=True)
        conn.putheader("Host", host if host is not None else f"127.0.0.1:{self.port}")
        for k, v in (headers or {}).items():
            conn.putheader(k, v)
        conn.endheaders()
        resp = conn.getresponse()
        body = resp.read()
        out = (resp.status, {k.lower(): v for k, v in resp.getheaders()}, body)
        conn.close()
        return out


class TestHostAllowlist(ServeHarness):
    def test_status_ok_with_allowed_host(self):
        status, _, body = self.request("GET", "/api/status")
        self.assertEqual(status, 200)
        data = json.loads(body)
        for key in ("run", "state", "index", "total"):
            self.assertIn(key, data)

    def test_foreign_host_rejected(self):
        status, _, body = self.request("GET", "/api/status", host=f"evil.example:{self.port}")
        self.assertEqual(status, 403)
        self.assertIn(b"forbidden", body)

    def test_host_without_port_rejected(self):
        # The allowlist matches host:port exactly; a bare IP must not pass.
        status, _, _ = self.request("GET", "/api/status", host="127.0.0.1")
        self.assertEqual(status, 403)

    def test_extra_hosts_from_env(self):
        os.environ["CONSTELLATION_ALLOWED_HOSTS"] = "10.9.8.7, Example.COM "
        try:
            importlib.reload(serve)
            self.assertIn("10.9.8.7", serve.ALLOWED_HOSTS)
            self.assertIn("example.com", serve.ALLOWED_HOSTS)  # trimmed + lowered
        finally:
            del os.environ["CONSTELLATION_ALLOWED_HOSTS"]
            importlib.reload(serve)
        self.assertNotIn("10.9.8.7", serve.ALLOWED_HOSTS)


class TestRouting(ServeHarness):
    def test_root_redirects_to_review_page(self):
        status, headers, _ = self.request("GET", "/")
        self.assertEqual(status, 302)
        self.assertEqual(headers["location"], "/constellation-review.html")

    def test_localhost_redirects_to_single_origin(self):
        # One origin only (localStorage is per origin): localhost -> constellation.local.
        status, headers, _ = self.request("GET", "/", host=f"localhost:{self.port}")
        self.assertEqual(status, 308)
        self.assertEqual(headers["location"], f"http://constellation.local:{self.port}/")

    def test_favicon_no_content(self):
        status, _, body = self.request("GET", "/favicon.ico")
        self.assertEqual(status, 204)
        self.assertEqual(body, b"")

    def test_unknown_path_404(self):
        status, _, _ = self.request("GET", "/definitely/not/here")
        self.assertEqual(status, 404)

    def test_head_status_no_body(self):
        status, _, body = self.request("HEAD", "/api/status")
        self.assertEqual(status, 200)
        self.assertEqual(body, b"")


class TestRefreshGate(ServeHarness):
    def test_post_refresh_requires_header(self):
        status, _, body = self.request("POST", "/api/refresh")
        self.assertEqual(status, 403)
        self.assertIn(b"X-Constellation", body)

    def test_post_refresh_rejects_foreign_origin(self):
        status, _, _ = self.request(
            "POST", "/api/refresh",
            headers={"Origin": f"http://evil.example:{self.port}", "X-Constellation": "refresh"},
        )
        self.assertEqual(status, 403)

    def test_post_unknown_path_404(self):
        status, _, _ = self.request("POST", "/api/nope")
        self.assertEqual(status, 404)


class TestRefreshReloadsPipeline(unittest.TestCase):
    """A long-running server must pick up refresh.py changes (docker bind mount)."""

    def test_each_run_reloads_refresh_module(self):
        from unittest import mock
        saved = dict(serve._status)
        self.addCleanup(lambda: (serve._status.clear(), serve._status.update(saved)))
        calls = []
        fake = mock.Mock()
        fake.refresh.side_effect = lambda **kw: calls.append(kw)
        with mock.patch.object(serve.importlib, "reload", return_value=fake) as reload:
            run_id, started = serve.start_refresh()
            self.assertTrue(started)
            for _ in range(100):
                with serve._lock:
                    if serve._status["state"] != "running":
                        break
                threading.Event().wait(0.02)
        reload.assert_called_once_with(serve.refresh)
        self.assertEqual(len(calls), 1)
        self.assertEqual(serve._status["state"], "ok")
        self.assertEqual(serve._status["run"], run_id)


if __name__ == "__main__":
    unittest.main()
