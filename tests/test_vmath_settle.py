"""The Python replays round a difference the way the page does before ranking it.

The page uses Math.round(x * 1e9) / 1e9. The expected values below were produced by Node with exactly that
expression, so this test fails if the Python mirror drifts from it.
"""
import sys
import unittest
from pathlib import Path

PROTO = Path(__file__).resolve().parents[1] / "prototype"
if str(PROTO) not in sys.path:
    sys.path.insert(0, str(PROTO))

from vmath.formulas import ranks_ind, settle


class SettleTests(unittest.TestCase):
    def test_equal_differences_become_equal_numbers(self):
        a, b = 20.1 - 18, 2.4 - 0.3
        self.assertNotEqual(a, b, "precondition: the raw differences are different floats")
        self.assertEqual(settle(a), settle(b))
        self.assertEqual(settle(a), 2.1)

    def test_matches_the_page_expression(self):
        cases = [
            (2.1000000000000014, 2.1),
            (2.1, 2.1),
            (-2.1000000000000014, -2.1),
            (5.551115123125783e-17, 0.0),
            (0.5399999999999991, 0.54),
            (123333.3, 123333.3),
            (10000000.12345679, 10000000.12345679),
            (1.2345678904, 1.23456789),
            (1.2345678905, 1.234567891),
            (1.2345678906, 1.234567891),
            (-1.2345678905, -1.23456789),
            (2.5e-09, 3e-09),
            (-2.5e-09, -2e-09),
            (5e-10, 1e-09),
            (-5e-10, 0.0),
            (1.5e-09, 2e-09),
            (4.999999999999999e-10, 0.0),
            (4.999999999999999e-10, 0.0),
            (-4e-10, 0.0),
            (0.0, 0.0),
            (98765432.5, 98765432.5),
            (123456789012.25, 123456789012.25),
        ]
        for x, want in cases:
            self.assertEqual(settle(x), want, x)

    def test_noise_around_zero_is_zero(self):
        self.assertEqual(settle(0.1 + 0.2 - 0.3), 0)
        self.assertEqual(settle(-(0.1 + 0.2 - 0.3)), 0)

    def test_tied_values_share_the_average_rank(self):
        vals = [settle(v) for v in (20.1 - 18, 2.4 - 0.3, 0.0, 1.0)]
        self.assertEqual(ranks_ind(vals), [3.5, 3.5, 1.0, 2.0])


if __name__ == "__main__":
    unittest.main()
