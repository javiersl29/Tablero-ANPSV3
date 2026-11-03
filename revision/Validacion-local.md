# Validación de la versión local · 3 de noviembre de 2026

- Backend: 5 pruebas automatizadas aprobadas. Cubren sesión/CSRF, validación/activación/restauración de capa, ámbito Jalisco, identidad persistente de áreas, documentos privados, validación PDF, cambio de contraseña y límite de intentos.
- Navegador Edge: 465 registros iniciales, búsqueda/restablecimiento, panel de filtros, siete dimensiones de color, gráficas filtrables, cambio de métrica, gráfica ampliada, paginación de 15 registros, exportación GeoJSON, selección y ficha, biblioteca de 10 documentos, búsqueda de documentos y respuesta PDF 200, herramienta de distancia, carga/análisis de GeoJSON temporal, vista móvil sin desbordamiento, login/logout y administración documental.
- Se comprobó edición de metadatos con formulario y cancelación, además de tabla de 84 carpetas con búsqueda y enlace a Drive en administración.
- Reimportación: el ensayo aislado conservó 473 registros, 68 IDs de área, estadísticas y asociaciones documentales; también se probó un cambio de nombre mediante alias explícito.
- Revisión visual: capturas de escritorio, móvil y consulta PDF en esta carpeta. El mapa base claro se cambió a Esri al detectar que el proveedor anterior devolvía imágenes con mensaje de clave requerida.
- Se corrigió una interferencia del selector de superposiciones al medir.
- Se corrigió el envío de acceso sin JavaScript: el formulario usa POST y permanece deshabilitado hasta preparar la sesión/CSRF. Se renovó la contraseña local y se revocaron las sesiones anteriores.
- Sintaxis JavaScript y diferencias Git revisadas. No se realizó push, merge ni despliegue.

Estas pruebas verifican el sistema local. Las observaciones de datos y el acceso documental corporativo siguen abiertos y se detallan en README.md.
