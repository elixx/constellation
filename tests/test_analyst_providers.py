"""Provider registry tests (stream A): config validation, public view, resolve, reload.

All provider HTTP goes to the fake server from tests.test_analyst_adapters on 127.0.0.1, or to a
port where nothing listens. Config files are written to a temp directory per test.
"""
import json
import os
import threading
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from api.analyst.adapters import OllamaAdapter, Provider
from api.analyst.errors import AnalystError
from api.analyst.providers import CONFIG_ENV, Registry

from tests.test_analyst_adapters import (FAKE_KEY, KEY_ENV, FakeProviderHandler, QuietServer,
                                         closed_port_url, reset_fake)

ROOT = Path(__file__).resolve().parents[1]
BAD_CONFIG_MESSAGE = "The analyst's provider config can't be read."
DISABLED_BODY = {"enabled": False, "default": None, "providers": []}


def write_config(directory, obj, mtime=None):
    path = Path(directory) / "analyst-providers.json"
    path.write_text(json.dumps(obj), encoding="utf-8")
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


def local_config(base_url, **extra):
    provider = {"id": "local", "label": "Local (this machine)", "kind": "ollama", "base_url": base_url,
                "local": True, "default_model": "qwen3.8:latest",
                "options": {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"}}
    provider.update(extra)
    return {"default": {"provider": "local", "model": "qwen3.8:latest"}, "providers": [provider]}


class FakeServerCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = QuietServer(("127.0.0.1", 0), FakeProviderHandler)
        cls.base = f"http://127.0.0.1:{cls.server.server_address[1]}"
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()

    def setUp(self):
        if not hasattr(self, "tmp"):
            self.tmp = TemporaryDirectory()
            self.addCleanup(self.tmp.cleanup)
        reset_fake()
        FakeProviderHandler.tags = [{"name": "gemma4:31b", "digest": "dg"},
                                    {"name": "qwen3.8:latest", "digest": "dq"}]
        FakeProviderHandler.show = {"gemma4:31b": ["completion"], "qwen3.8:latest": ["completion"]}

    def hits(self, path):
        return [h for h in FakeProviderHandler.hits if h[1] == path]


class LoadTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def test_missing_file_is_an_empty_disabled_registry(self):
        reg = Registry.load(Path(self.tmp.name) / "nope.json")
        self.assertFalse(reg.enabled)
        self.assertEqual(reg.public(), DISABLED_BODY)

    def test_env_var_names_the_file(self):
        path = write_config(self.tmp.name, local_config("http://127.0.0.1:9"))
        reg = Registry.load(env={CONFIG_ENV: str(path)})
        self.assertTrue(reg.enabled)

    def test_minimal_config_without_default_loads(self):
        path = write_config(self.tmp.name, {"providers": [
            {"id": "local", "label": "Local", "kind": "ollama", "base_url": "http://127.0.0.1:9",
             "local": True}]})
        reg = Registry.load(path)
        self.assertTrue(reg.enabled)
        self.assertIsNone(reg.public()["default"])

    def test_committed_example_validates(self):
        reg = Registry.load(ROOT / "config" / "analyst-providers.example.json")
        self.assertTrue(reg.enabled)
        self.assertEqual([p["id"] for p in reg.public()["providers"]], ["local", "lan"])

    def assert_bad(self, obj_or_text):
        if isinstance(obj_or_text, str):
            path = Path(self.tmp.name) / "cfg.json"
            path.write_text(obj_or_text, encoding="utf-8")
        else:
            path = write_config(self.tmp.name, obj_or_text)
        with self.subTest(config=path.name):
            with self.assertRaises(AnalystError) as cm:
                Registry.load(path)
            self.assertEqual(cm.exception.status, 503)
            self.assertEqual(cm.exception.code, "disabled")
            self.assertEqual(cm.exception.detail, BAD_CONFIG_MESSAGE)

    def test_malformed_files_are_refused_without_echoing_them(self):
        local = local_config("http://127.0.0.1:9")
        secret = {"id": "local", "label": "L", "kind": "ollama", "base_url": "http://10.9.9.9:1/marker",
                  "local": True}
        cases = [
            "{not json",
            ["a", "list"],
            {"providers": [], "extra": 1},
            {"providers": {}},
            {"providers": ["local"]},
            dict(local, providers=[dict(secret, extra=1)]),
            dict(local, providers=[{k: v for k, v in secret.items() if k != "local"}]),
            dict(local, providers=[dict(secret, id="UPPER")]),
            dict(local, providers=[dict(secret, id="e" * 33)]),
            dict(local, providers=[secret, dict(secret, label="Two")]),
            dict(local, providers=[dict(secret, kind="grpc")]),
            dict(local, providers=[dict(secret, base_url="ftp://10.9.9.9")]),
            dict(local, providers=[dict(secret, base_url="http://")]),
            dict(local, providers=[dict(secret, base_url="http://user:pass@10.9.9.9")]),
            dict(local, providers=[dict(secret, local="yes")]),
            dict(local, providers=[dict(secret, api_key_env="lower")]),
            dict(local, providers=[dict(secret, api_key_env="1BAD")]),
            dict(local, providers=[dict(secret, options={"top_k": 5})]),
            dict(local, providers=[dict(secret, options={"num_predict": "512"})]),
            dict(local, providers=[dict(secret, options={"num_predict": True})]),
            dict(local, providers=[dict(secret, models={"m": "nope"})]),
            dict(local, providers=[dict(secret, models={"m": {"top_k": 1}})]),
            dict(local, default={"provider": "ghost", "model": "m"}),
            dict(local, default={"provider": "local"}),
            dict(local, default={"provider": "local", "model": "m", "extra": 1}),
        ]
        for case in cases:
            self.assert_bad(case)
        # and the failure never echoed the file's contents back
        with self.assertRaises(AnalystError) as cm:
            Registry.load(write_config(self.tmp.name, {"providers": [dict(secret, kind="grpc")]}))
        self.assertNotIn("10.9.9.9", cm.exception.detail)

    def test_num_predict_is_capped_not_rejected(self):
        path = write_config(self.tmp.name, local_config("http://127.0.0.1:9", options={
            "num_ctx": 8192, "num_predict": 99999}))
        reg = Registry.load(path)
        local = reg.public()["providers"][0]
        self.assertTrue(reg.enabled and local["id"] == "local")
        reg._model_cache["local"] = [time.monotonic(), ["m"]]  # reach resolve without a server
        self.assertEqual(reg.resolve("local", "m").options["num_predict"], 2048)


class PublicTests(FakeServerCase):
    def test_documented_body_two_providers_one_unreachable(self):
        path = write_config(self.tmp.name, {
            "default": {"provider": "local", "model": "qwen3.8:latest"},
            "providers": [
                {"id": "local", "label": "Local (this machine)", "kind": "ollama", "base_url": self.base,
                 "local": True, "default_model": "qwen3.8:latest",
                 "options": {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"}},
                {"id": "lan", "label": "LAN host", "kind": "ollama",
                 "base_url": closed_port_url(), "local": True,
                 "options": {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"}}]})
        self.assertEqual(Registry.load(path).public(), {
            "enabled": True,
            "default": {"provider": "local", "model": "qwen3.8:latest"},
            "providers": [
                {"id": "local", "label": "Local (this machine)", "local": True,
                 "default_model": "qwen3.8:latest", "status": "ok",
                 "models": ["gemma4:31b", "qwen3.8:latest"]},
                {"id": "lan", "label": "LAN host", "local": True, "default_model": None,
                 "status": "unreachable", "models": []}]})

    def test_embedding_only_models_are_hidden(self):
        FakeProviderHandler.tags = [{"name": "qwen3.8:latest", "digest": "dq"},
                                    {"name": "bge-m3:latest", "digest": "db"}]
        FakeProviderHandler.show["bge-m3:latest"] = ["embedding"]
        path = write_config(self.tmp.name, local_config(self.base))
        body = Registry.load(path).public()
        self.assertEqual(body["providers"][0]["models"], ["qwen3.8:latest"])

    def test_live_model_lists_are_cached_sixty_seconds(self):
        path = write_config(self.tmp.name, local_config(self.base))
        reg = Registry.load(path)
        reg.public()
        reg.public()
        self.assertEqual(len(self.hits("/api/tags")), 1)
        reg._model_cache["local"][0] = time.monotonic() - 61  # age the entry past its TTL
        reg.public()
        self.assertEqual(len(self.hits("/api/tags")), 2)

    def test_public_never_leaks_urls_kinds_env_names_or_keys(self):
        with patch.dict("os.environ", {KEY_ENV: FAKE_KEY}):
            FakeProviderHandler.openai_models = ["gpt-fake"]
            path = write_config(self.tmp.name, {"providers": [
                {"id": "cloud", "label": "Cloud", "kind": "openai", "base_url": self.base,
                 "api_key_env": KEY_ENV, "local": False, "default_model": "gpt-fake"}]})
            blob = json.dumps(Registry.load(path).public())
        for needle in (FAKE_KEY, KEY_ENV, "openai", self.base, "127.0.0.1", "/v1", "api_key"):
            self.assertNotIn(needle, blob)


class ResolveTests(FakeServerCase):
    def setUp(self):
        super().setUp()
        config = local_config(self.base, models={"qwen3.8:latest": {"num_predict": 512}})
        self.reg = Registry.load(write_config(self.tmp.name, config))

    def test_resolves_to_adapter_with_merged_options(self):
        r = self.reg.resolve("local", "qwen3.8:latest")
        self.assertEqual(r.provider_id, "local")
        self.assertEqual(r.model, "qwen3.8:latest")
        self.assertIsInstance(r.adapter, OllamaAdapter)
        self.assertEqual(r.options, {"num_ctx": 32768, "num_predict": 512, "keep_alive": "10m"})

    def test_model_without_override_keeps_provider_options(self):
        r = self.reg.resolve("local", "gemma4:31b")
        self.assertEqual(r.options, {"num_ctx": 32768, "num_predict": 1536, "keep_alive": "10m"})

    def test_unconfigured_provider_is_refused_without_contacting_anything(self):
        for bad in ("nope", "http://169.254.169.254/latest/meta-data", "", None, 7):
            with self.subTest(provider=bad):
                with self.assertRaises(AnalystError) as cm:
                    self.reg.resolve(bad, "qwen3.8:latest")
                self.assertEqual((cm.exception.status, cm.exception.code), (400, "unknown_provider"))
        self.assertEqual(FakeProviderHandler.hits, [], "no URL from a request may ever be dialled")

    def test_model_the_provider_doesnt_offer_is_refused(self):
        with self.assertRaises(AnalystError) as cm:
            self.reg.resolve("local", "http://169.254.169.254:11434/api/tags")
        self.assertEqual((cm.exception.status, cm.exception.code), (400, "unknown_model"))

    def test_unreachable_provider_is_provider_error(self):
        path = write_config(self.tmp.name, local_config(closed_port_url()))
        with self.assertRaises(AnalystError) as cm:
            Registry.load(path).resolve("local", "qwen3.8:latest")
        self.assertEqual((cm.exception.status, cm.exception.code), (502, "provider_error"))


class ReloadTests(FakeServerCase):
    def test_edit_needs_no_restart(self):
        path = write_config(self.tmp.name, local_config(self.base), mtime=1000)
        reg = Registry.load(path)
        self.assertEqual([p["id"] for p in reg.public()["providers"]], ["local"])
        write_config(self.tmp.name, {"providers": [
            {"id": "lan", "label": "LAN host", "kind": "ollama", "base_url": self.base,
             "local": True}]}, mtime=2000)
        self.assertEqual([p["id"] for p in reg.public()["providers"]], ["lan"])

    def test_removed_file_disables_the_analyst(self):
        path = write_config(self.tmp.name, local_config(self.base), mtime=1000)
        reg = Registry.load(path)
        os.remove(path)
        self.assertEqual(reg.public(), DISABLED_BODY)

    def test_file_that_becomes_unreadable_is_503_disabled(self):
        path = write_config(self.tmp.name, local_config(self.base), mtime=1000)
        reg = Registry.load(path)
        path.write_text("{broken", encoding="utf-8")
        os.utime(path, (2000, 2000))
        with self.assertRaises(AnalystError) as cm:
            reg.public()
        self.assertEqual((cm.exception.status, cm.exception.code), (503, "disabled"))
        self.assertEqual(cm.exception.detail, BAD_CONFIG_MESSAGE)


class DirectConstructionTests(unittest.TestCase):
    def test_enabled_defaults_to_having_providers(self):
        p = Provider("local", "Local", "ollama", "http://127.0.0.1:9")
        self.assertTrue(Registry([p]).enabled)
        self.assertFalse(Registry([]).enabled)


if __name__ == "__main__":
    unittest.main()
