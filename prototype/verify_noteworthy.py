"""Served noteworthy-feed acceptance on entirely synthetic data in a disposable Mongo database.

No production database or extract is read. All fixture files and Chrome artifacts stay under TMPDIR.
Run from repo root: python prototype/verify_noteworthy.py
"""
import argparse
import asyncio
import datetime as dt
import json
import os
from pathlib import Path
import random
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import uuid

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE.parent))
import uvicorn
from fastapi.responses import JSONResponse, StreamingResponse
import store
from api.app import create_app
from api.logbook import save_event
from api.pages import DEFERRED, served_shell


def fixtures(path):
    rng = random.Random(33)
    end = dt.date(2026, 10, 30)
    dates = [(end - dt.timedelta(days=89-i)).isoformat() for i in range(90)]
    daily = {key: {} for key in ('rhr', 'steps', 'tst_h', 'spo2_avg', 'ln_rmssd')}
    nights = []
    for i, date in enumerate(dates):
        x = 50 + rng.random()*5
        if i == 89:
            x += 20
        daily['rhr'][date] = x
        daily['steps'][date] = 1000 + 100*x
        daily['ln_rmssd'][date] = 4 + rng.random()/2
        daily['tst_h'][date] = 4 if i >= 87 else 7 + (i % 5)/5
        if i < 83:
            daily['spo2_avg'][date] = 95 + i % 3
        nights.append({'sleep_id': i+1, 'calendar_date': date, 'start_ts': date+' 03:00:00.000000',
                       'end_ts': date+' 11:00:00.000000', 'local_bed': date+'T00:00:00',
                       'local_wake': date+'T08:00:00', 'deep_min': 90, 'rem_min': 90,
                       'light_min': 240, 'awake_min': 30, 'sleep_h': daily['tst_h'][date],
                       'hrv_ms': 50, 'rhr': x, 'sleep_score': 75, 'avg_sleep_stress': 20})
    defs = []
    for key, unit, group, grain in [('rhr','bpm','Autonomic','night'), ('steps','steps','Movement','day'),
                                   ('tst_h','h','Sleep architecture','night'), ('spo2_avg','%','Respiratory','night'),
                                   ('ln_rmssd','ln ms','Autonomic','night')]:
        defs.append({'id': key, 'label': 'Fixture '+key, 'unit': unit, 'group': group, 'grain': grain,
                     'digits': 2, 'source': 'Synthetic fixture only', 'method': 'Synthetic acceptance-test data',
                     'coverage': {'n': len(daily[key]), 'min': dates[0], 'max': max(daily[key])}})
    data = {'generated_at': end.isoformat()+'T15:00:00', 'nights': nights, 'daily': {}, 'agent': {},
            'activities': [], 'stages': {}, 'intra': {}}
    derived = {'generated_at': data['generated_at'], 'defs': defs, 'daily': daily, 'flags': {},
               'findings': [], 'adi_parts': {}, 'conventions': {}, 'location': None}
    for name, obj in [('constellation-data.json', data), ('constellation-chart-data.json', data),
                      ('constellation-derived.json', derived)]:
        (path/name).write_text(json.dumps(obj), encoding='utf-8')
    return end.isoformat()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--loader-only", action="store_true", help="only the deterministic streamed-shell regression")
    args = parser.parse_args()
    node = shutil.which('node')
    if not node:
        raise RuntimeError('Node is required')
    scratch = os.environ.get('TMPDIR')
    if not scratch:
        raise RuntimeError('TMPDIR must point to the managed scratch directory')
    output = Path(scratch)/'constellation33-synthetic'
    output.mkdir(parents=True, exist_ok=True)
    mongo = store.connect()
    name = 'constellation_test_noteworthy_' + uuid.uuid4().hex
    db = mongo[name]
    server = None
    thread = None
    try:
        with tempfile.TemporaryDirectory(prefix='noteworthy-fixtures-', dir=scratch) as temp:
            proto = Path(temp)
            end = fixtures(proto)
            db.observations.insert_one({'subject': 'self', 'metric': 'heart_rate_bpm',
                                        'ts_utc': dt.datetime.fromisoformat(end+'T15:00:00+00:00'),
                                        'value': 60, 'unit': 'bpm', 'resolution': 'instant'})
            save_event(db, {'id': 'synthetic_inferred', 'kind': 'symptom', 'source': 'assistant',
                            'status': 'inferred', 'ts_local': end+'T12:00', 'payload': {'fog': 9}})
            app = create_app(client=mongo, proto_dir=proto, database_name=name)
            @app.get('/__loader_race.html')
            def loader_race():
                template = ('<html><body><script>const DATA = null; //__DATA__\n'
                            'const DERIVED = null; //__DERIVED__\n</script><script>/*' + 'x'*65536 +
                            '*/ window.__loader_test_ready = true;</script></body></html>')
                shell = served_shell(template, 'review')
                split = shell.index(DEFERRED) + len(DEFERRED) + 4096
                async def stream():
                    yield shell[:split].encode()
                    await asyncio.sleep(0.3)
                    yield shell[split:].encode()
                return StreamingResponse(stream(), media_type='text/html')
            @app.middleware('http')
            async def sandbox_guard(request, call_next):
                # Only the dedicated annotation route may write to this disposable database.
                if request.method not in ('GET', 'HEAD', 'OPTIONS') and request.url.path != '/api/finding_annotations':
                    return JSONResponse({'detail': 'test sandbox forbids this write'}, status_code=403)
                return await call_next(request)
            sock = socket.socket()
            sock.bind(('127.0.0.1', 0))
            sock.listen(128)
            port = sock.getsockname()[1]
            server = uvicorn.Server(uvicorn.Config(app, log_level='warning', access_log=False))
            thread = threading.Thread(target=lambda: server.run(sockets=[sock]), daemon=True)
            thread.start()
            for _ in range(100):
                if server.started:
                    break
                time.sleep(0.1)
            if not server.started:
                raise RuntimeError('verification service failed to start')
            url = f'http://127.0.0.1:{port}/constellation-review.html'
            loader_result = subprocess.run([node, 'verify_page.mjs', f'http://127.0.0.1:{port}/__loader_race.html',
                                            'steps_loader.mjs', str(output/'loader')], cwd=BASE, capture_output=True,
                                           text=True, encoding='utf-8', timeout=30)
            print(loader_result.stdout + loader_result.stderr, flush=True)
            if args.loader_only:
                return loader_result.returncode
            result = subprocess.run([node, 'verify_page.mjs', url, 'steps_noteworthy.mjs', str(output/'review')],
                                    cwd=BASE, capture_output=True, text=True, encoding='utf-8', timeout=240)
            print(result.stdout, flush=True)
            if result.stderr:
                print(result.stderr, flush=True)
            assert db.events.count_documents({}) == 1, 'annotations must not create logbook events'
            assert db.events.find_one({'_id': 'synthetic_inferred'})['status'] == 'inferred'
            assert db.observations.count_documents({}) == 1, 'source observations must be untouched'
            assert db.finding_annotations.count_documents({}) >= 1, 'browser must persist an annotation'
            print('Sandbox isolation: source observations/events unchanged; annotations saved separately.', flush=True)
            return result.returncode or loader_result.returncode
    finally:
        if server:
            server.should_exit = True
        if thread:
            thread.join(timeout=10)
        assert name.startswith('constellation_test_noteworthy_')
        mongo.drop_database(name)
        mongo.close()


if __name__ == '__main__':
    sys.exit(main())
