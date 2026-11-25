"""Page mode (stream A): explain a selected section of the review page with its data.

    answer(chat, question, history, context, *, sections=None) -> dict
        chat(messages, fmt) -> str   the chosen LOCAL model, already bound (ask.run checks `local` first)
        context                      the request's page context (docs/analyst.md, "Page mode"); validate
                                     its shape here and raise AnalystError(400, "bad_request") on a bad one
        Returns explain.answer's fields plus "ui_refs": [{"id", "label"}], control ids taken only from
        context.selection.controls.

Prompt layout: the system message stays exactly explain.system_prompt(sections), so the cached docs prefix
is shared by both modes. Page rules and the context go in the user turn, with user-written text (notes,
highlighted text) marked as data. Numbers are verified against the docs, the context and the user's own
messages. The page context is cited as "P-<selection id>" (title: the selection's, source: "page").
"""
from __future__ import annotations

import datetime as dt
import json
import math
import re
from typing import Any, Callable

from . import explain
from .corpus import Section, docs_block, sections as get_sections
from .errors import AnalystError
from .verifier import normalize, parse_answer, verify_citations, verify_numbers

PAGE_RULES = """Page mode rules:
- Explain what the selection shows using only its values and the docs.
- Name controls by their visible labels; never write control ids in the answer text. Put the ids of the controls you mention in "ui_refs" (an array of control id strings), at most 5, the ones that matter most.
- Cite "P-<selection id>" for page values and section data, and docs section ids for methods and metrics.
- If selection.trimmed is true, say that part of the section was too large to send.
- With no selection, describe what is on screen from the viewport titles only.
- Never operate controls, only say which to use.
- If it looks like a duck, call it a duck: state a clear pattern plainly with its strength, don't hedge it into nothing, and say what such a pattern usually goes with (illness, heavy training load, short or late sleep, heat), worded as a reading of the data ("this looks like a rough night", "this looks like the cold you logged"), never a diagnosis. Never say whether you have, or don't have, a disease or condition; that is a diagnosis. If asked whether you have a disease or condition, set "abstain" to true, say the data can't tell that, and explain what the value does mean. Also never forecast symptoms, flares or relapses, and never advise on medication or treatment; if asked, set "abstain" to true, say you can't, and explain what the value does mean.

Reply with only a JSON object: {"answer": "...", "citations": ["..."], "abstain": false, "ui_refs": ["..."]}"""

SCHEMA = {
    "type": "object",
    "properties": {
        "answer": {"type": "string"},
        "citations": {"type": "array", "items": {"type": "string"}},
        "abstain": {"type": "boolean"},
        "ui_refs": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["answer", "citations", "abstain", "ui_refs"],
}

CONTEXT_ALLOWED_KEYS = {"page", "view", "selected_day", "range_days", "viewport", "selection"}
SELECTION_ALLOWED_KEYS = {
    "id",
    "title",
    "highlighted_text",
    "controls",
    "shown",
    "underlying",
    "notes",
    "trimmed",
}

CONTROL_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,63}$")
UI_REFS_MAX = 5  # "Show me" buttons per answer; more buried the useful ones in live checks
SELECTION_ID_RE = re.compile(r"^[a-z][a-z0-9-]{1,40}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _bad_context(detail: str) -> AnalystError:
    return AnalystError(400, "bad_request", detail)


def _validate_data_nesting(val: Any, depth: int = 1) -> None:
    if depth > 6:
        raise _bad_context("Data nesting depth exceeds limit of 6.")
    if isinstance(val, str):
        if len(val) > 500:
            raise _bad_context("String length in data exceeds limit of 500 characters.")
    elif isinstance(val, bool) or val is None:
        pass
    elif isinstance(val, (int, float)):
        if not math.isfinite(val):
            raise _bad_context("Numeric values in data must be finite.")
    elif isinstance(val, dict):
        for k, v in val.items():
            if not isinstance(k, str) or len(k) > 500:
                raise _bad_context("Object keys in data must be strings up to 500 characters.")
            _validate_data_nesting(v, depth + 1)
    elif isinstance(val, list):
        for item in val:
            _validate_data_nesting(item, depth + 1)
    else:
        raise _bad_context("Invalid data type in selection.")


def validate_context(context: Any) -> None:
    """Validates page context against every limit in docs/analyst.md.

    Raises AnalystError(400, "bad_request", ...) with a plain message that echoes none of the data.
    """
    if not isinstance(context, dict):
        raise _bad_context("Page context must be a JSON object.")

    serialized = json.dumps(context, ensure_ascii=False, separators=(",", ":"))
    if len(serialized) > 24000:
        raise _bad_context("The page context is over 24000 characters.")

    unknown_keys = set(context) - CONTEXT_ALLOWED_KEYS
    if unknown_keys:
        raise _bad_context("Unknown field in page context.")

    if context.get("page") != "review":
        raise _bad_context("page must be review.")

    view = context.get("view")
    if view is not None and view not in ("night", "fullday", "day"):
        raise _bad_context("Invalid view in page context.")

    selected_day = context.get("selected_day")
    if selected_day is not None:
        if not isinstance(selected_day, str) or not DATE_RE.match(selected_day):
            raise _bad_context("Invalid selected_day in page context.")
        try:
            dt.date.fromisoformat(selected_day)
        except ValueError:
            raise _bad_context("Invalid selected_day date in page context.")

    range_days = context.get("range_days")
    if range_days is not None and (isinstance(range_days, bool) or range_days not in (30, 90)):
        raise _bad_context("Invalid range_days in page context.")

    viewport = context.get("viewport")
    if "viewport" not in context or not isinstance(viewport, list) or len(viewport) > 40:
        raise _bad_context("viewport must be a list of up to 40 items.")

    for item in viewport:
        if not isinstance(item, dict) or set(item) != {"id", "title"}:
            raise _bad_context("Each viewport item must have id and title.")
        if not isinstance(item["id"], str) or not item["id"] or len(item["id"]) > 100:
            raise _bad_context("Invalid viewport item id.")
        if not isinstance(item["title"], str) or len(item["title"]) > 200:
            raise _bad_context("Invalid viewport item title.")

    selection = context.get("selection")
    if "selection" not in context:
        raise _bad_context("selection must be present in page context.")
    if selection is not None:
        if not isinstance(selection, dict):
            raise _bad_context("selection must be an object or null.")
        if not SELECTION_ALLOWED_KEYS.issubset(set(selection)):
            raise _bad_context("Missing required field in selection.")
        if set(selection) - SELECTION_ALLOWED_KEYS:
            raise _bad_context("Unknown field in selection.")

        sel_id = selection.get("id")
        if not isinstance(sel_id, str) or not SELECTION_ID_RE.match(sel_id):
            raise _bad_context("Invalid selection id format.")

        title = selection.get("title")
        if not isinstance(title, str) or len(title) > 200:
            raise _bad_context("Invalid selection title.")

        trimmed = selection.get("trimmed")
        if not isinstance(trimmed, bool):
            raise _bad_context("trimmed must be a boolean.")

        ht = selection.get("highlighted_text")
        if not isinstance(ht, str) or len(ht) > 1000:
            raise _bad_context("highlighted_text must be a string up to 1000 characters.")

        notes = selection.get("notes")
        if not isinstance(notes, list) or len(notes) > 20:
            raise _bad_context("notes must be a list of up to 20 items.")
        for note in notes:
            if not isinstance(note, str) or len(note) > 500:
                raise _bad_context("Each note must be a string up to 500 characters.")

        controls = selection.get("controls")
        if not isinstance(controls, list) or len(controls) > 40:
            raise _bad_context("controls must be a list of up to 40 items.")
        for c in controls:
            if not isinstance(c, dict) or set(c) != {"id", "label", "value"}:
                raise _bad_context("Each control must have id, label, and value.")
            if not isinstance(c["id"], str) or not CONTROL_ID_RE.match(c["id"]):
                raise _bad_context("Invalid control id format.")
            if not isinstance(c["label"], str) or len(c["label"]) > 120:
                raise _bad_context("Invalid control label.")
            v = c["value"]
            if isinstance(v, bool):
                pass
            elif isinstance(v, (int, float)):
                if not math.isfinite(v):
                    raise _bad_context("Control value numeric must be finite.")
            elif isinstance(v, str):
                if len(v) > 200:
                    raise _bad_context("Control value string must be at most 200 characters.")
            elif v is None:
                pass
            else:
                raise _bad_context("Invalid control value type.")

        _validate_data_nesting(selection.get("shown"))
        _validate_data_nesting(selection.get("underlying"))


def build_user_prompt(question: str, context: dict) -> str:
    """Builds the user turn: page rules, the context as JSON, user text (notes, highlighted text), the question.
    User-written text goes only inside <user_text>; the JSON in <page_context> carries the page's own data."""
    parts = [PAGE_RULES, ""]
    selection = context.get("selection")
    if selection and selection.get("id"):
        parts.append(f'Page citation id for this selection: "P-{selection["id"]}".')
        parts.append("")

    data = dict(context)
    if selection:
        data["selection"] = {k: v for k, v in selection.items() if k not in ("notes", "highlighted_text")}
    parts.append(f"<page_context>\n{json.dumps(data, ensure_ascii=False)}\n</page_context>")
    parts.append("")

    user_text_parts = []
    if selection:
        ht = selection.get("highlighted_text")
        if ht:
            user_text_parts.append(f"Highlighted text:\n{ht}")
        notes = selection.get("notes")
        if notes:
            user_text_parts.append("Notes:\n" + "\n".join(f"- {n}" for n in notes))

    if user_text_parts:
        parts.append("<user_text>\n" + "\n\n".join(user_text_parts) + "\n</user_text>")
        parts.append("")

    parts.append(question)
    return "\n".join(parts)


def _is_valid_reply(obj: Any) -> bool:
    if not isinstance(obj, dict):
        return False
    if not isinstance(obj.get("answer"), str):
        return False
    if not isinstance(obj.get("abstain"), bool):
        return False
    cites = obj.get("citations")
    if not isinstance(cites, list) or not all(isinstance(c, str) for c in cites):
        return False
    ui_refs = obj.get("ui_refs")
    if not isinstance(ui_refs, list):
        return False
    if not all(isinstance(r, str) or (isinstance(r, dict) and isinstance(r.get("id"), str)) for r in ui_refs):
        return False
    return True


def _call_chat(chat: Callable, messages: list[dict], schema: dict) -> str:
    raw = chat(messages, schema)
    return raw if isinstance(raw, str) else ""


def answer(
    chat: Callable,
    question: str,
    history: list[dict],
    context: dict,
    *,
    sections: list[Any] | None = None,
) -> dict:
    """Answers a question in Page mode, verifying citations, numbers, and ui_refs."""
    validate_context(context)

    secs = sections if sections is not None else get_sections()
    docs_text = docs_block(secs)
    system = explain.system_prompt(secs)

    messages = [{"role": "system", "content": system}]
    for turn in history:
        messages.append({"role": turn["role"], "content": turn["content"]})
    user_prompt = build_user_prompt(question, context)
    messages.append({"role": "user", "content": user_prompt})

    raw = _call_chat(chat, messages, SCHEMA)
    obj, _ = parse_answer(raw)
    retried = False

    if not _is_valid_reply(obj):
        retry_messages = list(messages) + [
            {"role": "assistant", "content": raw},
            {
                "role": "user",
                "content": 'Reply now with only the JSON object {"answer": ..., "citations": [...], "abstain": ..., "ui_refs": [...]}.',
            },
        ]
        raw_retry = _call_chat(chat, retry_messages, SCHEMA)
        obj, _ = parse_answer(raw_retry)
        retried = True
        if not _is_valid_reply(obj):
            raise AnalystError(502, "bad_answer", "The model's reply couldn't be read, even after one retry.")

    # Valid citations: docs sections + P-<selection id>
    valid_ids: dict[str, Section] = {s.id: s for s in secs}
    selection = context.get("selection")
    page_cite_id = None
    if selection and selection.get("id"):
        page_cite_id = f"P-{selection['id']}"
        valid_ids[page_cite_id] = Section(
            id=page_cite_id,
            title=selection.get("title") or selection["id"],
            source="page",
            text="",
        )

    valid_cites, dropped_cites = verify_citations(obj["citations"], valid_ids)
    citations_verified = (len(dropped_cites) == 0)
    citations_out = [
        {"id": valid_ids[cid].id, "title": valid_ids[cid].title, "source": valid_ids[cid].source}
        for cid in valid_cites
    ]

    # Numbers check against docs, context JSON, and user turns (earlier assistant turns excluded)
    context_json = json.dumps(context, ensure_ascii=False)
    allowed_texts = [docs_text, context_json, question]
    for turn in history:
        if turn.get("role") == "user" and turn.get("content"):
            allowed_texts.append(turn["content"])

    unverified = verify_numbers(obj["answer"], allowed_texts)
    numbers_verified = (len(unverified) == 0)

    verified = bool(citations_verified and numbers_verified)

    # ui_refs check: only ids present in selection.controls, mapped to {"id", "label"}
    controls_map: dict[str, str] = {}
    if selection and selection.get("controls"):
        for c in selection["controls"]:
            if isinstance(c, dict) and "id" in c and "label" in c:
                controls_map[c["id"]] = c["label"]

    ui_refs_out: list[dict[str, str]] = []
    seen_refs: set[str] = set()
    for ref in obj.get("ui_refs", []):
        ref_id = ref if isinstance(ref, str) else ref.get("id") if isinstance(ref, dict) else None
        if not ref_id or not isinstance(ref_id, str):
            continue
        norm_ref = normalize(ref_id).strip()
        if norm_ref in controls_map and norm_ref not in seen_refs and len(ui_refs_out) < UI_REFS_MAX:
            seen_refs.add(norm_ref)
            ui_refs_out.append({"id": norm_ref, "label": controls_map[norm_ref]})

    return {
        "answer": obj["answer"],
        "abstain": obj["abstain"],
        "citations": citations_out,
        "verified": verified,
        "unverified": unverified,
        "retried": retried,
        "ui_refs": ui_refs_out,
    }
