# Atlas de conservación de Jalisco · versión local

Implementación local del Atlas existente, preparada para revisión. No se ha enviado a GitHub ni desplegado en Railway.

Ejecuta `./Iniciar-Atlas.ps1` en PowerShell o `.venv/Scripts/python.exe app.py`. Consulta el [Atlas local](http://127.0.0.1:8000/) y la [Administración](http://127.0.0.1:8000/admin). Si el servidor ya está iniciado, abre directamente estos enlaces.

El acceso inicial está en `instance/acceso-inicial.txt`; cámbialo desde el panel. Las credenciales, la base de datos, los archivos y las versiones están excluidos de Git. Conserva y respalda `instance/`: el código por sí solo no incluye la capa ni los documentos cargados.

## Qué cambió

- Mapa continuo como elemento principal, paleta Litoral con turquesa y naranja institucionales, filtros en panel desplegable, estadísticas compactas y biblioteca debajo del mapa.
- Gráficas con hectáreas o registros y porcentajes del total filtrado; cambio sincronizado de contexto y siete dimensiones de color. Vista ampliada con todas las categorías.
- Capa nueva versionada, identificadores estables por área y GeoPackage original conservado. Se mantienen herramientas de medición, análisis de capas temporales y exportación.
- Administración con sesión y CSRF, carga/validación/confirmación/restauración de capas; alta y edición de documentos; visibilidad pública diferenciada del estado del instrumento y auditoría.
- Consulta y visor PDF por área o por búsqueda, con documentos públicos complementarios de CONANP.

## Datos y alcance

La fuente tiene 473 registros y 68 nombres de área. La consulta pública selecciona los 465 registros cuyo atributo ENTIDAD es Jalisco, sin recortar geometrías. Los otros ocho registros siguen conservados para administración. Hay 89 municipios asignados y 21 tipos. Un área, un tipo y un registro poligonal son unidades distintas.

La suma del atributo SUPERFICIE es 1,737,708.367 ha. La unión geométrica completa es 1,546,744.240 ha. La suma incluye superposiciones y diferencias del atributo frente a la geometría; no se interpreta su diferencia como traslape puramente geométrico. Los indicadores de nivel por área usan mayoría de registros, pendiente de revisión para áreas con ADMIN mixto.

## Pendientes antes de publicar

- **Drive corporativo:** acceso verificado con la cuenta de trabajo. Se revisaron las 84 carpetas del Excel y su subcarpeta. Se inventariaron 144 PDFs, de los cuales 139 se vincularon con las 68 áreas activas. Tres PDFs técnicos quedan sin asociación automática (Colomos-La Campana y Cerro El Papantón) y dos correos administrativos se excluyeron del repositorio técnico.
- **Documentos:** la base contiene 149 documentos en total: 11 públicos verificados y 138 internos para revisión. Los diez públicos previos de CONANP se conservan; se añadió el ETJ de Arroyo La Campana-Colomos III tras comprobar coincidencia SHA-256 con el archivo publicado por Zapopan. Los permisos consultados de los 144 PDFs de Drive son de usuarios/dominio, sin permiso `anyone`; no se modificó su compartición. Estar publicado en un periódico oficial, tener acceso a Drive y contar con autorización para publicación web son comprobaciones distintas.
- **Consulta institucional:** inicia sesión en Administración y vuelve al Atlas. La biblioteca y las fichas consultan el catálogo administrativo solo con sesión válida. Se admiten búsqueda por título/área y filtros de instrumento, incluidos documentos que contienen ETJ y programa en el mismo PDF. Las copias locales restringidas requieren sesión también en su endpoint PDF y dejan de ser accesibles al cerrar sesión. No se almacenaron contraseñas ni tokens de Google en el Atlas; los enlaces Drive conservan sus propios permisos.
- **Tamaño y contenido:** cuatro ETJ se descargaron y se revisaron sus portadas/inicio; están conservados como copia local protegida. Los otros documentos se registraron con su enlace Drive y estado normativo pendiente de verificar, sin asumir vigencia por el nombre. El plan y anexos de Sierra de Cacoma tiene aproximadamente 487 MB; no se descargó al servidor local y se consulta desde su enlace de origen. No se ha realizado indexación de texto completo de todos los PDFs.
- **Colomos:** duplicados exactos 32/33 y 149/452 con atributos distintos. ADMIN mezcla Estatal y Municipal. Se requiere determinar el registro y la clasificación correctos; no se eliminaron.
- **El Chochocate:** la nueva capa registra ADMIN Municipal. Falta contrastarlo con el instrumento oficial para determinar la corrección solicitada.
- **Clasificación:** Sierra de Quila y los dos nombres/categorías de Chamela-Cuixmala difieren del Excel/versión anterior. Los documentos de la Reserva se vincularon al registro de tipo Reserva de la Biósfera, no al registro Ramsar de nombre similar.
- **Límites:** se conserva el marco municipal heredado como referencia, sin homologación INEGI/decretos todavía. Faltan edición oficial y criterio institucional para resolver discrepancias.
- **Contenido:** faltan descripciones institucionales de región/zona, propuestas de subzonificación validadas, catálogo de sitios turísticos y reglamentos del visitante. El sistema puede registrar documentos de estos tipos, sin inventar contenido ni declarar todos los programas en validación.
- **Railway:** requiere volumen persistente, configuración segura bajo HTTPS, respaldo de datos y revisión/aprobación final. Ningún cambio fue publicado.

Los mapas base externos requieren conexión a Internet. Bibliotecas Leaflet, Chart.js, Turf y SQL.js se incluyen localmente. Los enlaces externos de PDF están sujetos a disponibilidad y permisos de la fuente.

Consulta [ADMINISTRACION.md](ADMINISTRACION.md) para operación, importaciones y preparación futura de Railway. La carpeta `revision/` conserva estadísticas, observaciones y trazabilidad de fuentes.

## Contornos generales, detalle y ficha imprimible

La vista inicial muestra 68 contornos derivados de la unión por identificador de ANP. Al seleccionar un área se habilitan Zonificación y Subzonificación. Estas vistas disuelven los registros por zona o por combinación zona/subzona; no eliminan ni corrigen datos de origen. Los selectores del mapa muestran el detalle de las áreas que coinciden con los filtros. Los botones de la ficha permiten aislar explícitamente el área completa y actualizar la lectura del territorio. Aislar ANP conserva la ficha; también permanece al cambiar de vista y al hacer clic en el mapa.

La ficha resume el área completa y distingue los datos del decreto/certificado (fecha, publicación, superficie y vigencia del repositorio) de la cartografía SIG (cobertura geométrica en Jalisco, suma de atributos, zonas/subzonas y descargas GeoJSON/KML). Los SIG originales de Drive se muestran solo en sesión administrativa. El catálogo público no expone el nombre del GeoPackage ni los diagnósticos de administración.

Descargar ficha PDF genera un archivo con identidad institucional, mapa vectorial de la vista seleccionada, escala métrica, norte, leyenda cuando corresponde, datos del decreto y sección SIG separada. Sus enlaces apuntan a la aplicación y a documentos públicos verificados. El PDF siempre usa el área completa, independientemente de los filtros y del zoom del navegador, y no incluye documentos internos aunque se solicite desde sesión administrativa. La cartografía se genera sin depender de mapas base externos.

En Administración / Fichas de ANP se pueden corregir los datos de referencia del decreto. Se importaron metadatos de las 68 áreas desde el Excel; permanecen identificados como referencias por contrastar con el instrumento oficial. Las superficies de decreto pueden corresponder a un ámbito mayor que Jalisco y nunca se reemplazan con la cobertura calculada.

Validación: ocho pruebas de backend aprobadas, más pruebas de navegador de las tres vistas, permanencia de ficha, descarga PDF, GeoJSON/KML, vista móvil y herramientas existentes. Los PDF de La Primavera y Colomos se renderizaron para revisión visual.

## Corrección de subzonas federales y salida del aislamiento

Por instrucción del usuario se activó una nueva capa con 104 cambios de SUBZONA federal Sin asignar a Zona de Amortiguamiento (97 en Jalisco). Se conserva la versión anterior y no se modifican otras columnas, geometrías ni superficies. El cambio está en el GeoPackage y se propaga a filtros, fichas, descargas SIG y PDF.

Salir del aislamiento y Restablecer comparten una operación que libera filtros y búsqueda, vuelve a polígonos generales y centra Jalisco, manteniendo la ficha seleccionada. La franja ANP aislada y el botón reversible de la ficha hacen visible este estado. Ver `revision/Subzonas-federales-y-aislamiento.md` y `revision/Prueba-salida-aislamiento.json`.

## Documentos en las mediciones y aviso público

El análisis de superficie ofrece los documentos de las ANP intersectadas, agrupados por área, junto con la ficha del ANP y su PDF. Se respetan los accesos públicos/administrativos. Los accesos se mantienen al reabrir un análisis y se limpian si la nueva geometría no intersecta ANP.

El aviso de alcance informativo, posibles discrepancias y actualización continua se muestra en portal, análisis y fichas PDF. El correo de aclaraciones es `areasnaturales.semadet@jalisco.gob.mx`. Texto y contacto están en `static/informacion-publica.json`. Ver `revision/Documentos-medicion-y-aviso.md`.

## Contornos sin fisuras visuales

La disolución se calcula por ID de ANP desde coordenadas nativas. Se conserva el relleno completo, sin simplificación, y el contorno se dibuja aparte para no exagerar fisuras subdecimétricas. El mismo criterio se usa en el visor y en PDF. GeoJSON conserva su geometría completa y añade `display_outline` como miembro de representación. No se modifican el GeoPackage, los atributos, los huecos, las partes pequeñas ni los traslapes entre ANP. Ver `revision/Revision-topologia-contornos.md` y la auditoría JSON. Once pruebas del backend y las pruebas de navegador aprobaron.

## Tema claro, popup y alcance del mapa

Se retiró el selector de tema oscuro. Al hacer clic en un objeto de un ANP aislada o en el único ANP filtrado se muestra un popup con nombre, modalidad, nivel administrativo, municipios, zona/subzona según la vista y superficie cartográfica del objeto. La superficie se calcula desde su geometría; los resultados provisionales sin ese cálculo se identifican como referencia.

La ficha consultada y el aislamiento son estados distintos. Después de Restablecer, las opciones Zona/Subzona del selector de color, las pestañas y los botones superiores trabajan sobre las áreas coincidentes con los filtros y no vuelven a aislar el ANP anterior. La ficha permanece como referencia, identificada como mapa sin aislamiento. Solo Aislar ANP y Zonificación/Subzonificación de esta ANP dentro de la ficha activan explícitamente ese alcance. El popup se cierra al cambiar la vista o restablecer.

La consulta global de detalle mantiene separados los IDs de área y los traslapes. Se verificaron vistas globales con los 68 IDs y clics reales de popup. Ver `revision/Contexto-mapa-y-popup.md`.
