#!/usr/bin/env python3
"""Independent math verification for Constellation analytics.

Verifies, with independent reimplementations (no shared code with the pipeline):

  A. Formula audits on synthetic data:
     - erfc (in-page Numerical Recipes erfcc) vs math.erfc
     - rank/median implementations vs statistics module / count-based ranks
     - Benjamini-Hochberg vs the step-up definition (O(m^2) from the definition)
     - Spearman p (Fisher z, SE=sqrt(1.06/(n_eff-3)), Zar) vs NormalDist
     - cosinor: transcribed solver vs Cramer's-rule solver vs synthetic truth
     - binseg: transcribed prefix-sum version vs brute-force slice-sum replay
     - IS/IV (NPCRA) on synthetic profiles with hand-computed answers
  B. Payload consistency: every recomputable derived metric in
     constellation-derived.json recomputed from the raw payloads
     (constellation-chart-data.json full-history nights, constellation-data.json
     90-day extract), plus flag-rule replay and change-point replay.
  C. In-page math vs Python: Spearman/n_eff/p, BH q, scan replay, Signals z,
     chart studies (SMA/EMA/Bollinger/median/min-max) -- requires --dumps DIR
     produced by steps_math_review.mjs / steps_math_chart.mjs headless runs.
  D. DST audit: et_offset/local_to_utc vs zoneinfo America/New_York.
  N. Naps: nap segments rebuilt by a boundary sweep, the nap rule applied to awake stress,
     Body Battery drain and the nocturnal HR dip, the nap metrics and the nap-inclusive
     regularity index, all recomputed from the warehouse; nap totals checked against
     Garmin's own daily nap total.

Exit 0 iff every check passes. Borderline (rounding-distance) notes do not fail.
"""
import sys

import json
import os

from vmath.common import FAILS, NOTES, SCR
from vmath.formulas import section_a
from vmath.naps import section_n
from vmath.payloads import section_b
from vmath.inpage import section_c
from vmath.dst import section_d


def main():
    section_a()
    section_b()
    section_n(json.load(open(os.path.join(SCR, "constellation-derived.json"), encoding="utf-8")))
    if len(sys.argv) > 2 and sys.argv[1] == "--dumps":
        section_c(sys.argv[2])
    else:
        print("\n(C. in-page comparison skipped: run with --dumps <dir> after the headless dumps)")
    section_d()
    print("\n=== summary ===")
    print(f"{'ALL PASS' if not FAILS else 'FAILURES: ' + '; '.join(FAILS)}")
    if NOTES:
        print(f"{len(NOTES)} note(s):")
        for n in NOTES:
            print(" - " + n)
    sys.exit(1 if FAILS else 0)


if __name__ == "__main__":
    main()
