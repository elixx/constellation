"""Integration test discovering and running the JS inspector, correlate math,
and independent math audits within the standard unittest suite.
"""
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

BASE = Path(__file__).resolve().parents[1]
PROTO = BASE / "prototype"


class TestInspectorIntegration(unittest.TestCase):
    def test_correlate_math_suite(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed on PATH")
        script = PROTO / "test_correlate_math.cjs"
        p = subprocess.run([node, str(script)], cwd=str(PROTO), capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(p.returncode, 0, f"test_correlate_math.cjs failed:\n{p.stdout}\n{p.stderr}")

    def test_inspector_vm_suite(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed on PATH")
        script = PROTO / "test_inspector_vm.cjs"
        p = subprocess.run([node, str(script)], cwd=str(PROTO), capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(p.returncode, 0, f"test_inspector_vm.cjs failed:\n{p.stdout}\n{p.stderr}")

    def test_inspector_navigation_suite(self):
        node = shutil.which("node")
        if not node:
            self.skipTest("node not installed on PATH")
        script = PROTO / "test_inspector_nav.cjs"
        p = subprocess.run([node, str(script)], cwd=str(PROTO), capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(p.returncode, 0, f"test_inspector_nav.cjs failed:\n{p.stdout}\n{p.stderr}")

    def test_independent_math_section_a(self):
        sys.path.insert(0, str(PROTO))
        try:
            from vmath.formulas import section_a
            from vmath.common import FAILS
            section_a()
            self.assertEqual(FAILS, [], f"Math formulas section_a failed with: {FAILS}")
        finally:
            if str(PROTO) in sys.path:
                sys.path.remove(str(PROTO))


if __name__ == "__main__":
    unittest.main()
