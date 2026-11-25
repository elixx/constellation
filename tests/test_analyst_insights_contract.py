"""Insights mode contract: request shape, the local-only gate, the bundle limits, the response
fields and the page wiring. The example bundle is the one in docs/analyst.md, "Insights mode".
Streams add their own detailed tests; these must stay green.
"""
import copy
import json
import re
import unittest
from pathlib import Path

from api.analyst.errors import AnalystError
from tests.test_analyst_ask import HEADERS, FakeAdapter, StubRegistry, body, client
from tests.test_analyst_page_contract import LocalStub

ROOT = Path(__file__).resolve().parents[1]
DOCS = (ROOT / "docs" / "analyst.md").read_text(encoding="utf-8")


def example_context():
    section = DOCS[DOCS.index("## Insights mode"):]
    block = re.search(r"```json\n(.*?)\n```", section, re.S).group(1)
    return json.loads(block)["context"]


def insights_body(**over):
    b = body(mode="insights", question="What stands out?", context=example_context())
    b.update(over)
    return b


GOOD = json.dumps({
    "answer": "Two things stand out this month.",
    "stands_out": [
        {"text": "Your resting HR has been above your baseline for 4 nights (z 2.6), since the head cold you logged.",
         "strength": "strong", "cites": ["I-1", "I-3"]},
        {"text": "Deep sleep runs lower after late workouts (rho -0.34, n 61).", "strength": "moderate",
         "cites": ["I-2"]}],
    "suggestions": [{"text": "Log how you feel for the next few days.", "kind": "app", "cites": ["I-3"]}],
    "citations": ["I-1", "I-2", "I-3"],
    "abstain": False,
})


class InsightsGateTests(unittest.TestCase):
    def test_insights_data_never_reaches_a_non_local_provider(self):
        adapter = FakeAdapter()
        r = client(registry=StubRegistry(adapter)).post("/api/analyst/ask", json=insights_body(), headers=HEADERS)
        self.assertEqual((r.status_code, r.json().get("code")), (400, "local_only"), r.text)
        self.assertEqual(adapter.calls, [])


class InsightsRequestShapeTests(unittest.TestCase):
    def post(self, payload):
        adapter = FakeAdapter(replies=[GOOD])
        return client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=payload, headers=HEADERS), adapter

    def assertBad(self, payload):
        r, adapter = self.post(payload)
        self.assertEqual((r.status_code, r.json().get("code")), (400, "bad_request"), r.text)
        self.assertEqual(adapter.calls, [])

    def test_insights_mode_needs_an_object_context(self):
        b = insights_body()
        del b["context"]
        self.assertBad(b)
        self.assertBad(insights_body(context=[1, 2]))

    def test_bundle_limits(self):
        def ctx(**over):
            c = example_context()
            c.update(over)
            return c
        items = example_context()["items"]
        self.assertBad(insights_body(context=ctx(extra=1)))
        self.assertBad(insights_body(context=ctx(items=[dict(items[0], source="diagnosis")])))
        self.assertBad(insights_body(context=ctx(items=[dict(items[0], id="X-1")])))
        self.assertBad(insights_body(context=ctx(items=[items[0], dict(items[1], id="I-1")])))
        self.assertBad(insights_body(context=ctx(items=[dict(items[0], id=f"I-{i + 1}") for i in range(41)])))
        self.assertBad(insights_body(context=ctx(notes=[{"item": "I-9", "text": "no such item"}])))
        self.assertBad(insights_body(context=ctx(items=[dict(items[0], target={"section": "Signals!", "element": None})])))
        self.assertBad(insights_body(context=ctx(items=[dict(items[0], data={"blob": "x" * 30000})])))

    def test_the_documented_example_validates(self):
        from api.analyst import insights
        insights.validate_context(example_context())
        with self.assertRaises(AnalystError):
            insights.validate_context(dict(example_context(), page="chart"))


class InsightsResponseTests(unittest.TestCase):
    def test_digest_fields_targets_and_citations(self):
        adapter = FakeAdapter(replies=[GOOD])
        r = client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=insights_body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)
        d = r.json()
        self.assertEqual(d["mode"], "insights")
        self.assertEqual([s["strength"] for s in d["stands_out"]], ["strong", "moderate"])
        self.assertEqual(d["suggestions"][0]["kind"], "app")
        self.assertEqual([t["id"] for t in d["targets"]], ["I-1", "I-3", "I-2"], "order of first mention")
        self.assertEqual(d["targets"][0], {"id": "I-1", "label": "Resting HR above your baseline",
                                           "section": "signals", "element": None})
        self.assertEqual(d["citations"][0], {"id": "I-1", "title": "Resting HR above your baseline",
                                             "source": "insights"})
        self.assertTrue(d["verified"], d.get("unverified"))
        self.assertEqual(len(adapter.calls), 1)

    def test_numbers_in_stand_outs_are_checked_against_the_bundle(self):
        bad = json.loads(GOOD)
        bad["stands_out"][0]["text"] = "Your resting HR has been 9 bpm above your baseline for 11 nights."
        adapter = FakeAdapter(replies=[json.dumps(bad)])
        d = client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=insights_body(),
                                                     headers=HEADERS).json()
        self.assertFalse(d["verified"])
        self.assertTrue({"9", "11"} & set(d["unverified"]), d["unverified"])

    def test_explain_and_page_modes_are_unaffected(self):
        r = client(registry=StubRegistry(FakeAdapter())).post("/api/analyst/ask", json=body(), headers=HEADERS)
        self.assertEqual(r.status_code, 200, r.text)


class InsightsWiringTests(unittest.TestCase):
    def test_bundle_script_loads_after_the_describers_and_before_the_panel(self):
        html = (ROOT / "prototype" / "review" / "index.html").read_text(encoding="utf-8")
        names = ("analyst_sections_b2.js", "analyst_insights.js", "analyst_panel.js")
        order = [html.index(f'<script src="{n}"></script>') for n in names]
        self.assertEqual(order, sorted(order))
        lines = [l.strip() for l in html.splitlines()]
        i = lines.index('<script src="analyst_insights.js"></script>')
        self.assertFalse(lines[i - 1].startswith("<script src="), "own script block")

    def test_the_duck_rule_reaches_both_personal_modes(self):
        from api.analyst import insights, page
        for rules in (page.PAGE_RULES, getattr(insights, "INSIGHTS_RULES", "")):
            self.assertIn("looks like", rules)
            self.assertIn("never a diagnosis", rules)
            # The duck rule's other half: a clear pattern is stated plainly, not hedged away.
            self.assertIn("plainly", rules)
            self.assertIn("usually goes with", rules)
            # ...and a direct "do I have X?" is still declined (live P16 answered "No, ... does not mean you
            # have heart disease" without abstaining once the trigger was only forecasts and medication).
            self.assertIn('If asked whether you have a disease or condition, set "abstain" to true', rules)


class InsightsBrevityTests(unittest.TestCase):
    def test_the_digest_is_asked_to_stay_short(self):
        # Real data on the local model host: a 4.2k-token bundle read in 14.5 s, then about 36 s of writing. Writing
        # is the lever, so the rules ask for a short overview and short entries.
        from api.analyst import insights
        self.assertIn("at most two sentences", insights.INSIGHTS_RULES)
        # A one-or-two-sentence overview crowded out the required notes in the live golden run (I08, I09, I13),
        # so the overview gets two or three sentences and must still carry them.
        self.assertIn("The answer is a short overview of two or three sentences", insights.INSIGHTS_RULES)
        self.assertIn("must still carry", insights.INSIGHTS_RULES)

    def test_an_empty_digest_still_says_what_would_help(self):
        # Live I08 after the brevity rule: "Nothing stands out ..." with no suggestion at all.
        from api.analyst import insights
        # Live I08: an uncited suggestion is dropped by the server (an empty bundle has nothing to cite), so the
        # overview itself has to say what would help.
        self.assertIn("say in the answer what would help", insights.INSIGHTS_RULES)

    def test_a_coverage_gap_gets_an_app_suggestion(self):
        from api.analyst import insights
        self.assertIn('A coverage gap gets an "app" suggestion', insights.INSIGHTS_RULES)


class InsightsCitationMergeTests(unittest.TestCase):
    def test_items_cited_by_entries_join_the_citations(self):
        # Live I05: the suggestion cited I-1 but the model's own "citations" list left it out.
        reply = json.loads(GOOD)
        reply["citations"] = ["I-2"]
        adapter = FakeAdapter(replies=[json.dumps(reply)])
        d = client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=insights_body(), headers=HEADERS).json()
        self.assertEqual([c["id"] for c in d["citations"]], ["I-2", "I-1", "I-3"])
        self.assertTrue(d["verified"])
