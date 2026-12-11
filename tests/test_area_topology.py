import json

import pytest
from shapely.geometry import LineString, MultiPolygon, Polygon, box, mapping, shape
from shapely.ops import transform

from services.area_views import TO_UTM, TO_WGS, area_layer, display_outline, merged, polygons
from services.vector_import import projected_polygon, VectorImportError


def test_projection_repairs_keep_all_polygon_parts_without_linear_residue():
    a = box(0, 0, 1, 1)
    b = box(1, 0, 2, 1)
    island = box(5, 5, 5.001, 5.001)
    original = MultiPolygon([a, b, island])
    assert not original.is_valid
    repaired = projected_polygon(original)
    assert repaired.is_valid and repaired.equals(a.union(b).union(island))
    assert projected_polygon(island) is island
    with pytest.raises(VectorImportError):
        projected_polygon(Polygon([(0, 0), (1, 0), (2, 0), (0, 0)]))


def feature(geometry, area='area-a', zone='Zona Núcleo', subzone='Protección'):
    return {'type': 'Feature', '_utm_geometry': geometry,
            'geometry': mapping(transform(TO_WGS, geometry)),
            'properties': {'area_id': area, 'NOM_ANP': area, 'SUPERFICIE': geometry.area / 10000,
                           'ZONA': zone, 'SUBZONA': subzone}}


def test_visual_seams_do_not_remove_real_holes_or_tiny_islands():
    exterior = box(600000, 2200000, 600100, 2200100)
    real_hole = box(600020, 2200020, 600030, 2200030)
    seam = box(600040, 2200040, 600090, 2200040.0001)
    polygon = Polygon(exterior.exterior.coords, [real_hole.exterior.coords, seam.exterior.coords])
    tiny_island = box(600130, 2200001, 600130.001, 2200001.001)
    source = MultiPolygon([polygon, tiny_island])
    union = merged([feature(source)])
    assert union.equals(source)
    assert len(list(polygons(union))) == 2
    assert sum(len(p.interiors) for p in polygons(union)) == 2
    outlines = list(display_outline(union).geoms)
    assert any(line.equals(LineString(real_hole.exterior.coords)) for line in outlines)
    assert not any(line.equals(LineString(seam.exterior.coords)) for line in outlines)
    assert union.covers(tiny_island)
    assert union.intersection(real_hole).area == 0


def test_different_overlapping_anps_cannot_be_dissolved_together():
    a = box(600000, 2200000, 600100, 2200100)
    b = box(600050, 2200050, 600150, 2200150)
    fa, fb = feature(a, 'area-a'), feature(b, 'area-b')
    with pytest.raises(ValueError, match='distintas'):
        merged([fa, fb])
    ua, ub = merged([fa]), merged([fb])
    assert ua.equals(a) and ub.equals(b)
    assert ua.intersection(ub).area == 2500
    display_outline(ua)
    display_outline(ub)
    assert ua.equals(a) and ub.equals(b)


def test_subzones_and_download_geometry_keep_their_attributes_and_coverage():
    a = box(600000, 2200000, 600100, 2200100)
    b = box(600050, 2200050, 600150, 2200150)
    fs = [feature(a), feature(b, subzone='Uso Público')]
    details = area_layer(fs, 'subzones')
    assert len(details['features']) == 2
    assert {f['properties']['SUBZONA'] for f in details['features']} == {'Protección', 'Uso Público'}
    for output, original in zip(details['features'], [a, b]):
        restored = transform(TO_UTM, shape(output['geometry']))
        assert restored.hausdorff_distance(original) < 0.00001
        assert output['display_outline']['type'] == 'MultiLineString'
        assert output['properties']['record_count'] == 1
    assert '_utm_geometry' not in json.dumps(details)
