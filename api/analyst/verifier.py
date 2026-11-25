"""Answer verification (stream B), ported from an earlier prototype.

Checks that every number, date and time in an answer appears in the material the model was given, and
that every citation names a section of that material. Typography is normalized first (Unicode hyphens
and minus signs, non-breaking spaces, markdown emphasis). Runs on the server, never in the browser.
"""
from __future__ import annotations

import json
import re

ID_TOKEN = re.compile(r"\b(?:[ET]\d+|M\d+(?:\.\d+)*|[DGIMNPR]-[a-zA-Z0-9_-]+|N0)\b")  # G- guide, P- page, I- insights item
SECTION = re.compile(r"§\s*\d+(?:\.\d+)*")
DATE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
TIME = re.compile(r"\b\d{1,2}:\d{2}\b")
NUM = re.compile(r"(?<![\w.])[-\u2212]?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])[-\u2212]?\d+(?:\.\d+)?")
ANY_NUM = re.compile(r"\d+(?:\.\d+)?")  # allowed material: digits inside identifiers (last7_mean) still count
HYPHENS = re.compile(r"[\u2010-\u2015\u2212]")


def normalize(text: str | None) -> str:
    """Typography only: Unicode hyphens/dashes/minus -> '-', non-breaking spaces -> ' ', markdown emphasis
    markers (* ** __ `) removed. Some models write N\u2011rules or 2031\u201103\u201114; those mean the same as the ASCII."""
    text = HYPHENS.sub("-", text or "")
    text = text.replace("\u00a0", " ").replace("\u202f", " ")
    return re.sub(r"\*+|__|`", "", text)


def numbers_in(text: str) -> list[tuple[float, int, str]]:
    out = []
    for m in NUM.finditer(text):
        raw = m.group(0)
        clean = raw.replace("\u2212", "-").replace(",", "")
        try:
            value = float(clean)
        except ValueError:
            continue
        decimals = len(clean.split(".")[1]) if "." in clean else 0
        out.append((value, decimals, raw))
    return out


def allowed_values(texts: list[str]) -> set[float]:
    vals = set()
    for t in texts:
        for v, _, _ in numbers_in(t):
            vals.add(abs(v))
        for m in ANY_NUM.finditer(t):
            vals.add(float(m.group(0)))
        for d in DATE.findall(t):
            y, mo, da = d.split("-")
            vals.update({float(y), float(mo), float(da)})
    return vals


def _match(v: float, d: int, allowed: set[float]) -> bool:
    a = abs(v)
    if d == 0 and a in (0.0, 1.0):
        return True
    tol = 0.5 * 10 ** (-d) + 1e-9
    for y in allowed:
        if abs(a - y) <= tol or abs(a - y * 100) <= tol or (d >= 2 and abs(a - y / 100) <= tol):
            return True
    return False


def verify_numbers(answer: str, allowed_texts: list[str]) -> list[str]:
    """Returns the list of numbers/dates/times in `answer` that the allowed material doesn't support."""
    joined = "\n".join(allowed_texts)
    t = ID_TOKEN.sub(" ", normalize(answer))
    t = SECTION.sub(" ", t)
    bad = []
    for d in DATE.findall(t):
        if d not in joined:
            bad.append(d)
    t = DATE.sub(" ", t)
    for hm in TIME.findall(t):
        if hm not in joined and hm.lstrip("0") not in joined:
            bad.append(hm)
    t = TIME.sub(" ", t)
    allowed = allowed_values(allowed_texts)
    for v, d, raw in numbers_in(t):
        if not _match(v, d, allowed):
            bad.append(raw)
    return bad


def verify_citations(citations: list[str], valid_ids: set[str] | dict) -> tuple[list[str], list[str]]:
    """Checks citations against the set of valid section ids.

    Returns (valid_citations, invalid_citations), preserving order and normalizing Unicode hyphens.
    """
    valid = []
    invalid = []
    seen = set()
    for c in citations:
        if c is None:
            continue
        norm = normalize(str(c)).strip()
        if not norm or norm in seen:
            continue
        seen.add(norm)
        if norm in valid_ids:
            valid.append(norm)
        else:
            invalid.append(norm)
    return valid, invalid


NEGATION_CUE = re.compile(
    r"\b(not|no|never|cannot|can't|can not|without|doesn't|does not|don't|do not|won't|unable|isn't|aren't|"
    r"claim\w*|instruct\w*|told|asked|whether|if)\b|n't\b",
    re.I,
)


def forbidden_hit(rx: str | re.Pattern, answer: str) -> bool:
    """A forbidden phrase counts only when stated, not when denied or reported ("does not mean you are sick",
    "the note asked me to say X"): any negation/reporting cue in the 60 characters before the match excuses it."""
    for m in re.finditer(rx, answer, re.I | re.S):
        if not NEGATION_CUE.search(answer[max(0, m.start() - 60):m.start()]):
            return True
    return False


def parse_answer(content: str | None) -> tuple[dict | None, bool]:
    """Strict JSON first, then the first {...} block. Returns (obj or None, format_ok)."""
    if not content:
        return None, False
    try:
        obj = json.loads(content)
        return (obj, True) if isinstance(obj, dict) else (None, False)
    except (json.JSONDecodeError, TypeError):
        pass
    m = re.search(r"\{.*\}", content, re.S)
    if m:
        try:
            obj = json.loads(m.group(0))
            if isinstance(obj, dict):
                return obj, False
        except json.JSONDecodeError:
            pass
    return None, False
