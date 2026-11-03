import io
import sqlite3
import struct
import uuid

import pytest
from pypdf import PdfWriter
from shapely.geometry import Polygon
from werkzeug.security import generate_password_hash

from app import create_app
from services.store import database, now


def gpkg(path, rows):
    with sqlite3.connect(path) as db:
        db.executescript("""
        CREATE TABLE gpkg_contents(table_name TEXT,data_type TEXT,srs_id INTEGER,last_change TEXT);
        CREATE TABLE gpkg_geometry_columns(table_name TEXT,column_name TEXT,geometry_type_name TEXT,srs_id INTEGER);
        CREATE TABLE gpkg_spatial_ref_sys(srs_id INTEGER,organization TEXT,organization_coordsys_id INTEGER,definition TEXT);
        CREATE TABLE anps(fid INTEGER PRIMARY KEY,geom BLOB,NOM_ANP TEXT,ADMIN TEXT,TIPO TEXT,ENTIDAD TEXT,MUNICIPIO TEXT,REGION TEXT,JIMA TEXT,ZONA TEXT,SUBZONA TEXT,SUPERFICIE REAL,CVE_ENT TEXT,CVE_MUN TEXT,path TEXT);
        INSERT INTO gpkg_contents VALUES('anps','features',32613,'2026-10-30');
        INSERT INTO gpkg_geometry_columns VALUES('anps','geom','POLYGON',32613);
        INSERT INTO gpkg_spatial_ref_sys VALUES(32613,'EPSG',32613,'');
        """)
        for i, (name, entity) in enumerate(rows):
            x = 500000 + i * 2000
            poly = Polygon([(x, 2250000), (x + 1000, 2250000), (x + 1000, 2251000), (x, 2251000)])
            blob = b"GP\x00\x01" + struct.pack("<i", 32613) + poly.wkb
            db.execute("INSERT INTO anps VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (i + 1, blob, name, "Federal", "Área de Protección de Flora y Fauna", entity, "Tala", "Valles", "JIMAV", "Zona Núcleo", "Protección", 100, "14" if entity == "Jalisco" else "06", "001", "C:/private/source/file.gpkg"))


@pytest.fixture
def env(tmp_path):
    app = create_app({"TESTING": True, "DATA_DIR": str(tmp_path / "data"), "SECRET_KEY": "test-session-key-only"})
    with database(app.config["DATA_DIR"]) as db:
        db.execute("INSERT INTO users(id,username,password_hash,created_at) VALUES(?,?,?,?)", (str(uuid.uuid4()), "tester", generate_password_hash("test-password-123456"), now()))
    client = app.test_client()
    csrf = client.get("/api/admin/session").json["csrf_token"]
    response = client.post("/api/admin/login", json={"username": "tester", "password": "test-password-123456"}, headers={"X-CSRF-Token": csrf})
    assert response.status_code == 200
    csrf = response.json["csrf_token"]
    return app, client, {"X-CSRF-Token": csrf}, tmp_path


def preview(client, headers, path):
    return client.post("/api/admin/layers/preview", data={"file": (io.BytesIO(path.read_bytes()), path.name)}, headers=headers)


def activate(client, headers, version, ack=False):
    return client.post("/api/admin/layers/commit", json={"version_id": version, "acknowledge_warnings": ack, "reason": "Revisión técnica de prueba"}, headers=headers)


def test_authentication_csrf_and_private_source(env):
    app, client, headers, tmp_path = env
    outsider = app.test_client()
    assert outsider.get("/api/admin/layers/versions").status_code == 401
    assert outsider.get("/api/layer?scope=all").status_code == 401
    assert client.post("/api/admin/logout").status_code == 403
    assert client.get("/instance/acceso-inicial.txt").status_code == 404
    assert client.post("/api/admin/layers/preview", data={"file": (io.BytesIO(b"garbage"), "bad.gpkg")}, headers=headers).status_code == 422
    assert client.post("/api/admin/layers/preview", data={"file": (io.BytesIO(b"garbage"), "bad.pdf")}, headers=headers).status_code == 415


def test_layer_scope_stable_ids_version_and_restore(env):
    app, client, headers, tmp_path = env
    first = tmp_path / "first.gpkg"
    gpkg(first, [("Área Uno", "Jalisco"), ("Área Dos", "Colima")])
    result = preview(client, headers, first)
    assert result.status_code == 201
    v1 = result.json["version_id"]
    assert client.get("/api/catalog").json["areas"] == []
    assert activate(client, headers, v1).status_code == 409
    assert activate(client, headers, v1, True).status_code == 200
    public = app.test_client()
    catalog = public.get("/api/catalog").json
    assert catalog["scope"] == "jalisco"
    assert catalog["stats"]["n_features"] == 1
    assert client.get("/api/catalog?scope=all").json["stats"]["n_features"] == 2
    layer = public.get("/api/layer?detail=full").json
    assert len(layer["features"]) == 1
    props = layer["features"][0]["properties"]
    assert "path" not in props
    area_id = props["area_id"]
    second = tmp_path / "second.gpkg"
    gpkg(second, [("Área Uno", "Jalisco"), ("Área Nueva", "Jalisco")])
    result = preview(client, headers, second)
    v2 = result.json["version_id"]
    assert activate(client, headers, v2, True).status_code == 200
    assert public.get("/api/catalog").json["stats"]["n_features"] == 2
    assert public.get("/api/layer").json["features"][0]["properties"]["area_id"] == area_id
    restored = client.post(f"/api/admin/layers/{v1}/restore", json={"reason": "Restauración de versión previa", "acknowledge_warnings": True}, headers=headers)
    assert restored.status_code == 200
    assert public.get("/api/catalog").json["stats"]["n_features"] == 1


def test_document_validation_visibility_and_revocation(env):
    app, client, headers, tmp_path = env
    source = tmp_path / "source.gpkg"
    gpkg(source, [("Área Uno", "Jalisco")])
    activate(client, headers, preview(client, headers, source).json["version_id"], True)
    area_id = client.get("/api/catalog").json["areas"][0]["id"]
    body = {"area_id": area_id, "title": "Programa de manejo", "kind": "programa_manejo", "status": "published", "source_url": "https://example.org/programa.pdf", "document_state": "published"}
    assert client.post("/api/admin/documents", json=body, headers=headers).status_code == 422
    body.update(status="draft")
    created = client.post("/api/admin/documents", json=body, headers=headers)
    assert created.status_code == 201
    did = created.json["id"]
    public = app.test_client()
    assert public.get("/api/documents").json["documents"] == []
    assert client.patch(f"/api/admin/documents/{did}", json={"status": "published", "public_access_verified": True, "publication_note": "Fuente pública revisada por el administrador"}, headers=headers).status_code == 200
    assert public.get(f"/api/documents?area_id={area_id}").json["documents"][0]["id"] == did
    assert client.delete(f"/api/admin/documents/{did}", headers=headers).status_code == 200
    assert public.get("/api/documents").json["documents"] == []
    pdf = io.BytesIO()
    writer = PdfWriter()
    writer.add_blank_page(width=100, height=100)
    writer.write(pdf)
    upload = {**body, "file": (io.BytesIO(pdf.getvalue()), "normativa.pdf")}
    result = client.post("/api/admin/documents", data=upload, headers=headers)
    assert result.status_code == 201
    draft_id = result.json["id"]
    assert public.get(f"/api/documents/{draft_id}/file").status_code == 404
    assert client.get(f"/api/documents/{draft_id}/file").mimetype == "application/pdf"
    result = client.post("/api/admin/documents", data={**body, "file": (io.BytesIO(b"%PDF-not-a-real-pdf"), "fake.pdf")}, headers=headers)
    assert result.status_code == 422
    assert client.post("/api/admin/documents", json={**body, "source_url": "javascript:alert(1)"}, headers=headers).status_code == 422


def test_password_change_revokes_other_sessions(env):
    app, client, headers, tmp_path = env
    other = app.test_client()
    csrf = other.get("/api/admin/session").json["csrf_token"]
    assert other.post("/api/admin/login", json={"username": "tester", "password": "test-password-123456"}, headers={"X-CSRF-Token": csrf}).status_code == 200
    assert client.post("/api/admin/password", json={"current_password": "test-password-123456", "new_password": "new-test-password-123456"}, headers=headers).status_code == 200
    assert other.get("/api/admin/audit").status_code == 401


def test_login_throttles_after_failed_attempts(env):
    app, client, headers, tmp_path = env
    outsider = app.test_client()
    csrf = outsider.get("/api/admin/session").json["csrf_token"]
    for _ in range(8):
        assert outsider.post("/api/admin/login", json={"username": "tester", "password": "wrong"}, headers={"X-CSRF-Token": csrf}).status_code == 401
    assert outsider.post("/api/admin/login", json={"username": "tester", "password": "wrong"}, headers={"X-CSRF-Token": csrf}).status_code == 429


def test_admin_document_search_is_scoped_and_private(env):
    app, client, headers, tmp_path = env
    source = tmp_path / 'search.gpkg'
    gpkg(source, [('Área Uno', 'Jalisco'), ('Área Dos', 'Jalisco')])
    activate(client, headers, preview(client, headers, source).json['version_id'], True)
    areas = client.get('/api/catalog').json['areas']
    ids = {area['name']: area['id'] for area in areas}
    for area, title in [('Área Uno', 'ETJ Bosque de prueba'), ('Área Dos', 'Plan de manejo')]:
        response = client.post('/api/admin/documents', json={'area_id': ids[area], 'title': title, 'kind': 'etj', 'status': 'draft', 'source_url': 'https://example.org/' + ids[area] + '.pdf', 'document_state': 'unknown'}, headers=headers)
        assert response.status_code == 201
    public = app.test_client()
    assert public.get('/api/admin/documents?q=ETJ').status_code == 401
    assert public.get('/api/documents?q=ETJ').json['documents'] == []
    assert client.get('/api/documents?q=ETJ').json['documents'] == []
    result = client.get('/api/admin/documents?q=ETJ').json
    assert result['access_scope'] == 'admin'
    assert len(result['documents']) == 1
    assert result['documents'][0]['area_id'] == ids['Área Uno']
    assert result['documents'][0]['status'] == 'draft'
    assert len(client.get('/api/admin/documents?area_id=' + ids['Área Dos']).json['documents']) == 1
    assert client.get('/api/admin/documents?area_id=' + ids['Área Dos'] + '&q=ETJ').json['documents'] == []



def test_authenticated_reads_do_not_restore_cookie_after_logout(env):
    app, client, headers, tmp_path = env
    # A late read response must not restore the authenticated cookie after logout.
    for url in ['/api/admin/session', '/api/admin/documents', '/api/admin/audit']:
        response = client.get(url)
        assert response.status_code == 200
        assert not response.headers.getlist('Set-Cookie')
    assert client.post('/api/admin/logout', headers=headers).status_code == 200
    assert client.get('/api/admin/documents').status_code == 401


def test_area_general_geometry_pdf_and_profile_access(env):
    app, client, headers, tmp_path = env
    source = tmp_path / 'area-views.gpkg'
    gpkg(source, [('Área Uno', 'Jalisco'), ('Área Uno', 'Jalisco'), ('Área Dos', 'Jalisco')])
    activate(client, headers, preview(client, headers, source).json['version_id'], True)
    public = app.test_client()
    general = public.get('/api/areas/general').json
    assert len(general['features']) == 2
    public_catalog = public.get('/api/catalog').json
    assert 'filename' not in public_catalog['version']
    assert 'fuente' not in public_catalog['stats']
    assert public_catalog['validation'] == {}
    area = next(f for f in general['features'] if f['properties']['NOM_ANP'] == 'Área Uno')
    aid = area['properties']['area_id']
    for detail_view in ['zoning', 'subzones']:
        global_details = public.get('/api/areas/detail?view=' + detail_view)
        assert global_details.status_code == 200
        assert {f['properties']['area_id'] for f in global_details.json['features']} == {f['properties']['area_id'] for f in general['features']}
    assert public.get('/api/areas/detail?view=unknown').status_code == 422
    details = public.get('/api/areas/' + aid).json
    assert details['area']['records'] == 2
    assert public.get('/api/areas/' + aid + '?include_private=1').status_code == 401
    profile = {'date': '2020-01-02', 'instrument': 'Decreto de prueba', 'surface_ha': 123.45, 'validity': 'Indefinida', 'status': 'Decretada'}
    assert public.patch('/api/admin/areas/' + aid + '/profile', json=profile).status_code == 401
    assert client.patch('/api/admin/areas/' + aid + '/profile', json=profile).status_code == 403
    assert client.patch('/api/admin/areas/' + aid + '/profile', json=profile, headers=headers).status_code == 200
    assert public.get('/api/areas/' + aid).json['decree']['instrument'] == 'Decreto de prueba'
    private_doc = client.post('/api/admin/documents', json={'area_id': aid, 'title': 'INTERNAL_SOURCE_DO_NOT_PRINT', 'kind': 'decreto', 'status': 'draft', 'source_url': 'https://example.org/private.pdf', 'document_state': 'unknown'}, headers=headers)
    assert private_doc.status_code == 201
    for view in ['general', 'zoning', 'subzones']:
        geometry = public.get('/api/areas/' + aid + '/geometry.geojson?view=' + view)
        assert geometry.status_code == 200
        assert len(geometry.json['features']) == 1
        kml = public.get('/api/areas/' + aid + '/geometry.kml?view=' + view)
        import xml.etree.ElementTree as ET
        ET.fromstring(kml.data)
        pdf = public.get('/api/areas/' + aid + '/sheet.pdf?view=' + view)
        assert pdf.mimetype == 'application/pdf'
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(pdf.data))
        text = ' '.join(p.extract_text() for p in reader.pages)
        assert 'Decreto de prueba' in text and 'Cartografía y archivos SIG' in text
        assert 'source.gpkg' not in text
        assert 'INTERNAL_SOURCE_DO_NOT_PRINT' not in text
        assert 'dictamen técnico o jurídico' in text
        assert 'revisión y actualización' in text
        assert 'areasnaturales.semadet@jalisco.gob.mx' in text
        assert any(p.get('/Annots') for p in reader.pages)
    assert public.get('/api/areas/' + aid + '/sheet.pdf?view=unknown').status_code == 422
    assert public.get('/api/areas/missing/sheet.pdf').status_code == 404
