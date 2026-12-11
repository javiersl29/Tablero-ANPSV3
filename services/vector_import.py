"""Read-only GeoPackage ingestion and explicit validation for the Atlas.

No external GDAL dependency. Geometry/statistics use full precision source data;
20 metre simplification is only for the display payload. No duplicate is removed
and no administrative attribute is corrected by this importer.
"""
from __future__ import annotations

import hashlib
import json
import math
import sqlite3
import struct
from collections import Counter, defaultdict
from pathlib import Path
from typing import Any

from pyproj import CRS, Transformer
from shapely import force_2d, from_wkb, is_valid_reason, make_valid, normalize
from shapely.geometry import mapping, MultiPolygon
from shapely.ops import transform, unary_union

REQUIRED_FIELDS = {"NOM_ANP", "ADMIN", "TIPO", "ENTIDAD", "MUNICIPIO", "REGION", "JIMA", "ZONA", "SUBZONA"}
CATEGORICAL_FIELDS = ("ADMIN", "TIPO", "ENTIDAD", "MUNICIPIO", "REGION", "JIMA", "ZONA", "SUBZONA")
PUBLIC_FIELDS = {"fid", "NOM_ANP", "ADMIN", "TIPO", "ENTIDAD", "MUNICIPIO", "REGION", "JIMA", "ZONA", "SUBZONA", "SUPERFICIE", "CVE_ENT", "CVE_MUN"}
NO_DATA = {"", "N/A", "NA", "N/", "NULL", "NONE", "SIN ASIGNAR"}
STATE_CODES = {"Jalisco": "14", "Colima": "06", "Nayarit": "18", "Zacatecas": "32", "Aguascalientes": "01", "Durango": "10"}


class VectorImportError(ValueError):
    """Invalid or unsupported vector upload; no active data was modified."""


def _q(identifier: str) -> str:
    return '"' + identifier.replace('"', '""') + '"'


def _number(value: Any) -> float | None:
    try:
        n = float(value)
        return n if math.isfinite(n) else None
    except (ValueError, TypeError):
        return None


def _code(value: Any, length: int) -> str | None:
    n = _number(value)
    if n is None or n <= 0 or n != int(n):
        return None
    return str(int(n)).zfill(length)


def _geometry(blob: bytes, expected_srs: int):
    if not isinstance(blob, bytes) or len(blob) < 9 or blob[:2] != b"GP":
        raise VectorImportError("Geometría GeoPackage inválida: encabezado ausente.")
    if blob[2] != 0:
        raise VectorImportError("Versión de geometría GeoPackage no soportada.")
    flags = blob[3]
    if flags & 0b00100000:
        raise VectorImportError("Geometría GeoPackage extendida no soportada.")
    endian = "<" if flags & 1 else ">"
    srs = struct.unpack(endian + "i", blob[4:8])[0]
    if srs != expected_srs:
        raise VectorImportError("El CRS de una geometría difiere del CRS de la capa.")
    envelope = (flags >> 1) & 7
    sizes = {0: 0, 1: 4, 2: 6, 3: 6, 4: 8}
    if envelope not in sizes:
        raise VectorImportError("Envolvente GeoPackage inválida.")
    offset = 8 + 8 * sizes[envelope]
    if offset >= len(blob):
        raise VectorImportError("Geometría GeoPackage truncada.")
    try:
        g = force_2d(from_wkb(blob[offset:]))
    except Exception as exc:
        raise VectorImportError("No fue posible interpretar la geometría WKB.") from exc
    if g.is_empty or g.geom_type not in {"Polygon", "MultiPolygon"}:
        raise VectorImportError("La capa debe contener polígonos o multipolígonos no vacíos.")
    if not all(math.isfinite(v) for v in g.bounds):
        raise VectorImportError("La capa contiene coordenadas no finitas.")
    return g


def projected_polygon(geometry):
    """Repair coordinate conversion artifacts only in a derived polygon layer."""
    if geometry.is_valid:
        return geometry
    repaired = make_valid(geometry)
    if repaired.geom_type == "GeometryCollection":
        parts = []
        for item in repaired.geoms:
            if item.geom_type == "Polygon":
                parts.append(item)
            elif item.geom_type == "MultiPolygon":
                parts.extend(item.geoms)
        repaired = MultiPolygon(parts)
    if repaired.is_empty or repaired.geom_type not in {"Polygon", "MultiPolygon"} or not repaired.is_valid:
        raise VectorImportError("La reproyección no produjo un polígono válido. Revisa la geometría de origen.")
    return repaired


def _stats(properties: list[dict], geometries: list) -> dict:
    if not properties:
        return {"n_features": 0, "n_esquemas": 0, "n_modalidades": 0, "n_tipos": 0, "n_municipios": 0, "suma_ha": 0, "union_ha": 0, "geometry_sum_ha": 0, "traslape_ha": 0, "admin_polygons": {}, "admin_names": {}}
    total = sum(p["SUPERFICIE"] for p in properties)
    geometry_sum = sum(g.area for g in geometries) / 10000
    union_area = unary_union(geometries).area / 10000
    names = {p["NOM_ANP"] for p in properties}
    # Names remain current Atlas grouping. They are not the number of TIPOs.
    by_name: dict[str, dict[str, list[float]]] = defaultdict(dict)
    for p in properties:
        n = by_name[p["NOM_ANP"]].setdefault(p["ADMIN"], [0, 0.0])
        n[0] += 1
        n[1] += p["SUPERFICIE"]
    dominant = [sorted(groups, key=lambda a: (-groups[a][0], -groups[a][1], a))[0] for groups in by_name.values()]
    return {
        "n_features": len(properties), "n_esquemas": len(names), "n_modalidades": len(names),
        "n_tipos": len({p["TIPO"] for p in properties if p["TIPO"] != "Sin asignar"}),
        "n_municipios": len({(p["ENTIDAD"], p["MUNICIPIO"]) for p in properties if p["MUNICIPIO"] != "Sin asignar"}),
        "suma_ha": total, "geometry_sum_ha": geometry_sum, "union_ha": union_area,
        # Separate the truly geometric overlap from an attribute/geometry method difference.
        "traslape_ha": geometry_sum - union_area, "attribute_minus_union_ha": total - union_area,
        "admin_polygons": dict(Counter(p["ADMIN"] for p in properties)),
        "admin_names": dict(Counter(dominant)),
        "area_method": "SUPERFICIE de origen para suma; unión de geometrías completas en EPSG:32613 para cobertura",
    }


def load_gpkg(path: str | Path, layer: str | None = None) -> dict:
    """Return ``geojson``, ``display_geojson``, ``stats`` and ``validation``.

    The caller must review/acknowledge validation issues before activation.
    ``stats`` covers the complete uploaded layer. ``stats_jalisco`` is an
    explicit ENTIDAD == Jalisco scope; it is not a spatial clip.
    """
    source = Path(path).resolve()
    if not source.is_file():
        raise VectorImportError("No existe el archivo vectorial.")
    if source.stat().st_size > 250 * 1024 * 1024:
        raise VectorImportError("La capa excede el límite de 250 MB.")
    if source.read_bytes()[:16] != b"SQLite format 3\x00":
        raise VectorImportError("El archivo no es una base SQLite/GeoPackage.")
    try:
        c = sqlite3.connect(source.as_uri() + "?mode=ro", uri=True)
        c.row_factory = sqlite3.Row
        layers = [dict(r) for r in c.execute("SELECT * FROM gpkg_contents WHERE data_type='features'")]
        if not layers:
            raise VectorImportError("No hay capas vectoriales en el GeoPackage.")
        if layer is None:
            if len(layers) != 1:
                raise VectorImportError("El GeoPackage contiene varias capas. Selecciona una: " + ", ".join(r["table_name"] for r in layers))
            layer = layers[0]["table_name"]
        contents = next((r for r in layers if r["table_name"] == layer), None)
        if not contents:
            raise VectorImportError("La capa seleccionada no existe.")
        geom_info = c.execute("SELECT * FROM gpkg_geometry_columns WHERE table_name=?", (layer,)).fetchone()
        if geom_info is None or geom_info["geometry_type_name"].upper() not in {"POLYGON", "MULTIPOLYGON", "GEOMETRY"}:
            raise VectorImportError("Se requiere una capa de polígonos.")
        columns = {r["name"] for r in c.execute("PRAGMA table_info(" + _q(layer) + ")")}
        missing = REQUIRED_FIELDS - columns
        if missing:
            raise VectorImportError("Faltan campos requeridos: " + ", ".join(sorted(missing)))
        count = c.execute("SELECT count(*) FROM " + _q(layer)).fetchone()[0]
        if count < 1 or count > 100000:
            raise VectorImportError("La capa debe contener entre 1 y 100000 registros.")
        srs_id = geom_info["srs_id"]
        sr = c.execute("SELECT * FROM gpkg_spatial_ref_sys WHERE srs_id=?", (srs_id,)).fetchone()
        if sr is None:
            raise VectorImportError("No se encontró la definición del sistema de coordenadas.")
        try:
            crs = CRS.from_epsg(sr["organization_coordsys_id"]) if sr["organization"].upper() == "EPSG" else CRS.from_wkt(sr["definition"])
        except Exception as exc:
            raise VectorImportError("Sistema de coordenadas no reconocido.") from exc
        rows = [dict(r) for r in c.execute("SELECT * FROM " + _q(layer))]
    except sqlite3.Error as exc:
        raise VectorImportError("GeoPackage inválido o incompleto.") from exc
    finally:
        if "c" in locals():
            c.close()

    area_transform = Transformer.from_crs(crs, 32613, always_xy=True).transform
    wgs_transform = Transformer.from_crs(crs, 4326, always_xy=True).transform
    area_to_wgs = Transformer.from_crs(32613, 4326, always_xy=True).transform
    properties, full, display, projected = [], [], [], []
    invalid, repaired_for_area, area_differences, calculated_area, no_data = [], [], [], [], Counter()
    exact: dict[str, list[dict]] = defaultdict(list)
    state_mismatch, outside, missing_names = [], [], []
    reprojected = []
    geom_column = geom_info["column_name"]
    for i, row in enumerate(rows):
        g = _geometry(row[geom_column], srs_id)
        p = {k: v for k, v in row.items() if k in PUBLIC_FIELDS}
        p.setdefault("fid", i + 1)
        if not str(p.get("NOM_ANP") or "").strip():
            missing_names.append(p["fid"])
            p["NOM_ANP"] = "Área sin nombre " + str(p["fid"])
        else:
            p["NOM_ANP"] = str(p["NOM_ANP"]).strip()
        for k in CATEGORICAL_FIELDS:
            raw = str(p.get(k) or "").strip()
            if raw.upper() in NO_DATA:
                no_data[k] += 1
                p[k] = "Sin asignar"
            else:
                p[k] = raw
        p["CVE_ENT"], p["CVE_MUN"] = _code(p.get("CVE_ENT"), 2), _code(p.get("CVE_MUN"), 3)
        p["CVEGEO"] = p["CVE_ENT"] + p["CVE_MUN"] if p["CVE_ENT"] and p["CVE_MUN"] else None
        if p["ENTIDAD"] != "Jalisco":
            outside.append({"fid": p["fid"], "entidad": p["ENTIDAD"], "nombre": p["NOM_ANP"]})
        if STATE_CODES.get(p["ENTIDAD"]) and p["CVE_ENT"] != STATE_CODES[p["ENTIDAD"]]:
            state_mismatch.append({"fid": p["fid"], "entidad": p["ENTIDAD"], "CVE_ENT": p["CVE_ENT"], "expected_code": STATE_CODES[p["ENTIDAD"]]})
        if not g.is_valid:
            invalid.append({"fid": p["fid"], "reason": is_valid_reason(g)})
        diagnostic = g if g.is_valid else make_valid(g)
        if diagnostic.geom_type not in {"Polygon", "MultiPolygon"}:
            raise VectorImportError("La reparación de la geometría " + str(p["fid"]) + " produce elementos no poligonales; requiere revisión GIS.")
        area_geom = transform(area_transform, diagnostic)
        if not area_geom.is_valid:
            repaired_for_area.append(p["fid"])
            area_geom = projected_polygon(area_geom)
        area_ha = area_geom.area / 10000
        n = _number(p.get("SUPERFICIE"))
        if n is None or n < 0:
            calculated_area.append(p["fid"])
            n = area_ha
        p["SUPERFICIE"] = n
        if abs(n - area_ha) > max(0.001, area_ha * 0.001):
            area_differences.append({"fid": p["fid"], "source_ha": n, "geometry_ha_utm13": area_ha, "difference_ha": n - area_ha})
        wgs = transform(wgs_transform, g)
        if g.is_valid and not wgs.is_valid:
            reprojected.append({"fid": p["fid"], "view": "full"})
            wgs = projected_polygon(wgs)
        point = wgs.representative_point()
        p["lon"], p["lat"] = point.x, point.y
        if not (-180 <= point.x <= 180 and -90 <= point.y <= 90):
            raise VectorImportError("Coordenadas fuera del rango geográfico esperado.")
        full.append({"type": "Feature", "properties": p, "geometry": mapping(wgs)})
        render_geom = transform(area_to_wgs, area_geom.simplify(20, preserve_topology=True))
        if not render_geom.is_valid:
            reprojected.append({"fid": p["fid"], "view": "display"})
            render_geom = projected_polygon(render_geom)
        display.append({"type": "Feature", "properties": p, "geometry": mapping(render_geom)})
        properties.append(p)
        projected.append(area_geom)
        exact[hashlib.sha256(normalize(g).wkb).hexdigest()].append({"fid": p["fid"], "nombre": p["NOM_ANP"], "admin": p["ADMIN"], "zona": p["ZONA"], "subzona": p["SUBZONA"]})

    duplicate_groups = [v for v in exact.values() if len(v) > 1]
    by_name_admin: dict[str, set] = defaultdict(set)
    for p in properties:
        by_name_admin[p["NOM_ANP"]].add(p["ADMIN"])
    mixed_admin = [{"nombre": n, "niveles": sorted(v)} for n, v in by_name_admin.items() if len(v) > 1]
    issues = []
    def issue(code, message, details, severity="review"):
        if details:
            issues.append({"code": code, "severity": severity, "message": message, "details": details})
    issue("outside_jalisco", "La capa contiene registros de otras entidades. Definir el ámbito antes de comparar totales con Jalisco.", outside)
    issue("state_code_mismatch", "ENTIDAD y CVE_ENT no coinciden; los códigos originales no se corrigieron automáticamente.", state_mismatch)
    issue("duplicate_geometry", "Hay geometrías idénticas con atributos posiblemente diferentes; no se eliminaron registros.", duplicate_groups)
    issue("mixed_admin", "Un mismo nombre tiene más de un nivel administrativo; revisar criterio de clasificación.", mixed_admin)
    issue("invalid_geometry", "Geometrías de origen inválidas: las estadísticas diagnósticas usan reparación, el GeoJSON completo conserva el original.", invalid)
    issue("projection_repair", "La transformación para área requiere reparación topológica diagnóstica.", repaired_for_area)
    issue("wgs_repair", "Se corrigieron intersecciones al transformar a WGS84 en las vistas derivadas.", reprojected, "info")
    issue("calculated_source_area", "SUPERFICIE ausente o inválida se calculó desde geometría en UTM13.", calculated_area)
    issue("area_difference", "Diferencias superiores a 0.1% entre SUPERFICIE y geometría UTM13.", area_differences)
    issue("missing_name", "Existen registros sin nombre; requieren identificación antes de publicar.", missing_names)
    issue("normalized_no_data", "Valores N/A, NA y N/ se normalizaron a Sin asignar en atributos categóricos.", dict(no_data), "info")
    jalisco = [(p, g) for p, g in zip(properties, projected) if p["ENTIDAD"] == "Jalisco"]
    stats = _stats(properties, projected)
    stats["fuente"] = source.name
    return {
        "geojson": {"type": "FeatureCollection", "name": layer, "features": full},
        "display_geojson": {"type": "FeatureCollection", "name": layer, "features": display},
        "stats": stats,
        "stats_jalisco": _stats([p for p, g in jalisco], [g for p, g in jalisco]),
        "validation": {
            "requires_review": any(i["severity"] == "review" for i in issues),
            "issues": issues, "warnings": [i["message"] for i in issues],
            "source_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "source_filename": source.name, "layer": layer, "source_crs": crs.to_string(),
            "last_change": contents["last_change"], "feature_count": len(properties),
            "display_simplification_m": 20, "public_excluded_fields": sorted(columns - PUBLIC_FIELDS - {geom_column}),
            "grouping": "Nombre de área; fid identifica registro y no área estable.",
        },
    }
