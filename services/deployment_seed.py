"""One-time authenticated decryption into an empty persistent volume."""
import base64
from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tarfile
import tempfile

from cryptography.hazmat.primitives.ciphers.aead import AESGCM


def seed_volume(destination, bundle):
    destination, bundle = Path(destination), Path(bundle)
    destination.mkdir(parents=True, exist_ok=True)
    if (destination / 'atlas.sqlite').exists():
        return False
    manifest = json.loads((bundle / 'manifest.json').read_text())
    key = base64.urlsafe_b64decode(os.environ['ATLAS_MIGRATION_KEY'])
    cipher = AESGCM(key)
    with tempfile.TemporaryDirectory(dir=destination) as temp:
        temp = Path(temp)
        archive = temp / 'payload.tar.gz'
        with archive.open('wb') as out:
            for index, name in enumerate(manifest['parts']):
                blob = (bundle / name).read_bytes()
                out.write(cipher.decrypt(blob[:12], blob[12:], f'atlas-seed-v1:{index}'.encode()))
        extracted = temp / 'extracted'
        extracted.mkdir()
        with tarfile.open(archive) as tar:
            tar.extractall(extracted, filter='data')
        with closing(sqlite3.connect(extracted / 'atlas.sqlite')) as db:
            if db.execute('PRAGMA quick_check').fetchone()[0] != 'ok':
                raise ValueError('Invalid migration database')
        # Install the database last, so interrupted copies can safely retry.
        for item in extracted.iterdir():
            if item.name == 'atlas.sqlite':
                continue
            target = destination / item.name
            if item.is_dir():
                shutil.copytree(item, target, dirs_exist_ok=True)
            else:
                shutil.copy2(item, target)
        os.replace(extracted / 'atlas.sqlite', destination / 'atlas.sqlite')
    return True
