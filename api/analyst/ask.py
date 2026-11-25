"""POST /api/analyst/ask: request validation, context budget and one Explain answer.

The route (routes.py) applies the guard, reads the body, holds the one-at-a-time lock and calls run().
Contract: docs/analyst.md ("POST /api/analyst/ask", "Errors").
"""
from __future__ import annotations

import datetime as dt
import json
import time
from zoneinfo import ZoneInfo

from . import corpus, explain, insights, page
from .adapters import ProviderError
from .errors import AnalystError

MAX_BODY = 131072          # 12 x 4000-character turns plus a question fit with room to spare
QUESTION_MAX = 2000
HISTORY_MAX = 12
TURN_MAX = 4000
TIMEOUT_S = 180.0          # one question, the one retry included; a cold model load counts (~80 s on the local model host)
TEMPERATURE = 0.2
CHARS_PER_TOKEN = 3.0      # conservative: the Explain prompt measured 3.6 characters per token on qwen3.8
TOKEN_MARGIN = 512         # chat-template overhead and estimate error
TZ = ZoneInfo("America/New_York")

FIELDS = {"mode", "provider", "model", "question", "history", "context"}
MODES = ("explain", "page", "insights")
CONTEXT_MAX_CHARS = 24000  # page mode: the serialized context; the browser budgets the selection to 18000
REQUIRED = ("mode", "provider", "model", "question")
WARM_MAX_BODY = 4096
WARM_QUESTION = "Reply with an empty JSON object."


def bad(detail, code="bad_request"):
    return AnalystError(400, code, detail)


def parse_body(raw: bytes) -> dict:
    """The validated request: {"mode", "provider", "model", "question" (trimmed), "history", "context"}.
    Raises AnalystError. Page mode's context is checked for type and size here; page.py validates its shape."""
    if len(raw) > MAX_BODY:
        raise bad("The request is too large.")
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise bad("The request isn't valid JSON.") from None
    if not isinstance(data, dict):
        raise bad("The request must be a JSON object.")
    unknown = set(data) - FIELDS
    if unknown:
        raise bad("Unknown field: " + ", ".join(sorted(unknown)[:3]) + ".")
    missing = [k for k in REQUIRED if k not in data]
    if missing:
        raise bad("Missing field: " + ", ".join(missing) + ".")
    mode = data["mode"]
    if not isinstance(mode, str):
        raise bad("mode must be a string.")
    if mode not in MODES:
        raise bad("Only Explain and page modes are available.", code="unsupported_mode")
    context = data.get("context")
    if mode == "explain" and "context" in data:
        raise bad("Explain mode takes no page context.")
    if mode in ("page", "insights"):
        label = "Page" if mode == "page" else "Insights"
        if not isinstance(context, dict):
            raise bad(f"{label} mode needs a context object.")
        if len(json.dumps(context, ensure_ascii=False, separators=(",", ":"))) > CONTEXT_MAX_CHARS:
            raise bad(f"The {mode} context is over {CONTEXT_MAX_CHARS} characters.")
    for key in ("provider", "model"):
        if not isinstance(data[key], str) or not data[key] or len(data[key]) > 200:
            raise bad(f"{key} must be a non-empty name.")
    question = data["question"].strip() if isinstance(data["question"], str) else None
    if not question or len(question) > QUESTION_MAX:
        raise bad(f"The question must be 1 to {QUESTION_MAX} characters.")
    history = data.get("history", [])
    if not isinstance(history, list) or len(history) > HISTORY_MAX or len(history) % 2:
        raise bad(f"history must be complete question and answer pairs, at most {HISTORY_MAX} messages.")
    for i, turn in enumerate(history):
        expected = "user" if i % 2 == 0 else "assistant"
        if (not isinstance(turn, dict) or set(turn) != {"role", "content"} or turn["role"] != expected
                or not isinstance(turn["content"], str) or len(turn["content"]) > TURN_MAX):
            raise bad(f"history must alternate user and assistant turns of at most {TURN_MAX} characters.")
    return {"mode": mode, "context": context if mode in ("page", "insights") else None,
            "provider": data["provider"], "model": data["model"], "question": question,
            "history": [{"role": t["role"], "content": t["content"]} for t in history]}


def _tokens(text: str) -> int:
    return int(len(text) / CHARS_PER_TOKEN) + 8  # + per-message template tokens


def fit_history(system: str, question: str, history: list[dict], options: dict, context: dict | None = None) -> list[dict]:
    """The newest history pairs that fit the context window next to the system prompt, the question, any
    page context, and the answer. Ollama drops the START of an over-long prompt, which is where the rules
    and docs are, so the oldest turns go first. Raises provider_error when even the docs don't fit."""
    num_ctx = options.get("num_ctx")
    if not num_ctx:  # the openai kind has no num_ctx knob; trust the provider's window
        return history
    ctx_tokens = _tokens(json.dumps(context, ensure_ascii=False)) if context is not None else 0
    budget = num_ctx - options.get("num_predict", 1536) - TOKEN_MARGIN - _tokens(system) - _tokens(question) - ctx_tokens
    if budget < 0:
        raise AnalystError(502, "provider_error",
                           "The chosen model's context window is too small for the docs. Choose another "
                           "model, or raise num_ctx in the provider config.")
    kept = list(history)
    while kept and sum(_tokens(t["content"]) for t in kept) > budget:
        kept = kept[2:]
    return kept


def run(registry, request: dict, sections=None, wait=None) -> dict:
    """Resolve the provider and model, answer in Explain or page mode, and build the documented response.
    `wait(seconds)` is called first when given: the route uses it to let a warm-up in progress finish,
    so this question reuses the docs prompt it has just read instead of reading it again."""
    started = time.monotonic()
    deadline = started + TIMEOUT_S
    resolved = registry.resolve(request["provider"], request["model"])
    mode = request.get("mode", "explain")
    if mode in ("page", "insights"):
        if not resolved.local:  # personal data; local providers only
            raise AnalystError(400, "local_only",
                               f"{mode.capitalize()} data only goes to local providers. Choose local or lan.")
    if wait is not None:
        wait(max(0.0, deadline - time.monotonic() - 5))
    options = dict(resolved.options)
    keep_alive = options.pop("keep_alive", None)
    options.setdefault("temperature", TEMPERATURE)
    secs = sections if sections is not None else corpus.sections()
    history = fit_history(explain.system_prompt(secs), request["question"], request["history"], options,
                          context=request.get("context"))

    def chat(messages, fmt):
        remaining = deadline - time.monotonic()
        if remaining < 1:
            raise ProviderError("no time left for the retry", code="timeout")
        reply = resolved.adapter.chat(resolved.model, messages, fmt=fmt, options=dict(options),
                                      keep_alive=keep_alive, timeout=remaining)
        return reply["content"]

    try:
        if mode == "page":
            result = page.answer(chat, request["question"], history, request["context"], sections=secs)
        elif mode == "insights":
            result = insights.answer(chat, request["question"], history, request["context"], sections=secs)
        else:
            result = explain.answer(chat, request["question"], history, sections=secs)
    except ProviderError as exc:
        if exc.code == "timeout":
            raise AnalystError(504, "timeout", f"No answer within {TIMEOUT_S:g} seconds. The model may still "
                                               "be loading; try again in a moment.") from None
        raise AnalystError(502, "provider_error", "The provider couldn't answer. Try again in a moment.") from None

    response = {"mode": mode, "provider": resolved.provider_id, "model": resolved.model,
                "answer": result["answer"], "abstain": result["abstain"], "citations": result["citations"],
                "verified": result["verified"], "unverified": result["unverified"], "retried": result["retried"],
                "elapsed_ms": int((time.monotonic() - started) * 1000),
                "answered_at": dt.datetime.now(TZ).isoformat(timespec="seconds")}
    if mode == "page":
        response["ui_refs"] = result.get("ui_refs", [])
    if mode == "insights":
        response["stands_out"] = result.get("stands_out", [])
        response["suggestions"] = result.get("suggestions", [])
        response["targets"] = result.get("targets", [])
    return response


def parse_warm(raw: bytes) -> dict:
    """POST /api/analyst/warm body: exactly {"provider", "model"}."""
    if len(raw) > WARM_MAX_BODY:
        raise bad("The request is too large.")
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError, RecursionError):
        raise bad("The request isn't valid JSON.") from None
    if not isinstance(data, dict) or set(data) != {"provider", "model"}:
        raise bad("A warm-up names a provider and a model, nothing else.")
    for key in ("provider", "model"):
        if not isinstance(data[key], str) or not data[key] or len(data[key]) > 200:
            raise bad(f"{key} must be a non-empty name.")
    return {"provider": data["provider"], "model": data["model"]}


def prepare_warm(registry, request: dict, sections=None):
    """A callable that loads the model and has it read the Explain system prompt, or None when the
    provider keeps no prompt cache worth warming. The prompt, num_ctx and keep_alive are exactly an
    ask's, so Ollama keeps the model loaded with the same window and reuses the prompt it has read."""
    resolved = registry.resolve(request["provider"], request["model"])
    if not getattr(resolved.adapter, "supports_warmup", False):
        return None
    options = dict(resolved.options)
    keep_alive = options.pop("keep_alive", None)
    options.setdefault("temperature", TEMPERATURE)
    options["num_predict"] = 1
    secs = sections if sections is not None else corpus.sections()
    messages = [{"role": "system", "content": explain.system_prompt(secs)},
                {"role": "user", "content": WARM_QUESTION}]

    def job():
        resolved.adapter.chat(resolved.model, messages, options=options, keep_alive=keep_alive, timeout=TIMEOUT_S)

    return job
