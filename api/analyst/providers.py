"""Provider registry (stream A).

The server's config file is JSON. Its path is CONFIG_ENV when set, else DEFAULT_PATH (git-ignored);
config/analyst-providers.example.json is the committed example. Format: docs/analyst.md ("Provider
config").

    Registry.load(path=None, env=os.environ) -> Registry
        A missing file gives an empty registry: the analyst is disabled. A malformed file raises
        AnalystError(503, "disabled", ...) without echoing the file's contents.
    registry.enabled -> bool
    registry.public() -> dict
        The GET /api/analyst/providers body, live model lists included. Never contains base URLs,
        `kind`, `api_key_env` names or key values.
    registry.resolve(provider_id, model) -> Resolved
        AnalystError(400, "unknown_provider") for an id that isn't configured, AnalystError(400,
        "unknown_model") for a model the provider doesn't offer now (or that the config excludes).
        The browser chooses ids and model names only; it can never supply a URL.
        AnalystError(503, "disabled") when there is no usable config.
    Resolved: .provider_id, .model, .adapter, .options (provider options merged with per-model ones)

The file is re-read when its modification time changes, so an edit needs no restart. Live model
lists are cached MODELS_TTL_S per provider; an unreachable provider is listed with status
"unreachable" instead of failing the whole response.
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path
from typing import Any, NamedTuple
from urllib.parse import urlsplit

from .adapters import KINDS, LIST_TIMEOUT, Provider, ProviderError
from .errors import AnalystError

CONFIG_ENV = "CONSTELLATION_ANALYST_CONFIG"
DEFAULT_PATH = Path(__file__).resolve().parents[2] / "config" / "analyst-providers.json"

MODELS_TTL_S = 60.0
NUM_PREDICT_MAX = 2048
BAD_CONFIG_MESSAGE = "The analyst's provider config can't be read."

_ID_RE = re.compile(r"[a-z0-9-]{1,32}\Z")
_ENV_NAME_RE = re.compile(r"[A-Z][A-Z0-9_]*\Z")
_PROVIDER_FIELDS = {"id", "label", "kind", "base_url", "api_key_env", "local", "default_model",
                    "options", "models"}
_REQUIRED_FIELDS = ("id", "label", "kind", "base_url", "local")
_OPTION_KEYS = {"num_ctx", "num_predict", "keep_alive"}


class _Invalid(Exception):
    """Internal: the config file didn't validate. Never escapes; it becomes 503 "disabled"."""


class Resolved(NamedTuple):
    provider_id: str
    model: str
    adapter: Any
    options: dict
    local: bool = False  # the provider's config `local` flag; page data goes to local providers only


def _options(raw):
    """Validated copy of an options mapping: documented keys only, positive ints, num_predict capped."""
    if not isinstance(raw, dict):
        raise _Invalid()
    out = {}
    for key, value in raw.items():
        if key not in _OPTION_KEYS:
            raise _Invalid()
        if key == "keep_alive":
            if not isinstance(value, str) or not value:
                raise _Invalid()
        elif not isinstance(value, int) or isinstance(value, bool) or value < 1:
            raise _Invalid()
        out[key] = value
    if "num_predict" in out:
        out["num_predict"] = min(out["num_predict"], NUM_PREDICT_MAX)
    return out


def _provider(entry):
    if not isinstance(entry, dict):
        raise _Invalid()
    for key in entry:
        if key not in _PROVIDER_FIELDS:
            raise _Invalid()
    for key in _REQUIRED_FIELDS:
        if key not in entry:
            raise _Invalid()
    pid = entry["id"]
    if not isinstance(pid, str) or not _ID_RE.match(pid):
        raise _Invalid()
    label = entry["label"]
    if not isinstance(label, str) or not label:
        raise _Invalid()
    if entry["kind"] not in KINDS:
        raise _Invalid()
    base_url = entry["base_url"]
    if not isinstance(base_url, str):
        raise _Invalid()
    parts = urlsplit(base_url)
    if (parts.scheme not in ("http", "https") or not parts.netloc or parts.username
            or parts.password or parts.query or parts.fragment):
        raise _Invalid()
    if not isinstance(entry["local"], bool):
        raise _Invalid()
    api_key_env = entry.get("api_key_env")
    if api_key_env is not None and (not isinstance(api_key_env, str) or not _ENV_NAME_RE.match(api_key_env)):
        raise _Invalid()
    default_model = entry.get("default_model")
    if default_model is not None and (not isinstance(default_model, str) or not default_model):
        raise _Invalid()
    raw_models = entry.get("models", {})
    if not isinstance(raw_models, dict):
        raise _Invalid()
    models = {}
    for name, overrides in raw_models.items():
        if not name:
            raise _Invalid()
        models[name] = _options(overrides)
    return Provider(pid, label, entry["kind"], base_url, api_key_env=api_key_env,
                    local=entry["local"], default_model=default_model,
                    options=_options(entry.get("options", {})), models=models)


def _parse(data):
    if not isinstance(data, dict):
        raise _Invalid()
    for key in data:
        if key not in ("default", "providers"):
            raise _Invalid()
    raw_providers = data.get("providers")
    if not isinstance(raw_providers, list):
        raise _Invalid()
    providers = [_provider(entry) for entry in raw_providers]
    ids = [p.id for p in providers]
    if len(set(ids)) != len(ids):
        raise _Invalid()
    default = data.get("default")
    if default is not None:
        if not isinstance(default, dict) or set(default) != {"provider", "model"}:
            raise _Invalid()
        if not (isinstance(default["provider"], str) and default["provider"] in ids):
            raise _Invalid()
        if not (isinstance(default["model"], str) and default["model"]):
            raise _Invalid()
        default = {"provider": default["provider"], "model": default["model"]}
    return providers, default


def _short(value, limit=64):
    """A request-supplied id or model, repr'd and bounded, for error messages."""
    text = repr(value)
    return text if len(text) <= limit else text[:limit - 1] + "…"


class Registry:
    """The configured providers. Holds config only; keys are read by the adapters at call time."""

    def __init__(self, providers=(), default=None, enabled=None, path=None, env=None, mtime=None):
        self._providers = list(providers)
        self._by_id = {p.id: p for p in self._providers}
        self._default = default
        self.enabled = bool(self._providers) if enabled is None else bool(enabled)
        self._path = Path(path) if path is not None else None
        self._env = env
        self._mtime = mtime
        self._lock = threading.Lock()
        self._model_cache = {}  # provider id -> [fetched_at (monotonic), names or None]

    @classmethod
    def load(cls, path=None, env=os.environ):
        """Read the config: `path` wins, else the file named by CONFIG_ENV in `env`, else DEFAULT_PATH.
        A missing file is an empty disabled registry; a malformed one raises AnalystError(503)."""
        file = Path(path) if path is not None else Path(env.get(CONFIG_ENV) or DEFAULT_PATH)
        try:
            mtime = file.stat().st_mtime_ns
            providers, default = _parse(json.loads(file.read_text(encoding="utf-8")))
        except (FileNotFoundError, NotADirectoryError):
            return cls(path=file, env=env, enabled=False)
        except (OSError, ValueError, _Invalid):
            raise AnalystError(503, "disabled", BAD_CONFIG_MESSAGE) from None
        return cls(providers, default=default, enabled=True, path=file, env=env, mtime=mtime)

    # ------------------------------------------------------------- internals
    def _become(self, providers, default, enabled, mtime):
        self._providers = providers
        self._by_id = {p.id: p for p in providers}
        self._default = default
        self.enabled = enabled
        self._mtime = mtime
        self._model_cache = {}

    def _reload_if_changed(self):
        """Re-read the config when its mtime changes. A file that vanishes disables the analyst; one
        that no longer validates raises the same 503 as load()."""
        if self._path is None:
            return
        try:
            mtime = self._path.stat().st_mtime_ns
        except OSError:
            if self.enabled:
                self._become([], None, False, None)
            return
        if mtime == self._mtime:
            return
        try:
            providers, default = _parse(json.loads(self._path.read_text(encoding="utf-8")))
        except (OSError, ValueError, _Invalid):
            raise AnalystError(503, "disabled", BAD_CONFIG_MESSAGE) from None
        self._become(providers, default, True, mtime)

    def _live_models(self, provider):
        """The provider's model names, or None when it can't be reached. Cached MODELS_TTL_S."""
        with self._lock:
            cached = self._model_cache.get(provider.id)
            if cached is not None and time.monotonic() - cached[0] < MODELS_TTL_S:
                return cached[1]
        try:
            names = KINDS[provider.kind](provider).list_models(timeout=LIST_TIMEOUT)
        except ProviderError:
            names = None
        with self._lock:
            self._model_cache[provider.id] = [time.monotonic(), names]
        return names

    # ------------------------------------------------------------- interface
    def public(self):
        """The GET /api/analyst/providers body (docs/analyst.md)."""
        self._reload_if_changed()
        if not self.enabled:
            return {"enabled": False, "default": None, "providers": []}
        providers = []
        for p in self._providers:
            names = self._live_models(p)
            providers.append({"id": p.id, "label": p.label, "local": p.local,
                              "default_model": p.default_model,
                              "status": "ok" if names is not None else "unreachable",
                              "models": names or []})
        return {"enabled": True,
                "default": dict(self._default) if self._default is not None else None,
                "providers": providers}

    def resolve(self, provider_id, model):
        """The adapter and merged options for one configured provider and a model it offers now.
        The caller names ids and models only; the URL always comes from the server's config. `.local`
        carries the provider's `local` flag, which gates page mode."""
        self._reload_if_changed()
        if not self.enabled:
            raise AnalystError(503, "disabled", "The analyst isn't set up on this server.")
        provider = self._by_id.get(provider_id) if isinstance(provider_id, str) else None
        if provider is None:
            raise AnalystError(400, "unknown_provider",
                               f"Provider {_short(provider_id)} isn't configured.")
        names = self._live_models(provider)
        if names is None:
            raise AnalystError(502, "provider_error",
                               f"Provider {provider.id!r} can't be reached to check its models.")
        if model not in names:
            raise AnalystError(400, "unknown_model",
                               f"Provider {provider.id!r} doesn't offer {_short(model)} right now.")
        options = dict(provider.options)
        options.update(provider.models.get(model, {}))
        return Resolved(provider.id, model, KINDS[provider.kind](provider), options, provider.local)
