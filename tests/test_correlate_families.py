"""Single-source-of-truth checks for Correlate mechanical-exclusion families.

Runs under Python 3.12 with no Node: verifies that prototype/correlate_families.json is the sole
definition read by both prototype/review/correlate.js (via build.py's data-const inline) and
prototype/vmath/inpage.py, so the two sides cannot drift.
"""
import json
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PROTO = ROOT / "prototype"
if str(PROTO) not in sys.path:
    sys.path.insert(0, str(PROTO))

import build
from vmath import inpage


class TestCorrelateFamiliesSingleSource(unittest.TestCase):
    def setUp(self):
        self.src_path = PROTO / "correlate_families.json"
        self.data = json.loads(self.src_path.read_text(encoding="utf-8"))

    def test_vmath_inpage_loads_shared_json(self):
        self.assertEqual(inpage.FAM_LIST, self.data["families"])
        self.assertEqual(inpage.LINKED, self.data["linked"])

    def test_env_family_has_all_13_weather_metrics(self):
        expected_env = [
            "tmax_c", "tmin_c", "t_range_c", "tmax_d24", "app_tmax_c", "rh_mean", "dew_c",
            "pressure_hpa", "pressure_d24", "pressure_range", "pressure_tend3h",
            "daylight_h", "sunshine_h",
        ]
        self.assertEqual(self.data["families"]["env"], expected_env)
        self.assertEqual(inpage.FAM_LIST["env"], expected_env)

    def test_families_and_links_are_well_formed(self):
        families = self.data["families"]
        linked = self.data["linked"]
        seen = {}
        for fam, ids in families.items():
            self.assertIsInstance(ids, list)
            self.assertTrue(ids, f"empty family {fam}")
            for metric_id in ids:
                self.assertNotIn(metric_id, seen, f"{metric_id} appears in both {seen.get(metric_id)} and {fam}")
                seen[metric_id] = fam
        for fam, targets in linked.items():
            self.assertIn(fam, families, f"linked source family {fam!r} missing from families")
            for target in targets:
                self.assertIn(target, families, f"linked target {target!r} of {fam!r} missing from families")

    def test_review_page_inlines_shared_json_and_correlate_has_no_hand_copy(self):
        index_html = (PROTO / "review" / "index.html").read_text(encoding="utf-8")
        json_tag = '<script src="../correlate_families.json" data-const="CORRELATE_FAMILIES"></script>'
        corr_tag = '<script src="correlate.js"></script>'
        self.assertIn(json_tag, index_html)
        self.assertLess(index_html.index(json_tag), index_html.index(corr_tag))

        inlined = build.inline("review")
        m = re.search(r"const CORRELATE_FAMILIES = (\{.*?\});", inlined)
        self.assertIsNotNone(m, "build.inline('review') did not inline CORRELATE_FAMILIES")
        self.assertEqual(json.loads(m.group(1)), self.data)

        correlate_js = (PROTO / "review" / "correlate.js").read_text(encoding="utf-8")
        self.assertNotRegex(correlate_js, r"\bconst\s+FAM_LIST\s*=\s*\{")
        self.assertNotRegex(correlate_js, r"\bconst\s+LINKED\s*=\s*\{")


if __name__ == "__main__":
    unittest.main()
