"""Tests for Explain mode docs corpus (stream B)."""
import re
import unittest

from api.analyst.corpus import Section, clean_latex, docs_block, sections


class CleanLatexTest(unittest.TestCase):
    def test_delimiters_stripped(self):
        self.assertEqual(clean_latex("$D$ and $D+1$"), "D and D+1")
        self.assertEqual(clean_latex("$$p = 1$$"), "p = 1")

    def test_formula_simplifications(self):
        self.assertEqual(clean_latex(r"\frac{a}{b}"), "a/b")
        self.assertEqual(clean_latex(r"\sqrt{x}"), "sqrt(x)")
        self.assertEqual(clean_latex(r"x \cdot y \times z"), "x · y × z")
        self.assertEqual(clean_latex(r"a \le b \ge c"), "a ≤ b ≥ c")
        self.assertEqual(clean_latex(r"a \leq b \geq c"), "a ≤ b ≥ c")

    def test_greek_letters_replaced_with_names(self):
        self.assertEqual(clean_latex(r"\alpha + \beta = \Delta"), "alpha + beta = Delta")
        self.assertEqual(clean_latex(r"k \cdot \sigma"), "k · sigma")

    def test_leftover_commands_and_braces_stripped(self):
        raw = r"\max(14, \lceil \text{days}/2 \rceil) and \pm 14\text{d}"
        cleaned = clean_latex(raw)
        self.assertNotIn(r"\text", cleaned)
        self.assertNotIn(r"\max", cleaned)
        self.assertNotIn(r"\lceil", cleaned)
        self.assertNotIn(r"\rceil", cleaned)
        self.assertNotIn("{", cleaned)
        self.assertNotIn("}", cleaned)
        self.assertIn("days/2", cleaned)
        self.assertIn("14", cleaned)

    def test_numbers_remain_intact(self):
        raw = r"baseline uses $\ge 3$ samples, span $\ge 50\%$, and gap $> 15$ min; $n \ge 20$, $p = 1$."
        cleaned = clean_latex(raw)
        for num in ["3", "50", "15", "20", "1"]:
            self.assertIn(num, cleaned)


class CorpusSectionsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.sec_list = sections()
        cls.by_id = {s.id: s for s in cls.sec_list}

    def test_section_shape(self):
        for s in self.sec_list:
            self.assertIsInstance(s, Section)
            self.assertIsInstance(s.id, str)
            self.assertIsInstance(s.title, str)
            self.assertIsInstance(s.source, str)
            self.assertIsInstance(s.text, str)
            self.assertTrue(s.id)
            self.assertTrue(s.title)
            self.assertTrue(s.source)
            self.assertTrue(s.text)

    def test_corpus_covers_all_four_sources(self):
        sources = {s.source for s in self.sec_list}
        self.assertIn("prototype/METRICS.md", sources)
        self.assertIn("docs/noteworthy.md", sources)
        self.assertIn("prototype/export_derived.py", sources)
        self.assertIn("prototype/chart/state.js", sources)

    def test_ids_are_unique_and_stable(self):
        ids = [s.id for s in self.sec_list]
        self.assertEqual(len(ids), len(set(ids)), f"Duplicate ids found: {[x for x in ids if ids.count(x) > 1]}")
        # Stable on re-run
        second_run = sections()
        self.assertEqual([s.id for s in second_run], ids)

    def test_id_conventions(self):
        for s in self.sec_list:
            if s.source == "prototype/METRICS.md":
                self.assertTrue(
                    re.match(r"^M\d+(?:\.\d+)*$", s.id) or re.match(r"^M-[a-z0-9_-]+$", s.id),
                    f"METRICS id {s.id} does not match convention",
                )
            elif s.source == "docs/noteworthy.md":
                self.assertTrue(
                    re.match(r"^N-[a-z0-9]+$", s.id),
                    f"noteworthy id {s.id} does not match convention",
                )
            elif s.source == "prototype/export_derived.py":
                self.assertTrue(
                    re.match(r"^D-[a-z0-9_]+$", s.id),
                    f"derived id {s.id} does not match convention",
                )
            elif s.source == "prototype/chart/state.js":
                self.assertTrue(
                    re.match(r"^R-[a-z0-9_]+$", s.id),
                    f"raw id {s.id} does not match convention",
                )

    def test_key_expected_sections_exist(self):
        self.assertIn("M5.2", self.by_id)
        self.assertIn("M3.3", self.by_id)
        self.assertIn("N-rules", self.by_id)
        self.assertIn("D-tst_h", self.by_id)
        self.assertIn("D-hrv_cv7", self.by_id)
        self.assertIn("R-hrv", self.by_id)

    def test_no_latex_remains_in_corpus_text(self):
        for s in self.sec_list:
            self.assertNotIn("$", s.text, f"Unstripped $ in {s.id}")
            self.assertNotIn(r"\frac", s.text, f"Unstripped \\frac in {s.id}")
            self.assertNotIn(r"\sqrt", s.text, f"Unstripped \\sqrt in {s.id}")
            self.assertNotIn(r"\cdot", s.text, f"Unstripped \\cdot in {s.id}")
            self.assertNotIn(r"\ge", s.text, f"Unstripped \\ge in {s.id}")
            self.assertNotIn(r"\le", s.text, f"Unstripped \\le in {s.id}")
            # Ensure no general backslash commands remain
            m = re.search(r"\\[a-zA-Z]+", s.text)
            self.assertIsNone(m, f"Leftover command {m.group(0) if m else None} in {s.id}")

    def test_numbers_in_metrics_doc_are_preserved(self):
        m52 = self.by_id["M5.2"].text
        self.assertIn("14", m52)
        m33 = self.by_id["M3.3"].text
        self.assertIn("1.5", m33)
        self.assertIn("2.5", m33)
        self.assertIn("28", m33)

    def test_docs_block_formatting_and_size_budget(self):
        block = docs_block(self.sec_list)
        self.assertTrue(block.startswith("<docs>\n"))
        self.assertTrue(block.endswith("\n</docs>"))
        self.assertIn("[M5.2]", block)
        self.assertIn("[N-rules]", block)
        self.assertIn("[D-tst_h]", block)
        self.assertIn("[R-hrv]", block)
        # Context window budget: the docs block rides (cached) in every prompt. The limit is 105,000
        # characters (~29k tokens of a 131k window), raised a little at a time, when necessary, to make
        # room for new docs. The ceiling is about 113,000: up to there the
        # longest session the chat keeps (12 turns of 4,000 characters, a full page context, the longest
        # question) still fits the 65,536-token provider by ask.fit_history's own estimate; beyond it the
        # oldest turn is dropped. Past that, shorten the docs instead of raising this again.
        self.assertLess(len(block), 105000, f"DOCS block too large: {len(block)} chars")


if __name__ == "__main__":
    unittest.main()


class TitleTests(unittest.TestCase):
    def test_titles_are_plain_text(self):
        # Titles are shown in the panel as text; Markdown code marks would appear as raw backticks.
        for sec in sections():
            self.assertNotRegex(sec.title, r"[`*]", sec.id)

