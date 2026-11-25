"""AI analyst endpoints: routing, request guards and caching. No store, no model, no network.

The contract is docs/analyst.md. Until a stream lands its part, the endpoints answer 501 with
code "not_implemented"; each stream replaces the matching stub test with real behaviour tests.
"""
import json
import re
import threading
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import pymongo
from fastapi.testclient import TestClient

from api.app import create_app
from api.analyst.providers import CONFIG_ENV

from tests.test_analyst_adapters import (FAKE_KEY, KEY_ENV, FakeProviderHandler, QuietServer,
                                         closed_port_url, reset_fake)

ROOT = Path(__file__).resolve().parents[1]
UNREACHABLE = pymongo.MongoClient("mongodb://127.0.0.1:9/?directConnection=true",
                                  serverSelectionTimeoutMS=200, tz_aware=True)
HEADERS = {"host": "127.0.0.1:8766", "X-Constellation": "analyst"}
ASK = {"mode": "explain", "provider": "local", "model": "qwen3.8:latest", "question": "What is a robust z?",
       "history": []}


def client(analyst_registry=None):
    return TestClient(create_app(client=UNREACHABLE, allowed_hosts=["lan-box.example"],
                                 analyst_registry=analyst_registry))


# Never load a real config/analyst-providers.json from the checkout (it would contact real providers);
# tests that need a config point CONFIG_ENV at a temporary file themselves.
_NO_CONFIG = patch.dict("os.environ", {CONFIG_ENV: str(ROOT / "config" / "no-such-analyst-config.json")})


def setUpModule():
    _NO_CONFIG.start()


def tearDownModule():
    _NO_CONFIG.stop()


class AskGuardTests(unittest.TestCase):
    """POST /api/analyst/ask has the same guards as Refresh, and they run before anything else."""

    def test_foreign_host_is_refused(self):
        r = client().post("/api/analyst/ask", json=ASK, headers=dict(HEADERS, host="attacker.example"))
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json(), {"detail": "host not allowed"})

    def test_missing_header_is_refused(self):
        r = client().post("/api/analyst/ask", json=ASK, headers={"host": "127.0.0.1:8766"})
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["detail"], "missing X-Constellation header")

    def test_wrong_header_value_is_refused(self):
        r = client().post("/api/analyst/ask", json=ASK, headers=dict(HEADERS, **{"X-Constellation": "refresh"}))
        self.assertEqual(r.status_code, 403)

    def test_cross_site_origin_is_refused(self):
        r = client().post("/api/analyst/ask", json=ASK, headers=dict(HEADERS, origin="http://attacker.example"))
        self.assertEqual(r.status_code, 403)
        self.assertEqual(r.json()["detail"], "cross-origin request")

    def test_same_origin_with_header_passes_the_guard(self):
        r = client().post("/api/analyst/ask", json=ASK, headers=dict(HEADERS, origin="http://127.0.0.1:8766"))
        self.assertNotEqual(r.status_code, 403)

    def test_get_is_not_an_ask(self):
        r = client().get("/api/analyst/ask", headers=HEADERS)
        self.assertEqual(r.status_code, 405)


class UnconfiguredTests(unittest.TestCase):
    """With no provider config the analyst is disabled; tests/test_analyst_ask.py covers the endpoint."""

    def test_ask_without_config_is_disabled(self):
        with patch.dict("os.environ", {CONFIG_ENV: str(ROOT / "config" / "no-such-file.json")}):
            r = client().post("/api/analyst/ask", json=ASK, headers=HEADERS)
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["code"], "disabled")


class ProvidersEndpointTests(unittest.TestCase):
    """GET /api/analyst/providers serves the registry's public view (stream A)."""

    def test_injected_registry_is_served_verbatim(self):
        body = {"enabled": True, "default": {"provider": "x", "model": "m"},
                "providers": [{"id": "x", "label": "X", "local": False, "default_model": None,
                               "status": "ok", "models": ["m"]}]}

        class Stub:
            def public(self):
                return body

        r = client(analyst_registry=Stub()).get("/api/analyst/providers", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), body)

    @classmethod
    def setUpClass(cls):
        reset_fake()
        cls.server = QuietServer(("127.0.0.1", 0), FakeProviderHandler)
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        reset_fake()
        FakeProviderHandler.tags = [{"name": "gemma4:31b", "digest": "dg"},
                                    {"name": "qwen3.8:latest", "digest": "dq"}]
        FakeProviderHandler.show = {"gemma4:31b": ["completion"], "qwen3.8:latest": ["completion"]}

    def test_documented_body_two_providers_one_unreachable(self):
        config = {
            "default": {"provider": "local", "model": "qwen3.8:latest"},
            "providers": [
                {"id": "local", "label": "Local (this machine)", "kind": "ollama", "base_url": self.base,
                 "local": True, "default_model": "qwen3.8:latest",
                 "options": {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"}},
                {"id": "lan", "label": "LAN host", "kind": "ollama",
                 "base_url": closed_port_url(), "local": True,
                 "options": {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"}}]}
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "analyst-providers.json"
        path.write_text(json.dumps(config), encoding="utf-8")
        with patch.dict("os.environ", {CONFIG_ENV: str(path)}):
            r = client().get("/api/analyst/providers", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {
            "enabled": True,
            "default": {"provider": "local", "model": "qwen3.8:latest"},
            "providers": [
                {"id": "local", "label": "Local (this machine)", "local": True,
                 "default_model": "qwen3.8:latest", "status": "ok",
                 "models": ["gemma4:31b", "qwen3.8:latest"]},
                {"id": "lan", "label": "LAN host", "local": True, "default_model": None,
                 "status": "unreachable", "models": []}]})

    def test_no_config_file_is_disabled(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        missing = Path(tmp.name) / "absent.json"
        with patch.dict("os.environ", {CONFIG_ENV: str(missing)}):
            r = client().get("/api/analyst/providers", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(r.json(), {"enabled": False, "default": None, "providers": []})

    def test_malformed_config_is_503_disabled_without_echoing_it(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "analyst-providers.json"
        path.write_text('{"providers": [{"id": "x", "label": "L", "kind": "grpc", '
                        '"base_url": "http://10.9.9.9:1/marker", "local": true}]}', encoding="utf-8")
        with patch.dict("os.environ", {CONFIG_ENV: str(path)}):
            r = client().get("/api/analyst/providers", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["code"], "disabled")
        self.assertEqual(r.json()["detail"], "The analyst's provider config can't be read.")
        self.assertNotIn("10.9.9.9", r.text)
        self.assertNotIn("marker", r.text)

    def test_key_env_name_and_url_never_in_the_response(self):
        FakeProviderHandler.openai_models = ["gpt-fake"]
        config = {"providers": [
            {"id": "cloud", "label": "Cloud", "kind": "openai", "base_url": self.base,
             "api_key_env": KEY_ENV, "local": False, "default_model": "gpt-fake"}]}
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        path = Path(tmp.name) / "analyst-providers.json"
        path.write_text(json.dumps(config), encoding="utf-8")
        with patch.dict("os.environ", {CONFIG_ENV: str(path), KEY_ENV: FAKE_KEY}):
            r = client().get("/api/analyst/providers", headers={"host": "127.0.0.1"})
        self.assertEqual(r.status_code, 200)
        blob = r.text
        for needle in (FAKE_KEY, KEY_ENV, "openai", self.base, "127.0.0.1", "/v1"):
            self.assertNotIn(needle, blob)
        self.assertEqual(r.json()["providers"][0]["models"], ["gpt-fake"])


class CachingTests(unittest.TestCase):
    def test_analyst_responses_are_never_cached(self):
        for r in (client().get("/api/analyst/providers", headers={"host": "127.0.0.1"}),
                  client().post("/api/analyst/ask", json=ASK, headers=HEADERS)):
            self.assertEqual(r.headers.get("cache-control"), "no-store")


class ExampleConfigTests(unittest.TestCase):
    """The committed example is the documented shape; it carries env var NAMES, never key values."""

    def setUp(self):
        self.path = ROOT / "config" / "analyst-providers.example.json"
        self.cfg = json.loads(self.path.read_text(encoding="utf-8"))

    def test_default_is_local_qwen(self):
        self.assertEqual(self.cfg["default"], {"provider": "local", "model": "qwen3.8:latest"})

    def test_models_stay_loaded_three_hours(self):
        # A cold start reads ~20k tokens of docs (about 80 s on the local model host).
        for p in self.cfg["providers"]:
            self.assertEqual(p["options"]["keep_alive"], "3h", p["id"])

    def test_providers_have_the_documented_fields(self):
        ids = [p["id"] for p in self.cfg["providers"]]
        self.assertEqual(ids[:2], ["local", "lan"])
        for p in self.cfg["providers"]:
            self.assertIn(p["kind"], ("ollama", "openai"))
            self.assertRegex(p["base_url"], r"^https?://")
            self.assertIsInstance(p["local"], bool)
            for key in p:
                self.assertIn(key, {"id", "label", "kind", "base_url", "api_key_env", "local", "default_model",
                                    "options", "models"})

    def test_no_secret_values(self):
        text = self.path.read_text(encoding="utf-8")
        self.assertNotRegex(text, re.compile(r'"(api_key|key|token|password|secret)"\s*:', re.I))
        for p in self.cfg["providers"]:
            if "api_key_env" in p:
                self.assertRegex(p["api_key_env"], r"^[A-Z][A-Z0-9_]*$")

    def test_real_config_is_git_ignored(self):
        self.assertIn("config/analyst-providers.json", (ROOT / ".gitignore").read_text(encoding="utf-8"))


class ReviewPageWiringTests(unittest.TestCase):
    def test_review_page_loads_the_panel_and_has_its_mount(self):
        html = (ROOT / "prototype" / "review" / "index.html").read_text(encoding="utf-8")
        self.assertIn('<link rel="stylesheet" href="analyst_panel.css" />', html)
        self.assertIn('<script src="analyst_panel.js"></script>', html)
        self.assertRegex(html, r'<button type="button" id="btnAnalyst"[^>]*aria-controls="analyst"')
        self.assertRegex(html, r'<aside class="analyst" id="analyst"[^>]*hidden')


if __name__ == "__main__":
    unittest.main()
