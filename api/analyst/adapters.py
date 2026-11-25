"""Provider adapters (stream A): one interface over Ollama's native API and OpenAI-style APIs.

Interface (both kinds; stdlib HTTP only, no new dependencies):

    list_models() -> list[str]
        Model names the provider offers now. Raises ProviderError when unreachable or malformed.

    chat(model, messages, *, fmt=None, options=None, keep_alive=None, timeout=120.0) -> dict
        messages  [{"role": "system" | "user" | "assistant", "content": str}, ...]
        fmt       a JSON schema the reply must follow (Ollama `format`, OpenAI `response_format`), or None
        options   {"num_ctx", "num_predict", "temperature", "seed"}; the openai kind maps num_predict to
                  max_tokens and ignores num_ctx and keep_alive
        Thinking is always off. Returns
            {"content": str, "prompt_tokens": int | None, "completion_tokens": int | None, "elapsed_ms": int}
        Raises ProviderError; a timeout has code "timeout".

No streaming: the server verifies a whole answer before the browser sees any of it.

API keys come only from the environment variable named by the provider's `api_key_env`, read when a
request is made. A key never appears in a return value, an exception message, a log line or a repr.
"""
from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request

CHAT_TIMEOUT = 120.0
LIST_TIMEOUT = 10.0

_EMBEDDING_ONLY: dict = {}  # (provider id, model, digest) -> bool, for the process lifetime


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse redirects: urllib would re-send the Authorization header to wherever one points, so a
    provider answers from its configured URL or the call fails (as an HTTP 3xx ProviderError)."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


class ProviderError(Exception):
    """A provider call failed. `code` is "provider_error" or "timeout". The message must not contain a
    key, an Authorization header or a raw response body."""

    def __init__(self, message, code="provider_error"):
        super().__init__(message)
        self.code = code


class Provider:
    """One configured provider, as validated by api.analyst.providers. Config only: it never holds a
    key value, just the NAME of the environment variable to read one from at call time."""

    __slots__ = ("id", "label", "kind", "base_url", "api_key_env", "local", "default_model",
                 "options", "models")

    def __init__(self, id, label, kind, base_url, *, api_key_env=None, local=True, default_model=None,
                 options=None, models=None):
        if kind not in KINDS:
            raise ProviderError(f"provider {id!r}: unknown kind {kind!r}")
        self.id = id
        self.label = label
        self.kind = kind
        self.base_url = base_url.rstrip("/")
        self.api_key_env = api_key_env
        self.local = bool(local)
        self.default_model = default_model
        self.options = dict(options or {})
        self.models = dict(models or {})

    def __repr__(self):
        return f"Provider(id={self.id!r}, kind={self.kind!r}, base_url={self.base_url!r}, local={self.local})"


def _request(provider, method, path, body=None, headers=None, timeout=CHAT_TIMEOUT):
    """One JSON request to a configured provider. The URL comes only from server-side config. Error
    messages name the provider id and what failed, never a response body, a header or the URL."""
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(provider.base_url + path, data=data, method=method,
                                 headers={"Content-Type": "application/json", **(headers or {})})
    pid = provider.id
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            raw = resp.read()
    except TimeoutError:  # connect or read timeout (socket.timeout is this, on py3.10+)
        raise ProviderError(f"provider {pid!r}: no answer within {timeout:g}s from {method} {path}",
                            code="timeout") from None
    except urllib.error.HTTPError as e:
        raise ProviderError(f"provider {pid!r}: HTTP {e.code} from {method} {path}") from None
    except urllib.error.URLError as e:
        if isinstance(e.reason, TimeoutError):
            raise ProviderError(f"provider {pid!r}: no answer within {timeout:g}s from {method} {path}",
                                code="timeout") from None
        raise ProviderError(f"provider {pid!r}: cannot be reached for {method} {path}") from None
    except OSError:
        raise ProviderError(f"provider {pid!r}: cannot be reached for {method} {path}") from None
    try:
        return json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        raise ProviderError(f"provider {pid!r}: malformed JSON from {method} {path}") from None


def _int_or_none(value):
    return value if isinstance(value, int) and not isinstance(value, bool) else None


class OllamaAdapter:
    """Ollama's native API: GET /api/tags, POST /api/show (capability check), POST /api/chat."""

    supports_warmup = True  # it keeps the processed prompt, so reading the docs early pays off

    def __init__(self, provider):
        self.provider = provider

    def list_models(self, timeout=LIST_TIMEOUT):
        names = self._tagged_names(timeout)
        return self._without_embedding_models(names, timeout)

    def _tagged_names(self, timeout):
        r = _request(self.provider, "GET", "/api/tags", timeout=timeout)
        rows = r.get("models") if isinstance(r, dict) else None
        if not isinstance(rows, list):
            raise ProviderError(f"provider {self.provider.id!r}: malformed model list from GET /api/tags")
        names = []
        for row in rows:
            name = row.get("name") if isinstance(row, dict) else None
            if not isinstance(name, str) or not name:
                raise ProviderError(f"provider {self.provider.id!r}: malformed model list from GET /api/tags")
            digest = row.get("digest")
            names.append((name, digest if isinstance(digest, str) else ""))
        return names

    def _without_embedding_models(self, names, timeout):
        """Hide models POST /api/show reports as lacking the "completion" capability. The verdict is
        cached per (provider, model, digest) for the process lifetime."""
        kept = []
        for name, digest in names:
            key = (self.provider.id, name, digest)
            if key in _EMBEDDING_ONLY:
                hidden = _EMBEDDING_ONLY[key]
            else:
                capabilities = self._capabilities(name, timeout)
                if capabilities is None:  # the server didn't say; keep it listed
                    kept.append(name)
                    continue
                hidden = "completion" not in capabilities
                _EMBEDDING_ONLY[key] = hidden
            if not hidden:
                kept.append(name)
        return kept

    def _capabilities(self, model, timeout):
        """The model's capability list, or None when /api/show didn't answer usefully."""
        try:
            r = _request(self.provider, "POST", "/api/show", {"model": model}, timeout=timeout)
        except ProviderError:
            return None
        capabilities = r.get("capabilities") if isinstance(r, dict) else None
        return capabilities if isinstance(capabilities, list) else None

    def chat(self, model, messages, *, fmt=None, options=None, keep_alive=None, timeout=CHAT_TIMEOUT):
        opts = dict(options or {})
        keep_alive_from_options = opts.pop("keep_alive", None)
        if keep_alive is None:
            keep_alive = keep_alive_from_options
        body = {"model": model, "messages": list(messages), "stream": False, "think": False,
                "options": opts}
        if fmt is not None:
            body["format"] = fmt
        if keep_alive is not None:
            body["keep_alive"] = keep_alive
        started = time.monotonic()
        r = _request(self.provider, "POST", "/api/chat", body, timeout=timeout)
        message = r.get("message") if isinstance(r, dict) else None
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise ProviderError(f"provider {self.provider.id!r}: no message content from POST /api/chat")
        return {"content": content,
                "prompt_tokens": _int_or_none(r.get("prompt_eval_count")),
                "completion_tokens": _int_or_none(r.get("eval_count")),
                "elapsed_ms": int((time.monotonic() - started) * 1000)}


class OpenAIAdapter:
    """OpenAI-style /v1 API. The bearer key is read from the env var named by `api_key_env` on every
    call; providers without `api_key_env` (e.g. a LAN llama.cpp) send no Authorization header."""

    supports_warmup = False  # a remote API keeps no prompt for us; a warm-up would only cost tokens

    def __init__(self, provider):
        self.provider = provider

    def _auth_headers(self):
        if not self.provider.api_key_env:
            return {}
        key = os.environ.get(self.provider.api_key_env)
        if not key:
            raise ProviderError(
                f"provider {self.provider.id!r}: API key not set "
                f"(environment variable {self.provider.api_key_env} is not set)")
        return {"Authorization": "Bearer " + key}

    def list_models(self, timeout=LIST_TIMEOUT):
        r = _request(self.provider, "GET", "/v1/models", headers=self._auth_headers(), timeout=timeout)
        rows = r.get("data") if isinstance(r, dict) else None
        if not isinstance(rows, list):
            raise ProviderError(f"provider {self.provider.id!r}: malformed model list from GET /v1/models")
        ids = []
        for row in rows:
            model_id = row.get("id") if isinstance(row, dict) else None
            if not isinstance(model_id, str) or not model_id:
                raise ProviderError(f"provider {self.provider.id!r}: malformed model list from GET /v1/models")
            if "embed" in model_id.lower():  # embedding-only models never reach the picker
                continue
            ids.append(model_id)
        return ids

    def chat(self, model, messages, *, fmt=None, options=None, keep_alive=None, timeout=CHAT_TIMEOUT):
        opts = dict(options or {})
        opts.pop("num_ctx", None)       # no such knob on this API
        opts.pop("keep_alive", None)
        body = {"model": model, "messages": list(messages)}
        if "num_predict" in opts:
            body["max_tokens"] = opts.pop("num_predict")
        for key in ("temperature", "seed"):
            if key in opts:
                body[key] = opts.pop(key)
        if fmt is not None:
            body["response_format"] = {"type": "json_schema",
                                       "json_schema": {"name": "answer", "schema": fmt}}
        started = time.monotonic()
        r = _request(self.provider, "POST", "/v1/chat/completions", body,
                     headers=self._auth_headers(), timeout=timeout)
        choices = r.get("choices") if isinstance(r, dict) else None
        message = None
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            message = choices[0].get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if not isinstance(content, str):
            raise ProviderError(
                f"provider {self.provider.id!r}: no message content from POST /v1/chat/completions")
        usage = r.get("usage")
        if not isinstance(usage, dict):
            usage = {}
        return {"content": content,
                "prompt_tokens": _int_or_none(usage.get("prompt_tokens")),
                "completion_tokens": _int_or_none(usage.get("completion_tokens")),
                "elapsed_ms": int((time.monotonic() - started) * 1000)}


KINDS = {"ollama": OllamaAdapter, "openai": OpenAIAdapter}
