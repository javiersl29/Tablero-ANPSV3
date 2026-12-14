"""Institutional, vector-map PDF sheet generated without external tile requests."""
import io
import json
from pathlib import Path
from datetime import datetime
from html import escape

from reportlab.lib import colors
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.platypus import Flowable, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle, KeepTogether

from .area_views import merged, display_outline, polygons

INK = colors.HexColor('#263B40')
TEAL = colors.HexColor('#155D55')
BRAND = colors.HexColor('#4DC2B3')
STATIC = Path(__file__).resolve().parents[1] / 'static'
SYMBOLS = json.loads((STATIC / 'symbology.json').read_text(encoding='utf8'))
for face in ['Montserrat-SemiBold', 'Poppins-Regular']:
    pdfmetrics.registerFont(TTFont(face, str(STATIC / 'fonts' / (face + '.ttf'))))


def symbol_entry(key, name):
    if name in SYMBOLS[key]:
        return SYMBOLS[key][name]
    if not name or key == 'ADMIN':
        return SYMBOLS['fallback']
    # Same Unicode hash and palette as paletteFor in atlas.js.
    code = 0
    for char in name:
        code = (code*31 + ord(char)) & 0xffffffff
    palette = SYMBOLS['PALETTE']
    marks = ['rise','fall','dots','grid','horizontal','vertical','cross']
    return [palette[code%len(palette)], .68 if key=='SUBZONA' else .55, [],
            marks[(code//len(palette))%len(marks)]]


def symbol(view, name):
    key = {'general': 'ADMIN', 'zoning': 'ZONA', 'subzones': 'SUBZONA'}[view]
    value, opacity, dash = symbol_entry(key, name)[:3]
    stroke = colors.HexColor(value)
    fill = colors.Color(*(1 - (1 - c) * opacity for c in stroke.rgb()))
    return fill, stroke, [n * .55 for n in dash]


def texture_for(view, label):
    if view == 'subzones':
        entry = symbol_entry('SUBZONA', label)
        if len(entry) > 3:
            return entry[3]
    return None


def paint_texture(c, clip, bounds, texture):
    """Draw in page units, preserving polygon holes and the scale of the key."""
    if not texture:
        return
    x0, y0, x1, y1 = bounds
    c.saveState()
    c.clipPath(clip, stroke=0, fill=0, fillMode=0)
    c.setDash([])
    c.setLineWidth(.75)
    c.setStrokeColor(colors.white)
    c.setFillColor(colors.white)
    step = 6
    if texture in ('rise', 'fall'):
        height = y1 - y0
        for x in range(int(x0-height)-step, int(x1)+step, step):
            if texture == 'rise':
                c.line(x, y0, x+height, y1)
            else:
                c.line(x, y1, x+height, y0)
    elif texture in ('horizontal', 'vertical', 'grid'):
        if texture != 'horizontal':
            for x in range(int(x0)+3, int(x1)+1, step):
                c.line(x, y0, x, y1)
        if texture != 'vertical':
            for y in range(int(y0)+3, int(y1)+1, step):
                c.line(x0, y, x1, y)
    else:
        for x in range(int(x0)+3, int(x1)+1, step):
            for y in range(int(y0)+3, int(y1)+1, step):
                if texture == 'dots':
                    c.circle(x, y, .95, stroke=0, fill=1)
                elif texture == 'rings':
                    c.setStrokeColor(colors.HexColor('#98A3AC'))
                    c.circle(x, y, 1.4, stroke=1, fill=0)
                elif texture == 'cross':
                    c.line(x-1.4, y-1.4, x+1.4, y+1.4)
                    c.line(x-1.4, y+1.4, x+1.4, y-1.4)
    c.restoreState()


class MapKey(Flowable):
    def __init__(self, view, label):
        super().__init__()
        self.view, self.label = view, label
        self.width, self.height = 25, 13

    def draw(self):
        c = self.canv
        fill, stroke, dash = symbol(self.view, self.label)
        path = c.beginPath()
        path.rect(0, 0, self.width, self.height)
        c.setFillColor(fill)
        c.drawPath(path, fill=1, stroke=0)
        paint_texture(c, path, (0, 0, self.width, self.height), texture_for(self.view, self.label))
        c.setStrokeColor(stroke)
        c.setLineWidth(.8)
        c.setDash(dash)
        c.drawPath(path, fill=0, stroke=1)


def reference_date(value):
    try:
        return datetime.fromisoformat(str(value)).strftime('%d/%m/%Y')
    except ValueError:
        return value


class AreaMap(Flowable):
    def __init__(self, features, width=515, height=250, view='general'):
        super().__init__()
        self.width, self.height = width, height
        self.view = view
        from collections import defaultdict
        groups = defaultdict(list)
        for f in features:
            p = f['properties']
            key = p.get('ADMIN') if view == 'general' else p['ZONA'] if view == 'zoning' else p['SUBZONA']
            groups[key].append(f)
        self.groups = [(key, merged(fs)) for key, fs in sorted(groups.items())]
        self.outline = merged(features)

    def draw(self):
        c = self.canv
        c.setFillColor(colors.HexColor('#F1F6F3'))
        c.roundRect(0, 0, self.width, self.height, 7, fill=1, stroke=0)
        xmin, ymin, xmax, ymax = self.outline.bounds
        scale = min((self.width - 72) / max(xmax-xmin, 1), (self.height-58) / max(ymax-ymin, 1))
        ox = (self.width - (xmax-xmin)*scale)/2
        oy = (self.height - (ymax-ymin)*scale)/2
        c.saveState()
        for name, geometry in self.groups:
            fill, stroke, dash = symbol(self.view, name)
            c.setFillColor(fill)
            c.setStrokeColor(stroke)
            c.setDash(dash)
            c.setLineWidth(.85)
            for polygon in polygons(geometry):
                path = c.beginPath()
                for ring in [polygon.exterior, *polygon.interiors]:
                    points = list(ring.coords)
                    path.moveTo(ox+(points[0][0]-xmin)*scale, oy+(points[0][1]-ymin)*scale)
                    for x, y in points[1:]:
                        path.lineTo(ox+(x-xmin)*scale, oy+(y-ymin)*scale)
                    path.close()
                c.drawPath(path, fill=1, stroke=0, fillMode=0)
                left, bottom, right, top = polygon.bounds
                bounds = (ox+(left-xmin)*scale, oy+(bottom-ymin)*scale,
                          ox+(right-xmin)*scale, oy+(top-ymin)*scale)
                paint_texture(c, path, bounds, texture_for(self.view, name))
            for line in display_outline(geometry).geoms:
                points = list(line.coords)
                if not points: continue
                path = c.beginPath()
                path.moveTo(ox+(points[0][0]-xmin)*scale, oy+(points[0][1]-ymin)*scale)
                for x,y in points[1:]:path.lineTo(ox+(x-xmin)*scale, oy+(y-ymin)*scale)
                c.drawPath(path, fill=0, stroke=1)
        c.restoreState()
        c.setStrokeColor(INK)
        c.setFillColor(INK)
        c.setLineWidth(1)
        c.line(self.width-22, self.height-45, self.width-22, self.height-20)
        p = c.beginPath(); p.moveTo(self.width-26, self.height-27); p.lineTo(self.width-22, self.height-18); p.lineTo(self.width-18, self.height-27)
        c.drawPath(p, fill=1, stroke=0)
        c.setFont('Montserrat-SemiBold', 9); c.drawCentredString(self.width-22, self.height-13, 'N')
        # A projected metric scale, independent of browser zoom or tile availability.
        import math
        target = 90 / scale
        unit = 10 ** math.floor(math.log10(max(target, 1)))
        length = max(v*unit for v in [1, 2, 5, 10] if v*unit <= target) if target >= unit else unit
        c.line(18, 17, 18+length*scale, 17)
        c.line(18, 14, 18, 20); c.line(18+length*scale, 14, 18+length*scale, 20)
        c.setFont('Poppins-Regular', 7)
        c.drawString(18, 6, f'{length/1000:g} km' if length >= 1000 else f'{length:g} m')
        c.drawRightString(self.width-12, 7, 'UTM 13N · Norte de cuadrícula')


def build_pdf(summary, legal, documents, features, view, logo_path, base_url):
    out = io.BytesIO()
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name='AtlasTitle', fontName='Montserrat-SemiBold', fontSize=20, leading=24, textColor=TEAL, spaceAfter=10))
    styles.add(ParagraphStyle(name='AtlasSection', fontName='Montserrat-SemiBold', fontSize=11, leading=14, textColor=TEAL, spaceBefore=13, spaceAfter=7, keepWithNext=True))
    styles.add(ParagraphStyle(name='AtlasBody', fontName='Poppins-Regular', fontSize=9, leading=13, textColor=INK, spaceAfter=5))
    styles.add(ParagraphStyle(name='AtlasSmall', fontName='Poppins-Regular', fontSize=7.5, leading=10, textColor=colors.HexColor('#475A61'), spaceAfter=4))
    def p(text, style='AtlasBody'):
        return Paragraph(escape(str(text or 'No disponible')), styles[style])
    def section(text):
        return p(text, 'AtlasSection')
    def facts(rows):
        table = Table([[p(k, 'AtlasSmall'), p(v)] for k, v in rows], colWidths=[145, 370], hAlign='LEFT', splitByRow=0)
        table.setStyle(TableStyle([('VALIGN',(0,0),(-1,-1),'TOP'), ('BOTTOMPADDING',(0,0),(-1,-1),5), ('LINEBELOW',(0,0),(-1,-1),.35,colors.HexColor('#D9E4DF'))]))
        return table
    def fmt(v):
        return f'{v:,.2f} ha' if isinstance(v, (int, float)) else str(v or 'No disponible')
    doc = SimpleDocTemplate(out, pagesize=A4, rightMargin=40, leftMargin=40, topMargin=76, bottomMargin=44, title='Ficha del ANP — '+summary['name'], author='SEMADET · Jalisco')
    story = [p('FICHA DEL ÁREA DE CONSERVACIÓN', 'AtlasSmall'), p(summary['name'], 'AtlasTitle')]
    official = legal.get('verified') is True or legal.get('official_repository') is True
    if official:
        story.append(facts([('Denominación del instrumento', legal.get('official_name') or summary['name']), ('Nivel administrativo', legal.get('administrative_level')), ('Categoría', legal.get('category')), ('Superficie del instrumento', fmt(legal.get('surface_ha')))]))
        story.append(p('Municipios del instrumento: '+str(legal.get('municipalities') or 'No disponible'), 'AtlasBody'))
        provenance = legal.get('repository_source', {})
        story.append(p('Fuente: '+(provenance.get('title', '')+' · '+provenance.get('sheet', '')+' · fila '+str(provenance.get('row', '')) if legal.get('official_repository') else 'Documento fuente cotejado en Administración')+'. El ámbito del instrumento puede abarcar otras entidades.', 'AtlasSmall'))
    else:
        story.append(p('Datos del instrumento pendientes de captura. Consulta la cartografía y los documentos de referencia.', 'AtlasSmall'))
    view_label = {'general':'Contorno general', 'zoning':'Zonificación', 'subzones':'Subzonificación'}[view]
    story += [section('Mapa del ANP · '+view_label), AreaMap(features, view=view), Spacer(1, 5)]
    story.append(p('Ámbito Jalisco. Contorno derivado de la unión de los registros disponibles; no sustituye el plano del instrumento legal. La ausencia de atributos de zona no acredita ausencia de un Programa de Manejo.', 'AtlasSmall'))
    if view != 'general':
        keys = sorted({f['properties']['ZONA' if view == 'zoning' else 'SUBZONA'] for f in features})
        story.append(p('Leyenda', 'AtlasSmall'))
        table = Table([[MapKey(view, key), p(key, 'AtlasSmall')] for key in keys],
                      colWidths=[38, 477], hAlign='LEFT')
        table.setStyle(TableStyle([('VALIGN', (0,0), (-1,-1), 'MIDDLE')]))
        story.append(table)
    story += [section('01 · Decreto, certificado o instrumento de conservación'), facts([('Fecha de referencia', reference_date(legal.get('date'))), ('Publicación / instrumento', legal.get('instrument')), ('Superficie del instrumento', fmt(legal.get('surface_ha'))), ('Vigencia registrada', legal.get('validity')), ('Estado registrado', legal.get('status'))])]
    story.append(p('Datos de referencia del repositorio institucional; su transcripción no certifica la vigencia jurídica. La superficie del instrumento puede incluir territorio fuera de Jalisco.', 'AtlasSmall'))
    decrees = [d for d in documents if d['kind'] == 'decreto']
    story.append(p('Documentos legales públicos: '+('; '.join(d['title'] for d in decrees) if decrees else 'Sin documento público verificado vinculado.'), 'AtlasSmall'))
    story += [section('02 · Cartografía y archivos SIG'), facts([('Municipios en la capa', ', '.join(summary['MUNICIPIO'])), ('Nivel administrativo en la capa', ' · '.join(summary['ADMIN'])), ('Modalidad en la capa', ' · '.join(summary['TIPO'])), ('Cobertura geométrica en Jalisco', fmt(summary['coverage_ha'])), ('Suma de superficies de origen', fmt(summary['surface_ha'])), ('Registros cartográficos', str(summary['records'])), ('Zonas / subzonas registradas', f"{len([x for x in summary['ZONA'] if x != 'Sin asignar'])} / {len([x for x in summary['SUBZONA'] if x != 'Sin asignar'])}"), ('Formatos de descarga', 'GeoJSON y KML · WGS84 (EPSG:4326)')])]
    story.append(p('La suma de atributos puede incluir superposiciones. La cobertura geométrica corresponde a la unión de los polígonos y no equivale a la superficie decretada.', 'AtlasSmall'))
    for extension in ['geojson', 'kml']:
        url = base_url+f"api/areas/{summary['id']}/geometry.{extension}?view={view}"
        story.append(Paragraph(f'<link href="{escape(url, quote=True)}" color="#155D55">Descargar cartografía {extension.upper()}</link>', styles['AtlasBody']))
    story += [section('03 · Documentos públicos de consulta')]
    if not documents:
        story.append(p('No hay documentos públicos verificados vinculados.'))
    for item in documents:
        url = base_url+f"api/documents/{item['id']}/file" if item.get('has_file') else item.get('source_url')
        title = escape(item['title'])
        story.append(Paragraph(f'<link href="{escape(url or base_url, quote=True)}" color="#155D55">{title}</link>', styles['AtlasBody']))
    story.append(p('Ficha informativa para consulta e impresión. Los datos cartográficos y documentales corresponden a la versión disponible al generarla. No incluye documentación interna ni enlaces restringidos.', 'AtlasSmall'))
    notice=json.loads((Path(__file__).resolve().parents[1]/'static'/'informacion-publica.json').read_text(encoding='utf-8'))
    story.append(section(notice['title']))
    story.append(p(notice['body'], 'AtlasSmall'))
    story.append(p(notice['contact'], 'AtlasSmall'))
    email=escape(notice['email'],quote=True)
    story.append(Paragraph(f'<link href="mailto:{email}" color="#155D55">{email}</link>', styles['AtlasBody']))
    def page(c, _):
        c.saveState()
        c.setFillColor(TEAL); c.rect(0, A4[1]-7, A4[0], 7, fill=1, stroke=0)
        if logo_path.exists(): c.drawImage(str(logo_path), 40, A4[1]-58, width=26, height=33, preserveAspectRatio=True, mask='auto')
        c.setFillColor(INK); c.setFont('Montserrat-SemiBold', 10); c.drawString(78, A4[1]-37, 'Medio Ambiente y Desarrollo Territorial')
        c.setFont('Poppins-Regular', 8); c.drawString(78, A4[1]-50, 'Gobierno de Jalisco · Atlas de conservación')
        c.setStrokeColor(BRAND); c.line(40, 34, A4[0]-40, 34)
        c.setFont('Poppins-Regular', 7); c.drawString(40, 22, 'SEMADET · Generado el '+datetime.now().strftime('%d/%m/%Y'))
        c.drawRightString(A4[0]-40, 22, f'Página {c.getPageNumber()}')
        c.restoreState()
    doc.build(story, onFirstPage=page, onLaterPages=page)
    return out.getvalue()
