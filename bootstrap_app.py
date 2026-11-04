"""HTTPS-only initial migration gate; disabled permanently once data exists."""
import json
import os
from pathlib import Path
import secrets
import threading

from flask import Flask, abort, jsonify, request
from services.deployment_seed import seed_volume

data = Path(os.environ.get('ATLAS_DATA_DIR', '/data'))
gate = Flask(__name__)
gate.config['MAX_CONTENT_LENGTH'] = 9 * 1024 * 1024
lock = threading.Lock()
real_app = None


@gate.before_request
def protect():
    if not request.path.startswith('/_migration/'):
        abort(503)
    expected = os.environ.get('ATLAS_MIGRATION_KEY', '')
    supplied = request.headers.get('X-Atlas-Migration', '')
    if not expected or not secrets.compare_digest(expected, supplied):
        abort(404)
    if (data / 'atlas.sqlite').exists():
        abort(404)


@gate.post('/_migration/part/<int:index>')
def part(index):
    if index < 0 or index > 100:
        abort(422)
    with lock:
        folder = data / '.migration'
        folder.mkdir(exist_ok=True)
        (folder / f'part-{index:03}.aes').write_bytes(request.get_data())
    return jsonify(uploaded=index)


@gate.post('/_migration/finalize')
def finalize():
    with lock:
        manifest = request.get_json()
        count = manifest.get('count') if isinstance(manifest, dict) else None
        if not isinstance(count, int) or not 1 <= count <= 101:
            abort(422)
        folder = data / '.migration'
        (folder / 'manifest.json').write_text(json.dumps({'parts': [f'part-{i:03}.aes' for i in range(count)]}))
        seed_volume(data, folder)
        # Remove encrypted upload parts after successful migration.
        import shutil
        shutil.rmtree(folder)
    return jsonify(migrated=True)


def application(environ, start_response):
    global real_app
    if (data / 'atlas.sqlite').exists():
        with lock:
            if real_app is None:
                from app import app
                real_app = app
                os.environ.pop('ATLAS_MIGRATION_KEY', None)
        return real_app(environ, start_response)
    return gate(environ, start_response)
