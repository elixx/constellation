"""Provider adapter tests (stream A), against fake servers on 127.0.0.1 only.

No real model server is ever contacted: every HTTP request goes to an ephemeral-port fake started
by these tests. The fake key below is synthetic.
"""
import json
import logging
import socket
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import patch

from api.analyst import adapters
from api.analyst.adapters import OllamaAdapter, OpenAIAdapter, Provider, ProviderError

FAKE_KEY = "sk-test-ZZZ"
KEY_ENV = "FAKE_ANALYST_KEY"
SECRET_BODY = "SECRET-RESPONSE-BODY"


class FakeProviderHandler(BaseHTTPRequestHandler):
    """Serves both API shapes. Behaviour is set through class attributes (reset per test)."""

    hits: list = []            # (method, path, {lower header: value}, body or None)
    tags: list = []            # Ollama GET /api/tags rows: {"name", "digest"}
    show: dict = {}            # POST /api/show: model -> capabilities; "nocaps" -> no key; missing -> 404
    openai_models: list = []   # GET /v1/models ids
    auth_required = False
    chat_delay = 0.0           # seconds to sleep before answering a chat POST (timeout tests)
    chat_status = 200          # non-200 for the chat endpoints (error-message tests)

    def log_message(self, format, *args):
        pass

    # ------------------------------------------------------------- plumbing
    def _send(self, code, obj):
        data = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    def _record(self, body=None):
        self.hits.append((self.command, self.path,
                          {k.lower(): v for k, v in self.headers.items()}, body))

    def _authorized(self):
        return not self.auth_required or self.headers.get("Authorization") == "Bearer " + FAKE_KEY

    # ------------------------------------------------------------- routes
    def do_GET(self):
        self._record()
        if self.path.startswith("/redir/"):  # a provider that redirects elsewhere
            self.send_response(302)
            self.send_header("Location", "/landed/" + self.path[len("/redir/"):])
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.path == "/api/tags":
            return self._send(200, {"models": [dict(m) for m in self.tags]})
        if self.path == "/v1/models":
            if not self._authorized():
                return self._send(401, {"error": SECRET_BODY})
            return self._send(200, {"data": [{"id": i} for i in self.openai_models]})
        self._send(404, {"error": "nope"})

    def do_POST(self):
        body = self._body()
        self._record(body)
        if self.chat_delay and self.path in ("/api/chat", "/v1/chat/completions"):
            time.sleep(self.chat_delay)
        if self.path == "/api/show":
            caps = self.show.get(body.get("model"))
            if caps is None:
                return self._send(404, {"error": "not found"})
            if caps == "nocaps":
                return self._send(200, {"modelfile": "# no capabilities here"})
            return self._send(200, {"capabilities": caps})
        if self.path == "/api/chat":
            if self.chat_status != 200:
                return self._send(self.chat_status, {"error": SECRET_BODY})
            return self._send(200, {"message": {"role": "assistant", "content": '{"answer":"hi"}'},
                                    "prompt_eval_count": 40, "eval_count": 7})
        if self.path == "/v1/chat/completions":
            if not self._authorized():
                return self._send(401, {"error": SECRET_BODY})
            if self.chat_status != 200:
                return self._send(self.chat_status, {"error": SECRET_BODY})
            return self._send(200, {"choices": [{"message": {"role": "assistant", "content": '{"answer":"ok"}'}}],
                                    "usage": {"prompt_tokens": 60, "completion_tokens": 12}})
        self._send(404, {"error": "nope"})


class QuietServer(ThreadingHTTPServer):
    """Swallows aborted-connection errors from timed-out clients (we test client timeouts)."""

    daemon_threads = True

    def handle_error(self, request, client_address):
        pass


def reset_fake():
    """Fresh fake-server state, including the process-wide embedding-model cache."""
    FakeProviderHandler.hits = []
    FakeProviderHandler.tags = []
    FakeProviderHandler.show = {}
    FakeProviderHandler.openai_models = []
    FakeProviderHandler.auth_required = False
    FakeProviderHandler.chat_delay = 0.0
    FakeProviderHandler.chat_status = 200
    adapters._EMBEDDING_ONLY.clear()


def closed_port_url():
    """A loopback URL where nothing is listening (instant connection refusal)."""
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return f"http://127.0.0.1:{port}"


def ollama(base_url, pid="local", **kw):
    return OllamaAdapter(Provider(pid, pid.title(), "ollama", base_url, **kw))


def openai(base_url, pid="cloud", api_key_env: str | None = KEY_ENV, **kw):
    return OpenAIAdapter(Provider(pid, pid.title(), "openai", base_url, api_key_env=api_key_env, **kw))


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
        reset_fake()

    def hit(self, path):
        """Requests the fake saw for one path: (method, path, headers, body)."""
        return [h for h in FakeProviderHandler.hits if h[1] == path]

    def chat_hits(self, path):
        return [h[3] for h in self.hit(path) if h[0] == "POST"]


class OllamaAdapterTests(FakeServerCase):
    def test_list_models_hides_embedding_only_models(self):
        FakeProviderHandler.tags = [{"name": "qwen3.8:latest", "digest": "d1"},
                                     {"name": "bge-m3:latest", "digest": "d2"}]
        FakeProviderHandler.show = {"qwen3.8:latest": ["completion"],
                                    "bge-m3:latest": ["embedding"]}
        self.assertEqual(ollama(self.base).list_models(), ["qwen3.8:latest"])

    def test_show_without_capabilities_or_404_keeps_the_model(self):
        FakeProviderHandler.tags = [{"name": "qwen3.8:latest", "digest": "d1"},
                                     {"name": "gone:latest", "digest": "d2"},
                                     {"name": "plain:latest", "digest": "d3"}]
        FakeProviderHandler.show = {"qwen3.8:latest": "nocaps"}  # reply with no capabilities key
        # gone:latest -> 404 from /api/show; plain:latest -> ["completion", "tools"]
        FakeProviderHandler.show["plain:latest"] = ["completion", "tools"]
        self.assertEqual(ollama(self.base).list_models(),
                         ["qwen3.8:latest", "gone:latest", "plain:latest"])

    def test_capability_verdict_is_cached_per_model_and_digest(self):
        FakeProviderHandler.tags = [{"name": "qwen3.8:latest", "digest": "d1"}]
        FakeProviderHandler.show = {"qwen3.8:latest": ["completion"]}
        a = ollama(self.base)
        a.list_models()
        a.list_models()
        self.assertEqual(len(self.hit("/api/show")), 1, "second listing must use the cache")
        FakeProviderHandler.tags = [{"name": "qwen3.8:latest", "digest": "d1-new"}]  # re-pulled
        a.list_models()
        self.assertEqual(len(self.hit("/api/show")), 2, "a new digest must be re-checked")

    def test_chat_request_shape(self):
        r = ollama(self.base).chat(
            "qwen3.8:latest", [{"role": "user", "content": "hi"}],
            fmt={"type": "object"}, options={"num_ctx": 8192, "num_predict": 256, "keep_alive": "10m"},
            keep_alive="5m", timeout=30)
        sent = self.chat_hits("/api/chat")[-1]
        self.assertEqual(sent["model"], "qwen3.8:latest")
        self.assertEqual(sent["messages"], [{"role": "user", "content": "hi"}])
        self.assertIs(sent["stream"], False)
        self.assertIs(sent["think"], False)
        self.assertEqual(sent["format"], {"type": "object"})
        self.assertEqual(sent["options"], {"num_ctx": 8192, "num_predict": 256})
        self.assertEqual(sent["keep_alive"], "5m")
        self.assertEqual(r["content"], '{"answer":"hi"}')
        self.assertEqual(r["prompt_tokens"], 40)
        self.assertEqual(r["completion_tokens"], 7)
        self.assertIsInstance(r["elapsed_ms"], int)
        self.assertGreaterEqual(r["elapsed_ms"], 0)

    def test_chat_keep_alive_comes_from_options_when_no_argument(self):
        ollama(self.base).chat("m", [{"role": "user", "content": "x"}],
                               options={"keep_alive": "10m"}, timeout=30)
        sent = self.chat_hits("/api/chat")[-1]
        self.assertEqual(sent["keep_alive"], "10m")
        self.assertEqual(sent["options"], {})

    def test_chat_omits_format_and_keep_alive_when_not_given(self):
        ollama(self.base).chat("m", [{"role": "user", "content": "x"}], timeout=30)
        sent = self.chat_hits("/api/chat")[-1]
        self.assertNotIn("format", sent)
        self.assertNotIn("keep_alive", sent)
        self.assertEqual(sent["options"], {})

    def test_error_status_names_provider_not_body(self):
        FakeProviderHandler.chat_status = 500
        with self.assertRaises(ProviderError) as cm:
            ollama(self.base, pid="local").chat("m", [{"role": "user", "content": "x"}], timeout=30)
        msg = str(cm.exception)
        self.assertIn("500", msg)
        self.assertIn("local", msg)
        self.assertNotIn(SECRET_BODY, msg)
        self.assertNotIn(self.base, msg)


class OpenAIAdapterTests(FakeServerCase):
    def setUp(self):
        super().setUp()
        self._patch = patch.dict("os.environ", {KEY_ENV: FAKE_KEY})
        self._patch.start()
        self.addCleanup(self._patch.stop)

    def test_list_models_hides_embed_ids(self):
        FakeProviderHandler.openai_models = ["gpt-fake", "text-embedding-3-small", "fake-mini"]
        FakeProviderHandler.auth_required = True
        self.assertEqual(openai(self.base).list_models(), ["gpt-fake", "fake-mini"])

    def test_redirects_are_not_followed_so_the_key_stays_with_the_configured_url(self):
        # urllib would re-send the Authorization header to wherever a redirect points.
        with self.assertRaises(ProviderError) as cm:
            openai(self.base + "/redir").list_models()
        self.assertIn("302", str(cm.exception))
        self.assertNotIn(FAKE_KEY, str(cm.exception))
        self.assertEqual([h for h in FakeProviderHandler.hits if h[1].startswith("/landed/")], [])

    def test_bearer_sent_only_when_an_env_var_is_configured(self):
        FakeProviderHandler.auth_required = True
        openai(self.base).list_models()
        self.assertEqual(self.hit("/v1/models")[-1][2].get("authorization"), "Bearer " + FAKE_KEY)
        try:
            openai(self.base, api_key_env=None).list_models()  # no api_key_env: no header
        except ProviderError:
            pass  # the fake rejects it; what matters is what was sent
        self.assertIsNone(self.hit("/v1/models")[-1][2].get("authorization"))

    def test_missing_env_var_names_the_variable_and_sends_nothing(self):
        import os
        del os.environ[KEY_ENV]
        with self.assertRaises(ProviderError) as cm:
            openai(self.base).list_models()
        msg = str(cm.exception)
        self.assertIn("API key not set", msg)
        self.assertIn(KEY_ENV, msg)
        self.assertNotIn(FAKE_KEY, msg)
        self.assertEqual(self.hit("/v1/models"), [], "no request may leave without a key")

    def test_chat_request_shape(self):
        openai(self.base).chat(
            "gpt-fake", [{"role": "user", "content": "hi"}],
            fmt={"type": "object", "properties": {}},
            options={"num_ctx": 8192, "num_predict": 100, "temperature": 0.2, "seed": 7,
                     "keep_alive": "10m"},
            timeout=30)
        sent = self.chat_hits("/v1/chat/completions")[-1]
        self.assertEqual(sent["model"], "gpt-fake")
        self.assertEqual(sent["messages"], [{"role": "user", "content": "hi"}])
        self.assertEqual(sent["max_tokens"], 100)
        self.assertEqual(sent["temperature"], 0.2)
        self.assertEqual(sent["seed"], 7)
        self.assertNotIn("num_ctx", sent)
        self.assertNotIn("keep_alive", sent)
        self.assertNotIn("options", sent)
        self.assertEqual(sent["response_format"]["type"], "json_schema")
        self.assertEqual(sent["response_format"]["json_schema"]["schema"],
                         {"type": "object", "properties": {}})

    def test_chat_without_fmt_has_no_response_format(self):
        openai(self.base).chat("gpt-fake", [{"role": "user", "content": "hi"}], timeout=30)
        self.assertNotIn("response_format", self.chat_hits("/v1/chat/completions")[-1])

    def test_unauthorized_message_has_status_but_no_body_or_key(self):
        import os
        FakeProviderHandler.auth_required = True
        os.environ[KEY_ENV] = "sk-wrong-ZZZ"
        with self.assertRaises(ProviderError) as cm:
            openai(self.base).chat("gpt-fake", [{"role": "user", "content": "x"}], timeout=30)
        msg = str(cm.exception)
        self.assertIn("401", msg)
        self.assertIn("cloud", msg)
        self.assertNotIn("sk-wrong-ZZZ", msg)
        self.assertNotIn(FAKE_KEY, msg)
        self.assertNotIn(SECRET_BODY, msg)
        self.assertNotIn(self.base, msg)


class TimeoutTests(FakeServerCase):
    def test_chat_timeout_maps_to_code_timeout(self):
        FakeProviderHandler.chat_delay = 3.0
        for a in (ollama(self.base), openai(self.base)):
            with self.subTest(kind=type(a).__name__):
                t0 = time.monotonic()
                with self.assertRaises(ProviderError) as cm:
                    a.chat("m", [{"role": "user", "content": "x"}], timeout=0.5)
                self.assertEqual(cm.exception.code, "timeout")
                self.assertLess(time.monotonic() - t0, 2.5)

    def test_connection_refusal_is_provider_error_not_timeout(self):
        url = closed_port_url()
        for a in (ollama(url), openai(url)):
            with self.subTest(kind=type(a).__name__):
                with self.assertRaises(ProviderError) as cm:
                    a.chat("m", [{"role": "user", "content": "x"}], timeout=5)
                self.assertEqual(cm.exception.code, "provider_error")
        with self.assertRaises(ProviderError) as cm:
            ollama(url).list_models()
        self.assertEqual(cm.exception.code, "provider_error")


class _Capture(logging.Handler):
    def __init__(self):
        super().__init__(level=logging.DEBUG)
        self.messages = []

    def emit(self, record):
        self.messages.append(record.getMessage())


class LeakTests(FakeServerCase):
    """The key never appears in a repr, a return value, an error or DEBUG-level logs."""

    def test_key_never_leaks(self):
        import os
        os.environ[KEY_ENV] = FAKE_KEY
        FakeProviderHandler.auth_required = True
        adapter = openai(self.base)
        blob_parts = [repr(adapter), repr(adapter.provider), json.dumps(adapter.list_models()),
                      json.dumps(adapter.chat("gpt-fake", [{"role": "user", "content": "x"}], timeout=30))]
        os.environ[KEY_ENV] = "sk-wrong-ZZZ"
        try:
            adapter.chat("gpt-fake", [{"role": "user", "content": "x"}], timeout=30)
        except ProviderError as e:
            blob_parts += [str(e), repr(e)]
        root = logging.getLogger()
        capture = _Capture()
        old_level = root.level
        root.setLevel(logging.DEBUG)
        root.addHandler(capture)
        try:
            try:
                adapter.list_models()
            except ProviderError as e:
                blob_parts += [str(e), repr(e)]
        finally:
            root.removeHandler(capture)
            root.setLevel(old_level)
        blob_parts += capture.messages
        blob = "\n".join(blob_parts)
        self.assertNotIn(FAKE_KEY, blob)
        self.assertNotIn("sk-wrong-ZZZ", blob)
        self.assertNotIn("Bearer ", blob)


class ProviderRecordTests(unittest.TestCase):
    def test_unknown_kind_is_refused(self):
        with self.assertRaises(ProviderError):
            Provider("x", "X", "grpc", "http://x")

    def test_repr_has_no_env_var_name_or_secret(self):
        p = Provider("cloud", "Cloud", "openai", "http://127.0.0.1:9/", api_key_env=KEY_ENV, local=False)
        r = repr(p)
        self.assertIn("cloud", r)
        self.assertNotIn(KEY_ENV, r)  # the env var's NAME is config, but it stays out of reprs too
        self.assertNotIn("Authorization", r)
        self.assertEqual(p.base_url, "http://127.0.0.1:9")  # trailing slash normalised


if __name__ == "__main__":
    unittest.main()


class WarmupSupportTests(unittest.TestCase):
    def test_only_ollama_keeps_a_prompt_cache_worth_warming(self):
        self.assertIs(OllamaAdapter.supports_warmup, True)
        self.assertIs(OpenAIAdapter.supports_warmup, False)
