from __future__ import annotations

import json
import sqlite3
import unicodedata
import uuid
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path


def now():
    return datetime.now(timezone.utc).isoformat()


def normalized_name(value):
    return " ".join("".join(c for c in unicodedata.normalize("NFKD", value) if not unicodedata.combining(c)).casefold().split())


def area_identifier(name):
    return str(uuid.uuid5(uuid.NAMESPACE_URL, "atlas-jalisco:area:" + normalized_name(name)))


@contextmanager
def database(instance):
    db = sqlite3.connect(Path(instance) / "atlas.sqlite", timeout=30)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys=ON")
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def initialize(instance):
    for folder in ["datasets", "staging", "documents"]:
        (Path(instance) / folder).mkdir(parents=True, exist_ok=True)
    with database(instance) as db:
        db.executescript("""
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,password_hash TEXT NOT NULL,session_version INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS areas(id TEXT PRIMARY KEY,name TEXT NOT NULL,normalized_name TEXT UNIQUE NOT NULL,created_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS area_profiles(area_id TEXT PRIMARY KEY REFERENCES areas(id),metadata_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS aliases(normalized_name TEXT PRIMARY KEY,area_id TEXT NOT NULL REFERENCES areas(id));
        CREATE TABLE IF NOT EXISTS datasets(id TEXT PRIMARY KEY,filename TEXT NOT NULL,created_at TEXT NOT NULL,created_by TEXT,stats_json TEXT NOT NULL,validation_json TEXT NOT NULL,status TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY,area_id TEXT NOT NULL REFERENCES areas(id),title TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,source_url TEXT NOT NULL DEFAULT '',file_name TEXT NOT NULL DEFAULT '',original_name TEXT NOT NULL DEFAULT '',public_access_verified INTEGER NOT NULL DEFAULT 0,publication_note TEXT NOT NULL DEFAULT '',document_state TEXT NOT NULL DEFAULT 'unknown',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,created_by TEXT);
        CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY AUTOINCREMENT,at TEXT NOT NULL,user_id TEXT,action TEXT NOT NULL,object_id TEXT,details_json TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS login_attempts(key TEXT NOT NULL,at REAL NOT NULL);
        """)
        db.execute('BEGIN IMMEDIATE')
        if 'enabled' not in {row['name'] for row in db.execute('PRAGMA table_info(users)')}:
            db.execute('ALTER TABLE users ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1')


def audit(db, user_id, action, object_id=None, details=None):
    db.execute("INSERT INTO audit(at,user_id,action,object_id,details_json) VALUES(?,?,?,?,?)", (now(), user_id, action, object_id, json.dumps(details or {}, ensure_ascii=False)))


def get_active(instance):
    with database(instance) as db:
        setting = db.execute("SELECT value FROM settings WHERE key='active_dataset'").fetchone()
        if not setting:
            return None
        row = db.execute("SELECT * FROM datasets WHERE id=?", (setting[0],)).fetchone()
        if not row:
            return None
        return dataset_dict(row)


def dataset_dict(row):
    result = dict(row)
    result["stats"] = json.loads(result.pop("stats_json"))
    result["validation"] = json.loads(result.pop("validation_json"))
    return result


def register_areas(instance, payload, *, preview=False):
    """Keep explicit aliases stable when labels change; never fuzzy-match documents."""
    by_name = {}
    with database(instance) as db:
        for collection in [payload["geojson"], payload["display_geojson"]]:
            for feature in collection["features"]:
                props = feature["properties"]
                name = str(props["NOM_ANP"]).strip()
                normal = normalized_name(name)
                if normal not in by_name:
                    alias = db.execute("SELECT area_id FROM aliases WHERE normalized_name=?", (normal,)).fetchone()
                    area = db.execute("SELECT id FROM areas WHERE normalized_name=?", (normal,)).fetchone()
                    area_id = alias[0] if alias else area[0] if area else area_identifier(name)
                    if not alias and not area and not preview:
                        db.execute("INSERT INTO areas(id,name,normalized_name,created_at) VALUES(?,?,?,?)", (area_id, name, normal, now()))
                    by_name[normal] = area_id
                props["area_id"] = by_name[normal]
                props.pop("path", None)
                props.pop("layer", None)
    return by_name


def commit_areas(db, file):
    # Identities in a preview become available for documents only on activation.
    items = {}
    for feature in json.loads(file.read_bytes())['features']:
        p = feature['properties']
        items[p['NOM_ANP']] = p['area_id']
    for name, identifier in items.items():
        key = normalized_name(name)
        matches = db.execute('SELECT id FROM areas WHERE normalized_name=? UNION SELECT area_id FROM aliases WHERE normalized_name=?', (key,key)).fetchall()
        if not matches:
            if not db.execute('SELECT id FROM areas WHERE id=?',(identifier,)).fetchone():
                db.execute('INSERT INTO areas(id,name,normalized_name,created_at) VALUES(?,?,?,?)',(identifier,name,key,now()))
        elif {row[0] for row in matches} != {identifier}:
            raise ValueError('La relación entre nombres y áreas cambió. Vuelve a validar la capa.')
