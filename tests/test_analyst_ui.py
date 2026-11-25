"""Analyst drawer: Node-only synthetic DOM, fetch, storage and downloads."""
import json
from pathlib import Path
import shutil
import subprocess
import unittest

PROTO = Path(__file__).resolve().parents[1] / 'prototype'
NODE = shutil.which('node')


@unittest.skipUnless(NODE, 'node not installed on PATH')
class AnalystPanelTests(unittest.TestCase):
    def test_js_analyst_panel(self):
        assert NODE is not None
        # Supply only the owned sources via stdin. The Node harness needs no filesystem,
        # page HTML, page data, browser, server, third-party packages or real downloads.
        sources = {name: (PROTO / 'review' / ('analyst_panel.' + name)).read_text(encoding='utf-8')
                   for name in ('js', 'css')}
        result = subprocess.run([NODE, '--test', '--test-isolation=none',
                                 str(PROTO / 'test_analyst_ui.cjs')],
                                input=json.dumps(sources), capture_output=True,
                                text=True, encoding='utf-8', timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == '__main__':
    unittest.main()
