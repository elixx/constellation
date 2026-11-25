"""POST /api/analyst/ask: validation, provider resolution, one request at a time, Explain,
error mapping, context budget, no store writes. A fake adapter stands in for the model; nothing here
contacts a model server or the store."""
import datetime as dt
import json
import threading
import time
import unittest
from unittest import mock

from fastapi.testclient import TestClient

from api.analyst.errors import AnalystError
from api.analyst.adapters import ProviderError
from api.analyst.providers import Registry, Resolved
from api.app import create_app

HEADERS = {"host": "127.0.0.1:8766", "X-Constellation": "analyst"}
GOOD = json.dumps({"answer": "n_eff is the effective sample size after adjusting for autocorrelation.",
                   "citations": ["M5.2"], "abstain": False})


class FakeAdapter:
    supports_warmup = True

    def __init__(self, replies=None, error=None, gate=None):
        self.replies = list(replies or [GOOD])
        self.error = error
        self.gate = gate  # (entered Event, release Event) to hold a request open
        self.calls = []
        self.done = threading.Event()

    def chat(self, model, messages, *, fmt=None, options=None, keep_alive=None, timeout=120.0):
        self.calls.append({"model": model, "messages": messages, "fmt": fmt, "options": options,
                           "keep_alive": keep_alive, "timeout": timeout})
        try:
            if self.gate:
                self.gate[0].set()
                self.gate[1].wait(5)
            if self.error:
                raise self.error
            content = self.replies.pop(0) if len(self.replies) > 1 else self.replies[0]
            return {"content": content, "prompt_tokens": 100, "completion_tokens": 20, "elapsed_ms": 5}
        finally:
            self.done.set()


class StubRegistry:
    enabled = True

    def __init__(self, adapter, options=None):
        self.adapter = adapter
        self.options = options or {"num_ctx": 131072, "num_predict": 1536, "keep_alive": "10m"}

    def public(self):
        return {"enabled": True, "default": None, "providers": []}

    def resolve(self, provider_id, model):
        if provider_id != "local":
            raise AnalystError(400, "unknown_provider", "Provider isn't configured.")
        if model != "qwen3.8:latest":
            raise AnalystError(400, "unknown_model", "Model isn't offered.")
        return Resolved("local", model, self.adapter, dict(self.options))


def body(**over):
    b = {"mode": "explain", "provider": "local", "model": "qwen3.8:latest",
         "question": "What is n_eff, and why does the Correlate panel use it?", "history": []}
    b.update(over)
    return b


def client(adapter=None, registry=None, store=None):
    reg = registry if registry is not None else StubRegistry(adapter or FakeAdapter())
    return TestClient(create_app(client=store if store is not None else mock.MagicMock(name="store"),
                                 allowed_hosts=[], analyst_registry=reg))


class AnswerTests(unittest.TestCase):
    def test_documented_response(self):
        adapter = FakeAdapter()
        r = client(adapter).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        d = r.json()
        self.assertEqual(set(d), {"mode", "provider", "model", "answer", "abstain", "citations", "verified",
                                  "unverified", "retried", "elapsed_ms", "answered_at"})
        self.assertEqual((d["mode"], d["provider"], d["model"]), ("explain", "local", "qwen3.8:latest"))
        self.assertEqual(d["citations"][0]["id"], "M5.2")
        self.assertEqual(set(d["citations"][0]), {"id", "title", "source"})
        self.assertEqual(d["citations"][0]["source"], "prototype/METRICS.md")
        self.assertIs(d["verified"], True)
        self.assertIs(d["retried"], False)
        self.assertIsInstance(d["elapsed_ms"], int)
        at = dt.datetime.fromisoformat(d["answered_at"])
        self.assertIn(at.utcoffset(), (dt.timedelta(hours=-5), dt.timedelta(hours=-4)))
        self.assertEqual(r.headers.get("cache-control"), "no-store")

    def test_model_call_uses_the_resolved_options_and_the_answer_schema(self):
        adapter = FakeAdapter()
        client(adapter).post("/api/analyst/ask", json=body(), headers=HEADERS)
        call = adapter.calls[0]
        self.assertEqual(call["model"], "qwen3.8:latest")
        self.assertEqual(call["fmt"]["required"], ["answer", "citations", "abstain"])
        self.assertEqual(call["options"]["num_ctx"], 131072)
        self.assertEqual(call["options"]["num_predict"], 1536)
        self.assertEqual(call["keep_alive"], "10m")
        self.assertNotIn("keep_alive", call["options"])
        self.assertLessEqual(call["timeout"], 180)
        self.assertEqual(call["messages"][0]["role"], "system")
        self.assertEqual(call["messages"][-1], {"role": "user", "content": body()["question"]})

    def test_question_is_trimmed(self):
        adapter = FakeAdapter()
        client(adapter).post("/api/analyst/ask", json=body(question="  What is n_eff?  "), headers=HEADERS)
        self.assertEqual(adapter.calls[0]["messages"][-1]["content"], "What is n_eff?")

    def test_history_is_sent_in_order(self):
        adapter = FakeAdapter()
        history = [{"role": "user", "content": "What is HRV?"}, {"role": "assistant", "content": "Heart rate variability."}]
        r = client(adapter).post("/api/analyst/ask", json=body(history=history), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(adapter.calls[0]["messages"][1:3], history)

    def test_analyst_never_touches_the_store(self):
        store = mock.MagicMock(name="store")
        r = client(FakeAdapter(), store=store).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertEqual(store.mock_calls, [])


class ValidationTests(unittest.TestCase):
    def post(self, payload, raw=None):
        adapter = FakeAdapter()
        c = client(adapter)
        if raw is not None:
            r = c.post("/api/analyst/ask", content=raw, headers=dict(HEADERS, **{"Content-Type": "application/json"}))
        else:
            r = c.post("/api/analyst/ask", json=payload, headers=HEADERS)
        return r, adapter

    def assertRefused(self, payload=None, code="bad_request", raw=None):
        r, adapter = self.post(payload, raw)
        self.assertEqual(r.status_code, 400, r.text)
        self.assertEqual(r.json()["code"], code)
        self.assertEqual(adapter.calls, [], "nothing may reach the model")

    def test_unknown_fields_are_refused(self):
        self.assertRefused(body(base_url="http://evil.example:11434"))
        self.assertRefused(body(history=[{"role": "user", "content": "x", "provider": "local"},
                                         {"role": "assistant", "content": "y"}]))

    def test_malformed_or_non_object_json(self):
        self.assertRefused(raw=b"{not json")
        self.assertRefused(raw=b"[1, 2]")

    def test_required_fields_and_types(self):
        for key in ("mode", "provider", "model", "question"):
            b = body()
            del b[key]
            self.assertRefused(b)
        self.assertRefused(body(provider=7))
        self.assertRefused(body(model=""))
        self.assertRefused(body(history="none"))

    def test_question_limits(self):
        self.assertRefused(body(question="   "))
        self.assertRefused(body(question="x" * 2001))
        r, _ = self.post(body(question="x" * 2000))
        self.assertEqual(r.status_code, 200, r.text)

    def test_only_explain_mode(self):
        self.assertRefused(body(mode="data"), code="unsupported_mode")

    def test_history_limits(self):
        pair = [{"role": "user", "content": "q"}, {"role": "assistant", "content": "a"}]
        self.assertRefused(body(history=pair * 6 + [{"role": "user", "content": "q"}]))  # 13 messages
        self.assertRefused(body(history=[{"role": "assistant", "content": "a"}]))  # must start with user
        self.assertRefused(body(history=[{"role": "user", "content": "q"}, {"role": "user", "content": "q"}]))
        self.assertRefused(body(history=[{"role": "user", "content": "q"}]))  # must end with an answer
        self.assertRefused(body(history=[{"role": "system", "content": "q"}, {"role": "assistant", "content": "a"}]))
        self.assertRefused(body(history=[{"role": "user", "content": "q" * 4001}, {"role": "assistant", "content": "a"}]))
        r, _ = self.post(body(history=pair * 6))
        self.assertEqual(r.status_code, 200, r.text)

    def test_oversized_body(self):
        self.assertRefused(raw=json.dumps(body(question="x" * 300000)).encode())

    def test_unknown_provider_and_model(self):
        self.assertRefused(body(provider="cloud"), code="unknown_provider")
        self.assertRefused(body(model="gpt-x"), code="unknown_model")


class ErrorMappingTests(unittest.TestCase):
    def ask(self, adapter):
        return client(adapter).post("/api/analyst/ask", json=body(), headers=HEADERS)

    def test_provider_error_is_502_without_internal_detail(self):
        r = self.ask(FakeAdapter(error=ProviderError("provider 'local': HTTP 500 from POST /api/chat")))
        self.assertEqual(r.status_code, 502)
        self.assertEqual(r.json()["code"], "provider_error")
        self.assertNotIn("/api/chat", r.json()["detail"])

    def test_timeout_is_504(self):
        r = self.ask(FakeAdapter(error=ProviderError("provider 'local': no answer", code="timeout")))
        self.assertEqual(r.status_code, 504)
        self.assertEqual(r.json()["code"], "timeout")

    def test_unreadable_reply_twice_is_bad_answer(self):
        adapter = FakeAdapter(replies=["not json", "still not json"])
        r = self.ask(adapter)
        self.assertEqual(r.status_code, 502)
        self.assertEqual(r.json()["code"], "bad_answer")
        self.assertEqual(len(adapter.calls), 2)

    def test_retry_shares_one_deadline(self):
        adapter = FakeAdapter(replies=["not json", GOOD])
        r = self.ask(adapter)
        self.assertEqual(r.status_code, 200, r.text)
        self.assertIs(r.json()["retried"], True)
        self.assertLessEqual(adapter.calls[1]["timeout"], adapter.calls[0]["timeout"])

    def test_disabled_analyst_is_503(self):
        r = client(registry=Registry(enabled=False)).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 503)
        self.assertEqual(r.json()["code"], "disabled")


class BusyTests(unittest.TestCase):
    def test_one_question_at_a_time(self):
        entered, release = threading.Event(), threading.Event()
        c = client(FakeAdapter(gate=(entered, release)))
        first = {}
        t = threading.Thread(target=lambda: first.update(r=c.post("/api/analyst/ask", json=body(), headers=HEADERS)))
        t.start()
        try:
            self.assertTrue(entered.wait(5), "first request never reached the model")
            r = c.post("/api/analyst/ask", json=body(), headers=HEADERS)
            self.assertEqual(r.status_code, 409)
            self.assertEqual(r.json()["code"], "busy")
        finally:
            release.set()
            t.join(10)
        self.assertEqual(first["r"].status_code, 200)
        r = c.post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, "the lock is released after an answer")

    def test_lock_is_released_after_an_error(self):
        adapter = FakeAdapter(error=ProviderError("down"))
        c = client(adapter)
        self.assertEqual(c.post("/api/analyst/ask", json=body(), headers=HEADERS).status_code, 502)
        adapter.error = None
        self.assertEqual(c.post("/api/analyst/ask", json=body(), headers=HEADERS).status_code, 200)


class WarmTests(unittest.TestCase):
    """POST /api/analyst/warm: load the model and read the docs prompt before the first question."""

    def warm(self, c, payload=None, headers=HEADERS):
        return c.post("/api/analyst/warm", json=payload or {"provider": "local", "model": "qwen3.8:latest"},
                      headers=headers)

    def test_guarded_like_ask(self):
        c = client(FakeAdapter())
        self.assertEqual(self.warm(c, headers={"host": "127.0.0.1:8766"}).status_code, 403)
        self.assertEqual(self.warm(c, headers=dict(HEADERS, origin="http://attacker.example")).status_code, 403)
        self.assertEqual(self.warm(c, headers=dict(HEADERS, host="attacker.example")).status_code, 403)

    def test_body_is_provider_and_model_only(self):
        c = client(FakeAdapter())
        for payload in ({"provider": "local"}, {"provider": "local", "model": "qwen3.8:latest", "mode": "explain"},
                        {"provider": "local", "model": "qwen3.8:latest", "base_url": "http://evil.example"}):
            r = self.warm(c, payload)
            self.assertEqual((r.status_code, r.json()["code"]), (400, "bad_request"), payload)
        r = self.warm(c, {"provider": "cloud", "model": "x"})
        self.assertEqual((r.status_code, r.json()["code"]), (400, "unknown_provider"))
        r = self.warm(client(registry=Registry(enabled=False)))
        self.assertEqual((r.status_code, r.json()["code"]), (503, "disabled"))

    def test_warms_with_the_exact_prompt_prefix_and_window_of_an_ask(self):
        adapter = FakeAdapter()
        c = client(adapter)
        r = self.warm(c)
        self.assertEqual(r.status_code, 202)
        self.assertEqual(r.json(), {"warming": True})
        self.assertTrue(adapter.done.wait(5))
        warm_call = adapter.calls[0]
        adapter.done.clear()
        c.post("/api/analyst/ask", json=body(), headers=HEADERS)
        ask_call = adapter.calls[1]
        self.assertEqual(warm_call["messages"][0], ask_call["messages"][0], "same system prompt, so Ollama reuses it")
        self.assertEqual(warm_call["options"]["num_ctx"], ask_call["options"]["num_ctx"], "same window, no reload")
        self.assertEqual(warm_call["options"]["num_predict"], 1)
        self.assertEqual(warm_call["keep_alive"], ask_call["keep_alive"])

    def test_skipped_for_providers_without_a_prompt_cache(self):
        adapter = FakeAdapter()
        adapter.supports_warmup = False
        r = self.warm(client(adapter))
        self.assertEqual((r.status_code, r.json()["warming"]), (200, False))
        self.assertEqual(adapter.calls, [])

    def test_one_warm_up_at_a_time_and_errors_are_swallowed(self):
        entered, release = threading.Event(), threading.Event()
        adapter = FakeAdapter(gate=(entered, release), error=ProviderError("down"))
        c = client(adapter)
        self.assertEqual(self.warm(c).status_code, 202)
        self.assertTrue(entered.wait(5))
        r = self.warm(c)
        self.assertEqual((r.status_code, r.json()), (200, {"warming": False, "reason": "already warming"}))
        release.set()
        self.assertTrue(adapter.done.wait(5))
        time.sleep(0.05)
        adapter.gate, adapter.error = None, None
        self.assertEqual(self.warm(c).status_code, 202, "the warm-up lock is released after an error")

    def test_an_ask_waits_for_a_warm_up_in_progress(self):
        entered, release = threading.Event(), threading.Event()
        adapter = FakeAdapter(gate=(entered, release))
        c = client(adapter)
        self.assertEqual(self.warm(c).status_code, 202)
        self.assertTrue(entered.wait(5))
        adapter.gate = None
        result = {}
        t = threading.Thread(target=lambda: result.update(r=c.post("/api/analyst/ask", json=body(), headers=HEADERS)))
        t.start()
        time.sleep(0.3)
        self.assertEqual(len(adapter.calls), 1, "the ask must not reach the model while the warm-up reads the docs")
        release.set()
        t.join(10)
        self.assertEqual(result["r"].status_code, 200)
        self.assertEqual(len(adapter.calls), 2)


class ContextBudgetTests(unittest.TestCase):
    """The rules and docs open the prompt; when the conversation wouldn't fit, the oldest turns go."""

    def history(self, pairs, size=3990):
        out = []
        for i in range(pairs):
            out += [{"role": "user", "content": f"Q{i} " + "q" * size}, {"role": "assistant", "content": f"A{i} " + "a" * size}]
        return out

    def test_everything_is_sent_when_it_fits(self):
        adapter = FakeAdapter()
        client(adapter).post("/api/analyst/ask", json=body(history=self.history(6)), headers=HEADERS)
        self.assertEqual(len(adapter.calls[0]["messages"]), 1 + 12 + 1)

    def test_oldest_pairs_are_dropped_to_fit(self):
        # The window is sized from the real docs prompt, so the test holds as the docs grow: room for
        # the system prompt, the answer and about three of the six history pairs.
        from api.analyst import ask as ask_mod, corpus, explain
        system_tokens = ask_mod._tokens(explain.system_prompt(corpus.sections()))
        num_ctx = system_tokens + 1536 + ask_mod.TOKEN_MARGIN + 3 * 2 * ask_mod._tokens("q" * 3993) + 200
        adapter = FakeAdapter()
        reg = StubRegistry(adapter, options={"num_ctx": num_ctx, "num_predict": 1536, "keep_alive": "10m"})
        r = client(registry=reg).post("/api/analyst/ask", json=body(history=self.history(6)), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        sent = adapter.calls[0]["messages"]
        self.assertEqual(sent[0]["role"], "system")
        kept = sent[1:-1]
        self.assertLess(len(kept), 12)
        self.assertEqual(len(kept) % 2, 0)
        self.assertEqual(kept[0]["role"], "user")
        self.assertTrue(kept[-1]["content"].startswith("A5 "), "the newest pair is kept")

    def test_a_window_too_small_for_the_docs_is_refused_before_calling_the_model(self):
        adapter = FakeAdapter()
        reg = StubRegistry(adapter, options={"num_ctx": 8192, "num_predict": 1536})
        r = client(registry=reg).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 502)
        self.assertEqual(r.json()["code"], "provider_error")
        self.assertIn("context", r.json()["detail"])
        self.assertEqual(adapter.calls, [])


if __name__ == "__main__":
    unittest.main()
