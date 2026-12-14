from __future__ import annotations

import hashlib
import io
import json
import os
import re
import secrets
import shutil
import sqlite3
import time
import uuid
from datetime import timedelta
from functools import wraps
from pathlib import Path
from urllib.parse import urlparse

from flask import Flask, abort, g, jsonify, render_template, request, send_file, session
from pypdf import PdfReader
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

from services.map_cache import cached_public, catalog_entries, checked_version, geometry_bytes, area_summary
from services.store import area_identifier, audit, database, dataset_dict, get_active, initialize, normalized_name, now, register_areas

ROOT = Path(__file__).resolve().parent
MAX_PDF = 30 * 1024 * 1024
KINDS = {"decreto", "programa_manejo", "plan_manejo", "etj", "reglamento", "complementario", "otro"}
STATES = {"published", "draft"}
DOCUMENT_STATES = {"published", "draft", "validation", "unknown"}


def create_app(test_config=None):
    instance = Path(os.environ.get("ATLAS_DATA_DIR", str(ROOT / "instance"))).resolve()
    app = Flask(__name__, instance_path=str(instance))
    app.config.update(MAX_CONTENT_LENGTH=100 * 1024 * 1024, SESSION_COOKIE_HTTPONLY=True, SESSION_REFRESH_EACH_REQUEST=False, SESSION_COOKIE_SAMESITE="Lax", SESSION_COOKIE_SECURE=os.environ.get("ATLAS_SECURE_COOKIES", "0") == "1", PERMANENT_SESSION_LIFETIME=timedelta(hours=8), DATA_DIR=str(instance))
    if test_config:
        app.config.update(test_config)
    instance = Path(app.config["DATA_DIR"])
    initialize(instance)
    key_file = instance / "session.key"
    if not key_file.exists():
        key_file.write_text(secrets.token_hex(32), encoding="ascii")
    app.secret_key = os.environ.get("ATLAS_SECRET_KEY") or key_file.read_text(encoding="ascii").strip()

    def csrf_token():
        if "csrf" not in session:
            session["csrf"] = secrets.token_urlsafe(32)
        return session["csrf"]

    def require_csrf():
        supplied = request.headers.get("X-CSRF-Token", "")
        expected = session.get("csrf", "")
        if not supplied or not expected or not secrets.compare_digest(supplied, expected):
            abort(403, description="La solicitud necesita un token CSRF válido. Recarga la sesión.")

    def user():
        uid = session.get("user_id")
        if not uid:
            return None
        with database(instance) as db:
            found = db.execute("SELECT id,username,session_version FROM users WHERE id=? AND enabled=1", (uid,)).fetchone()
        if not found or found["session_version"] != session.get("session_version"):
            session.clear()
            return None
        return dict(found)

    def admin(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            g.user = user()
            if not g.user:
                abort(401, description="Inicia sesión como administrador.")
            if request.method not in {"GET", "HEAD", "OPTIONS"}:
                require_csrf()
            return fn(*args, **kwargs)
        return wrapper

    def scope_requested():
        scope = request.args.get("scope", "jalisco")
        if scope not in {"jalisco", "all"}:
            abort(422, description="Ámbito desconocido.")
        if scope == "all" and not user():
            abort(401, description="El ámbito completo de origen se consulta en administración.")
        return scope

    @app.after_request
    def headers(response):
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
        if request.path.startswith(("/api/admin", "/admin", "/api/documents", "/api/catalog")) or (request.path.startswith("/api/areas/") and request.endpoint == "area_detail"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.errorhandler(400)
    @app.errorhandler(401)
    @app.errorhandler(403)
    @app.errorhandler(404)
    @app.errorhandler(409)
    @app.errorhandler(413)
    @app.errorhandler(415)
    @app.errorhandler(422)
    @app.errorhandler(429)
    def error_response(exc):
        return jsonify(error=exc.description), exc.code

    @app.get("/")
    def index():
        return send_file(ROOT / "Tablero_ANP_Jalisco.html")

    @app.get("/admin")
    def admin_page():
        return render_template("admin.html")

    @app.get("/health")
    def health():
        return jsonify(status="ok", dataset_id=(get_active(instance) or {}).get("id"))

    @app.get("/api/catalog")
    def catalog():
        scope = scope_requested()
        active = get_active(instance)
        if not active:
            return jsonify(areas=[], stats={}, version=None, validation={})
        areas = catalog_entries(instance / 'datasets' / active['id'], scope)
        with database(instance) as db:
            counts = dict(db.execute("SELECT area_id,COUNT(*) FROM documents WHERE status='published' AND public_access_verified=1 GROUP BY area_id").fetchall())
        result = [dict(area, document_count=counts.get(area['id'], 0)) for area in areas]
        # A signed-in user viewing the public map gets the same catalog as a visitor.
        is_admin = scope == "all"
        stats = dict(active["stats"].get(scope, active["stats"]))
        if not is_admin:
            stats.pop('fuente', None)
            stats.pop('area_method', None)
        version = {k: active[k] for k in (["id", "filename", "created_at", "status", "reason"] if is_admin else ["id", "created_at"])}
        response = jsonify(areas=result, stats=stats, validation=active["validation"] if is_admin else {}, version=version, scope=scope)
        if is_admin:
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.get("/api/municipalities")
    def municipalities():
        path = ROOT / 'static/data/municipios.geojson'
        stat = path.stat()
        return cached_public(instance, f'municipios:{stat.st_mtime_ns}:{stat.st_size}',
                             path.read_bytes, 'application/geo+json')

    @app.get("/api/layer")
    def layer():
        scope = scope_requested()
        active = get_active(instance)
        if not active:
            return jsonify(type="FeatureCollection", features=[])
        prefix = "jalisco-" if scope == "jalisco" else ""
        name = prefix + ("full.geojson" if request.args.get("detail") == "full" else "display.geojson")
        version = checked_version(active)
        if scope == "jalisco":
            path = instance / 'datasets' / version / name
            return cached_public(instance, version+':'+name, path.read_bytes, 'application/geo+json')
        response = send_file(instance / "datasets" / active["id"] / name, mimetype="application/geo+json", conditional=True)
        response.headers["Cache-Control"] = "no-cache"
        return response

    def area_context(area_id):
        from services.area_views import features_for
        active = get_active(instance)
        if not active:
            abort(404)
        checked_version(active)
        fs = features_for(instance / 'datasets' / active['id'], area_id)
        if not fs:
            abort(404, description="Área no disponible en Jalisco.")
        with database(instance) as db:
            profile = db.execute('SELECT metadata_json FROM area_profiles WHERE area_id=?', (area_id,)).fetchone()
        metadata = json.loads(profile[0]) if profile else {}
        return fs, area_summary(instance / 'datasets' / active['id'], area_id), metadata

    @app.get('/api/areas/general')
    def general_areas():
        active = get_active(instance)
        if not active:
            return jsonify(type='FeatureCollection', features=[])
        version = checked_version(active)
        return cached_public(instance, version+':general',
                             lambda: geometry_bytes(str(instance / 'datasets' / version), 'general'))

    @app.get('/api/areas/detail')
    def all_area_details():
        view = request.args.get('view', 'zoning')
        if view not in {'zoning', 'subzones'}:
            abort(422, description='Vista cartográfica desconocida.')
        active = get_active(instance)
        if not active:
            return jsonify(type='FeatureCollection', features=[])
        version = checked_version(active)
        return cached_public(instance, version+':'+view,
                             lambda: geometry_bytes(str(instance / 'datasets' / version), view))

    @app.get('/api/areas/<area_id>')
    def area_detail(area_id):
        fs, summary, metadata = area_context(area_id)
        revision = profile_revision(metadata)
        original_sig = metadata.pop('original_sig', [])
        include_private = request.args.get('include_private') == '1'
        if include_private and not user():
            abort(401)
        if not include_private:
            fields = ('official_name', 'category', 'administrative_level', 'date', 'instrument',
                      'status', 'validity', 'verified', 'municipalities', 'surface_ha',
                      'ecosystem', 'property_type', 'minimum_document_status', 'instrument_correction_source')
            public = {k: metadata[k] for k in fields if k in metadata}
            public['instrument_available'] = metadata.get('verified') is True or metadata.get('official_repository') is True
            if not public['instrument_available']:
                public.pop('surface_ha', None)
                public.pop('municipalities', None)
            if metadata.get('source_document_id'):
                with database(instance) as db:
                    source = db.execute("SELECT id FROM documents WHERE id=? AND area_id=? AND status='published' AND public_access_verified=1",
                                        (metadata['source_document_id'], area_id)).fetchone()
                if source:
                    public['source_document_id'] = source['id']
            metadata = public
            summary = {k: v for k, v in summary.items() if k != 'surface_ha'}
        response = jsonify(area=summary, decree=metadata, **({'original_sig': original_sig} if include_private else {}),
                           cartography={'crs':'EPSG:4326','measurement_crs':'EPSG:32613','scope':'Jalisco','formats':['GeoJSON','KML']})
        if include_private:
            response.headers['X-Profile-Revision'] = revision
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.get('/api/areas/<area_id>/layer.gpkg')
    def area_geopackage(area_id):
        from services.area_geopackage import build_geopackage
        from services.area_views import features_for
        active = get_active(instance)
        if not active:
            abort(404)
        checked_version(active)
        folder = instance / 'datasets' / active['id']
        fs = features_for(folder, area_id)
        if not fs:
            abort(404)
        summary = area_summary(folder, area_id)
        payload = build_geopackage(folder, fs)
        response = send_file(io.BytesIO(payload), mimetype='application/geopackage+sqlite3', as_attachment=True, download_name=secure_filename(summary['name'])+'.gpkg')
        response.headers['Cache-Control'] = 'no-store'
        return response

    @app.get('/api/areas/<area_id>/geometry.<extension>')
    def area_geometry(area_id, extension):
        from services.area_views import area_layer
        from xml.sax.saxutils import escape as xml_escape
        if extension not in {'geojson', 'kml'}:
            abort(404)
        view = request.args.get('view', 'general')
        if view not in {'general', 'zoning', 'subzones'}:
            abort(422, description='Vista cartográfica desconocida.')
        fs, summary, _ = area_context(area_id)
        collection = area_layer(fs, view)
        if extension == 'geojson':
            payload = json.dumps(collection, ensure_ascii=False).encode('utf-8')
            mime = 'application/geo+json'
        else:
            parts = ['<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>']
            for feature in collection['features']:
                g = feature['geometry']; polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
                parts.append('<Placemark><name>'+xml_escape(summary['name'])+'</name><MultiGeometry>')
                for poly in polys:
                    parts.append('<Polygon>')
                    for i, ring in enumerate(poly):
                        tag = 'outerBoundaryIs' if i == 0 else 'innerBoundaryIs'
                        coords = ' '.join(f'{xy[0]},{xy[1]},0' for xy in ring)
                        parts.append(f'<{tag}><LinearRing><coordinates>{coords}</coordinates></LinearRing></{tag}>')
                    parts.append('</Polygon>')
                parts.append('</MultiGeometry></Placemark>')
            payload = (''.join(parts)+'</Document></kml>').encode('utf-8'); mime = 'application/vnd.google-earth.kml+xml'
        return send_file(io.BytesIO(payload), mimetype=mime, as_attachment=True, download_name=secure_filename(summary['name'])+'-'+view+'.'+extension)

    @app.get('/api/areas/<area_id>/sheet.pdf')
    def area_sheet(area_id):
        from services.area_pdf import build_pdf
        view = request.args.get('view', 'general')
        if view not in {'general', 'zoning', 'subzones'}:
            abort(422, description='Vista cartográfica desconocida.')
        fs, summary, metadata = area_context(area_id)
        with database(instance) as db:
            rows = db.execute("SELECT d.*,a.name AS area_name FROM documents d JOIN areas a ON a.id=d.area_id WHERE d.area_id=? AND d.status='published' AND d.public_access_verified=1 ORDER BY d.kind,d.title", (area_id,)).fetchall()
        pdf = build_pdf(summary, metadata, [document_dict(row) for row in rows], fs, view, ROOT / 'static' / 'semadet.png', request.url_root)
        response = send_file(io.BytesIO(pdf), mimetype='application/pdf', as_attachment=True, download_name='Ficha-'+secure_filename(summary['name'])+'.pdf')
        response.headers['Cache-Control'] = 'no-store'
        return response

    def profile_revision(value):
        return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()

    @app.patch('/api/admin/areas/<area_id>/profile')
    @admin
    def edit_area_profile(area_id):
        _, _, previous = area_context(area_id)
        original_revision = profile_revision(previous)
        body = request.get_json(silent=True) or {}
        for key in ['date','instrument','surface_ha','validity','status','municipalities','source_document_id','verified']:
            if key in body:
                value = body[key]
                if key == 'verified':
                    if not isinstance(value, bool): abort(422, description='Validación documental no válida.')
                elif key == 'surface_ha':
                    try:
                        value = float(value) if value is not None else None
                        import math
                        if value is not None and (not math.isfinite(value) or value < 0): raise ValueError()
                    except (TypeError, ValueError): abort(422, description='Superficie del instrumento no válida.')
                elif value is not None:
                    value = str(value).strip()[:1000]
                previous[key] = value
        # Manual edits supersede the spreadsheet transcription and its provenance.
        previous['official_repository'] = False
        if previous.get('verified'):
            with database(instance) as db:
                source = db.execute("SELECT kind FROM documents WHERE id=? AND area_id=?", (previous.get('source_document_id'), area_id)).fetchone()
            if not source or source['kind'] not in {'decreto','programa_manejo','plan_manejo'}:
                abort(422, description='Selecciona un decreto o programa/plan de manejo vinculado a esta ANP para validar los datos.')
        previous['reference'] = 'Repositorio institucional · datos revisados en Administración'
        with database(instance) as db:
            db.execute('BEGIN IMMEDIATE')
            row = db.execute('SELECT metadata_json FROM area_profiles WHERE area_id=?', (area_id,)).fetchone()
            current = profile_revision(json.loads(row[0]) if row else {})
            if current != original_revision or body.get('revision', current) != current:
                abort(409, description='Otra sesión modificó esta ficha. Recarga la ficha antes de guardar.')
            db.execute('INSERT INTO area_profiles(area_id,metadata_json) VALUES(?,?) ON CONFLICT(area_id) DO UPDATE SET metadata_json=excluded.metadata_json', (area_id,json.dumps(previous, ensure_ascii=False)))
            audit(db, g.user['id'], 'area_profile_updated', area_id)
        return jsonify(ok=True)

    def document_public(row):
        return row["status"] == "published" and bool(row["public_access_verified"])

    def document_dict(row, private=False):
        d = dict(row)
        d["public_access_verified"] = bool(d["public_access_verified"])
        d["file_url"] = f"/api/documents/{d['id']}/file" if d["file_name"] else None
        d["preview_url"] = d["file_url"] or drive_preview(d["source_url"])
        d["has_file"] = bool(d.pop("file_name"))
        if not private:
            if d['has_file']:
                d.pop('source_url', None)
            return {k: d[k] for k in ('id','area_id','area_name','kind','title','document_state',
                                      'has_file','file_url','preview_url','source_url') if k in d}
        return d

    @app.get("/api/documents")
    def documents():
        query = "SELECT d.*,a.name AS area_name FROM documents d JOIN areas a ON a.id=d.area_id WHERE d.status='published' AND d.public_access_verified=1"
        args = []
        if request.args.get("area_id"):
            query += " AND d.area_id=?"
            args.append(request.args["area_id"])
        if request.args.get("q"):
            query += " AND (d.title LIKE ? OR a.name LIKE ?)"
            args += ["%" + request.args["q"] + "%"] * 2
        query += " ORDER BY a.name,d.kind,d.title"
        with database(instance) as db:
            rows = db.execute(query, args).fetchall()
        return jsonify(documents=[document_dict(r) for r in rows])

    @app.get("/api/documents/<document_id>/file")
    def document_file(document_id):
        with database(instance) as db:
            row = db.execute("SELECT * FROM documents WHERE id=?", (document_id,)).fetchone()
        if not row or not row["file_name"] or (not document_public(row) and not user()):
            abort(404)
        response = send_file(instance / "documents" / row["file_name"], mimetype="application/pdf", as_attachment=request.args.get("download") == "1", download_name=secure_filename(row["original_name"]) or "documento.pdf", conditional=True)
        response.headers["Content-Security-Policy"] = "frame-ancestors 'self'"
        response.headers["Cache-Control"] = "no-store" if not document_public(row) else "private, max-age=0"
        return response

    @app.get('/api/admin/deployment-sync/status')
    @admin
    def deployment_sync_status():
        from services.deployment_sync import snapshot, fingerprint
        data = snapshot(instance)
        return jsonify(data=data, fingerprint=fingerprint(data))

    @app.post('/api/admin/deployment-sync/begin')
    @admin
    def deployment_sync_begin():
        from services.deployment_sync import snapshot, fingerprint
        expected = (request.get_json(silent=True) or {}).get('expected')
        if expected != fingerprint(snapshot(instance)):
            abort(409, description='Los datos remotos cambiaron.')
        identifier = str(uuid.uuid4())
        folder = instance / 'staging' / ('sync-'+identifier)
        folder.mkdir()
        (folder/'session.json').write_text(json.dumps({'user':g.user['id'],'expected':expected,'created':time.time()}))
        return jsonify(id=identifier)

    def deployment_sync_folder(identifier):
        try:
            if str(uuid.UUID(identifier)) != identifier: raise ValueError()
        except ValueError:
            abort(404)
        folder = instance / 'staging' / ('sync-'+identifier)
        if not (folder/'session.json').exists(): abort(404)
        data = json.loads((folder/'session.json').read_text())
        if data['user'] != g.user['id'] or time.time()-data['created'] > 8*3600:
            abort(403)
        return folder, data

    @app.post('/api/admin/deployment-sync/<identifier>/part/<int:index>')
    @admin
    def deployment_sync_part(identifier, index):
        folder, _ = deployment_sync_folder(identifier)
        if index < 0 or index >= 128 or not request.content_length or request.content_length > 8*1024*1024:
            abort(413)
        blob = request.get_data()
        (folder/f'part-{index:03}').write_bytes(blob)
        return jsonify(part=index, sha256=hashlib.sha256(blob).hexdigest())

    @app.post('/api/admin/deployment-sync/<identifier>/apply')
    @admin
    def deployment_sync_apply(identifier):
        from services.deployment_sync import merge_bundle
        folder, data = deployment_sync_folder(identifier)
        count = (request.get_json(silent=True) or {}).get('count')
        if not isinstance(count, int) or not 1 <= count <= 128: abort(422)
        with (folder/'payload.tar.gz').open('wb') as out:
            for i in range(count):
                part = folder/f'part-{i:03}'
                if not part.exists(): abort(422, description='Transferencia incompleta.')
                with part.open('rb') as stream: shutil.copyfileobj(stream, out)
        try:
            result = merge_bundle(instance, folder, data['expected'])
        except (ValueError, KeyError, sqlite3.Error) as exc:
            abort(409, description=str(exc))
        shutil.rmtree(folder)
        return jsonify(result)

    @app.get("/api/admin/session")
    def admin_session():
        current = user()
        return jsonify(authenticated=bool(current), username=current["username"] if current else None, csrf_token=csrf_token())

    @app.post("/api/admin/login")
    def login():
        require_csrf()
        body = request.get_json(silent=True) or {}
        username = str(body.get("username", "")).strip().lower()
        password = str(body.get("password", ""))
        key = hashlib.sha256(((request.remote_addr or "local") + ":" + username).encode()).hexdigest()
        cutoff = time.time() - 900
        with database(instance) as db:
            db.execute("DELETE FROM login_attempts WHERE at < ?", (cutoff,))
            count = db.execute("SELECT COUNT(*) FROM login_attempts WHERE key=?", (key,)).fetchone()[0]
            if count >= 8:
                abort(429, description="Demasiados intentos. Espera 15 minutos.")
            found = db.execute("SELECT * FROM users WHERE username=? COLLATE NOCASE AND enabled=1", (username,)).fetchone()
            ok = found and check_password_hash(found["password_hash"], password)
            if not ok:
                db.execute("INSERT INTO login_attempts(key,at) VALUES(?,?)", (key, time.time()))
                db.commit()
                abort(401, description="Usuario o contraseña incorrectos.")
            db.execute("DELETE FROM login_attempts WHERE key=?", (key,))
            audit(db, found["id"], "login")
        session.clear()
        session.permanent = True
        session["user_id"] = found["id"]
        session["session_version"] = found["session_version"]
        return jsonify(authenticated=True, username=found["username"], csrf_token=csrf_token())

    @app.post("/api/admin/logout")
    @admin
    def logout():
        session.clear()
        return jsonify(ok=True)

    @app.post("/api/admin/password")
    @admin
    def password():
        body = request.get_json(silent=True) or {}
        proposed = str(body.get("new_password", ""))
        if len(proposed) < 14 or len(proposed) > 200:
            abort(422, description="Usa una contraseña de entre 14 y 200 caracteres.")
        with database(instance) as db:
            found = db.execute("SELECT * FROM users WHERE id=?", (g.user["id"],)).fetchone()
            if not check_password_hash(found["password_hash"], str(body.get("current_password", ""))):
                abort(403, description="La contraseña actual no coincide.")
            db.execute("UPDATE users SET password_hash=?,session_version=session_version+1 WHERE id=?", (generate_password_hash(proposed), found["id"]))
            session["session_version"] = found["session_version"] + 1
            audit(db, found["id"], "password_changed")
        initial = instance / "acceso-inicial.txt"
        if initial.exists() and ("Usuario: "+found["username"]+"\n") in initial.read_text(encoding="utf8"):
            initial.unlink()
        return jsonify(ok=True)

    def account_email(body):
        email = str(body.get('email','')).strip().lower()
        if len(email)>150 or not re.fullmatch(r"[a-z0-9_+%-]+(?:[.][a-z0-9_+%-]+)*@[a-z0-9-]+(?:[.][a-z0-9-]+)*[.][a-z]{2,63}",email):
            abort(422,description="Escribe un correo electrónico válido.")
        return email

    def confirm_identity(db, body):
        db.execute("BEGIN IMMEDIATE")
        actor = db.execute("SELECT * FROM users WHERE id=? AND enabled=1 AND session_version=?",
                           (g.user["id"],session["session_version"])).fetchone()
        if not actor or not check_password_hash(actor['password_hash'],str(body.get('current_password',''))):
            abort(403,description="Confirma tu contraseña actual para modificar las cuentas.")
        return actor

    @app.get("/api/admin/users")
    @admin
    def admin_users():
        with database(instance) as db:
            rows=db.execute('SELECT id,username,enabled,created_at FROM users ORDER BY enabled DESC,username').fetchall()
        return jsonify(users=[dict(r) for r in rows], current_id=g.user['id'])

    @app.post("/api/admin/users")
    @admin
    def create_admin():
        body=request.get_json(silent=True) or {}
        email=account_email(body)
        password=body.get("password")
        if not isinstance(password,str) or not 14<=len(password)<=200 or password==body.get('current_password'):
            abort(422,description="Usa una contraseña propia para la cuenta nueva, de 14 a 200 caracteres.")
        uid=str(uuid.uuid4())
        with database(instance) as db:
            confirm_identity(db, body)
            if db.execute('SELECT 1 FROM users WHERE username=? COLLATE NOCASE',(email,)).fetchone():
                abort(409,description="Ya existe una cuenta con este correo.")
            db.execute('INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)',
                       (uid,email,generate_password_hash(password),now()))
            audit(db,g.user['id'],'admin_created',uid,{'email':email})
        return jsonify(ok=True,id=uid),201

    @app.patch("/api/admin/users/<uid>")
    @admin
    def toggle_admin(uid):
        body=request.get_json(silent=True) or {}
        if uid==g.user['id'] or type(body.get('enabled')) is not bool:
            abort(422,description="Solo puedes cambiar el acceso de otra cuenta.")
        with database(instance) as db:
            confirm_identity(db,body)
            updated=db.execute('UPDATE users SET enabled=?,session_version=session_version+1 WHERE id=? AND enabled<>?',
                               (body['enabled'],uid,body['enabled']))
            if not updated.rowcount:
                abort(409,description="El estado de esta cuenta cambió. Actualiza la lista.")
            audit(db,g.user['id'],'admin_enabled' if body['enabled'] else 'admin_disabled',uid)
        return jsonify(ok=True)

    @app.patch("/api/admin/account")
    @admin
    def change_username():
        body=request.get_json(silent=True) or {}
        email=account_email(body)
        with database(instance) as db:
            actor=confirm_identity(db,body)
            if db.execute("SELECT 1 FROM users WHERE username=? COLLATE NOCASE",(email,)).fetchone():
                abort(409,description="El correo ya está registrado.")
            db.execute("UPDATE users SET username=?,session_version=session_version+1 WHERE id=?",(email,actor['id']))
            audit(db,actor['id'],'admin_renamed',actor['id'],{'email':email})
        session['session_version']=actor['session_version']+1
        return jsonify(ok=True,username=email)

    @app.post("/api/admin/layers/preview")
    @admin
    def preview_layer():
        upload = request.files.get("file")
        if not upload or not upload.filename.lower().endswith(".gpkg"):
            abort(415, description="Selecciona un archivo GeoPackage (.gpkg).")
        mode=request.form.get("mode","full")
        if mode not in {"full","replace","create"}:
            abort(422,description="Selecciona el alcance de la actualización.")
        current=get_active(instance)
        base=current["id"] if current else ""
        if request.form.get("base_id",base)!=base or (mode!="full" and not base):
            abort(409,description="Actualiza el panel para trabajar sobre la capa vigente.")
        staged = stage_dataset(instance, upload.stream, secure_filename(upload.filename), g.user["id"],
                               request.form.get("layer") or None, mode=mode, base=base,
                               target=request.form.get("area_id",""), requested=request.form.get("name","").strip())
        return jsonify(staged), 201

    @app.post("/api/admin/layers/commit")
    @admin
    def commit_layer():
        body = request.get_json(silent=True) or {}
        version = str(body.get("version_id", ""))
        with database(instance) as db:
            row = db.execute("SELECT * FROM datasets WHERE id=? AND status='staged'", (version,)).fetchone()
        if not row:
            abort(404, description="No existe esa importación pendiente.")
        reason = str(body.get("reason", "")).strip()
        if len(reason) < 10:
            abort(422, description="Describe el motivo de la actualización (mínimo 10 caracteres).")
        validation = json.loads(row["validation_json"])
        if has_warnings(validation) and body.get("acknowledge_warnings") is not True:
            abort(409, description="Revisa y acepta explícitamente las advertencias antes de activar la capa.")
        activate_dataset(instance, version, g.user["id"], reason, body.get("acknowledge_warnings", False), expected_active=body.get("expected_active"))
        return jsonify(ok=True, version=get_active(instance))

    @app.get("/api/admin/overview")
    @admin
    def overview():
        with database(instance) as db:
            counts = db.execute("SELECT count(*),sum(status='published' AND public_access_verified=1),sum(file_name!='') FROM documents").fetchone()
        return jsonify(documents=counts[0], published=counts[1] or 0, files=counts[2] or 0)

    @app.get("/api/admin/layers/versions")
    @admin
    def versions():
        active = get_active(instance)
        with database(instance) as db:
            rows = db.execute("SELECT * FROM datasets ORDER BY created_at DESC").fetchall()
        return jsonify(active_version_id=active["id"] if active else None, versions=[dataset_dict(r) for r in rows])

    @app.post("/api/admin/layers/<version_id>/restore")
    @admin
    def restore(version_id):
        body = request.get_json(silent=True) or {}
        reason = str(body.get("reason", "")).strip()
        if len(reason) < 10:
            abort(422, description="Describe el motivo de la restauración.")
        with database(instance) as db:
            row = db.execute("SELECT * FROM datasets WHERE id=? AND status!='staged'", (version_id,)).fetchone()
        if not row:
            abort(404)
        if has_warnings(json.loads(row["validation_json"])) and body.get("acknowledge_warnings") is not True:
            abort(409, description="Acepta las advertencias de la versión que vas a restaurar.")
        activate_dataset(instance, version_id, g.user["id"], reason, body.get("acknowledge_warnings", False), action="dataset_restored", expected_active=body.get("expected_active"))
        return jsonify(ok=True)

    @app.get("/api/admin/documents")
    @admin
    def admin_documents():
        with database(instance) as db:
            query = "SELECT d.*,a.name AS area_name FROM documents d JOIN areas a ON a.id=d.area_id WHERE 1=1"
            args = []
            if request.args.get("area_id"):
                query += " AND d.area_id=?"
                args.append(request.args["area_id"])
            if request.args.get("q"):
                query += " AND (d.title LIKE ? OR a.name LIKE ?)"
                args += ["%" + request.args["q"] + "%"] * 2
            rows = db.execute(query + " ORDER BY a.name,d.kind,d.title", args).fetchall()
        return jsonify(documents=[document_dict(r, True) for r in rows], access_scope="admin")

    def validate_document(body, previous=None):
        previous = dict(previous) if previous else {}
        value = {k: body.get(k, previous.get(k, "")) for k in ["area_id", "title", "kind", "status", "source_url", "publication_note", "document_state"]}
        value["title"] = str(value["title"]).strip()[:500]
        value["public_access_verified"] = int(body.get("public_access_verified", previous.get("public_access_verified", False)) in (True, 1))
        value["document_state"] = value["document_state"] or "unknown"
        value["status"] = value["status"] or "draft"
        if not value["title"] or value["kind"] not in KINDS or value["status"] not in STATES or value["document_state"] not in DOCUMENT_STATES:
            abort(422, description="Revisa título, tipo, estado documental y visibilidad.")
        with database(instance) as db:
            if not db.execute("SELECT id FROM areas WHERE id=?", (value["area_id"],)).fetchone():
                abort(422, description="Selecciona un área válida del catálogo.")
        if value["source_url"] and not valid_url(value["source_url"]):
            abort(422, description="Usa una URL HTTPS válida; no se admiten direcciones locales ni credenciales en enlaces.")
        if value["status"] == "published" and (not value["public_access_verified"] or len(str(value["publication_note"]).strip()) < 10):
            abort(422, description="Para publicar confirma el acceso público y documenta la revisión del instrumento.")
        return value

    @app.post("/api/admin/documents")
    @admin
    def create_document():
        body = request.form.to_dict() if request.form or request.files else request.get_json(silent=True) or {}
        if request.form or request.files:
            body["public_access_verified"] = body.get("public_access_verified") in {"true", "1", "on"}
        values = validate_document(body)
        file_name, original_name = save_pdf(instance, request.files.get("file"))
        if not file_name and not values["source_url"]:
            abort(422, description="Adjunta un PDF o indica su enlace HTTPS.")
        did = str(uuid.uuid4())
        with database(instance) as db:
            columns = list(values)
            db.execute(f"INSERT INTO documents(id,{','.join(columns)},file_name,original_name,created_at,updated_at,created_by) VALUES({','.join(['?']*(len(columns)+6))})", [did] + [values[k] for k in columns] + [file_name, original_name, now(), now(), g.user["id"]])
            audit(db, g.user["id"], "document_created", did, {"status": values["status"], "area_id": values["area_id"]})
        return jsonify(ok=True, id=did), 201

    @app.patch("/api/admin/documents/<did>")
    @admin
    def update_document(did):
        with database(instance) as db:
            previous = db.execute("SELECT * FROM documents WHERE id=?", (did,)).fetchone()
        if not previous:
            abort(404)
        values = validate_document(request.get_json(silent=True) or {}, previous)
        if not previous["file_name"] and not values["source_url"]:
            abort(422, description="El documento debe conservar un archivo o enlace.")
        with database(instance) as db:
            db.execute('BEGIN IMMEDIATE')
            current = db.execute('SELECT updated_at FROM documents WHERE id=?', (did,)).fetchone()
            expected = (request.get_json(silent=True) or {}).get('updated_at', previous['updated_at'])
            if not current or current[0] != expected or current[0] != previous['updated_at']:
                abort(409, description='El documento cambió. Vuelve a cargar la biblioteca antes de guardar.')
            db.execute("UPDATE documents SET " + ",".join(k + "=?" for k in values) + ",updated_at=? WHERE id=?", list(values.values()) + [now(), did])
            audit(db, g.user["id"], "document_updated", did, {"status": values["status"]})
        return jsonify(ok=True)

    @app.delete("/api/admin/documents/<did>")
    @admin
    def unpublish_document(did):
        with database(instance) as db:
            db.execute("BEGIN IMMEDIATE")
            record = db.execute("SELECT updated_at FROM documents WHERE id=?", (did,)).fetchone()
            if not record:
                abort(404)
            if (request.get_json(silent=True) or {}).get("updated_at", record[0]) != record[0]:
                abort(409, description="El documento cambió. Revisa su versión actual antes de retirarlo.")
            db.execute("UPDATE documents SET status='draft',updated_at=? WHERE id=?", (now(), did))
            audit(db, g.user["id"], "document_unpublished", did)
        return jsonify(ok=True, message="Documento retirado de consulta pública; conservado para administración.")

    @app.post("/api/admin/areas/<area_id>/aliases")
    @admin
    def create_alias(area_id):
        name = str((request.get_json(silent=True) or {}).get("name", "")).strip()
        if len(name) < 3:
            abort(422, description="Indica el nombre equivalente completo.")
        with database(instance) as db:
            if not db.execute("SELECT id FROM areas WHERE id=?", (area_id,)).fetchone():
                abort(404)
            normal = normalized_name(name)
            exists = db.execute("SELECT id FROM areas WHERE normalized_name=?", (normal,)).fetchone()
            if exists and exists[0] != area_id:
                abort(409, description="Ese nombre ya pertenece a otra área. Revisa la relación antes de fusionar.")
            db.execute("INSERT INTO aliases(normalized_name,area_id) VALUES(?,?) ON CONFLICT(normalized_name) DO UPDATE SET area_id=excluded.area_id", (normal, area_id))
            audit(db, g.user["id"], "area_alias_created", area_id, {"name": name})
        return jsonify(ok=True)

    @app.get("/api/admin/audit")
    @admin
    def audit_log():
        with database(instance) as db:
            rows = db.execute("SELECT a.*,u.username AS actor,t.username AS account FROM audit a LEFT JOIN users u ON a.user_id=u.id LEFT JOIN users t ON a.object_id=t.id ORDER BY a.id DESC LIMIT 200").fetchall()
        return jsonify(events=[dict(r) for r in rows])

    @app.get("/api/admin/document-sources")
    @admin
    def document_sources():
        path = instance / "document-sources.json"
        return jsonify(sources=json.loads(path.read_text(encoding="utf-8")) if path.exists() else [])

    return app


def valid_url(value):
    if not isinstance(value, str) or len(value) > 2000 or any(c in value for c in ["\r", "\n", "\x00"]):
        return False
    p = urlparse(value)
    host = (p.hostname or "").lower()
    import ipaddress
    try:
        ip = ipaddress.ip_address(host)
        if not ip.is_global:
            return False
    except ValueError:
        pass
    return p.scheme == "https" and bool(host) and not p.username and not p.password and "." in host and not host.endswith((".local", ".localhost", ".internal"))


def drive_preview(url):
    p = urlparse(url)
    if p.hostname == "drive.google.com":
        import re
        match = re.search(r"/file/d/([A-Za-z0-9_-]+)", p.path)
        if match:
            return "https://drive.google.com/file/d/" + match.group(1) + "/preview"
    return url


def save_pdf(instance, upload):
    if not upload:
        return "", ""
    if not upload.filename.lower().endswith(".pdf"):
        abort(415, description="Solo se admiten documentos PDF.")
    data = upload.read(MAX_PDF + 1)
    if len(data) > MAX_PDF:
        abort(413, description="El PDF supera el límite de 30 MB.")
    try:
        if not data.startswith(b"%PDF-"):
            raise ValueError()
        reader = PdfReader(io.BytesIO(data), strict=True)
        if reader.is_encrypted or not len(reader.pages):
            raise ValueError()
        catalog = reader.trailer.get("/Root", {})
        if any(k in catalog for k in ["/OpenAction", "/AA"]):
            raise ValueError()
        names = catalog.get("/Names", {})
        if names and any(k in names for k in ["/JavaScript", "/EmbeddedFiles"]):
            raise ValueError()
        if any("/AA" in page for page in reader.pages):
            raise ValueError()
    except Exception:
        abort(422, description="El archivo no es un PDF válido y legible sin contraseña.")
    filename = str(uuid.uuid4()) + ".pdf"
    (Path(instance) / "documents" / filename).write_bytes(data)
    return filename, secure_filename(upload.filename)[:200]


def has_warnings(validation):
    return bool(validation.get("warnings") or validation.get("errors") or validation.get("duplicate_groups") or validation.get("non_jalisco_count"))


def stage_dataset(instance, stream, filename, user_id=None, layer=None, *, mode="full", base=None, target="", requested=""):
    from services.vector_import import load_gpkg
    version_id = str(uuid.uuid4())
    folder = Path(instance) / "datasets" / version_id
    folder.mkdir(parents=True)
    source = folder / "source.gpkg"
    try:
        with source.open("wb") as dest:
            shutil.copyfileobj(stream, dest)
        with source.open("rb") as check:
            signature = check.read(16)
        if signature != b"SQLite format 3\x00":
            raise ValueError("El archivo no es una base GeoPackage válida.")
        if mode=="full":
            payload = load_gpkg(source, layer=layer)
            if base and payload["stats_jalisco"]["n_esquemas"]<=1:
                with database(instance) as db:
                    existing = db.execute("SELECT stats_json FROM datasets WHERE id=?", (base,)).fetchone()
                if existing and json.loads(existing[0])["jalisco"]["n_esquemas"]>1:
                    raise ValueError("La capa general contiene varias áreas. Para un solo esquema elige actualizar una ANP o dar de alta un esquema.")
        else:
            from services.individual import compose, verify
            payload, previous, saved = compose(Path(instance),base,source,layer,mode,target,requested)
        register_areas(instance, payload, preview=True)
        if mode!="full":
            verify(payload,previous,saved)
            change=payload['validation']['individual']
            filename=('Alta' if mode=='create' else 'Actualización')+' · '+change['name']+' · '+filename
        if base is not None:
            payload["validation"]["base_id"]=base
        for key, name in [("geojson", "full.geojson"), ("display_geojson", "display.geojson")]:
            (folder / name).write_text(json.dumps(payload[key], ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
            scoped = {**payload[key], "features": [f for f in payload[key]["features"] if f["properties"].get("ENTIDAD") == "Jalisco"]}
            (folder / ("jalisco-" + name)).write_text(json.dumps(scoped, ensure_ascii=False, separators=(",", ":"), allow_nan=False), encoding="utf-8")
        stats, validation = {"all": payload["stats"], "jalisco": payload["stats_jalisco"]}, payload["validation"]
        for scope in stats:
            stats[scope]["fuente"] = filename
        with database(instance) as db:
            db.execute("INSERT INTO datasets(id,filename,created_at,created_by,stats_json,validation_json,status) VALUES(?,?,?,?,?,?,?)", (version_id, filename, now(), user_id, json.dumps(stats, ensure_ascii=False), json.dumps(validation, ensure_ascii=False), "staged"))
            audit(db, user_id, "dataset_previewed", version_id, {"filename": filename})
        return {"version_id": version_id, "stats": stats, "validation": validation, "requires_acknowledgement": has_warnings(validation)}
    except Exception as exc:
        if folder.resolve().is_relative_to((Path(instance) / "datasets").resolve()):
            shutil.rmtree(folder)
        if isinstance(exc, ValueError):
            abort(422, description=str(exc))
        abort(422, description="No se pudo procesar el GeoPackage. Revisa capa, CRS, geometrías y columnas requeridas.")


def activate_dataset(instance, version_id, user_id, reason, acknowledged=False, action="dataset_activated", expected_active=None):
    with database(instance) as db:
        db.execute("BEGIN IMMEDIATE")
        active = db.execute("SELECT value FROM settings WHERE key='active_dataset'").fetchone()
        if expected_active is not None and (active[0] if active else "") != expected_active:
            abort(409, description="Cambió la capa activa. Actualiza la lista y revisa de nuevo la comparación.")
        row = db.execute("SELECT * FROM datasets WHERE id=?", (version_id,)).fetchone()
        if row and action == "dataset_activated" and row["status"] != "staged":
            abort(409, description="Esta versión ya se activó. Actualiza la lista.")
        if not row:
            raise ValueError("Versión inexistente")
        validation = json.loads(row["validation_json"])
        if action == "dataset_activated":
            if "base_id" in validation and validation["base_id"] != (active[0] if active else ""):
                abort(409,description="La propuesta se preparó con otra capa. Valida otra vez el archivo sobre la versión vigente.")
            from services.store import commit_areas
            try:
                commit_areas(db,Path(instance)/'datasets'/version_id/'full.geojson')
            except ValueError as error:
                abort(409,description=str(error))
        if has_warnings(validation) and not acknowledged:
            raise ValueError("Se requiere aceptar las advertencias")
        db.execute("UPDATE datasets SET status='archived' WHERE status IN ('active','local_review')")
        status = "local_review" if has_warnings(validation) else "active"
        db.execute("UPDATE datasets SET status=?,reason=? WHERE id=?", (status, reason, version_id))
        db.execute("INSERT INTO settings(key,value) VALUES('active_dataset',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (version_id,))
        audit(db, user_id, action, version_id, {"reason": reason, "warnings_acknowledged": acknowledged, "status": status})


app = create_app()

if __name__ == "__main__":
    app.run(host=os.environ.get("ATLAS_HOST", "127.0.0.1"), port=int(os.environ.get("PORT", "8000")), debug=False)
