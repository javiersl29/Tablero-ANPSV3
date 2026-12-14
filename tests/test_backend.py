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


def test_deployment_sync_preserves_credentials_and_rejects_remote_changes(env):
    import json, tarfile, hashlib
    from pathlib import Path
    app, client, headers, tmp_path = env
    path = tmp_path/'sync.gpkg'
    gpkg(path, [('Área Uno', 'Jalisco')])
    version = preview(client, headers, path).json['version_id']
    assert activate(client, headers, version, True).status_code == 200
    status = client.get('/api/admin/deployment-sync/status').json
    assert app.test_client().get('/api/admin/deployment-sync/status').status_code == 401
    assert client.post('/api/admin/deployment-sync/begin', json={'expected':status['fingerprint']}).status_code == 403
    assert client.post('/api/admin/deployment-sync/begin', json={'expected':'wrong'}, headers=headers).status_code == 409
    base = Path(app.config['DATA_DIR'])
    asset = f'datasets/{version}/source.gpkg'
    manifest = {'data':status['data'],'assets':{asset:hashlib.sha256((base/asset).read_bytes()).hexdigest()}}
    stream = io.BytesIO()
    with tarfile.open(fileobj=stream, mode='w:gz') as tar:
        blob = json.dumps(manifest).encode();info = tarfile.TarInfo('manifest.json');info.size=len(blob);tar.addfile(info,io.BytesIO(blob))
        tar.add(base/asset,arcname=asset)
    blob = stream.getvalue()
    with database(base) as db:credentials = tuple(db.execute('SELECT id,password_hash,session_version FROM users').fetchone())
    identifier = client.post('/api/admin/deployment-sync/begin', json={'expected':status['fingerprint']}, headers=headers).json['id']
    assert client.post(f'/api/admin/deployment-sync/{identifier}/part/0',data=blob,headers=headers).status_code == 200
    result = client.post(f'/api/admin/deployment-sync/{identifier}/apply',json={'count':1},headers=headers)
    assert result.status_code == 200
    assert (base/'backups'/result.json['backup']).exists()
    with database(base) as db:assert tuple(db.execute('SELECT id,password_hash,session_version FROM users').fetchone()) == credentials
    status = client.get('/api/admin/deployment-sync/status').json
    identifier = client.post('/api/admin/deployment-sync/begin',json={'expected':status['fingerprint']},headers=headers).json['id']
    client.post(f'/api/admin/deployment-sync/{identifier}/part/0',data=blob,headers=headers)
    with database(base) as db:db.execute("UPDATE areas SET name='Edición remota conservada' WHERE id=(SELECT id FROM areas LIMIT 1)")
    assert client.post(f'/api/admin/deployment-sync/{identifier}/apply',json={'count':1},headers=headers).status_code == 409
    with database(base) as db:assert db.execute('SELECT name FROM areas LIMIT 1').fetchone()[0]=='Edición remota conservada'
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
    publish = {"status":"published","public_access_verified":True,"publication_note":"Revisión de acceso público"}
    assert client.patch(f"/api/admin/documents/{draft_id}",json=publish,headers=headers).status_code == 200
    public_copy = public.get("/api/documents").json["documents"][0]
    assert public_copy['file_url'] == public_copy['preview_url'] == f"/api/documents/{draft_id}/file"
    assert not {'source_url','publication_note','original_name','created_by'}.intersection(public_copy)
    assert client.get('/api/documents').json == public.get('/api/documents').json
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
    package = public.get('/api/areas/' + aid + '/layer.gpkg')
    assert package.status_code == 200 and package.mimetype == 'application/geopackage+sqlite3'
    exported = sqlite3.connect(':memory:')
    exported.deserialize(package.data)
    assert exported.execute('PRAGMA integrity_check').fetchone()[0] == 'ok'
    assert exported.execute('PRAGMA application_id').fetchone()[0] == 0x47504B47
    assert exported.execute('SELECT COUNT(*) FROM anp').fetchone()[0] == 2
    assert exported.execute('SELECT DISTINCT area_id FROM anp').fetchall() == [(aid,)]
    assert exported.execute('SELECT DISTINCT NOM_ANP FROM anp').fetchall() == [('Área Uno',)]
    fields = {r[1] for r in exported.execute('PRAGMA table_info(anp)')}
    assert {'ZONA','SUBZONA','SUPERFICIE'} <= fields and 'path' not in fields
    assert exported.execute('SELECT srs_id FROM gpkg_geometry_columns').fetchone()[0] == 32613
    assert not exported.execute('PRAGMA foreign_key_check').fetchall()
    exported.close()
    assert public.get('/api/areas/missing/layer.gpkg').status_code == 404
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
    official = {'verified': True, 'municipalities': 'Municipio del instrumento', 'source_document_id': 'missing'}
    assert client.patch('/api/admin/areas/' + aid + '/profile', json=official, headers=headers).status_code == 422
    official['source_document_id'] = private_doc.json['id']
    assert client.patch('/api/admin/areas/' + aid + '/profile', json=official, headers=headers).status_code == 200
    saved = public.get('/api/areas/' + aid).json['decree']
    assert saved['verified'] is True and saved['municipalities'] == 'Municipio del instrumento'
    assert 'source_document_id' not in saved
    import json
    with database(app.config['DATA_DIR']) as db:
        meta=json.loads(db.execute('SELECT metadata_json FROM area_profiles WHERE area_id=?',(aid,)).fetchone()[0])
        meta.update(repository_source={'title':'INTERNAL_BOOK','sheet':'INTERNAL_SHEET','row':13},
                    original_sig=[{'title':'INTERNAL_MAP','url':'https://example.org/internal.gpkg'}],
                    reference='INTERNAL_BOOK',official_repository=True)
        db.execute('UPDATE area_profiles SET metadata_json=? WHERE area_id=?',(json.dumps(meta),aid))
    url='/api/areas/'+aid
    assert public.get(url+'?include_private=1').status_code==401
    private=client.get(url+'?include_private=1').json
    assert private['original_sig']==meta['original_sig']
    assert private['decree']['repository_source']==meta['repository_source']
    for viewer in (public,client):
        detail=viewer.get(url).json
        assert 'original_sig' not in detail and 'surface_ha' not in detail['area']
        assert detail['area']['coverage_ha']>0 and detail['decree']['surface_ha']==123.45
        assert not {'reference','repository_source','official_repository','source_document_id'}.intersection(detail['decree'])
        assert viewer.get('/api/catalog').json == public_catalog
    other = next(f['properties']['area_id'] for f in general['features'] if f['properties']['area_id'] != aid)
    assert client.patch('/api/admin/areas/' + other + '/profile', json=official, headers=headers).status_code == 422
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
        assert 'INTERNAL_BOOK' not in text and 'INTERNAL_SHEET' not in text and 'INTERNAL_MAP' not in text
        assert 'Superficie geométrica' in text and 'Suma de superficies' not in text
        assert text.count('Superficie del instrumento') == 1
        assert 'dictamen técnico o jurídico' in text
        assert 'revisión y actualización' in text
        assert 'areasnaturales.semadet@jalisco.gob.mx' in text
        assert any(p.get('/Annots') for p in reader.pages)
    assert public.get('/api/areas/' + aid + '/sheet.pdf?view=unknown').status_code == 422
    assert public.get('/api/areas/missing/sheet.pdf').status_code == 404


def test_lossless_public_cache_and_stale_admin_writes(env):
    import gzip
    import json
    app, client, headers, tmp_path = env
    public = app.test_client()
    assert public.get('/api/admin/overview').status_code == 401
    first = tmp_path / "layer1.gpkg"
    gpkg(first, [("Área Uno", "Jalisco"), ("Área Dos", "Colima")])
    v1 = preview(client, headers, first).json["version_id"]
    assert activate(client, headers, v1, True).status_code == 200
    for url in ['/api/layer?detail=full','/api/areas/general','/api/areas/detail?view=zoning','/api/areas/detail?view=subzones']:
        vanilla = public.get(url)
        response = public.get(url, headers={'Accept-Encoding':'gzip'})
        assert response.headers['Content-Encoding']=='gzip'
        assert 'Accept-Encoding' in response.vary
        assert json.loads(gzip.decompress(response.data))==vanilla.json
        assert response.headers['ETag'] != vanilla.headers['ETag']
        assert public.get(url, headers={'Accept-Encoding':'gzip','If-None-Match':response.headers['ETag']}).status_code==304
    assert public.get('/api/layer?scope=all',headers={'Accept-Encoding':'gzip'}).status_code==401
    second=tmp_path/'layer2.gpkg'
    gpkg(second,[('Área Uno','Jalisco'),('Área Tres','Jalisco')])
    v2=preview(client,headers,second).json['version_id']
    assert activate(client,headers,v2,True).status_code==200
    assert public.get('/api/areas/general?version='+v1).status_code==409
    assert len(public.get('/api/areas/general').json['features'])==2
    reason={'expected_active':v1,'reason':'Prueba de conflicto de versiones','acknowledge_warnings':True}
    assert client.post('/api/admin/layers/'+v1+'/restore',json=reason,headers=headers).status_code==409
    assert public.get('/health').json['dataset_id']==v2
    area=client.get('/api/catalog').json['areas'][0]['id']
    profile=client.get('/api/areas/'+area+'?include_private=1')
    change={'instrument':'Decreto de prueba','revision':profile.headers['X-Profile-Revision']}
    endpoint='/api/admin/areas/'+area+'/profile'
    assert client.patch(endpoint,json=change,headers=headers).status_code==200
    assert client.patch(endpoint,json=change,headers=headers).status_code==409
    body={'title':'Documento de prueba','kind':'etj','area_id':area,'source_url':'https://example.org/a.pdf','status':'draft'}
    assert client.post('/api/admin/documents',data=body,headers=headers).status_code==201
    doc=client.get('/api/admin/documents').json['documents'][0]
    change={'updated_at':doc['updated_at'],'title':'Nueva edición'}
    endpoint='/api/admin/documents/'+doc['id']
    assert client.patch(endpoint,json=change,headers=headers).status_code==200
    assert client.patch(endpoint,json=change,headers=headers).status_code==409
    assert client.delete(endpoint,json=change,headers=headers).status_code==409
    assert client.patch(endpoint,json={'source_url':''},headers=headers).status_code==422
    assert public.get('/api/documents').json['documents']==[]
    assert client.get('/api/admin/overview').json['documents']==1


def test_admin_accounts_same_rights_session_revocation_and_rename(env):
    app, client, headers, tmp_path = env
    guest=app.test_client()
    url='/api/admin/users'
    current='test-password-123456'
    account={'email':'Equipo@example.org','password':'independent-password-001','current_password':current}
    assert guest.get(url).status_code==401
    assert client.post(url,json=account).status_code==403
    assert client.post(url,json={**account,'current_password':'incorrect'},headers=headers).status_code==403
    assert client.post(url,json={**account,'email':'malformed'},headers=headers).status_code==422
    response=client.post(url,json=account,headers=headers)
    assert response.status_code==201
    assert client.post(url,json={**account,'email':'equipo@example.org'},headers=headers).status_code==409
    second=response.json['id']
    listing=client.get(url).json
    assert len(listing['users'])==2 and all('password_hash' not in u for u in listing['users'])
    def login(user,pwd):
        return guest.post('/api/admin/login',json={'username':user,'password':pwd},
                          headers={'X-CSRF-Token':guest.get('/api/admin/session').json['csrf_token']})
    assert login(account['email'],account['password']).status_code==200
    assert guest.get(url).status_code==guest.get('/api/admin/layers/versions').status_code==200
    data={'enabled':False,'current_password':current}
    assert client.patch(url+'/'+listing['current_id'],json=data,headers=headers).status_code==422
    assert client.patch(url+'/'+second,json=data,headers=headers).status_code==200
    assert guest.get(url).status_code==401
    assert login(account['email'],account['password']).status_code==401
    assert client.patch(url+'/'+second,json={**data,'enabled':True},headers=headers).status_code==200
    assert login(account['email'],account['password']).status_code==200
    change={'email':'atlas@example.org','current_password':current}
    assert client.patch('/api/admin/account',json=change,headers=headers).status_code==200
    assert client.get('/api/admin/session').json['username']==change['email']
    guest=app.test_client()
    assert login('tester',current).status_code==401
    assert login(change['email'],current).status_code==200
    assert guest.get(url).json['current_id']==listing['current_id']


def test_individual_layers_and_overlap(env):
    app, client, headers, tmp_path = env
    layer=tmp_path/'all.gpkg'
    gpkg(layer,[('Área Uno','Jalisco'),('Área Dos','Jalisco'),('Área Uno','Colima')])
    base=preview(client,headers,layer).json['version_id']
    assert activate(client,headers,base,True).status_code==200
    public=app.test_client()
    original=public.get('/api/catalog').json
    uid=next(a['id'] for a in original['areas'] if a['name']=='Área Uno')
    original_features=client.get('/api/layer?scope=all&detail=full').json['features']
    edit=tmp_path/'edit.gpkg'
    edit.write_bytes(public.get('/api/areas/'+uid+'/layer.gpkg').data)
    with sqlite3.connect(edit) as db:
        db.execute("UPDATE anp SET ZONA='Sin asignar',SUBZONA='N/A'")
    def partial(path,mode='replace',area=uid,name='',version=base):
        return client.post('/api/admin/layers/preview',data={'file':(io.BytesIO(path.read_bytes()),path.name),
            'mode':mode,'area_id':area,'name':name,'base_id':version},headers=headers)
    assert preview(client,headers,edit).status_code==422
    assert partial(layer).status_code==422
    assert partial(edit,area='other').status_code==422
    assert partial(edit,'create',name='Área Uno').status_code==422
    assert partial(edit,version='stale').status_code==409
    assert client.patch('/api/admin/areas/'+uid+'/profile',json={'instrument':'Decreto previo'},headers=headers).status_code==200
    assert client.post('/api/admin/documents',headers=headers,json={'area_id':uid,'kind':'decreto','title':'Instrumento','source_url':'https://example.org/a.pdf'}).status_code==201
    proposal=partial(edit)
    assert proposal.status_code==201,proposal.json
    assert proposal.json['validation']['individual']['adjusted']==2
    create=tmp_path/'create.gpkg'
    gpkg(create,[('Área nueva','Jalisco')])
    with sqlite3.connect(create) as db:
        db.execute("UPDATE anps SET TIPO='Sitio Ramsar', ZONA='Sin asignar',SUBZONA='Sin asignar'")
    early=partial(create,'create',name='Área nueva').json['version_id']
    with database(app.config['DATA_DIR']) as db:
        assert db.execute('select count(*) from areas').fetchone()[0]==2
    assert public.get('/api/catalog').json==original
    updated=proposal.json['version_id']
    assert activate(client,headers,updated,True).status_code==200
    assert activate(client,headers,early,True).status_code==409
    assert public.get('/api/areas/'+uid+'/layer.gpkg?version='+base).status_code==409
    assert public.get('/api/areas/'+uid).json['decree']['instrument']=='Decreto previo'
    assert client.get('/api/admin/documents').json['documents'][0]['area_id']==uid
    revised=client.get('/api/layer?scope=all&detail=full').json['features']
    assert revised[1:]==original_features[1:]
    assert revised[0]['properties']['SUBZONA']=='Zona de Amortiguamiento'
    ready=partial(create,'create',name='Área nueva',version=updated)
    assert ready.status_code==201,ready.json
    assert activate(client,headers,ready.json['version_id'],True).status_code==200
    fresh=public.get('/api/catalog').json
    assert fresh['stats']['union_ha']==original['stats']['union_ha']
    assert fresh['stats']['traslape_ha']==pytest.approx(100)
    assert fresh['stats']['n_esquemas']==3
    assert client.get('/api/catalog?scope=all').json['stats']['n_features']==4
    for path in ['general','detail?view=zoning','detail?view=subzones']:
        features=public.get('/api/areas/'+path).json['features']
        assert len(features)==3
        assert next(f['properties'] for f in features if f['properties']['NOM_ANP']=='Área nueva')['SUBZONA']=='Sin asignar'
    assert client.post('/api/admin/layers/'+base+'/restore',json={'reason':'Restaurar versión inicial','acknowledge_warnings':True},headers=headers).status_code==200
    assert public.get('/api/catalog').json['stats']==original['stats']
