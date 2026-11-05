"""Authenticated deployment data merge. Credentials and remote history are preserved."""
from contextlib import closing
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import sqlite3
import tarfile
import uuid

from .store import database, audit

TABLES = ('areas', 'aliases', 'datasets', 'area_profiles', 'documents')


def snapshot(instance):
    with database(instance) as db:
        result = {t: [dict(r) for r in db.execute('SELECT * FROM '+t+' ORDER BY 1')] for t in TABLES}
        active = db.execute("SELECT value FROM settings WHERE key='active_dataset'").fetchone()
        result['active_dataset'] = active[0] if active else None
    return result


def fingerprint(data):
    return hashlib.sha256(json.dumps(data, sort_keys=True, ensure_ascii=False, separators=(',', ':')).encode()).hexdigest()


def merge_bundle(instance, folder, expected):
    instance, folder = Path(instance), Path(folder)
    archive = folder / 'payload.tar.gz'
    staged = folder / 'files'
    staged.mkdir(exist_ok=True)
    with tarfile.open(archive) as tar:
        member = tar.getmember('manifest.json')
        if not member.isfile() or member.size > 10 * 1024 * 1024:
            raise ValueError('Manifiesto no válido.')
        manifest = json.load(tar.extractfile(member))
        incoming, assets = manifest['data'], manifest['assets']
        if set(incoming) != set(TABLES) | {'active_dataset'}:
            raise ValueError('Tablas no admitidas.')
        for path in assets:
            if not re.fullmatch(r'(documents/[a-f0-9-]+\.pdf|datasets/[a-f0-9-]+/(source\.gpkg|(?:jalisco-)?(?:full|display)\.geojson))', path):
                raise ValueError('Ruta no admitida.')
        members = tar.getmembers()
        if len({m.name for m in members}) != len(members) or {m.name for m in members} != set(assets) | {'manifest.json'}:
            raise ValueError('Contenido no declarado o duplicado.')
        if any(not m.isfile() for m in members) or sum(m.size for m in members) > 2 * 1024**3:
            raise ValueError('Archivo no admitido o demasiado grande.')
        for member in members:
            if member.name == 'manifest.json':
                continue
            target = staged / member.name
            target.parent.mkdir(parents=True, exist_ok=True)
            with tar.extractfile(member) as source, target.open('wb') as dest:
                shutil.copyfileobj(source, dest)
            with target.open('rb') as f:
                if hashlib.file_digest(f, 'sha256').hexdigest() != assets[member.name]:
                    raise ValueError('Contenido alterado durante la transferencia.')
    active = incoming['active_dataset']
    uuid.UUID(active)
    if not any(row['id'] == active for row in incoming['datasets']):
        raise ValueError('Versión activa ausente.')
    if not (staged / 'datasets' / active / 'source.gpkg').is_file():
        raise ValueError('Fuente vectorial ausente.')
    for document in incoming['documents']:
        filename = document.get('file_name')
        if filename and (not re.fullmatch(r'[a-f0-9-]+\.pdf', filename) or not ((staged/'documents'/filename).is_file() or (instance/'documents'/filename).is_file())):
            raise ValueError('Archivo documental ausente o ruta no admitida.')
    with closing(sqlite3.connect((staged / 'datasets' / active / 'source.gpkg').resolve().as_uri()+'?mode=ro', uri=True)) as db:
        if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
            raise ValueError('GeoPackage no válido.')
    # Never replace existing assets: either identical, or reject the update.
    for name, digest in assets.items():
        existing = instance / name
        if existing.exists():
            with existing.open('rb') as f:
                if hashlib.file_digest(f, 'sha256').hexdigest() != digest:
                    raise ValueError('Conflicto con archivo remoto existente.')
    backup = instance / 'backups' / ('before-sync-'+folder.name+'.sqlite')
    backup.parent.mkdir(exist_ok=True)
    with closing(sqlite3.connect(instance/'atlas.sqlite')) as src, closing(sqlite3.connect(backup)) as dst:
        src.backup(dst)
    with database(instance) as db:
        db.execute('BEGIN IMMEDIATE')
        current = {t: [dict(r) for r in db.execute('SELECT * FROM '+t+' ORDER BY 1')] for t in TABLES}
        row = db.execute("SELECT value FROM settings WHERE key='active_dataset'").fetchone()
        current['active_dataset'] = row[0] if row else None
        if fingerprint(current) != expected:
            raise ValueError('Los datos remotos cambiaron; revisa el estado antes de sincronizar.')
        for name in assets:
            target = instance / name
            if not target.exists():
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(staged / name, target)
        for table in TABLES:
            columns = [r['name'] for r in db.execute('PRAGMA table_info('+table+')')]
            primary = columns[0]
            for row in incoming[table]:
                if set(row) != set(columns):
                    raise ValueError('Estructura de datos inesperada.')
                updates = ','.join(c+'=excluded.'+c for c in columns if c != primary)
                db.execute('INSERT INTO '+table+'('+','.join(columns)+') VALUES('+','.join('?' for _ in columns)+') ON CONFLICT('+primary+') DO UPDATE SET '+updates, [row[c] for c in columns])
        # Credential tables, sessions, previous versions and remote-only records remain untouched.
        db.execute("INSERT INTO settings(key,value) VALUES('active_dataset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (active,))
        if db.execute('PRAGMA foreign_key_check').fetchall():
            raise ValueError('Relaciones de documentos o áreas no válidas.')
        audit(db, None, 'deployment_data_synchronized', active, {'backup':backup.name,'documents':len(incoming['documents'])})
    return {'active_dataset':active, 'documents':len(incoming['documents']), 'backup':backup.name}
