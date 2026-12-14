"""Compose a new immutable version without intersecting or dissolving other areas."""
import json
import shutil
import sqlite3
import struct
from contextlib import closing

from pyproj import CRS, Transformer
from shapely import from_wkb, to_wkb
from shapely.geometry import MultiPolygon
from shapely.ops import transform

from .store import normalized_name, database, area_identifier
from .vector_import import _geometry, _q, load_gpkg, PUBLIC_FIELDS, REQUIRED_FIELDS


def info(db, name=None):
    rows = db.execute("SELECT * FROM gpkg_geometry_columns").fetchall()
    if name is None and len(rows) != 1:
        raise ValueError("La capa activa debe contener una sola tabla vectorial.")
    layer = next(r for r in rows if name is None or r['table_name'] == name)
    sr = db.execute('SELECT * FROM gpkg_spatial_ref_sys WHERE srs_id=?', (layer['srs_id'],)).fetchone()
    crs = CRS.from_epsg(sr['organization_coordsys_id']) if sr['organization'].upper() == 'EPSG' else CRS.from_wkt(sr['definition'])
    return dict(layer), crs


def encode(blob, src, dest, project):
    """Preserve native blobs when compatible, including Z and the original envelope."""
    poly = _geometry(blob, src['srs_id'])
    kind = dest['geometry_type_name'].upper()
    if kind == 'POLYGON' and poly.geom_type != 'Polygon':
        raise ValueError('La capa general solo admite polígonos simples.')
    offset = 8 + (0, 32, 48, 48, 64)[(blob[3] >> 1) & 7]
    native = from_wkb(blob[offset:])
    if getattr(native, 'has_m', False) or dest.get('m') == 1:
        raise ValueError('Las geometrías con medidas M requieren una carga general.')
    if native.has_z and dest.get('z', 0) == 0:
        raise ValueError('La capa activa es 2D. Usa un archivo compatible sin coordenada Z.')
    if project is None and (kind == 'GEOMETRY' or kind == poly.geom_type.upper()):
        endian = '<' if blob[3] & 1 else '>'
        return blob[:4] + struct.pack(endian+'i', dest['srs_id']) + blob[8:], native.has_z
    if project:
        native = transform(project, native)
    if kind == 'MULTIPOLYGON' and native.geom_type == 'Polygon':
        native = MultiPolygon([native])
    if not native.is_valid:
        raise ValueError('Revisa la geometría después de convertir al sistema de la capa activa.')
    return b'GP\x00\x01' + struct.pack('<i', dest['srs_id']) + to_wkb(native, flavor='iso'), native.has_z


def rebuild_index(db, layer):
    t, geom = layer['table_name'], layer['column_name']
    bounds = []
    for fid, blob in db.execute(f'SELECT fid,{_q(geom)} FROM {_q(t)}'):
        x0, y0, x1, y1 = _geometry(blob, layer['srs_id']).bounds
        bounds.append((fid, x0, x1, y0, y1))
    def exists(name):
        return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()
    spatial = 'rtree_' + t + '_' + geom
    if exists(spatial):
        db.execute('DELETE FROM '+_q(spatial))
        db.executemany('INSERT INTO '+_q(spatial)+' VALUES(?,?,?,?,?)', bounds)
    if exists('gpkg_ogr_contents'):
        db.execute('UPDATE gpkg_ogr_contents SET feature_count=? WHERE table_name=?', (len(bounds), t))
    if 'min_x' in {r['name'] for r in db.execute('PRAGMA table_info(gpkg_contents)')}:
        db.execute("""UPDATE gpkg_contents SET min_x=?,max_x=?,min_y=?,max_y=?,
            last_change=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE table_name=?""",
            (min(b[1] for b in bounds),max(b[2] for b in bounds),min(b[3] for b in bounds),max(b[4] for b in bounds),t))
    if db.execute("PRAGMA quick_check").fetchone()[0] != 'ok' or db.execute('PRAGMA foreign_key_check').fetchone():
        raise ValueError('La nueva versión no superó la revisión de integridad.')


def compose(instance, base_id, source, layer, mode, target, requested):
    incoming = load_gpkg(source, layer)
    props = [f['properties'] for f in incoming['geojson']['features']]
    issues = {i['code'] for i in incoming['validation']['issues']}
    names = {p['NOM_ANP'] for p in props}
    if len(names) != 1 or 'missing_name' in issues or set(requested) & set('<>\x00'):
        raise ValueError('El archivo individual debe contener un solo NOM_ANP, igual en todos los registros.')
    if 'mixed_admin' in issues:
        raise ValueError('Se detectaron varios niveles administrativos. Separa cada decreto en su propio esquema.')
    if 'outside_jalisco' in issues:
        raise ValueError('Carga solo los polígonos de Jalisco. Los registros de otras entidades se conservan aparte.')
    if 'invalid_geometry' in issues:
        raise ValueError('Corrige las geometrías inválidas del archivo individual antes de continuar.')
    for p in props:
        if p['ADMIN'] not in ('Federal','Estatal','Municipal') or 'Sin asignar' in (p['MUNICIPIO'],p['TIPO']):
            raise ValueError('Indica municipio, tipo y nivel administrativo válido (Federal, Estatal o Municipal).')
        if any(set(str(p[k])) & set('<>\x00') for k in REQUIRED_FIELDS):
            raise ValueError('Hay caracteres no admitidos en los atributos.')
        if p['CVE_ENT'] and p['CVE_ENT'] != '14':
            raise ValueError('La clave estatal de Jalisco debe ser 14.')
        if not (-106.5 <= p['lon'] <= -101 and 18.5 <= p['lat'] <= 23.5):
            raise ValueError('Hay polígonos fuera del entorno de Jalisco. Verifica el sistema de coordenadas.')
    name = names.pop()
    normal = normalized_name(name)
    base = instance / 'datasets' / base_id
    current = [f['properties'] for f in json.loads((base/'full.geojson').read_bytes())['features']]
    selected = [p for p in current if p['area_id']==target and p['ENTIDAD']=='Jalisco']
    with database(instance) as db:
        known = db.execute('SELECT id FROM areas WHERE normalized_name=? UNION SELECT area_id FROM aliases WHERE normalized_name=?',(normal,normal)).fetchall()
    if mode == 'replace':
        if not selected or len(known)!=1 or known[0][0]!=target:
            raise ValueError('El NOM_ANP del archivo no corresponde al área seleccionada. Verifica el destino.')
        name = selected[0]['NOM_ANP']
    else:
        if not normal or not 3<=len(requested)<=150 or normalized_name(requested)!=normal:
            raise ValueError('El nombre del alta debe coincidir con NOM_ANP en el archivo.')
        if known or any(normalized_name(p['NOM_ANP'])==normal for p in current):
            raise ValueError('Ya existe esta área o un nombre equivalente. Selecciona la actualización individual.')
        name, target, selected = requested, area_identifier(requested), []
    removed = {p['fid'] for p in selected}
    previous = {p['fid']:p for p in current if p['fid'] not in removed}
    original = source.with_name('individual.gpkg')
    source.rename(original)
    shutil.copyfile(base/'source.gpkg',source)
    adjusted = 0
    with closing(sqlite3.connect(original.resolve().as_uri()+'?mode=ro',uri=True)) as src, closing(sqlite3.connect(source)) as dest, dest:
        src.row_factory = dest.row_factory = sqlite3.Row
        src.setconfig(sqlite3.SQLITE_DBCONFIG_TRUSTED_SCHEMA,False)
        dest.setconfig(sqlite3.SQLITE_DBCONFIG_ENABLE_TRIGGER,False)
        dest.setconfig(sqlite3.SQLITE_DBCONFIG_TRUSTED_SCHEMA,False)
        a, a_crs = info(src, incoming['validation']['layer'])
        b, b_crs = info(dest)
        project = None if a_crs.equals(b_crs) else Transformer.from_crs(a_crs,b_crs,always_xy=True).transform
        table = _q(b['table_name'])
        fields = {r['name']:r for r in dest.execute('PRAGMA table_info('+table+')')}
        if 'fid' not in fields or not fields['fid']['pk'] or 'SUPERFICIE' not in fields:
            raise ValueError('La capa general requiere fid como llave y el campo SUPERFICIE para actualizar por ANP.')
        columns = [k for k in fields if k in PUBLIC_FIELDS and k!='fid']
        if {r[0] for r in dest.execute('SELECT fid FROM '+table)} != set(previous)|removed:
            raise ValueError('Los identificadores del GeoPackage activo difieren de su catálogo.')
        dest.executemany('DELETE FROM '+table+' WHERE fid=?', [(fid,) for fid in removed])
        next_id = max(set(previous)|removed,default=0)+1
        saved = set()
        rows = src.execute('SELECT * FROM '+_q(a['table_name']))
        for row,p in zip(rows,props,strict=True):
            row=dict(row)
            fid = row.get('fid')
            if fid not in removed or fid in saved:
                fid = next_id
                next_id += 1
            saved.add(fid)
            blob,z = encode(row[a['column_name']],a,b,project)
            if not z and b.get('z')==1:
                dest.execute('UPDATE gpkg_geometry_columns SET z=2 WHERE table_name=?',(b['table_name'],))
                b['z']=2
            row.update(NOM_ANP=name, ENTIDAD='Jalisco', SUPERFICIE=p['SUPERFICIE'], CVE_ENT=row.get('CVE_ENT') or '14')
            for k in ('ZONA','SUBZONA'):
                if p[k]=='Sin asignar' and p['ADMIN'] in ('Federal','Estatal'):
                    val = 'Sin asignar' if 'ramsar' in normalized_name(p['TIPO']) else 'Zona de Amortiguamiento'
                    adjusted += int(val!=p[k])
                    row[k]=val
            names_sql = ','.join(_q(k) for k in ['fid',b['column_name'],*columns])
            values = [fid,blob]+[row.get(k) for k in columns]
            dest.execute(f'INSERT INTO {table} ({names_sql}) VALUES ('+','.join('?' for _ in values)+')',values)
        rebuild_index(dest,b)
    result = load_gpkg(source)
    original.unlink()
    change = dict(mode=mode, area_id=target, name=name, before=len(selected), after=len(saved),
                  preserved=len(previous), adjusted=adjusted, source_crs=a_crs.to_string(),
                  target_crs=b_crs.to_string(), upload_sha256=incoming['validation']['source_sha256'])
    result['validation']['individual']=change
    if adjusted:
        result['validation']['warnings'].append(f'{adjusted} campos de zona o subzona sin asignar pasaron a Zona de Amortiguamiento.')
    if 'calculated_source_area' in issues:
        result['validation']['warnings'].append('Se calculó SUPERFICIE en hectáreas para los registros individuales sin valor válido.')
    if len(saved)<len(removed):
        result['validation']['warnings'].append('La propuesta contiene menos registros. Verifica que incluya todas las zonas y subzonas del área.')
    return result, previous, saved


def verify(payload, previous, saved):
    change=payload['validation']['individual']
    result={f['properties']['fid']: f['properties'] for f in payload['geojson']['features']}
    if set(result)!=set(previous)|saved or any(result[k]!=p for k,p in previous.items()):
        raise ValueError('La propuesta alteraría otra área o sus atributos. No se creó la versión.')
    if any(result[k]['area_id']!=change['area_id'] for k in saved):
        raise ValueError('No fue posible conservar la identidad de la ANP.')
    for key in ['ZONA','SUBZONA','TIPO','MUNICIPIO','ADMIN']:
        change[key]=sorted({result[k][key] for k in saved})
