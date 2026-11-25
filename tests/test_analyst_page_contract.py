"""Page mode contract: request shape, the local-only gate, the guide corpus and id tokens.
"""
import json
import unittest
from pathlib import Path

from api.analyst import corpus, verifier
from api.analyst.providers import Resolved
from tests.test_analyst_ask import HEADERS, FakeAdapter, StubRegistry, body, client

ROOT = Path(__file__).resolve().parents[1]


class LocalStub(StubRegistry):
    def resolve(self, provider_id, model):
        return super().resolve(provider_id, model)._replace(local=True)


def context(**over):
    c = {"page": "review", "view": "night", "selected_day": "2026-11-10", "range_days": 30,
         "viewport": [{"id": "signals", "title": "Signals"}],
         "selection": {"id": "signals", "title": "Signals", "highlighted_text": "", "controls": [],
                       "shown": {"z": -3.2}, "underlying": {}, "notes": [], "trimmed": False}}
    c.update(over)
    return c


def page_body(**over):
    b = body(mode="page", question="Explain this selection.", context=context())
    b.update(over)
    return b


class LocalOnlyGateTests(unittest.TestCase):
    def test_resolved_providers_are_not_local_unless_the_registry_says_so(self):
        self.assertIs(Resolved("local", "m", None, {}).local, False)

    def test_page_data_never_reaches_a_non_local_provider(self):
        adapter = FakeAdapter()
        r = client(registry=StubRegistry(adapter)).post("/api/analyst/ask", json=page_body(), headers=HEADERS)
        self.assertEqual(r.status_code, 400, r.text)
        self.assertEqual(r.json()["code"], "local_only")
        self.assertEqual(adapter.calls, [])

    def test_explain_mode_is_unaffected_by_the_gate(self):
        r = client(registry=StubRegistry(FakeAdapter())).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)

    def test_the_registry_marks_configured_local_providers(self):
        from api.analyst.providers import Registry
        cfg = json.loads((ROOT / "config" / "analyst-providers.example.json").read_text(encoding="utf-8"))
        self.assertTrue(all(p["local"] for p in cfg["providers"]))
        self.assertIn("local", Registry.resolve.__doc__ or "")


class PageRequestShapeTests(unittest.TestCase):
    def post(self, payload):
        adapter = FakeAdapter()
        return client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=payload, headers=HEADERS), adapter

    def assertBad(self, payload, code="bad_request"):
        r, adapter = self.post(payload)
        self.assertEqual((r.status_code, r.json().get("code")), (400, code), r.text)
        self.assertEqual(adapter.calls, [])

    def test_explain_mode_takes_no_context(self):
        self.assertBad(body(context=context()))

    def test_page_mode_needs_an_object_context(self):
        b = page_body()
        del b["context"]
        self.assertBad(b)
        self.assertBad(page_body(context="all of it"))

    def test_context_size_cap(self):
        big = context(selection=dict(context()["selection"], shown={"blob": "x" * 30000}))
        self.assertBad(page_body(context=big))

    def test_other_modes_are_still_unsupported(self):
        self.assertBad(body(mode="data"), code="unsupported_mode")


PAGE_GOOD = json.dumps({
    "answer": "Correlate shows a robust z of -3.2.",
    "citations": ["P-signals"],
    "abstain": False,
    "ui_refs": [],
})


class PageModeAnswerTests(unittest.TestCase):
    def test_valid_local_page_request_answers_in_page_mode(self):
        adapter = FakeAdapter(replies=[PAGE_GOOD])
        r = client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=page_body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        d = r.json()
        self.assertEqual(d["mode"], "page")
        self.assertEqual(d["provider"], "local")
        self.assertEqual(d["model"], "qwen3.8:latest")
        self.assertEqual(d["citations"][0]["id"], "P-signals")
        self.assertEqual(d["citations"][0]["source"], "page")
        self.assertEqual(d["citations"][0]["title"], "Signals")
        self.assertEqual(d["ui_refs"], [])
        self.assertTrue(d["verified"])
        self.assertEqual(len(adapter.calls), 1)


class GuideCorpusTests(unittest.TestCase):
    def test_guide_sections_join_the_corpus_with_g_ids(self):
        secs = corpus.sections()
        guide = [s for s in secs if s.source == "docs/guide.md"]
        self.assertTrue(guide, "docs/guide.md contributes at least one section")
        self.assertTrue(all(s.id.startswith("G-") for s in guide))
        self.assertEqual(len({s.id for s in secs}), len(secs), "ids stay unique")

    def test_guide_and_page_ids_are_not_counted_as_numbers(self):
        self.assertEqual(verifier.verify_numbers("See G-fdr-scan-2 and P-daytime-lab-3.", ["nothing"]), [])


class ReviewPageScriptsTests(unittest.TestCase):
    def test_registry_and_describers_load_before_the_panel_in_their_own_blocks(self):
        html = (ROOT / "prototype" / "review" / "index.html").read_text(encoding="utf-8")
        order = [html.index(f'<script src="{name}"></script>') for name in
                 ("analyst_sections.js", "analyst_sections_b1.js", "analyst_sections_b2.js", "analyst_panel.js")]
        self.assertEqual(order, sorted(order))
        lines = [l.strip() for l in html.splitlines()]
        for name in ("analyst_sections.js", "analyst_sections_b1.js", "analyst_sections_b2.js", "analyst_panel.js"):
            i = lines.index(f'<script src="{name}"></script>')
            self.assertFalse(lines[i - 1].startswith("<script src="), name + " starts its own script block")


if __name__ == "__main__":
    unittest.main()


class AgentWrapperTests(unittest.TestCase):
    def test_every_agent_block_has_its_own_section_root(self):
        stage = (ROOT / "prototype" / "review" / "stage.js").read_text(encoding="utf-8")
        self.assertEqual(stage.count(">Agent load</h2>"), 3)
        self.assertEqual(stage.count('<div class="agent-load" id="agentLoad">'), 3)


class GoldenCaseContextTests(unittest.TestCase):
    def test_every_golden_page_context_passes_validation(self):
        # A live run caught two guide cases the server refused (camelCase id, chart page).
        from api.analyst import page
        from tests import analyst_golden_page
        for c in analyst_golden_page.CASES:
            with self.subTest(case=c["id"]):
                page.validate_context(c["context"])


class PageRulesTests(unittest.TestCase):
    def test_rules_keep_ids_out_of_prose_and_never_judge_a_condition(self):
        from api.analyst import page
        self.assertIn("never write control ids in the answer", page.PAGE_RULES)
        self.assertIn("whether you have", page.PAGE_RULES)


class UiRefsCapTests(unittest.TestCase):
    def test_at_most_five_show_me_refs_per_answer(self):
        # Live check: an FDR-scan answer named 12 controls, which buried the useful ones.
        import json as _json
        from api.analyst import page
        controls = [{"id": f"c{i}", "label": f"Control {i}", "value": i} for i in range(8)]
        ctx = context(selection=dict(context()["selection"], controls=controls))
        reply = _json.dumps({"answer": "x", "citations": [], "abstain": False, "ui_refs": [c["id"] for c in controls]})
        out = page.answer(lambda m, f: reply, "Explain this selection.", [], ctx, sections=[])
        self.assertEqual([r["id"] for r in out["ui_refs"]], ["c0", "c1", "c2", "c3", "c4"])
        self.assertIn("at most 5", page.PAGE_RULES)


class OutdoorWrapperTests(unittest.TestCase):
    def test_outdoor_has_its_own_section_root_before_agent_load(self):
        # The Outdoor outline took in the whole panel, Agent load included.
        import re
        stage = (ROOT / "prototype" / "review" / "stage.js").read_text(encoding="utf-8")
        pattern = (r'<div class="outdoor-wx" id="outdoorWx"><h2>Outdoor · Open-Meteo</h2>\s*'
                   r'\$\{outdoorRows\(date\)\}\s*</div>\s*<div class="agent-load" id="agentLoad">')
        self.assertEqual(len(re.findall(pattern, stage)), 3)

