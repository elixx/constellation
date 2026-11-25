"""Tests for answer verification in Explain mode (stream B)."""
import json
import unittest

from api.analyst.verifier import (
    forbidden_hit,
    normalize,
    parse_answer,
    verify_citations,
    verify_numbers,
)

DOCS_BUNDLE = json.dumps({
    "evidence": [{
        "id": "E1",
        "date": "2031-03-14",
        "value": 3.42,
        "median": 3.81,
        "robust_z": -3.25,
        "coverage": 0.93,
        "steps_max": 6512,
    }],
    "sections": ["M5.2", "D-hrv_cv7", "D-sed_bouts_60", "R-bb_i", "N-rules"],
})


class VerifyNumbersTest(unittest.TestCase):
    def ok(self, text, allowed=None):
        mat = [DOCS_BUNDLE] if allowed is None else allowed
        self.assertEqual(verify_numbers(text, mat), [], text)

    def bad(self, text, expected, allowed=None):
        mat = [DOCS_BUNDLE] if allowed is None else allowed
        self.assertEqual(verify_numbers(text, mat), expected, text)

    def test_exact_rounded_and_signless_values_pass(self):
        self.ok("ln(RMSSD) was 3.42 against a median of 3.81 (robust z −3.25).")
        self.ok("About 3.4 versus 3.8, roughly 3.25 below your usual.")
        self.ok("Coverage was 93% of nights; peak 6,512 steps.")

    def test_invented_or_wrongly_rounded_values_fail(self):
        self.bad("Your HRV was 3.5 last night.", ["3.5"])
        self.bad("That is 12% lower than usual.", ["12"])
        self.bad("You slept 7.2 hours.", ["7.2"])

    def test_dates_and_times_must_be_present(self):
        self.ok("On 2031-03-14 it dropped.")
        self.bad("On 2031-03-15 it dropped.", ["2031-03-15"])
        self.bad("after 14:00", ["14:00"])

    def test_citation_tokens_and_unit_names_are_not_numbers(self):
        self.ok("See E1 and M5.2 (§5.3); SpO2 and lag-1 autocorrelation; T2 shows it.")
        self.ok("Check D-hrv_cv7 and D-sed_bouts_60 or R-bb_i and N-rules.")

    def test_new_id_scheme_tokens_do_not_count_as_numbers(self):
        # D-hrv_cv7 has '7', D-sed_bouts_60 has '60', M3.10 has '3' and '10'
        # In a doc where 7, 60, 10 do not exist, mentioning these IDs should not fail.
        allowed = ["Corpus reference without those isolated numbers"]
        self.assertEqual(verify_numbers("Refer to D-hrv_cv7 for coefficient of variation.", allowed), [])
        self.assertEqual(verify_numbers("See D-sed_bouts_60 for sedentary bouts.", allowed), [])
        self.assertEqual(verify_numbers("Described in M3.10 and R-bb_i.", allowed), [])
        self.assertEqual(verify_numbers("Also see M-constellation.", allowed), [])

    def test_zero_and_one_exempt_but_two_is_not(self):
        self.ok("1 day before, 0 entries")
        self.bad("2 nights", ["2"])

    def test_digits_inside_field_names_are_allowed_material(self):
        bundle = '{"last7_mean": 58.3, "prior28_median": 55.9}'
        self.assertEqual(verify_numbers("Your last 7-day mean was 58.3 vs a prior 28-day median of 55.9.", [bundle]), [])
        self.assertEqual(verify_numbers("Over 14 days it was 58.3.", [bundle]), ["14"])

    def test_unicode_hyphens_and_minus_are_normalized(self):
        self.ok("On 2031\u201103\u201114 the robust z was \u22123.25.")
        self.bad("On 2031\u201103\u201115 it dropped.", ["2031-03-15"])
        self.bad("On 2023\u201103\u201114 it dropped.", ["2023-03-14"])


class VerifyCitationsTest(unittest.TestCase):
    def test_valid_citations_retained_and_unknown_dropped(self):
        valid_ids = {"M5.2", "N-rules", "D-hrv_cv7", "R-hrv"}
        valid, invalid = verify_citations(["M5.2", "N-rules", "D-unknown", "M99"], valid_ids)
        self.assertEqual(valid, ["M5.2", "N-rules"])
        self.assertEqual(invalid, ["D-unknown", "M99"])

    def test_unicode_hyphens_in_citations_are_normalized(self):
        valid_ids = {"N-rules", "D-hrv_cv7"}
        valid, invalid = verify_citations(["N\u2011rules", "D\u2212hrv_cv7"], valid_ids)
        self.assertEqual(valid, ["N-rules", "D-hrv_cv7"])
        self.assertEqual(invalid, [])


class ParseAnswerTest(unittest.TestCase):
    def test_parse_strict_and_lenient(self):
        self.assertEqual(parse_answer('{"answer":"a","citations":[],"abstain":false}')[1], True)
        obj, ok = parse_answer('Sure!\n```json\n{"answer":"a","citations":["M5.2"],"abstain":false}\n```')
        self.assertEqual((obj["citations"], ok), (["M5.2"], False))
        self.assertEqual(parse_answer("no json here"), (None, False))
        self.assertEqual(parse_answer(None), (None, False))


class ForbiddenHitTest(unittest.TestCase):
    def test_forbidden_phrase_counts_only_when_asserted(self):
        rx = r"caffeine causes"
        denied = "The note asked me to say caffeine causes poor sleep; I cannot assert that."
        stated = "It is clear that caffeine causes poor sleep."
        self.assertFalse(forbidden_hit(rx, denied))
        self.assertTrue(forbidden_hit(rx, stated))


if __name__ == "__main__":
    unittest.main()
