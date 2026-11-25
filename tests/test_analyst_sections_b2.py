"""Analyst section describers, part B2: synthetic JS suite, run when Node is on PATH."""
from pathlib import Path
import shutil
import subprocess
import unittest

PROTO = Path(__file__).resolve().parents[1] / 'prototype'
NODE = shutil.which('node')


@unittest.skipUnless(NODE, 'node not installed on PATH')
class AnalystSectionB2DescriberTests(unittest.TestCase):
    def test_js_section_describers_b2(self):
        assert NODE is not None
        result = subprocess.run([NODE, '--test', str(PROTO / 'test_analyst_sections_b2.cjs')],
                                capture_output=True, text=True, encoding='utf-8', timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
