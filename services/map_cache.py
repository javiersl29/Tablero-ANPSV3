"""Lossless HTTP representations of immutable public datasets, never of private responses."""
import gzip
import hashlib
import json
import os
import threading
import uuid
from functools import lru_cache
from pathlib import Path

from flask import abort, request, send_file

# Bump on any change to the serialized geometry or layer schema.
SCHEMA = 'map-v1'
LOCKS = [threading.Lock() for _ in range(8)]


def checked_version(active):
    expected = request.args.get('version')
    if expected and expected != active['id']:
        abort(409, description='La capa cambió durante la consulta. Recarga el Atlas para usar la versión actual.')
    return active['id']


def cached_public(data_dir, key, make_bytes, mime='application/json'):
    """Atomic, per-representation cache. Files are outside the public static tree."""
    compress = request.accept_encodings['gzip'] > 0
    name = hashlib.sha256((SCHEMA + ':' + key).encode()).hexdigest()
    dest = Path(data_dir) / 'map-cache' / (name + ('.gz' if compress else '.json'))
    if not dest.is_file():
        with LOCKS[int(name[:2], 16) % len(LOCKS)]:
            if not dest.is_file():
                dest.parent.mkdir(parents=True, exist_ok=True)
                payload = make_bytes()
                if compress:
                    payload = gzip.compress(payload, compresslevel=4, mtime=0)
                temp = dest.with_suffix('.' + uuid.uuid4().hex + '.tmp')
                try:
                    temp.write_bytes(payload)
                    os.replace(temp, dest)
                finally:
                    temp.unlink(missing_ok=True)
    response = send_file(dest, conditional=True, mimetype=mime, etag=name+('-gz' if compress else '-raw'))
    response.headers.pop('Content-Disposition', None)
    response.headers['Cache-Control'] = 'public, no-cache'
    response.vary.add('Accept-Encoding')
    if compress:
        response.headers['Content-Encoding'] = 'gzip'
    return response


def geometry_bytes(folder, view):
    from .area_views import general_layer, detail_layer
    collection = general_layer(folder) if view == 'general' else detail_layer(folder, view)
    return json.dumps(collection, ensure_ascii=False, separators=(',', ':'), allow_nan=False).encode()


@lru_cache(maxsize=6)
def catalog_entries(folder, scope):
    """Only static attributes. Visibility, document counts and credentials are live."""
    geo = json.loads((Path(folder) / 'full.geojson').read_bytes())
    areas = {}
    for feature in geo['features']:
        p = feature['properties']
        if scope == 'jalisco' and p.get('ENTIDAD') != 'Jalisco':
            continue
        a = areas.setdefault(p['area_id'], {'id': p['area_id'], 'name': p['NOM_ANP'], 'polygons': 0,
            'surface_ha': 0, 'municipalities': set(), 'types': set(), 'admin_levels': set()})
        a['polygons'] += 1
        a['surface_ha'] += p.get('SUPERFICIE', 0) or 0
        for key, field in [('municipalities','MUNICIPIO'),('types','TIPO'),('admin_levels','ADMIN')]:
            a[key].add(p.get(field, 'Sin asignar'))
    for area in areas.values():
        for key in ['municipalities','types','admin_levels']:
            area[key] = sorted(area[key])
    return tuple(sorted(areas.values(), key=lambda area: area['name']))


@lru_cache(maxsize=160)
def area_summary(folder, area_id):
    from .area_views import features_for, summarize
    return summarize(features_for(folder, area_id))
