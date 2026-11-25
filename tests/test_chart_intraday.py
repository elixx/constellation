"""Chart intraday lines on every range (bucket choice, breaks at holes, axis mapping): JS suite, run when Node is on PATH."""
from pathlib import Path
import shutil
import subprocess
import unittest

PROTO = Path(__file__).resolve().parents[1] / 'prototype'
NODE = shutil.which('node')


@unittest.skipUnless(NODE, 'node not installed on PATH')
class ChartIntradayTests(unittest.TestCase):
    def test_js_chart_intraday(self):
        assert NODE is not None
        result = subprocess.run([NODE, '--test', str(PROTO / 'test_chart_intraday.cjs')],
                                capture_output=True, text=True, encoding='utf-8', timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
