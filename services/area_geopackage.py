"""Export one area's public records without simplifying or dissolving geometry."""
from contextlib import closing
from pathlib import Path
import sqlite3

from pyproj import CRS
from .vector_import import PUBLIC_FIELDS, _q, _geometry


def build_geopackage(folder, features):
    ids = {f['properties']['area_id'] for f in features}
    if len(ids) != 1:
        raise ValueError('Se requiere una sola ANP.')
    area_id = next(iter(ids))
    fids = [f['properties']['fid'] for f in features]
    source = Path(folder) / 'source.gpkg'
    with closing(sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True)) as original:
        original.row_factory = sqlite3.Row
        layer = original.execute('SELECT * FROM gpkg_geometry_columns').fetchone()
        table, geom, srs = layer['table_name'], layer['column_name'], layer['srs_id']
        fields = [r for r in original.execute('PRAGMA table_info(' + _q(table) + ')') if r['name'] in PUBLIC_FIELDS and r['name'] != 'fid']
        columns = ['fid', geom] + [r['name'] for r in fields]
        rows = original.execute('SELECT '+','.join(_q(c) for c in columns)+' FROM '+_q(table)+' WHERE fid IN ('+','.join('?' for _ in fids)+') ORDER BY fid', fids).fetchall()
        assert len(rows) == len(features)
        sr = original.execute('SELECT * FROM gpkg_spatial_ref_sys WHERE srs_id=?', (srs,)).fetchone()
        crs = CRS.from_epsg(sr['organization_coordsys_id']) if sr['organization'].upper() == 'EPSG' else CRS.from_wkt(sr['definition'])
        geometries = [_geometry(row[geom], srs) for row in rows]
        bounds = (min(g.bounds[0] for g in geometries), min(g.bounds[1] for g in geometries), max(g.bounds[2] for g in geometries), max(g.bounds[3] for g in geometries))
        with closing(sqlite3.connect(':memory:')) as db:
            db.executescript('''
                PRAGMA application_id=1196444487;
                PRAGMA user_version=10300;
                PRAGMA foreign_keys=ON;
                CREATE TABLE gpkg_spatial_ref_sys(srs_name TEXT NOT NULL,srs_id INTEGER NOT NULL PRIMARY KEY,organization TEXT NOT NULL,organization_coordsys_id INTEGER NOT NULL,definition TEXT NOT NULL,description TEXT);
                CREATE TABLE gpkg_contents(table_name TEXT NOT NULL PRIMARY KEY,data_type TEXT NOT NULL,identifier TEXT UNIQUE,description TEXT DEFAULT '',last_change DATETIME NOT NULL DEFAULT(strftime('%Y-%m-%dT%H:%M:%fZ','now')),min_x DOUBLE,min_y DOUBLE,max_x DOUBLE,max_y DOUBLE,srs_id INTEGER REFERENCES gpkg_spatial_ref_sys(srs_id));
                CREATE TABLE gpkg_geometry_columns(table_name TEXT NOT NULL,column_name TEXT NOT NULL,geometry_type_name TEXT NOT NULL,srs_id INTEGER NOT NULL,z TINYINT NOT NULL,m TINYINT NOT NULL,PRIMARY KEY(table_name,column_name),UNIQUE(table_name),FOREIGN KEY(table_name) REFERENCES gpkg_contents(table_name),FOREIGN KEY(srs_id) REFERENCES gpkg_spatial_ref_sys(srs_id));
            ''')
            for name, code, org, number, definition in [('Undefined Cartesian',-1,'NONE',-1,'undefined'),('Undefined geographic',0,'NONE',0,'undefined'),('WGS 84',4326,'EPSG',4326,CRS.from_epsg(4326).to_wkt('WKT1_GDAL'))]:
                db.execute('INSERT INTO gpkg_spatial_ref_sys VALUES(?,?,?,?,?,?)',(name,code,org,number,definition,''))
            db.execute('INSERT OR REPLACE INTO gpkg_spatial_ref_sys VALUES(?,?,?,?,?,?)',(crs.name,srs,sr['organization'],sr['organization_coordsys_id'],crs.to_wkt('WKT1_GDAL'),''))
            definitions=['fid INTEGER PRIMARY KEY',_q(geom)+' '+layer['geometry_type_name']]
            for field in fields:
                kind=field['type'].upper()
                kind='INTEGER' if 'INT' in kind else 'REAL' if any(k in kind for k in ['REAL','DOUBLE','FLOAT','NUMERIC']) else 'TEXT'
                definitions.append(_q(field['name'])+' '+kind)
            definitions.append('area_id TEXT NOT NULL')
            db.execute('CREATE TABLE anp('+','.join(definitions)+')')
            db.execute('INSERT INTO gpkg_contents(table_name,data_type,identifier,description,min_x,min_y,max_x,max_y,srs_id) VALUES(?,?,?,?,?,?,?,?,?)',('anp','features',features[0]['properties']['NOM_ANP'],'Registros completos del ámbito Jalisco de la ANP seleccionada. Incluye atributos de zona y subzona; geometrías de origen sin simplificar ni disolver.',*bounds,srs))
            db.execute('INSERT INTO gpkg_geometry_columns VALUES(?,?,?,?,?,?)',('anp',geom,layer['geometry_type_name'],srs,layer['z'] if 'z' in layer.keys() else 0,layer['m'] if 'm' in layer.keys() else 0))
            db.executemany('INSERT INTO anp VALUES('+','.join('?' for _ in range(len(columns)+1))+')',[tuple(row)+(area_id,) for row in rows])
            assert not db.execute('PRAGMA foreign_key_check').fetchall()
            db.commit()
            return db.serialize()
