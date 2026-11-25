#!/usr/bin/env python3
"""Assemble the prototype pages from real sources:  <page>/index.html + CSS/JS files -> constellation-<page>.html

    python3 build.py            # every page
    python3 build.py chart      # one page

Inlining rule (paths are relative to the page directory; http(s) URLs are left alone):
  - consecutive lines `<link rel="stylesheet" href="x.css" />` become ONE <style> block;
  - consecutive lines `<script src="x.js"></script>` become ONE <script> block, so split
    modules still share one script scope (top-level const/let and function hoisting
    behave exactly as in a single file; order matters). A JSON file can join the block
    as `<script src="x.json" data-const="NAME"></script>` -> `const NAME = <minified JSON>;`.
Then the data is injected: DATA / DERIVED placeholders and the Lightweight Charts library.
`__PORT__` in any inlined source becomes CONSTELLATION_PORT (default 8765).
"""
import json
import os
import re
import sys
from pathlib import Path

BASE = Path(__file__).resolve().parent
PORT = os.environ.get("CONSTELLATION_PORT", "8765")
STYLE = re.compile(r'^(\s*)<link rel="stylesheet" href="(?![a-z]+:)([^"]+\.css)" />$')
SCRIPT = re.compile(r'^(\s*)<script src="(?![a-z]+:)([^"]+\.js|[^"]+\.json(?=" data-const))"(?: data-const="(\w+)")?></script>$')


def _source(path, indent, const=None):
    if const:
        blob = json.dumps(json.loads(path.read_text(encoding="utf-8")), separators=(",", ":")).replace("</", "<\\/")
        return f"{indent}  const {const} = {blob};\n"
    text = path.read_text(encoding="utf-8")
    if not text.endswith("\n"):
        raise SystemExit(f"{path}: must end with a newline")
    return text


def inline(page):
    """<page>/index.html with local stylesheet and script references inlined (the page template)."""
    page_dir = BASE / page
    out, group = [], None  # group: (kind, indent, [(file, const)])

    def flush(g):
        if g:
            kind, indent, files = g
            tag = "style" if kind == "css" else "script"
            body = "".join(_source((page_dir / f).resolve(), indent, c) for f, c in files)
            out.append(f"{indent}<{tag}>\n{body}{indent}</{tag}>")

    for line in (page_dir / "index.html").read_text(encoding="utf-8").split("\n"):
        m, kind = STYLE.match(line), "css"
        if not m:
            m, kind = SCRIPT.match(line), "js"
        ref = (m.group(2), m.group(3) if kind == "js" else None) if m else None
        if m and group and group[0] == kind and group[1] == m.group(1):
            group[2].append(ref)
            continue
        flush(group)
        group = (kind, m.group(1), [ref]) if m else None
        if not m:
            out.append(line)
    flush(group)
    return "\n".join(out).replace("__PORT__", PORT)


def _replace_once(text, needle, value):
    if text.count(needle) != 1:
        raise SystemExit("placeholder missing or repeated: " + needle)
    return text.replace(needle, value, 1)


def _load(name):
    return json.loads((BASE / name).read_text(encoding="utf-8"))


# Keys a snapshot from before they existed may lack; the pages read a missing one as empty.
OPTIONAL_DERIVED = ("null_reasons",)


def _derived(keys):
    derived = _load("constellation-derived.json")
    return json.dumps({k: derived[k] for k in keys if k in derived or k not in OPTIONAL_DERIVED},
                      ensure_ascii=False, separators=(",", ":"))


def inject_chart(tpl):
    lwc = (BASE / "lightweight-charts.standalone.production.js").read_text(encoding="utf-8").replace("</script", "<\\/script")
    tpl = _replace_once(tpl, "<script>/*__LWC__*/</script>", "<script>" + lwc + "</script>")
    data = (BASE / "constellation-chart-data.json").read_text(encoding="utf-8")
    html = _replace_once(tpl, "const DATA = null; //__DATA__", "const DATA = " + data + ";")
    keys = ("generated_at", "conventions", "location", "defs", "daily", "flags", "findings")
    return _replace_once(html, "const DERIVED = null; //__DERIVED__", "const DERIVED = " + _derived(keys) + ";")


PAGES = {"chart": inject_chart}


def inject_review(tpl):
    raw = _load("constellation-data.json")
    if (BASE / "constellation-chart-data.json").exists():
        chart = _load("constellation-chart-data.json")
        if "intra" in chart:
            raw["intra"] = chart["intra"]
    data = json.dumps(raw, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = _replace_once(tpl, "const DATA = null; //__DATA__", "const DATA = " + data + ";")
    keys = ("generated_at", "conventions", "location", "defs", "daily", "adi_parts", "flags", "findings", "null_reasons")
    blob = _derived(keys).replace("</", "<\\/")
    return _replace_once(html, "const DERIVED = null; //__DERIVED__", "const DERIVED = " + blob + ";")


PAGES = {"chart": inject_chart, "review": inject_review}


def build(page):
    html = PAGES[page](inline(page))
    out = BASE / f"constellation-{page}.html"
    out.write_text(html, encoding="utf-8")
    print("built", out.name, out.stat().st_size)


if __name__ == "__main__":
    names = sys.argv[1:] or list(PAGES)
    unknown = [n for n in names if n not in PAGES]
    if unknown:
        raise SystemExit("unknown page(s): " + ", ".join(unknown) + "; pages: " + ", ".join(PAGES))
    for name in names:
        build(name)
