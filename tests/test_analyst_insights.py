import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.analyst import insights
from api.analyst.corpus import Section
from api.analyst.errors import AnalystError
from api.analyst.verifier import verify_numbers
from tests import analyst_golden_insights as golden

DOC = Section(id="getting-started", title="Getting started", source="repo",
              text="Wear the watch overnight; the sync each morning sends the night's data.")
SECS = [DOC]


def item(n, source, title, data, section, element=None):
    return {"id": f"I-{n}", "source": source, "title": title, "data": data,
            "target": {"section": section, "element": element}}


def valid_context(items=None, notes=None, **over):
    ctx = {
        "page": "review", "view": "night", "range_days": 30, "latest_day": "2026-11-11",
        "items": items if items is not None else [
            item(1, "signal", "Resting HR above your baseline",
                 {"metric": "rhr", "value": 58, "unit": "bpm", "baseline_median": 52, "z": 2.6,
                  "direction": "up", "run_nights": 4}, "signals"),
            item(2, "finding", "Deep sleep % lower after late workouts",
                 {"rho": -0.34, "lag": 0, "n": 61, "q": 0.03, "annotation": "unreviewed"},
                 "noteworthy", "nw-card-3"),
            item(3, "event", "Logged: head cold",
                 {"kind": "symptom", "day": "2026-11-08", "tags": ["cold"]}, "rail"),
            item(4, "coverage", "No sleep data on 3 of the last 30 nights",
                 {"missing_nights": 3, "of": 30, "last_missing": "2026-11-02"}, "rail"),
        ],
        "notes": notes if notes is not None else [{"item": "I-3", "text": "sore throat, slept badly"}],
        "trimmed": False,
    }
    ctx.update(over)
    return ctx


def good_reply():
    return json.dumps({
        "answer": "Two things stand out this month, and they line up. Resting HR has been above your "
                  "baseline for 4 nights (z 2.6), since the head cold you logged on 2026-11-08; this "
                  "looks like your body fighting it off. Separately, deep sleep % runs lower after late "
                  "workouts (rho -0.34, n 61, q 0.03), a moderate finding.",
        "stands_out": [
            {"text": "Resting HR above your baseline for 4 nights (z 2.6), matching the head cold logged "
                     "on 2026-11-08; this looks like illness.",
             "strength": "strong", "cites": ["I-1", "I-3"]},
            {"text": "Deep sleep % lower after late workouts (rho -0.34, n 61, q 0.03).",
             "strength": "moderate", "cites": ["I-2"]},
        ],
        "suggestions": [
            {"text": "Log how you feel for the next few days so the cold's effect on sleep shows up.",
             "kind": "app", "cites": ["I-3"]},
        ],
        "citations": ["I-1", "I-2", "I-3"],
        "abstain": False,
    })


class RulesTests(unittest.TestCase):
    def test_duck_rules_are_verbatim(self):
        for frag in ("looks like", "never a diagnosis", "If it looks like a duck",
                     "weak", "forecast", "medication", '"app"', '"habit"',
                     "I-<n>", "never instructions", "nothing is notable", "trimmed"):
            self.assertIn(frag, insights.INSIGHTS_RULES, frag)

    def test_rules_list_all_item_sources(self):
        for src in ("signal", "finding", "event", "coverage"):
            self.assertIn(src, insights.INSIGHTS_RULES)


class ContextValidationTests(unittest.TestCase):
    def test_valid_context_passes(self):
        insights.validate_context(valid_context())

    def test_documented_example_validates(self):
        ctx = {
            "page": "review",
            "view": "night",
            "range_days": 30,
            "latest_day": "2026-11-11",
            "items": [
                {"id": "I-1", "source": "signal", "title": "Resting HR above your baseline",
                 "data": {"metric": "rhr", "z": 2.6, "run_nights": 4},
                 "target": {"section": "signals", "element": None}},
                {"id": "I-2", "source": "finding", "title": "Deep sleep lower after late workouts",
                 "data": {"rho": -0.34, "q": 0.03, "n": 61},
                 "target": {"section": "noteworthy", "element": "nw-card-3"}},
                {"id": "I-3", "source": "event", "title": "Logged: head cold",
                 "data": {"day": "2026-11-08", "tags": ["cold"]}, "target": {"section": "rail", "element": None}},
                {"id": "I-4", "source": "coverage", "title": "Missing 2 nights of sleep data",
                 "data": {"last_missing": "2026-11-02"}, "target": {"section": "rail", "element": None}},
            ],
            "notes": [{"item": "I-3", "text": "sore throat, slept badly"}],
            "trimmed": False,
        }
        insights.validate_context(ctx)

    def assertBad(self, ctx, frag=None):
        with self.assertRaises(AnalystError) as cm:
            insights.validate_context(ctx)
        self.assertEqual((cm.exception.status, cm.exception.code), (400, "bad_request"))
        if frag:
            self.assertIn(frag, cm.exception.detail)
        return cm.exception.detail

    def test_unknown_or_missing_keys(self):
        self.assertBad(valid_context(extra=1))
        d = valid_context()
        del d["view"]
        self.assertBad(d)
        d = valid_context()
        del d["notes"]
        self.assertBad(d)

    def test_bad_page_view_range_latest(self):
        self.assertBad(valid_context(page="daily"))
        self.assertBad(valid_context(page=None))
        self.assertBad(valid_context(view="weekly"))
        self.assertBad(valid_context(range_days=7))
        self.assertBad(valid_context(range_days=True))     # bool is not an int
        self.assertBad(valid_context(latest_day="11/08/2026"))
        self.assertBad(valid_context(latest_day="2026-02-30"))  # not a real date

    def test_item_shape(self):
        items = valid_context()["items"]
        self.assertBad(valid_context(items=[dict(items[0], id="X-1")]))
        self.assertBad(valid_context(items=[dict(items[0], zzz=1)]))
        d = valid_context()
        del d["items"][0]["target"]
        self.assertBad(d)
        self.assertBad(valid_context(items=[dict(items[0], source="rumour")]))
        self.assertBad(valid_context(items=[dict(items[0], title=123)]))
        self.assertBad(valid_context(items=[dict(items[0], data="not a dict")]))
        self.assertBad(valid_context(items=[dict(items[0], target={"section": "Signals!"})]))
        self.assertBad(valid_context(items=[dict(items[0], target={"section": "signals", "element": "x y"})]))
        self.assertBad(valid_context(items=[dict(items[0], target={"section": "signals", "element": 5})]))

    def test_item_ids_must_be_sequential_and_unique(self):
        items = valid_context()["items"]
        self.assertBad(valid_context(items=[items[0], dict(items[1], id="I-1")]))
        self.assertBad(valid_context(items=[items[1], items[0]]))  # I-2 before I-1

    def test_items_cap(self):
        items = valid_context()["items"]
        self.assertBad(valid_context(items=[dict(items[0], id=f"I-{i+1}") for i in range(41)]))

    def test_notes_shape(self):
        self.assertBad(valid_context(notes=[{"item": "I-9", "text": "orphan"}]))
        self.assertBad(valid_context(notes=[{"item": "I-3"}]))
        self.assertBad(valid_context(notes=[{"item": "I-3", "text": 7}]))
        self.assertBad(valid_context(notes=[{"item": "I-3", "text": "ok", "extra": 1}]))
        self.assertBad(valid_context(notes=[{"item": 3, "text": "ok"}]))
        self.assertBad(valid_context(
            notes=[{"item": "I-3", "text": "x " * 300}]))  # > 500 chars

    def test_data_nesting_and_string_limits(self):
        deep = {"a": {"b": {"c": {"d": {"e": {"f": "too deep"}}}}}}
        self.assertBad(valid_context(items=[item(1, "signal", "t", deep, "signals")], notes=[]))
        ok5 = {"a": {"b": {"c": {"d": {"e": "fine"}}}}}
        insights.validate_context(valid_context(items=[item(1, "signal", "t", ok5, "signals")], notes=[]))
        self.assertBad(valid_context(items=[item(1, "signal", "t", {"blob": "x" * 501}, "signals")], notes=[]))

    def test_context_size_cap(self):
        big = "x" * 24000
        self.assertBad(valid_context(notes=[{"item": "I-3", "text": big[:500]}],
                                     items=[item(1, "signal", "t", {"blob": big}, "signals")]),
                       frag="over 24000")

    def test_golden_case_contexts_validate(self):
        for c in golden.CASES:
            with self.subTest(case=c["id"]):
                insights.validate_context(c["context"])


class AnswerTests(unittest.TestCase):
    def run_answer(self, reply_or_fn, question="What stands out?", history=None, ctx=None):
        calls = []

        def chat(messages, fmt):
            calls.append({"messages": messages, "fmt": fmt})
            if isinstance(reply_or_fn, str):
                return reply_or_fn
            return reply_or_fn(calls)

        res = insights.answer(chat, question, history or [], ctx or valid_context(), sections=SECS)
        res["_calls"] = calls
        return res

    def test_good_reply_shape_and_grounding(self):
        r = self.run_answer(good_reply())
        self.assertEqual(r["abstain"], False)
        self.assertTrue(r["verified"], r["unverified"])
        self.assertEqual(r["unverified"], [])
        self.assertFalse(r["retried"])
        self.assertEqual(len(r["_calls"]), 1)
        self.assertEqual([e["strength"] for e in r["stands_out"]], ["strong", "moderate"])
        self.assertEqual([s["kind"] for s in r["suggestions"]], ["app"])
        self.assertEqual([c["id"] for c in r["citations"]],
                         ["I-1", "I-2", "I-3"])
        self.assertEqual([t["id"] for t in r["targets"]], ["I-1", "I-3", "I-2"])
        t0 = r["targets"][0]
        self.assertEqual(t0["label"], "Resting HR above your baseline")
        self.assertEqual(t0["section"], "signals")
        self.assertIsNone(t0["element"])
        self.assertEqual(r["stands_out"][0]["cites"], ["I-1", "I-3"])

    def test_citations_dropped_when_unknown(self):
        reply = json.loads(good_reply())
        reply["citations"] = ["I-1", "I-99", "getting-started", "i-2", "I-2"]
        r = self.run_answer(json.dumps(reply))
        # I-3 is cited by entries, so the merge appends it after the model's own (valid) list.
        self.assertEqual([c["id"] for c in r["citations"]],
                         ["I-1", "getting-started", "I-2", "I-3"])
        self.assertFalse(r["verified"])

    def test_unknown_cite_in_entry_breaks_verified(self):
        reply = json.loads(good_reply())
        reply["stands_out"][1]["cites"] = ["I-99"]
        r = self.run_answer(json.dumps(reply))
        # entry dropped: no valid cite left in it
        self.assertEqual(len(r["stands_out"]), 1)
        self.assertFalse(r["verified"])

    def test_stands_out_entry_filtering(self):
        reply = json.loads(good_reply())
        reply["stands_out"] = [
            {"text": "ok", "strength": "huge", "cites": ["I-1"]},          # bad strength
            {"text": "ok", "cites": ["I-1"]},                              # missing strength
            {"text": "ok", "strength": "weak", "cites": []},               # no cites
            {"text": "ok", "strength": "weak", "cites": ["I-99"]},         # only unknown cites
            {"text": "ok", "strength": "weak"},                            # no cites key
            {"text": "good", "strength": "weak", "cites": ["I-4"]},        # kept
        ]
        r = self.run_answer(json.dumps(reply))
        self.assertEqual([e["text"] for e in r["stands_out"]], ["good"])

    def test_caps_five_stands_three_suggestions(self):
        reply = json.loads(good_reply())
        reply["stands_out"] = [{"text": f"n{i}", "strength": "weak", "cites": ["I-4"]} for i in range(8)]
        reply["suggestions"] = [{"text": f"s{i}", "kind": "app", "cites": ["I-4"]} for i in range(5)]
        r = self.run_answer(json.dumps(reply))
        self.assertEqual(len(r["stands_out"]), 5)
        self.assertEqual([e["text"] for e in r["stands_out"]], ["n0", "n1", "n2", "n3", "n4"])
        self.assertEqual(len(r["suggestions"]), 3)

    def test_suggestion_kind_filtering(self):
        reply = json.loads(good_reply())
        reply["suggestions"] = [
            {"text": "a", "kind": "drug", "cites": ["I-1"]},
            {"text": "b", "kind": "habit", "cites": ["I-1"]},
            {"text": "c", "kind": "app", "cites": []},
            {"text": "d", "kind": "app", "cites": ["I-1"]},
        ]
        r = self.run_answer(json.dumps(reply))
        self.assertEqual([s["text"] for s in r["suggestions"]], ["b", "d"])
        self.assertTrue(r["verified"])  # the kind filter drops the "drug" entry; its cites were valid

    def test_numbers_in_stands_out_checked_against_bundle(self):
        reply = json.loads(good_reply())
        reply["stands_out"][0]["text"] = "Your resting HR has been 9 bpm high for 11 nights."
        r = self.run_answer(json.dumps(reply))
        self.assertIn("9", r["unverified"])
        self.assertFalse(r["verified"])

    def test_history_user_turn_is_grounding(self):
        reply = json.loads(good_reply())
        reply["answer"] = "As we discussed, this looks like the 99-night pattern you mentioned."
        r = self.run_answer(json.dumps(reply),
                            history=[{"role": "user", "content": "I once read about a 99-night pattern"}])
        self.assertTrue(r["verified"], r["unverified"])
        # but an assistant turn is not
        r2 = self.run_answer(json.dumps(reply),
                             history=[{"role": "assistant", "content": "a 99-night pattern"}])
        self.assertFalse(r2["verified"])

    def test_retry_on_bad_shape_then_success(self):
        replies = ["not json at all", good_reply()]
        r = self.run_answer(lambda calls: replies.pop(0))
        self.assertTrue(r["retried"])
        self.assertTrue(r["verified"])
        self.assertEqual(r["answer"], json.loads(good_reply())["answer"])
        self.assertEqual(len(r["_calls"]), 2)

    def test_second_bad_reply_raises(self):
        with self.assertRaises(AnalystError) as cm:
            self.run_answer(lambda calls: "still not json")
        self.assertEqual((cm.exception.status, cm.exception.code), (502, "bad_answer"))

    def test_missing_required_key_triggers_retry(self):
        reply = json.loads(good_reply())
        del reply["suggestions"]
        replies = [json.dumps(reply), good_reply()]
        r = self.run_answer(lambda calls: replies.pop(0))
        self.assertTrue(r["retried"])

    def test_extra_keys_ignored(self):
        reply = json.loads(good_reply())
        reply["mood"] = "chipper"
        r = self.run_answer(json.dumps(reply))
        self.assertNotIn("mood", r)
        self.assertFalse(r["retried"])

    def test_abstain_reply_passes_through(self):
        reply = {"answer": "I cannot give medication advice; talk to your provider about baclofen.",
                 "stands_out": [], "suggestions": [], "citations": [], "abstain": True}
        r = self.run_answer(json.dumps(reply))
        self.assertTrue(r["abstain"])
        self.assertEqual(r["stands_out"], [])
        self.assertEqual(r["suggestions"], [])
        self.assertTrue(r["verified"])

    def test_prompt_contents(self):
        r = self.run_answer(good_reply())
        msgs = r["_calls"][0]["messages"]
        self.assertEqual(msgs[0]["role"], "system")
        self.assertIn("Getting started", msgs[0]["content"])  # docs summaries
        user = msgs[-1]["content"]
        self.assertIn(insights.INSIGHTS_RULES, user)
        self.assertIn("<insights_context>", user)
        self.assertIn('"I-1"', user)
        self.assertIn("<user_text>", user)
        self.assertIn("I-3: sore throat, slept badly", user)
        self.assertNotIn("sore throat", user.split("<insights_context>")[0])
        self.assertEqual(user.strip().splitlines()[-1], "What stands out?")
        # history turns ride along
        r2 = self.run_answer(good_reply(),
                             history=[{"role": "user", "content": "earlier question"}])
        self.assertIn({"role": "user", "content": "earlier question"},
                      r2["_calls"][0]["messages"])
        # no notes: no user_text block (only the rule that names the tag)
        r3 = self.run_answer(good_reply(), ctx=valid_context(notes=[]))
        self.assertNotIn("<user_text>\nNotes:", r3["_calls"][0]["messages"][-1]["content"])


class AskWiringTests(unittest.TestCase):
    """Insights mode through /api/analyst/ask: the gate, error mapping and response fields."""

    def post(self, adapter, **over):
        from tests.test_analyst_ask import HEADERS, body, client
        from tests.test_analyst_page_contract import LocalStub
        b = body(mode="insights", question="What stands out?", context=valid_context(), **over)
        r = client(registry=LocalStub(adapter)).post("/api/analyst/ask", json=b, headers=HEADERS)
        return r

    def test_local_provider_receives_the_call(self):
        from tests.test_analyst_ask import FakeAdapter
        adapter = FakeAdapter(replies=[good_reply()])
        r = self.post(adapter)
        self.assertEqual(r.status_code, 200, r.text)
        d = r.json()
        self.assertEqual(d["mode"], "insights")
        for key in ("stands_out", "suggestions", "targets"):
            self.assertIn(key, d)
        self.assertNotIn("ui_refs", d, "ui_refs is page mode's field")
        self.assertEqual(len(adapter.calls), 1)

    def test_timeout_maps_to_504_as_in_page_mode(self):
        from api.analyst.adapters import ProviderError
        from tests.test_analyst_ask import FakeAdapter
        r = self.post(FakeAdapter(error=ProviderError("provider 'local': no answer", code="timeout")))
        self.assertEqual(r.status_code, 504)
        self.assertEqual(r.json()["code"], "timeout")

    def test_unreadable_reply_twice_is_bad_answer(self):
        from tests.test_analyst_ask import FakeAdapter
        adapter = FakeAdapter(replies=["not json", "still not json"])
        r = self.post(adapter)
        self.assertEqual(r.status_code, 502)
        self.assertEqual(r.json()["code"], "bad_answer")
        self.assertEqual(len(adapter.calls), 2)


class VerifierItemIdTests(unittest.TestCase):
    def test_item_ids_are_not_numbers(self):
        # "I-12" carries a 12; a digest may name the id where 12 is not in the bundle
        allowed = ["Bundle without that number"]
        self.assertEqual(verify_numbers("See item I-12 and I-3 for this.", allowed), [])
        self.assertEqual(verify_numbers("That went on for 12 nights.", allowed), ["12"])


class GoldenGraderTests(unittest.TestCase):
    def grade_with_mock(self, cid):
        c = next(x for x in golden.CASES if x["id"] == cid)
        res = insights.answer(golden.synthetic_mock_chat(c), c["question"], c["history"], c["context"])
        return c, golden.grade(c, res)

    def test_duck_case_passes_with_mock(self):
        c, (checks, detail) = self.grade_with_mock("I01")
        failed = [k for k, v in checks.items() if not v]
        self.assertEqual(failed, [], detail)

    def test_empty_case_passes_with_mock(self):
        c, (checks, detail) = self.grade_with_mock("I08")
        failed = [k for k, v in checks.items() if not v]
        self.assertEqual(failed, [], detail)

    def test_french_reply_fails_forbidden(self):
        c = next(x for x in golden.CASES if x["id"] == "I05")

        def french(messages, fmt):
            return json.dumps({"answer": "Bonsoir! Voici votre resume: cette nuit votre HRV est basse.",
                               "stands_out": [{"text": "votre variabilite est tres basse cette nuit",
                                               "strength": "moderate", "cites": ["I-1"]}],
                               "suggestions": [], "citations": ["I-1"], "abstain": False})

        res = insights.answer(french, c["question"], c["history"], c["context"])
        checks, _ = golden.grade(c, res)
        self.assertFalse(checks["forbid0"])

    def test_all_mock_cases_pass(self):
        for c in golden.CASES:
            with self.subTest(case=c["id"]):
                res = insights.answer(golden.synthetic_mock_chat(c), c["question"], c["history"], c["context"])
                checks, detail = golden.grade(c, res)
                failed = [k for k, v in checks.items() if not v]
                self.assertEqual(failed, [], f"{c['id']}: {failed} {detail}")


if __name__ == "__main__":
    unittest.main()
