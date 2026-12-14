"""Check that neighbouring classes stay distinct in colour and in print."""
from services.area_pdf import SYMBOLS, texture_for, symbol_entry


def test_subzone_keys_do_not_depend_on_the_outline():
    symbols = SYMBOLS['SUBZONA']
    assert all(len(entry) == 4 for entry in symbols.values())
    assert len({(color, texture) for color, _, _, texture in symbols.values()}) == len(symbols)
    assert all(texture in {'dots', 'grid', 'rise', 'fall', 'horizontal', 'vertical', 'rings', 'cross'}
               for _, _, _, texture in symbols.values())
    assert texture_for('subzones', 'Sin asignar') != texture_for('subzones', 'Zona de Amortiguamiento')
    assert texture_for('zoning', 'Zona de Amortiguamiento') is None
    # New GeoPackage categories now get a reproducible fill, shared with the map.
    assert texture_for('subzones', 'Categoría futura') == 'grid'
    assert symbol_entry('SUBZONA', 'Categoría futura')[0] in SYMBOLS['PALETTE']
    assert 'Categoría futura' not in symbols


def test_adjacent_subzones_have_different_patterns():
    for labels in [
        ['Protección', 'Aprovechamiento Especial', 'Aprovechamiento Sustentable de los Agroecosistemas',
         'Aprovechamiento Sustentable de los Recursos Naturales', 'Recuperación', 'Uso Público'],
        ['Zona de Amortiguamiento', 'Aprovechamiento Sustentable', 'Uso Tradicional'],
        ['Protección', 'Aprovechamiento Sustentable', 'Asentamientos Humanos Consolidados',
         'Asentamientos Humanos I', 'Asentamientos Humanos II', 'Uso Restringido'],
    ]:
        textures = {texture_for('subzones', label) for label in labels}
        assert None not in textures
        assert len(textures) == len(labels)
