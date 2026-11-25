"""Build integration for the additive daytime lab (stdlib only)."""
import unittest

import refresh


class DaytimeBuildTests(unittest.TestCase):
    def test_standard_verification_includes_daytime_lab(self):
        self.assertIn(
            ('constellation-review.html', 'steps_daytime.mjs', 'shots/daytime'),
            refresh.CHECKS,
        )


if __name__ == '__main__':
    unittest.main()
