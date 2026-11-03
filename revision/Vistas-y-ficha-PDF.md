# Revisión de vistas y ficha PDF · 3 de noviembre de 2026

Implementado y comprobado:

- 68 contornos generales iniciales, derivados de 465 registros de Jalisco.
- Detalle de zonificación por unión de registros de la misma zona y subzonificación por zona/subzona, sin modificar el GeoPackage original.
- Ficha persistente al aislar ANP, centrar, cambiar de vista y hacer clic en el mapa; cierre explícito con ×.
- Ficha y estadísticas del área completa. Municipios y niveles mixtos se conservan, sin sustituirlos por el primer registro.
- Sin nombre de GeoPackage ni enlace de revisión administrativa en la presentación pública; metadatos técnicos protegidos también en el catálogo público.
- Datos de decreto procedentes del Excel, diferenciados de las áreas calculadas en SIG, con referencia y nota de verificación.
- GeoJSON y KML por área y vista; archivos originales de Drive solo en Administración.
- PDF con mapa vectorial, escala en metros/kilómetros, norte de cuadrícula UTM 13N, identidad institucional, leyenda y apartados separados de decreto y cartografía SIG. Conserva huecos y partes separadas de las geometrías.
- PDF público sin documentos internos, incluso con sesión administrativa. No realiza peticiones externas de mapas base ni descargas de Drive para generar la ficha.
- Datos del decreto editables desde Administración / Fichas de ANP y conservados por ID estable entre importaciones.

Validación: ocho pruebas de backend aprobadas. Edge comprobó las vistas general/zonificación/subzonificación, Colomos con 33 registros aislados, permanencia de ficha y descarga PDF. También pasaron las pruebas anteriores de filtros, gráficas, medición, exportación, biblioteca y vista móvil. Se renderizaron los PDF de Colomos y La Primavera para revisar paginación, color y legibilidad.

Los contornos generales son una derivación cartográfica de la fuente vigente, no una nueva delimitación jurídica. Persisten las observaciones geoespaciales documentadas previamente. El mapa del PDF es un plano temático del área; los datos del decreto son referencias del repositorio y no validación jurídica.

No se realizó despliegue en Railway.
