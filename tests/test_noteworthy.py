"""Noteworthy rules: synthetic-only JS suites and independent Python baseline reference."""
import datetime as dt
import json
from pathlib import Path
import random
import shutil
import statistics
import subprocess
import unittest

BASE = Path(__file__).resolve().parents[1]
PROTO = BASE / 'prototype'


NODE = shutil.which('node')


@unittest.skipUnless(NODE, 'node not installed on PATH')
class NoteworthyTests(unittest.TestCase):
    def test_js_candidate_rules_and_inspector_handoff(self):
        assert NODE is not None
        for name in ('test_noteworthy.cjs', 'test_review_links.cjs', 'test_noteworthy_ui.cjs'):
            with self.subTest(script=name):
                result = subprocess.run([NODE, '--test', str(PROTO / name)],
                                        capture_output=True, text=True, encoding='utf-8', timeout=60)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_values_and_sustained_periods_match_independent_prior_calendar_reference(self):
        assert NODE is not None
        rng = random.Random(331)
        day = lambda n: (dt.date(2026, 1, 1) + dt.timedelta(days=n)).isoformat()
        values = {day(n): rng.randrange(48, 58) for n in range(120) if n % 17 != 0}
        values[day(119)] = 90
        for n in range(105, 108):
            values[day(n)] = 85
        fixture = {'end': day(119), 'defs': [{'id': 'rhr', 'label': 'Synthetic RHR', 'unit': 'bpm',
                   'group': 'Autonomic', 'grain': 'night', 'method': 'synthetic fixture'}], 'daily': {'rhr': values}}
        script = """
const fs = require('node:fs'), vm = require('node:vm');
const ctx = {window:{DaytimeAnalysis:require(require('node:path').join(require('node:path').dirname(process.argv[1]), 'daytime_analysis.js'))}}; vm.createContext(ctx);
vm.runInContext(fs.readFileSync(process.argv[1], 'utf8'), ctx);
process.stdout.write(JSON.stringify(ctx.window.Noteworthy.generate(JSON.parse(fs.readFileSync(0, 'utf8')))));
"""
        result = subprocess.run([NODE, '-e', script, str(PROTO / 'noteworthy.js')],
                                input=json.dumps(fixture), capture_output=True, text=True, encoding='utf-8', timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        actual = json.loads(result.stdout)
        eligible = {}
        for n in range(90, 120):
            if day(n) not in values:
                continue
            prior = [values[day(k)] for k in range(n - 28, n) if day(k) in values]
            if len(prior) < 14:
                continue
            med = statistics.median(prior)
            mad = statistics.median(abs(v - med) for v in prior)
            if mad < 1e-9:
                continue
            eligible[n] = {'value': values[day(n)], 'n': len(prior), 'median': med, 'mad': mad,
                           'z': (values[day(n)] - med) / (1.4826 * mad)}
        runs, current = [], []
        for n in range(90, 121):
            obs = eligible.get(n)
            qualified = obs is not None and abs(obs['z']) >= 2
            continuation = obs is not None and qualified and bool(current) and n == current[-1] + 1 and obs['z'] * eligible[current[-1]]['z'] > 0
            if current and not continuation:
                if len(current) >= 3:
                    runs.append(current)
                current = []
            if qualified:
                current.append(n)
        covered = {n for run in runs for n in run}
        expected_unusual = {day(n) for n, row in eligible.items() if abs(row['z']) >= 3 and n not in covered}
        actual_unusual = [c for c in actual['candidates'] if c['category'] == 'unusual']
        self.assertEqual({c['end'] for c in actual_unusual}, expected_unusual)
        sustained = [c for c in actual['candidates'] if c['category'] == 'sustained']
        self.assertEqual([(c['start'], c['end']) for c in sustained], [(day(r[0]), day(r[-1])) for r in runs])
        for c in actual_unusual + sustained:
            observations = [dict(c['evidence'], date=c['end'])] if c['category'] == 'unusual' else c['evidence']['days']
            for obs in observations:
                n = (dt.date.fromisoformat(obs['date']) - dt.date(2026, 1, 1)).days
                expected = eligible[n]
                self.assertEqual(obs['value'], expected['value'])
                for name in ('n', 'median', 'mad'):
                    self.assertEqual(obs['baseline'][name], expected[name])
                self.assertEqual(obs['baseline']['start'], day(n - 28))
                self.assertEqual(obs['baseline']['end'], day(n - 1))
                self.assertAlmostEqual(obs['z'], expected['z'], places=10)
        self.assertTrue(actual_unusual)
        self.assertTrue(sustained)


if __name__ == '__main__':
    unittest.main()
