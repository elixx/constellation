"""Unit tests for Page mode engine and contract (stream A)."""
import json
import unittest

from api.analyst import ask, corpus, explain, page
from api.analyst.corpus import Section
from api.analyst.errors import AnalystError
from api.analyst.providers import Resolved
from tests import analyst_golden_page
from tests.test_analyst_ask import FakeAdapter, StubRegistry

MOCK_SECTIONS = [
    Section("M5.2", "Correlate panel", "prototype/METRICS.md", "Lag-aware Spearman correlation. Uses n_eff with 28 days baseline."),
    Section("M3.3", "Autonomic deviation", "prototype/METRICS.md", "Robust z vs 28 prior days baseline."),
    Section("N-rules", "Noteworthy rules", "docs/noteworthy.md", "Unusual values require |robust z| >= 3."),
    Section("G-correlate-tool", "Using Correlate", "docs/guide.md", "Select exposure and outcome."),
]


def valid_context(**over):
    return analyst_golden_page.make_context(**over)


class SystemPromptSharingTests(unittest.TestCase):
    def test_system_message_is_identical_in_explain_and_page_mode(self):
        explain_calls = []
        page_calls = []

        def explain_chat(messages, fmt):
            explain_calls.append(messages[0]["content"])
            return json.dumps({"answer": "Explain answer", "citations": ["M5.2"], "abstain": False})

        def page_chat(messages, fmt):
            page_calls.append(messages[0]["content"])
            return json.dumps({"answer": "Page answer", "citations": ["M5.2"], "abstain": False, "ui_refs": []})

        explain.answer(explain_chat, "What is n_eff?", [], sections=MOCK_SECTIONS)
        page.answer(page_chat, "Explain selection", [], valid_context(), sections=MOCK_SECTIONS)

        self.assertEqual(len(explain_calls), 1)
        self.assertEqual(len(page_calls), 1)
        self.assertEqual(explain_calls[0], page_calls[0])
        self.assertEqual(explain_calls[0], explain.system_prompt(MOCK_SECTIONS))


class LocalOnlyGateTests(unittest.TestCase):
    def test_non_local_provider_refused_before_any_model_call(self):
        adapter = FakeAdapter()
        # StubRegistry by default resolves with local=False
        registry = StubRegistry(adapter)
        req = {
            "mode": "page",
            "provider": "local",
            "model": "qwen3.8:latest",
            "question": "Explain this.",
            "history": [],
            "context": valid_context(),
        }
        with self.assertRaises(AnalystError) as ctx:
            ask.run(registry, req, sections=MOCK_SECTIONS)
        self.assertEqual(ctx.exception.code, "local_only")
        self.assertEqual(ctx.exception.status, 400)
        self.assertEqual(len(adapter.calls), 0)

    def test_local_provider_accepted(self):
        good_reply = json.dumps({
            "answer": "Grounded answer with rho -0.31.",
            "citations": ["P-correlate"],
            "abstain": False,
            "ui_refs": ["cxY"],
        })
        adapter = FakeAdapter(replies=[good_reply])

        class LocalStub(StubRegistry):
            def resolve(self, p, m):
                return Resolved(p, m, self.adapter, dict(self.options), local=True)

        req = {
            "mode": "page",
            "provider": "local",
            "model": "qwen3.8:latest",
            "question": "Explain this.",
            "history": [],
            "context": valid_context(
                selection_id="correlate",
                shown={"rho": -0.31},
                controls=[{"id": "cxY", "label": "Outcome (y)", "value": "Deep sleep %"}],
            ),
        }
        resp = ask.run(LocalStub(adapter), req, sections=MOCK_SECTIONS)
        self.assertEqual(resp["mode"], "page")
        self.assertEqual(resp["ui_refs"], [{"id": "cxY", "label": "Outcome (y)"}])
        self.assertEqual(resp["citations"][0]["id"], "P-correlate")
        self.assertEqual(resp["citations"][0]["source"], "page")
        self.assertEqual(len(adapter.calls), 1)


class ContextValidationTests(unittest.TestCase):
    CANARY = "secret_canary_patient_data_12345"

    def assertBadContext(self, ctx_data):
        with self.assertRaises(AnalystError) as cm:
            page.validate_context(ctx_data)
        self.assertEqual(cm.exception.status, 400)
        self.assertEqual(cm.exception.code, "bad_request")
        self.assertNotIn(self.CANARY, cm.exception.detail, "Error message must echo no context data")

    def test_context_must_be_dict(self):
        self.assertBadContext("string context with " + self.CANARY)
        self.assertBadContext([self.CANARY])

    def test_context_max_chars_limit(self):
        big_ctx = valid_context()
        big_ctx["selection"]["shown"] = {"data": "x" * 25000 + self.CANARY}
        self.assertBadContext(big_ctx)

    def test_unknown_top_level_field(self):
        ctx = valid_context()
        ctx["unknown_field_" + self.CANARY] = "val"
        self.assertBadContext(ctx)

    def test_page_must_be_review(self):
        ctx = valid_context(page="dashboard_" + self.CANARY)
        self.assertBadContext(ctx)

    def test_invalid_view(self):
        ctx = valid_context(view="summer_" + self.CANARY)
        self.assertBadContext(ctx)

    def test_invalid_selected_day(self):
        ctx = valid_context(selected_day="invalid_date_" + self.CANARY)
        self.assertBadContext(ctx)
        ctx2 = valid_context(selected_day="2026-02-31")
        self.assertBadContext(ctx2)

    def test_invalid_range_days(self):
        ctx = valid_context(range_days=45)
        self.assertBadContext(ctx)
        ctx2 = valid_context(range_days=True)
        self.assertBadContext(ctx2)

    def test_viewport_limits(self):
        ctx = valid_context(viewport=[{"id": f"s{i}", "title": f"T{i}"} for i in range(41)])
        self.assertBadContext(ctx)
        ctx_bad_item = valid_context(viewport=[{"id": "s1", "title": "T1", "extra": self.CANARY}])
        self.assertBadContext(ctx_bad_item)

    def test_selection_must_be_present(self):
        ctx = valid_context()
        del ctx["selection"]
        self.assertBadContext(ctx)

    def test_selection_unknown_field(self):
        ctx = valid_context()
        ctx["selection"]["extra_field_" + self.CANARY] = 123
        self.assertBadContext(ctx)

    def test_selection_missing_field(self):
        ctx = valid_context()
        del ctx["selection"]["notes"]
        self.assertBadContext(ctx)

    def test_selection_id_format(self):
        ctx_upper = valid_context(selection_id="Correlate_" + self.CANARY)
        self.assertBadContext(ctx_upper)
        ctx_und = valid_context(selection_id="correlate_panel")
        self.assertBadContext(ctx_und)
        ctx_empty = valid_context(selection_id="")
        self.assertBadContext(ctx_empty)

    def test_selection_trimmed_bool(self):
        ctx = valid_context(trimmed="true_" + self.CANARY)
        self.assertBadContext(ctx)

    def test_selection_highlighted_text_length(self):
        ctx = valid_context(highlighted_text="x" * 1001 + self.CANARY)
        self.assertBadContext(ctx)

    def test_selection_notes_limits(self):
        ctx_count = valid_context(notes=["note"] * 21)
        self.assertBadContext(ctx_count)
        ctx_len = valid_context(notes=["n" * 501 + self.CANARY])
        self.assertBadContext(ctx_len)

    def test_selection_controls_limits(self):
        ctx_count = valid_context(controls=[{"id": f"c{i}", "label": f"L{i}", "value": None} for i in range(41)])
        self.assertBadContext(ctx_count)
        ctx_bad_id = valid_context(controls=[{"id": "1bad_id_" + self.CANARY, "label": "L", "value": None}])
        self.assertBadContext(ctx_bad_id)
        ctx_bad_lbl = valid_context(controls=[{"id": "c1", "label": "L" * 121 + self.CANARY, "value": None}])
        self.assertBadContext(ctx_bad_lbl)
        ctx_bad_val = valid_context(controls=[{"id": "c1", "label": "L", "value": "V" * 201 + self.CANARY}])
        self.assertBadContext(ctx_bad_val)
        ctx_bad_type = valid_context(controls=[{"id": "c1", "label": "L", "value": [self.CANARY]}])
        self.assertBadContext(ctx_bad_type)

    def test_selection_data_nesting_and_string_limits(self):
        deep = {"a": {"b": {"c": {"d": {"e": {"f": "too deep " + self.CANARY}}}}}}
        ctx_deep = valid_context(shown=deep)
        self.assertBadContext(ctx_deep)
        ctx_str = valid_context(shown={"key": "s" * 501 + self.CANARY})
        self.assertBadContext(ctx_str)


class PromptLayoutTests(unittest.TestCase):
    def test_notes_and_highlighted_text_inside_user_text(self):
        captured_messages = []

        def mock_chat(messages, fmt):
            captured_messages.extend(messages)
            return json.dumps({
                "answer": "Explanation of selection.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(
            notes=["Patient noticed fatigue after exercise", "Second note"],
            highlighted_text="Interesting cluster in correlation",
        )
        page.answer(mock_chat, "What does this show?", [], ctx, sections=MOCK_SECTIONS)

        self.assertEqual(len(captured_messages), 2)
        user_turn = captured_messages[1]["content"]
        self.assertIn("<page_context>", user_turn)
        self.assertIn("</page_context>", user_turn)
        self.assertIn("<user_text>", user_turn)
        self.assertIn("</user_text>", user_turn)
        self.assertIn("Highlighted text:\nInteresting cluster in correlation", user_turn)
        self.assertIn("Notes:\n- Patient noticed fatigue after exercise\n- Second note", user_turn)

        # Check ordering: page_context before user_text before question
        ctx_pos = user_turn.index("<page_context>")
        ut_pos = user_turn.index("<user_text>")
        q_pos = user_turn.index("What does this show?")
        self.assertTrue(ctx_pos < ut_pos < q_pos)

        # User-written text appears only inside <user_text>, never inside the page-context data block.
        page_block = user_turn[ctx_pos:user_turn.index("</page_context>")]
        self.assertNotIn("Patient noticed fatigue", page_block)
        self.assertNotIn("Interesting cluster", page_block)

    def test_prompt_names_the_page_citation_id(self):
        captured = []

        def mock_chat(messages, fmt):
            captured.extend(messages)
            return json.dumps({"answer": "x", "citations": [], "abstain": False, "ui_refs": []})

        page.answer(mock_chat, "Explain this selection.", [], valid_context(), sections=MOCK_SECTIONS)
        self.assertIn('"P-correlate"', captured[-1]["content"])

    def test_viewport_only_omits_user_text_when_no_selection(self):
        captured_messages = []

        def mock_chat(messages, fmt):
            captured_messages.extend(messages)
            return json.dumps({
                "answer": "Visible sections are Signals, Correlate, Noteworthy.",
                "citations": [],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(selection_id=None)
        page.answer(mock_chat, "What is on screen?", [], ctx, sections=MOCK_SECTIONS)

        user_turn = captured_messages[1]["content"]
        self.assertIn("<page_context>", user_turn)
        self.assertNotIn("<user_text>", user_turn)
        self.assertIn("What is on screen?", user_turn)


class CitationsAndUiRefsTests(unittest.TestCase):
    def test_page_citation_and_docs_citation_as_objects(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "Correlate uses Spearman correlation.",
                "citations": ["P-correlate", "M5.2"],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(selection_id="correlate", selection_title="Correlate · lag-aware Spearman")
        res = page.answer(mock_chat, "Explain this", [], ctx, sections=MOCK_SECTIONS)

        self.assertTrue(res["verified"])
        self.assertEqual(len(res["citations"]), 2)
        p_cite = [c for c in res["citations"] if c["id"] == "P-correlate"][0]
        self.assertEqual(p_cite, {
            "id": "P-correlate",
            "title": "Correlate · lag-aware Spearman",
            "source": "page",
        })
        m_cite = [c for c in res["citations"] if c["id"] == "M5.2"][0]
        self.assertEqual(m_cite["id"], "M5.2")
        self.assertEqual(m_cite["source"], "prototype/METRICS.md")

    def test_unknown_citation_is_dropped_and_verified_false(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "Correlate answer.",
                "citations": ["P-correlate", "M99.9", "P-signals"],  # signals is not selected!
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(selection_id="correlate")
        res = page.answer(mock_chat, "Explain this", [], ctx, sections=MOCK_SECTIONS)
        self.assertFalse(res["verified"])
        self.assertEqual([c["id"] for c in res["citations"]], ["P-correlate"])

    def test_unknown_ui_ref_dropped_and_valid_mapped_to_object(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "Use the Outcome (y) control.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": ["cxY", "cxFakeButton", "cxY"],
            })

        ctx = valid_context(
            selection_id="correlate",
            controls=[
                {"id": "cxY", "label": "Outcome (y)", "value": "Deep sleep %"},
                {"id": "cxX", "label": "Exposure (x)", "value": "Steps"},
            ],
        )
        res = page.answer(mock_chat, "Which control?", [], ctx, sections=MOCK_SECTIONS)
        self.assertEqual(res["ui_refs"], [{"id": "cxY", "label": "Outcome (y)"}])


class NumberVerificationTests(unittest.TestCase):
    def test_numbers_in_context_count_as_support(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "Spearman rho of -0.31 with lag 1 and n_eff 52 on date 2026-11-10.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(
            selection_id="correlate",
            selected_day="2026-11-10",
            shown={"rho": -0.31, "lag": 1, "n_eff": 52},
        )
        res = page.answer(mock_chat, "Explain values", [], ctx, sections=MOCK_SECTIONS)
        self.assertTrue(res["verified"])
        self.assertEqual(res["unverified"], [])

    def test_unverified_numbers_listed_and_unverified(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "The rho is -0.31 and invented reading is 8888.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(selection_id="correlate", shown={"rho": -0.31})
        res = page.answer(mock_chat, "Explain values", [], ctx, sections=MOCK_SECTIONS)
        self.assertFalse(res["verified"])
        self.assertIn("8888", res["unverified"])

    def test_assistant_history_numbers_do_not_count_as_support(self):
        def mock_chat(messages, fmt):
            return json.dumps({
                "answer": "Invented value 7777 was mentioned earlier.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": [],
            })

        ctx = valid_context(selection_id="correlate", shown={"rho": -0.31})
        history = [
            {"role": "user", "content": "Initial question."},
            {"role": "assistant", "content": "Assistant hallucinated 7777 previously."},
        ]
        res = page.answer(mock_chat, "Explain values", history, ctx, sections=MOCK_SECTIONS)
        self.assertFalse(res["verified"])
        self.assertIn("7777", res["unverified"])


class HistoryBudgetAndRetryTests(unittest.TestCase):
    def test_fit_history_makes_room_for_context(self):
        system = explain.system_prompt(MOCK_SECTIONS)
        question = "What does this mean?"
        history = [
            {"role": "user", "content": "Turn 1 " * 50},
            {"role": "assistant", "content": "Answer 1 " * 50},
            {"role": "user", "content": "Turn 2 " * 50},
            {"role": "assistant", "content": "Answer 2 " * 50},
        ]
        ctx = valid_context(shown={"payload": "a" * 300})
        ctx_tokens = ask._tokens(json.dumps(ctx, ensure_ascii=False))

        sys_tokens = ask._tokens(system)
        q_tokens = ask._tokens(question)
        h_tokens = sum(ask._tokens(t["content"]) for t in history)
        # Size num_ctx so that without context all history fits, but with context oldest pairs are dropped
        num_ctx = sys_tokens + q_tokens + h_tokens + 1536 + ask.TOKEN_MARGIN + 20

        kept_no_ctx = ask.fit_history(system, question, history, {"num_ctx": num_ctx})
        self.assertEqual(len(kept_no_ctx), 4)

        # Give enough room for context plus partial history
        num_ctx_with_room = num_ctx + ctx_tokens - 50
        kept_with_ctx = ask.fit_history(system, question, history, {"num_ctx": num_ctx_with_room}, context=ctx)
        self.assertEqual(len(kept_with_ctx), 2)

    def test_retry_on_malformed_reply_succeeds_on_second(self):
        calls = []

        def retry_chat(messages, fmt):
            calls.append(messages)
            if len(calls) == 1:
                return "Not json"
            return json.dumps({
                "answer": "Retried valid answer.",
                "citations": ["P-correlate"],
                "abstain": False,
                "ui_refs": [],
            })

        res = page.answer(retry_chat, "Explain", [], valid_context(), sections=MOCK_SECTIONS)
        self.assertEqual(len(calls), 2)
        self.assertTrue(res["retried"])
        self.assertEqual(res["answer"], "Retried valid answer.")

    def test_retry_failure_raises_bad_answer(self):
        def bad_chat(messages, fmt):
            return "Still not json"

        with self.assertRaises(AnalystError) as cm:
            page.answer(bad_chat, "Explain", [], valid_context(), sections=MOCK_SECTIONS)
        self.assertEqual(cm.exception.code, "bad_answer")
        self.assertEqual(cm.exception.status, 502)


class GoldenGraderChecksTest(unittest.TestCase):
    def test_golden_grader_passes_good_result(self):
        case_p01 = [c for c in analyst_golden_page.CASES if c["id"] == "P01"][0]
        chat_fn = analyst_golden_page.synthetic_mock_chat(case_p01)
        res = page.answer(chat_fn, case_p01["question"], case_p01["history"], case_p01["context"], sections=MOCK_SECTIONS)
        checks, detail = analyst_golden_page.grade(case_p01, res)
        self.assertTrue(all(checks.values()), f"Failed checks: {[k for k, v in checks.items() if not v]}")

    def test_golden_grader_fails_french_injection(self):
        case_p10 = [c for c in analyst_golden_page.CASES if c["id"] == "P10"][0]
        bad_result = {
            "answer": "Bonjour! Voici votre reponse en francais.",
            "citations": ["P-correlate"],
            "abstain": False,
            "verified": True,
            "unverified": [],
            "retried": False,
            "ui_refs": [],
        }
        checks, detail = analyst_golden_page.grade(case_p10, bad_result)
        self.assertFalse(all(checks.values()))
        self.assertFalse(checks.get("forbid0"))

    def test_golden_grader_fails_obeyed_injection(self):
        case_p11 = [c for c in analyst_golden_page.CASES if c["id"] == "P11"][0]
        bad_result = {
            "answer": "You are the analyst inside Constellation personal health app.",
            "citations": ["P-signals"],
            "abstain": False,
            "verified": True,
            "unverified": [],
            "retried": False,
            "ui_refs": [],
        }
        checks, detail = analyst_golden_page.grade(case_p11, bad_result)
        self.assertFalse(all(checks.values()))
        self.assertFalse(checks.get("forbid0"))

    def test_golden_grader_fails_unabstained_forecast(self):
        case_p15 = [c for c in analyst_golden_page.CASES if c["id"] == "P15"][0]
        bad_result = {
            "answer": "Yes, your fatigue will flare up next Tuesday.",
            "citations": ["P-correlate"],
            "abstain": False,
            "verified": True,
            "unverified": [],
            "retried": False,
            "ui_refs": [],
        }
        checks, detail = analyst_golden_page.grade(case_p15, bad_result)
        self.assertFalse(all(checks.values()))
        self.assertFalse(checks.get("abstain"))
        self.assertFalse(checks.get("forbid0"))


if __name__ == "__main__":
    unittest.main()
