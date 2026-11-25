"""Static checks on the page sources.

Each page's index.html must be well-formed (one html/head/body, every element closed in order),
have unique ids, show no attribute text as page text, and reference only files that exist.
The rendered pages get the runtime counterpart: markupScan in prototype/step_fns.mjs.
"""
import re
import unittest
from html.parser import HTMLParser
from pathlib import Path

PROTO = Path(__file__).resolve().parents[1] / "prototype"
PAGES = [PROTO / "chart" / "index.html", PROTO / "review" / "index.html"]
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"}
RAW = {"script", "style"}
LEAK = re.compile(r'(^|\s)[a-z][\w:-]*="', re.I)


class Audit(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.problems, self.stack, self.ids, self.counts, self.refs = [], [], {}, {}, []

    def line(self):
        return self.getpos()[0]

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        self.counts[tag] = self.counts.get(tag, 0) + 1
        if "id" in a:
            if a["id"] in self.ids:
                self.problems.append(f'duplicate id "{a["id"]}" (lines {self.ids[a["id"]]} and {self.line()})')
            self.ids[a["id"]] = self.line()
        if tag == "link" and a.get("rel") == "stylesheet" and not (a.get("href") or "").startswith("http"):
            self.refs.append(a.get("href") or "")
        if tag == "script" and a.get("src"):
            self.refs.append(a["src"])
        if tag not in VOID:
            self.stack.append((tag, self.line()))

    def handle_endtag(self, tag):
        if tag in VOID:
            return
        if self.stack and self.stack[-1][0] == tag:
            self.stack.pop()
            return
        top = self.stack[-1] if self.stack else None
        self.problems.append(f"</{tag}> at line {self.line()} closes " + (f"<{top[0]}> from line {top[1]}" if top else "nothing"))
        if any(t == tag for t, _ in self.stack):
            while self.stack and self.stack.pop()[0] != tag:
                pass

    def handle_data(self, data):
        if self.stack and self.stack[-1][0] in RAW:
            return
        if LEAK.search(data):
            self.problems.append(f"attribute text shown as page text at line {self.line()}: {data.strip()[:60]!r}")

    def close(self):
        super().close()
        self.problems += [f"<{t}> from line {ln} is never closed" for t, ln in self.stack]
        self.problems += [f"{n} <{t}> elements (want 1)" for t in ("html", "head", "body") if (n := self.counts.get(t, 0)) != 1]


def audit(text, base=None):
    p = Audit()
    p.feed(text)
    p.close()
    if base is not None:
        p.problems += [f"missing file {r}" for r in p.refs if not (base / r).is_file()]
    return p.problems


SKELETON = "<!doctype html><html><head><title>t</title></head><body>{}</body></html>"


class TestPageSources(unittest.TestCase):
    def test_pages_are_clean(self):
        for page in PAGES:
            with self.subTest(page=page.parent.name):
                self.assertEqual(audit(page.read_text(encoding="utf-8"), page.parent), [])

    def test_pages_reference_the_shared_modules(self):
        for page in PAGES:
            p = Audit()
            p.feed(page.read_text(encoding="utf-8"))
            with self.subTest(page=page.parent.name):
                self.assertIn("../shared/core.js", p.refs)
                self.assertIn("../shared/logbook.js", p.refs)


class TestAuditCatchesBrokenMarkup(unittest.TestCase):
    """Each planted defect must be reported, or the clean result above means nothing."""

    def check(self, body, expect):
        problems = audit(SKELETON.format(body), PROTO / "chart")
        self.assertTrue(any(expect in p for p in problems), problems)

    def test_baseline_skeleton_is_clean(self):
        self.assertEqual(audit(SKELETON.format("<div id='a'><p>ok = fine</p></div>")), [])

    def test_leaked_attribute_text(self):  # the original bug shape
        self.check('<div class="seg"> role="group"><button>1</button></div>', "attribute text")

    def test_misnested_tags(self):
        self.check("<div><span></div></span>", "closes <span>")

    def test_unclosed_tag(self):
        self.check("<section><div></div>", "<section> from line")

    def test_duplicate_id(self):
        self.check('<div id="ops"></div><div id="ops"></div>', 'duplicate id "ops"')

    def test_missing_referenced_file(self):
        self.check('<script src="nope.js"></script>', "missing file nope.js")


if __name__ == "__main__":
    unittest.main()
