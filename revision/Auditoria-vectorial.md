# Revisión de la nueva capa vectorial

Fuente original, sin modificar: `C:/Users/Javier Sampayo/Downloads/ANP_Jalisco_1407_1_4_8_1.gpkg`.

La capa `ANP_Jalisco_1407_1_4_8_1` es MULTIPOLYGON, EPSG:32613 (WGS84 / UTM13N), con 473 registros y geometrías válidas en su CRS original. El atributo `path` contiene rutas privadas de la máquina de origen; se excluyó de las salidas públicas. También se excluye `layer`, que es un campo auxiliar de procedencia.

## Totales y ámbito

| Métrica | Capa completa | ENTIDAD = Jalisco |
|---|---:|---:|
| Registros | 473 | 465 |
| Nombres únicos de áreas | 68 | 68 |
| TIPOs distintos | 21 | 21 |
| Municipios asignados | 92 | 89 |
| Suma SUPERFICIE, ha | 3,698,492.995194 | 1,737,708.366881 |
| Suma geométrica UTM13, ha | 3,696,464.593791 | 1,736,811.070507 |
| Unión geométrica UTM13, ha | 3,448,107.232217 | 1,546,744.239907 |

El salto de 1.68 millones de hectáreas del Atlas anterior a 3.70 millones no es únicamente crecimiento de conservación en Jalisco: la nueva capa contiene ocho registros de otras entidades. El cálculo por atributo `ENTIDAD=Jalisco` es un ámbito explícito, no un nuevo recorte espacial. La decisión de presentación requiere confirmación del usuario; ambos totales quedan disponibles.

Los ocho registros foráneos son `fid` 160 (Colima), 234 (Colima), 263 (Nayarit), 264 (Zacatecas), 265 (Aguascalientes), 266 (Durango), 277 (Nayarit) y 433 (Colima). Los grandes fragmentos de C.A.D.N.R. 043 en Nayarit, Zacatecas y Durango explican gran parte del incremento global.

## Problemas que requieren revisión

- `fid` 263 y 264 conservan `CVE_ENT=14` pese a indicar Nayarit y Zacatecas. No se corrigieron los códigos de origen.
- Geometrías exactamente idénticas: 32/33 (Colomos, distinta subzona) y 149/452 (Colomos, distinta ADMIN: Estatal/Municipal). No deben borrarse automáticamente: hace falta definir el registro y clasificación correctos.
- Colomos presenta ADMIN mixto: 32 registros Estatales y uno Municipal. La regla heredada del Atlas clasifica su nombre como Estatal por mayoría de registros; esto es una regla de visualización, no validación jurídica.
- `SUPERFICIE` difiere ligeramente del cálculo planar en UTM13. La suma publicada debe indicar que usa el atributo de origen. La unión se calcula desde geometría completa, y la diferencia suma de atributos menos unión no se presenta como traslape puramente geométrico.
- Hay sentinelas `N/A`, `NA` y `N/`. Se normalizaron a `Sin asignar` para filtros y leyendas, sin inventar datos. El resumen inicial de `audit.json` es previo a esta normalización: su conteo municipal de 93 y ausencia de valores no asignados no deben usarse. Las cifras definitivas están en `import-stats.json` y `import-validation.json`.

## Cambios de nombres frente al Atlas publicado

- Añadidos: `Ejido San Miguel` y `Área Estatal de Protección Hidrológica Sierra de Cacoma`.
- Ya no existe como nombre separado: `Bosque Colomos - La Campana`.
- El catálogo pasa de 67 a 68 nombres y de 19 a 21 tipos. No se deben confundir nombres de áreas, modalidades/tipos y registros geométricos.

## Importación futura

El módulo reutilizable se entregó al backend en `outputs/atlas-jalisco-local/services/vector_import.py`. Contrato:

`load_gpkg(path, layer=None) -> {geojson, display_geojson, stats, stats_jalisco, validation}`.

- Lectura SQLite de solo lectura y encabezados GeoPackage comprobados.
- Validación de campos, CRS, geometrías poligonales, límites de tamaño y registro.
- Estadísticas con geometría completa; simplificación de 20 m únicamente para visualización.
- `validation.requires_review` es verdadero cuando hay advertencias de datos que requieren confirmación administrativa.
- No altera la capa original, no elimina duplicados, no corrige nivel administrativo ni recorta áreas sin decisión explícita.
- No existe ID estable por ANP en el archivo: el backend debe mantener identificadores persistentes por área y alias de nombre para que las versiones nuevas no pierdan sus documentos. `fid` es un identificador de fragmento de una versión.

La capa contiene coordenadas Z, pero el Atlas es una visualización y análisis superficial 2D. El importador elimina Z al normalizar, y conserva el original GPKG como fuente.

Para operaciones de unión no debe transformarse WGS84 de vuelta innecesariamente: se detectaron pequeñas inconsistencias topológicas por precisión de punto flotante al hacer ese viaje. El módulo calcula la unión desde las geometrías originales transformadas directamente a UTM13.
