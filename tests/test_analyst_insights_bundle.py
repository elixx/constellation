"""Runs prototype/test_analyst_insights.cjs (insights bundle) under node."""
import shutil
import subprocess
import unittest
from pathlib import Path

PROTO = Path(__file__).resolve().parents[1] / "prototype"
NODE = shutil.which("node")


@unittest.skipUnless(NODE, "node not installed on PATH")
class InsightsBundleNodeTests(unittest.TestCase):
    def test_node_suite(self):
        result = subprocess.run([NODE, "--test", str(PROTO / "test_analyst_insights.cjs")],
                                capture_output=True, text=True, timeout=120)
        self.assertEqual(result.returncode, 0, result.stdout[-4000:] + result.stderr[-2000:])
