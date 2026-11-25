"""Docs corpus for Explain mode (stream B): the repo's docs split into citable sections.

    sections(root=REPO) -> list[Section]
        Section(id, title, source, text). Ids are stable and short (for example "M5.2" for a numbered
        METRICS.md section, "N-rules" for a docs/noteworthy.md one); `source` is the repo-relative path.
        LaTeX is reduced to plain text: it broke one model's JSON in an early prototype.
    docs_block(sections) -> str
        The DOCS block of the system prompt: "[id] title" headers followed by the text.

Sources, all tracked source files: prototype/METRICS.md, docs/noteworthy.md, and metric tip/method
text (prototype/export_derived.py TIPS and definitions, prototype/chart/state.js RAW_NOTES). Never the
generated prototype/constellation-*.json files: those hold personal data.
"""
from __future__ import annotations

import ast
from collections import namedtuple
from pathlib import Path
import re

REPO = Path(__file__).resolve().parents[2]

Section = namedtuple("Section", ["id", "title", "source", "text"])

GREEK_LETTERS = {
    "alpha": "alpha", "beta": "beta", "gamma": "gamma", "delta": "delta",
    "epsilon": "epsilon", "zeta": "zeta", "eta": "eta", "theta": "theta",
    "iota": "iota", "kappa": "kappa", "lambda": "lambda", "mu": "mu",
    "nu": "nu", "xi": "xi", "pi": "pi", "rho": "rho", "sigma": "sigma",
    "tau": "tau", "upsilon": "upsilon", "phi": "phi", "chi": "chi",
    "psi": "psi", "omega": "omega",
    "Gamma": "Gamma", "Delta": "Delta", "Theta": "Theta", "Lambda": "Lambda",
    "Xi": "Xi", "Pi": "Pi", "Sigma": "Sigma", "Upsilon": "Upsilon",
    "Phi": "Phi", "Psi": "Psi", "Omega": "Omega",
}


def clean_latex(text: str) -> str:
    """Reduces LaTeX markup to plain text while keeping numbers and formulas intact."""
    if not text:
        return ""

    # \frac{a}{b} -> a/b
    while True:
        m = re.search(r"\\frac\{([^{}]+)\}\{([^{}]+)\}", text)
        if not m:
            break
        text = text[:m.start()] + f"{m.group(1)}/{m.group(2)}" + text[m.end():]

    # \sqrt{x} -> sqrt(x)
    while True:
        m = re.search(r"\\sqrt\{([^{}]+)\}", text)
        if not m:
            break
        text = text[:m.start()] + f"sqrt({m.group(1)})" + text[m.end():]

    # Standard symbols
    text = re.sub(r"\\cdot\b", "·", text)
    text = re.sub(r"\\times\b", "×", text)
    text = re.sub(r"\\le\b|\\leq\b", "≤", text)
    text = re.sub(r"\\ge\b|\\geq\b", "≥", text)
    text = re.sub(r"\\pm\b", "±", text)
    text = re.sub(r"\\dots\b|\\cdots\b|\\ldots\b", "...", text)
    text = re.sub(r"\\lceil\b", "ceil(", text)
    text = re.sub(r"\\rceil\b", ")", text)

    # Common math functions: keep function name
    for fn in ("max", "min", "log", "ln", "exp", "sin", "cos", "tan"):
        text = re.sub(rf"\\{fn}\b", fn, text)

    # Greek letters
    for g, name in GREEK_LETTERS.items():
        text = re.sub(rf"\\{g}\b", name, text)

    # Unpack text/formatting commands like \text{...}, \mathrm{...}, \textbf{...}
    while True:
        m = re.search(r"\\[a-zA-Z]+\{([^{}]*)\}", text)
        if not m:
            break
        text = text[:m.start()] + m.group(1) + text[m.end():]

    # Strip leftover LaTeX commands
    text = re.sub(r"\\[a-zA-Z]+", "", text)

    # Strip math delimiters
    text = text.replace("$$", "").replace("$", "")

    # Strip leftover braces
    text = text.replace("{", "").replace("}", "")

    return text


def _parse_metrics_md(root: Path) -> list[Section]:
    path = root / "prototype" / "METRICS.md"
    content = path.read_text(encoding="utf-8")
    sections_list = []
    cur_id, cur_title, buf = None, None, []

    for line in content.splitlines():
        m = re.match(r"^(#{1,3})\s+(.+)$", line)
        if m:
            if buf and "".join(buf).strip():
                sections_list.append(Section(cur_id, cur_title, "prototype/METRICS.md", clean_latex("\n".join(buf).strip())))
            cur_title = m.group(2).strip()
            num_match = re.match(r"(\d+(?:\.\d+)*)\.?\s", cur_title)
            if num_match:
                cur_id = "M" + num_match.group(1)
            else:
                slug = re.sub(r"\W+", "-", cur_title.lower()).strip("-")[:20]
                cur_id = f"M-{slug}"
            buf = []
        else:
            buf.append(line)
    if buf and "".join(buf).strip():
        sections_list.append(Section(cur_id, cur_title, "prototype/METRICS.md", clean_latex("\n".join(buf).strip())))
    return sections_list


def _parse_noteworthy_md(root: Path) -> list[Section]:
    path = root / "docs" / "noteworthy.md"
    content = path.read_text(encoding="utf-8")
    sections_list = []
    cur_id, cur_title, buf = None, None, []

    for line in content.splitlines():
        m = re.match(r"^(#{1,3})\s+(.+)$", line)
        if m:
            if buf and "".join(buf).strip():
                sections_list.append(Section(cur_id, cur_title, "docs/noteworthy.md", clean_latex("\n".join(buf).strip())))
            cur_title = m.group(2).strip()
            first_word = re.sub(r"[^a-z0-9]+", "", cur_title.split()[0].lower())
            cur_id = f"N-{first_word}"
            buf = []
        else:
            buf.append(line)
    if buf and "".join(buf).strip():
        sections_list.append(Section(cur_id, cur_title, "docs/noteworthy.md", clean_latex("\n".join(buf).strip())))
    return sections_list


def _parse_export_derived(root: Path) -> list[Section]:
    path = root / "prototype" / "export_derived.py"
    source_text = path.read_text(encoding="utf-8")
    tree = ast.parse(source_text)

    tips = {}
    for node in tree.body:
        if isinstance(node, ast.Assign):
            for target in node.targets:
                if isinstance(target, ast.Name) and target.id == "TIPS" and isinstance(node.value, ast.Dict):
                    for k, v in zip(node.value.keys, node.value.values):
                        if isinstance(k, ast.Constant) and isinstance(v, ast.Constant):
                            tips[k.value] = v.value

    params = ["id_", "label", "unit", "group", "grain", "method", "cite", "better", "digits"]
    defs = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "define":
            call_args = [ast.literal_eval(a) if isinstance(a, ast.Constant) else ast.unparse(a) for a in node.args]
            kws = {kw.arg: ast.literal_eval(kw.value) if isinstance(kw.value, ast.Constant) else ast.unparse(kw.value) for kw in node.keywords}
            d = dict(zip(params, call_args))
            d.update(kws)
            defs.append(d)

    sections_list = []
    for d in defs:
        mid = d["id_"]
        label = d.get("label", mid)
        unit = d.get("unit", "")
        group = d.get("group", "")
        grain = d.get("grain", "")
        method = d.get("method", "")
        cite = d.get("cite", "")
        better = d.get("better")
        tip = tips.get(mid, "")

        parts = []
        meta = []
        if group:
            meta.append(f"Group: {group}")
        if unit:
            meta.append(f"Unit: {unit}")
        if grain:
            meta.append(f"Grain: {grain}")
        if better:
            meta.append(f"Better: {better}")
        if meta:
            parts.append(". ".join(meta) + ".")
        if tip:
            parts.append(f"Tip: {tip}")
        if method:
            parts.append(f"Method: {method}")
        if cite:
            parts.append(f"Citation: {cite}")
        body = "\n".join(parts)
        sections_list.append(Section(f"D-{mid}", label, "prototype/export_derived.py", clean_latex(body)))
    return sections_list


def _parse_raw_notes(root: Path) -> list[Section]:
    path = root / "prototype" / "chart" / "state.js"
    source_text = path.read_text(encoding="utf-8")
    m = re.search(r"RAW_NOTES\s*=\s*\{([^}]+)\}", source_text)
    sections_list = []
    if m:
        entries = re.findall(r'(\w+):\s*"([^"]+)"', m.group(1))
        for mid, note in entries:
            sections_list.append(Section(f"R-{mid}", f"Raw metric: {mid}", "prototype/chart/state.js", clean_latex(note)))
    return sections_list


def _parse_guide_md(root: Path) -> list[Section]:
    """docs/guide.md: how to use each tool on the pages. `G-<slug>` per heading; text before the
    first heading is skipped."""
    path = root / "docs" / "guide.md"
    if not path.exists():
        return []
    sections_list, cur_id, cur_title, buf, seen = [], None, None, [], set()

    def flush():
        if cur_id and "".join(buf).strip():
            sections_list.append(Section(cur_id, cur_title, "docs/guide.md", clean_latex("\n".join(buf).strip())))

    for line in path.read_text(encoding="utf-8").splitlines():
        m = re.match(r"^(#{1,3})\s+(.+)$", line)
        if m:
            flush()
            cur_title = m.group(2).strip()
            slug = re.sub(r"[^a-z0-9]+", "-", cur_title.lower()).strip("-")[:32] or "section"
            cur_id, n = f"G-{slug}", 2
            while cur_id in seen:
                cur_id, n = f"G-{slug}-{n}", n + 1
            seen.add(cur_id)
            buf = []
        else:
            buf.append(line)
    flush()
    return sections_list


def sections(root: Path | None = None) -> list[Section]:
    """Returns the docs corpus split into Section(id, title, source, text) namedtuples."""
    r = Path(root) if root else REPO
    found = (
        _parse_metrics_md(r)
        + _parse_noteworthy_md(r)
        + _parse_guide_md(r)
        + _parse_export_derived(r)
        + _parse_raw_notes(r)
    )
    # Titles are shown in the panel as plain text: drop Markdown code and emphasis marks.
    return [s._replace(title=re.sub(r"[`*]", "", s.title).strip()) for s in found]


def docs_block(sections_list: list[Section] | None = None) -> str:
    """Renders the sections as the DOCS block for the system prompt."""
    secs = sections_list if sections_list is not None else sections()
    parts = [f"[{s.id}] {s.title}\n{s.text}" for s in secs]
    return "<docs>\n" + "\n\n".join(parts) + "\n</docs>"
