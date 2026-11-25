#!/usr/bin/env python3
"""Independent stdlib reference for daytime_analysis.js on real exported data.

No imports from production analytical code. Also rebuilds waking-HR values from
read-only raw samples before comparing its 28/60/90-day references.
Run after refresh.py: python verify_daytime.py
"""
import argparse
import json
import math
import statistics as st
import subprocess
import sqlite3
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from sources import GARMIN_DB, ro

BASE = Path(__file__).resolve().parent


def shift(d, n):
    return (date.fromisoformat(d) + timedelta(days=n)).isoformat()


def settle(x):
    """The engine's Math.round(x * 1e9) / 1e9, applied to a deviation before it is ranked."""
    t = x * 1e9
    f = math.floor(t)
    return (f + 1 if t - f >= 0.5 else f) / 1e9


def finite(v):
    return isinstance(v, (float, int)) and not isinstance(v, bool) and math.isfinite(v)


def reference(values, d, days):
    vals = [values.get(shift(d, -k)) for k in range(1, days + 1)]
    vals = [v for v in vals if finite(v)]
    n, need = len(vals), max(14, math.ceil(days / 2))
    m = st.median(vals) if n >= need else None
    sd = 1.4826 * st.median(abs(v - m) for v in vals) if m is not None else None
    current = values.get(d)
    status = ('insufficient' if m is None or sd is None else 'missing' if not finite(current)
              else 'zero_mad' if sd <= 1e-9 else 'ok')
    return dict(n=n, required=need, days=days, coverage=n / days, median=m, rsd=sd,
                z=(current - m) / sd if status == 'ok' else None, status=status,
                **{'from': shift(d, -days), 'to': shift(d, -1)})


def rank(values):
    # Independent count-based midrank definition, not JS sorting/transcription.
    return [1 + sum(w < v for w in values) + (sum(w == v for w in values) - 1) / 2
            for v in values]


def corr(a, b):
    if len(a) < 3 or len(set(a)) < 2 or len(set(b)) < 2:
        return None
    return st.correlation(a, b)


def scan_reference(series, outcome, as_of, opts):
    rows = []
    first = shift(as_of, 1 - opts['historyDays'])
    transformed = {}

    def value(key, d):
        v = series.get(key, {}).get(d)
        if not finite(v) or opts['mode'] == 'raw':
            return v if finite(v) else None
        if (key, d) not in transformed:
            m = reference(series.get(key, {}), d, opts['baselineDays'])['median']
            transformed[key, d] = None if m is None else settle(v - m)
        return transformed[key, d]

    for key in opts['candidates']:
        if key == outcome:
            continue
        for lag in opts['lags']:
            pairs = []
            for d in sorted(series.get(key, {})):
                yd = shift(d, lag)
                if not (first <= d <= as_of and first <= yd <= as_of):
                    continue
                x, y = value(key, d), value(outcome, yd)
                if finite(x) and finite(y):
                    pairs.append(dict(xDate=d, yDate=yd, x=x, y=y))
            n, rho, neff, p, status = len(pairs), None, None, 1, 'insufficient'
            if n >= opts['minPairs']:
                rx, ry = rank([p['x'] for p in pairs]), rank([p['y'] for p in pairs])
                rho = corr(rx, ry)
                status = 'constant' if rho is None else 'ok'
                if rho is not None:
                    adjacent = [i for i in range(1, n) if shift(pairs[i-1]['xDate'], 1) == pairs[i]['xDate']]
                    if len(adjacent) < 3:
                        status = 'autocorr_unavailable'
                    else:
                        a = corr([rx[i-1] for i in adjacent], [rx[i] for i in adjacent])
                        b = corr([ry[i-1] for i in adjacent], [ry[i] for i in adjacent])
                        if a is None or b is None:
                            status = 'autocorr_unavailable'
                        else:
                            product = a * b
                            neff = max(4, min(n, n * (1-product) / (1+product)))
                            if neff < opts['minEffective']:
                                status = 'low_neff'
                            else:
                                z = math.atanh(max(-0.9999, min(0.9999, rho))) * math.sqrt((neff-3) / 1.06)
                                p = math.erfc(abs(z) / math.sqrt(2))
            rows.append(dict(x=key, lag=lag, n=n, rho=rho, neff=neff, p=p, status=status, pairs=pairs))
    ordered = sorted(rows, key=lambda r: r['p'])
    # Definition of BH adjusted p, independent of the JS reverse running-min loop.
    for i, row in enumerate(ordered):
        row['q'] = min([1] + [r['p'] * len(rows) / (j+1) for j, r in enumerate(ordered) if j >= i])
    return rows


def close(actual, expected, path='result', tolerance=1e-9):
    if isinstance(expected, dict):
        for key, v in expected.items():
            close(actual[key], v, path + '.' + key, tolerance)
    elif isinstance(expected, list):
        assert len(actual) == len(expected), (path, len(actual), len(expected))
        for i, v in enumerate(expected):
            close(actual[i], v, f'{path}[{i}]', tolerance)
    elif isinstance(expected, (int, float)):
        assert actual is not None and abs(actual - expected) <= tolerance, path
    else:
        assert actual == expected, (path, actual, expected)


def raw_waking_hr():
    by_day = defaultdict(list)
    tz = ZoneInfo('America/New_York')

    def stamp(v):
        d = datetime.fromisoformat(str(v).replace('Z', '+00:00'))
        return d.replace(tzinfo=timezone.utc) if d.tzinfo is None else d

    with sqlite3.connect(ro(GARMIN_DB), uri=True) as c:
        for ts, v in c.execute('SELECT timestamp,value FROM heart_rate WHERE value > 0 ORDER BY timestamp'):
            t = stamp(ts)
            by_day[t.astimezone(tz).date().isoformat()].append((t, v))
        result = {}
        for d, start, end, total, deep, light, rem in c.execute(
            'SELECT calendar_date,start_ts,end_ts,sleep_time_seconds,deep_sleep_seconds,light_sleep_seconds,rem_sleep_seconds '
            'FROM sleep WHERE start_ts IS NOT NULL AND end_ts IS NOT NULL ORDER BY calendar_date'
        ):
            if (total or sum(v or 0 for v in (deep, light, rem))) < 1800:
                continue
            w = stamp(end)
            points = [(t, v) for t, v in by_day[str(d)[:10]] if w <= t <= w + timedelta(hours=2)]
            first = [v for t, v in points if t <= w + timedelta(minutes=15)]
            if len(points) >= 30 and len(first) >= 3:
                result[str(d)[:10]] = round(st.mean(first), 1)
    return result


def verify_page_dumps(prefix):
    def load(suffix):
        return json.loads(Path(str(prefix) + '-' + suffix + '.json').read_text(encoding='utf-8'))

    inputs, scans, baseline_dump, rendered = (load(s) for s in ('inputs', 'scan', 'baseline', 'rendered'))
    series, rules, as_of = inputs['series'], inputs['rules'], inputs['asOf']
    close(baseline_dump['baselines'], [reference(series[baseline_dump['metric']], as_of, d)
                                     for d in rules['baselineWindows']])
    count = 0
    for outcome, actual in [('symptom.energy', scans['energy']), ('x_sleep_eff', scans['sleep_eff'])]:
        # Use actual exclusion set from page's established mechanical-family callback.
        opts = {**rules, 'mode': 'prior', 'baselineDays': 28,
                'candidates': [k for k in rules['candidates'] if k not in actual['excluded']]}
        expected = scan_reference(series, outcome, as_of, opts)
        indexed = {(r['x'], r['lag']): r for r in actual['rows']}
        assert actual['m'] == len(expected) == len(indexed)
        for row in expected:
            close(indexed[row['x'], row['lag']], row, tolerance=6e-6)
            count += 1
    values = series[rendered['metric']]
    for days, cells in zip(rules['baselineWindows'], rendered['rows'], strict=True):
        b = reference(values, as_of, days)
        assert cells[1] == f"{b['n']} / {b['required']}"
        coverage = b['coverage']
        assert isinstance(coverage, (int, float))
        assert abs(float(cells[2].strip('%')) - coverage * 100) <= 0.5
        assert cells[6] == b['status']
        if b['median'] is not None:
            numeric = float(cells[3].split()[0].replace('−', '-'))
            assert abs(numeric - b['median']) <= 0.5 * 10 ** -rendered['definition']['digits'] + 1e-9
            rsd = b['rsd']
            assert isinstance(rsd, (int, float))
            assert abs(float(cells[4]) - rsd) <= 0.005 + 1e-9
        if b['z'] is not None:
            assert abs(float(cells[5].replace('−', '-')) - b['z']) <= 0.005 + 1e-9
    geo = load('geometry')
    assert geo['visible'] and geo['innerW'] == 390 and geo['docSW'] <= geo['innerW']
    print(f'PASS real in-page JS arrays/BH rows: {count}; rendered baseline cells: 3 windows; mobile390 lab visible, no page overflow')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--page-prefix', type=Path, help='verify_page output prefix, e.g. shots/daytime')
    args = parser.parse_args()
    data = json.loads((BASE / 'constellation-derived.json').read_text(encoding='utf-8'))
    rules = json.loads((BASE / 'daytime_rules.json').read_text(encoding='utf-8'))
    series = {'x_' + key: values for key, values in data['daily'].items()}
    last = max(d for key in rules['candidates'] for d in series.get(key, {}))
    dates = sorted(set(['2026-07-15', '2026-11-03', last]))
    requests = []
    for d in dates:
        for key in rules['candidates']:
            for days in rules['baselineWindows']:
                requests.append(dict(kind='baseline', key=key, date=d, days=days))
        for outcome in ['x_sleep_eff', 'x_ln_rmssd']:
            for mode in ['raw', 'prior']:
                for days in rules['baselineWindows']:
                    opts = {**rules, 'mode': mode, 'baselineDays': days}
                    requests.append(dict(kind='scan', outcome=outcome, date=d, options=opts))
    # Invoke the real JS, not a Python transcription of it; JSON stays in-memory.
    js = """const fs=require('node:fs'); const a=require(process.argv[1]);
const {series,requests}=JSON.parse(fs.readFileSync(0,'utf8'));
console.log(JSON.stringify(requests.map(r=>r.kind==='baseline'
 ? a.baseline(series[r.key]||{},r.date,r.days)
 : a.scan(series,r.outcome,r.date,{...r.options,mechanical:()=>false}))));"""
    p = subprocess.run(['node', '-e', js, str(BASE / 'daytime_analysis.js')],
                       input=json.dumps(dict(series=series, requests=requests)), text=True,
                       capture_output=True, encoding='utf-8', check=True)
    outputs = json.loads(p.stdout)
    baseline_count = scan_count = row_count = 0
    for req, out in zip(requests, outputs, strict=True):
        if req['kind'] == 'baseline':
            close(out, reference(series.get(req['key'], {}), req['date'], req['days']))
            baseline_count += 1
        else:
            expected = scan_reference(series, req['outcome'], req['date'], req['options'])
            assert out['m'] == len(expected)
            actual = {(r['x'], r['lag']): r for r in out['rows']}
            for row in expected:
                # JS erfc has <=1.2e-7 absolute approximation error; BH multiplies by m.
                close(actual[row['x'], row['lag']], row, tolerance=6e-6)
            scan_count += 1
            row_count += len(expected)
    raw = raw_waking_hr()
    exported = series['x_hr_wake']
    assert raw.keys() == exported.keys(), 'waking-HR coverage mismatch against raw warehouse'
    close(exported, raw)
    for d in dates:
        for days in rules['baselineWindows']:
            close(reference(exported, d, days), reference(raw, d, days))
    print(f'PASS independent JS/Python baselines: {baseline_count}; scans: {scan_count}; BH rows: {row_count}')
    print(f'PASS raw read-only warehouse waking-HR reconstruction: {len(raw)} dates, 28/60/90d references matched')
    if args.page_prefix:
        verify_page_dumps(args.page_prefix)
    print('No personal values, generated arrays, or raw records written to source control.')


if __name__ == '__main__':
    main()
