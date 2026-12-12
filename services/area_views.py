"""Derived area footprints and printable summaries; source features remain unchanged."""
import json
import sqlite3
from collections import defaultdict
from functools import lru_cache
from pathlib import Path

from pyproj import CRS, Transformer
from shapely import make_valid, union_all
from shapely.geometry import mapping, shape
from shapely.ops import transform
from .vector_import import projected_polygon

TO_UTM = Transformer.from_crs(4326, 32613, always_xy=True).transform
TO_WGS = Transformer.from_crs(32613, 4326, always_xy=True).transform
OUTLINE_TOLERANCE_M = 0.05


@lru_cache(maxsize=1)
def native_geometries(folder):
    """Read native coordinates, avoiding WGS84 -> UTM round-trip seams."""
    from .vector_import import _geometry, _q
    source = Path(folder) / 'source.gpkg'
    with sqlite3.connect(source.resolve().as_uri() + '?mode=ro', uri=True) as db:
        db.row_factory = sqlite3.Row
        layer = db.execute('SELECT table_name,column_name,srs_id FROM gpkg_geometry_columns').fetchone()
        sr = db.execute('SELECT * FROM gpkg_spatial_ref_sys WHERE srs_id=?', (layer['srs_id'],)).fetchone()
        crs = CRS.from_epsg(sr['organization_coordsys_id']) if sr['organization'].upper() == 'EPSG' else CRS.from_wkt(sr['definition'])
        project = Transformer.from_crs(crs, 32613, always_xy=True).transform
        result = {}
        for index, row in enumerate(db.execute('SELECT * FROM ' + _q(layer['table_name']))):
            row = dict(row)
            geometry = _geometry(row[layer['column_name']], layer['srs_id'])
            result[row.get('fid', index + 1)] = projected_polygon(transform(project, geometry))
        return result


@lru_cache(maxsize=1)
def read_version(folder):
    collection = json.loads((Path(folder) / 'jalisco-full.geojson').read_text(encoding='utf-8'))
    native = native_geometries(str(folder))
    for feature in collection['features']:
        # Private, in-memory field. Never included in serialized GeoJSON exports.
        feature['_utm_geometry'] = native[feature['properties']['fid']]
    return collection


def merged(features):
    ids = {f['properties'].get('area_id') for f in features}
    if len(ids) > 1:
        raise ValueError('No se permite disolver áreas de conservación distintas.')
    return union_all([f['_utm_geometry'] if '_utm_geometry' in f else make_valid(transform(TO_UTM, shape(f['geometry']))) for f in features])


def polygons(geometry):
    if geometry.geom_type == 'Polygon':
        yield geometry
    elif hasattr(geometry, 'geoms'):
        for child in geometry.geoms:
            yield from polygons(child)


def display_outline(geometry):
    """Stroke only: suppress sub-decimetre seams; NEVER modify polygon fill.

    Each original polygon part is treated independently. Genuine holes remain
    in the fill/export geometry, even when their outline is subpixel-thin.
    No area threshold is used to discard polygon parts or real enclaves.
    """
    from shapely.geometry import MultiLineString, Polygon
    rings = []
    for original in polygons(geometry):
        # A 5 cm closing is used only for the decorative outline. It removes
        # hairpin strokes at near-coincident edges, without bridging ANP IDs
        # or joining distinct polygon parts in the actual geometry.
        closed = original.buffer(OUTLINE_TOLERANCE_M, quad_segs=4).buffer(-OUTLINE_TOLERANCE_M, quad_segs=4)
        candidates = list(polygons(closed)) if not closed.is_empty else [original]
        for part in candidates:
            rings.append(list(part.exterior.coords))
        for hole in original.interiors:
            interior = Polygon(hole)
            if not interior.buffer(-OUTLINE_TOLERANCE_M).is_empty:
                rings.append(list(hole.coords))
    return MultiLineString(rings)


def render_geometry(geometry):
    """Full precision fill, with a separate, non-authoritative outline."""
    return {
        'geometry': mapping(projected_polygon(transform(TO_WGS, geometry))),
        'display_outline': mapping(transform(TO_WGS, display_outline(geometry))),
    }


def features_for(folder, area_id):
    return [f for f in read_version(str(folder))['features'] if f['properties']['area_id'] == area_id]


def summarize(features, geometry=None):
    props = [f['properties'] for f in features]
    geom = merged(features) if geometry is None else geometry
    result = {'id': props[0]['area_id'], 'name': props[0]['NOM_ANP'], 'surface_ha': sum(p['SUPERFICIE'] or 0 for p in props), 'coverage_ha': geom.area / 10000, 'records': len(props)}
    for key in ['ADMIN', 'TIPO', 'MUNICIPIO', 'REGION', 'JIMA', 'ZONA', 'SUBZONA']:
        result[key] = sorted({p.get(key, 'Sin asignar') for p in props})
    return result


def general_layer(folder):
    groups = defaultdict(list)
    for f in read_version(str(folder))['features']:
        groups[f['properties']['area_id']].append(f)
    out = []
    for fs in groups.values():
        footprint = merged(fs)
        summary = summarize(fs, footprint)
        p = dict(fs[0]['properties'])
        for k in ['ADMIN', 'TIPO', 'MUNICIPIO', 'REGION', 'JIMA', 'ZONA', 'SUBZONA']:
            p[k] = ' · '.join(summary[k])
        p.update(SUPERFICIE=summary['surface_ha'], coverage_ha=summary['coverage_ha'], record_count=len(fs), is_general=True)
        out.append({'type': 'Feature', 'properties': p, **render_geometry(footprint)})
    return {'type': 'FeatureCollection', 'features': out}


def area_layer(features, view):
    groups = defaultdict(list)
    for f in features:
        p = f['properties']
        key = () if view == 'general' else (p['ZONA'],) if view == 'zoning' else (p['ZONA'], p['SUBZONA'])
        groups[key].append(f)
    result = []
    for key, fs in groups.items():
        p = dict(fs[0]['properties'])
        for field in ['ADMIN', 'TIPO', 'MUNICIPIO', 'REGION', 'JIMA', 'ZONA', 'SUBZONA']:
            values = sorted({f['properties'].get(field, 'Sin asignar') for f in fs})
            p[field] = ' · '.join(str(value) for value in values)
        p['SUPERFICIE'] = sum(f['properties']['SUPERFICIE'] or 0 for f in fs)
        p['record_count'] = len(fs)
        geometry = merged(fs)
        p['coverage_ha'] = geometry.area / 10000
        result.append({'type': 'Feature', 'properties': p, **render_geometry(geometry)})
    return {'type': 'FeatureCollection', 'features': result}


def detail_layer(folder, view):
    groups = defaultdict(list)
    for feature in read_version(str(folder))['features']:
        groups[feature['properties']['area_id']].append(feature)
    return {'type': 'FeatureCollection', 'features': [feature for fs in groups.values() for feature in area_layer(fs, view)['features']]}
