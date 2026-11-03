# Administración local y persistencia

Esta versión agrega un servidor Flask al visor. No se han enviado cambios a GitHub ni a Railway.

## Iniciar

Desde la carpeta del proyecto, en PowerShell:

```powershell
.venv/Scripts/python.exe app.py
```

El visor abre en `http://127.0.0.1:8000/` y la administración en `http://127.0.0.1:8000/admin`. El servidor local se enlaza solamente a `127.0.0.1`, sin modo debug.

Si se prepara otro equipo:

```powershell
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-dev.txt
.venv/Scripts/python.exe manage.py bootstrap-admin
```

La creación inicial genera una contraseña aleatoria y la guarda en `instance/acceso-inicial.txt`. No la imprime en consola, no se incluye en Git y no la sirve el sitio. El panel permite cambiarla; al cambiarla se elimina ese archivo y se revocan las otras sesiones. Si ya existe un administrador, repetir el bootstrap no modifica su cuenta.

## Actualizar una capa

1. Entrar en `/admin`.
2. Seleccionar un `.gpkg` de hasta 100 MB. Si tiene varias capas, indicar la capa deseada.
3. Pulsar **Validar y previsualizar**. Se revisan campos, CRS, geometrías, duplicados, estados y coherencia de superficies. La versión activa sigue igual.
4. Leer las estadísticas para la fuente completa y para `ENTIDAD=Jalisco`, así como las advertencias.
5. Confirmar las advertencias y escribir el motivo antes de activar.
6. La sección **Versiones** permite restaurar una capa anterior, dejando un registro de auditoría. Los documentos permanecen vinculados a las áreas.

La fuente GPKG completa permanece en `instance/datasets/ID/source.gpkg`. La consulta pública usa por defecto solo registros con `ENTIDAD=Jalisco`; no recorta geometrías. La fuente completa se consulta por API con `scope=all` solo en sesión administrativa. Los campos `path` y `layer` de la fuente no se exponen en el GeoJSON público.

Los valores de `SUPERFICIE` de origen se conservan para la suma reconocida; la unión se calcula con geometrías completas en EPSG:32613. El GeoJSON de visualización se simplifica 20 metros, pero el endpoint de detalle completo conserva la geometría transformada a WGS84. Nunca se deduplican registros silenciosamente.

### Identidad de las áreas

Cada área tiene un UUID estable derivado del nombre normalizado. `fid` identifica el registro, no el área. Una reimportación con los mismos nombres conserva sus documentos. Los cambios de nombre requieren un alias explícito mediante `POST /api/admin/areas/ID/aliases` con `{"name":"Nombre de la próxima capa"}`. No se realizan uniones aproximadas ni fusiones automáticas de instrumentos diferentes.

## Documentos

En **Documentos** se puede subir un PDF válido de hasta 30 MB o registrar un enlace HTTPS, indicar el tipo (ETJ, programa/plan, decreto, reglamento, complementario), su área y el estado del instrumento. Visibilidad pública y estado normativo son campos distintos: un borrador puede existir sin presentarse como un instrumento publicado.

El documento se guarda por defecto como privado/pendiente. Para hacerlo público se requiere confirmar que puede consultarse públicamente y escribir una nota de revisión. Un enlace Drive de carpeta o un enlace sin acceso no se convierte en un PDF disponible. El panel permite editar metadatos y retirar de consulta pública sin destruir el archivo.

Los PDF locales se guardan fuera de `static/`; el servidor valida el registro y su visibilidad antes de servirlos. Se conserva el enlace de origen. El visor usa `/api/documents?area_id=UUID` y los campos `file_url`/`preview_url`. Los documentos externos siguen sujetos a los permisos y restricciones de su fuente.

La matriz de enlaces del Excel y los PDFs localizados están disponibles en **Repositorio Drive**. Se muestran tamaño, origen y relación con las áreas; los archivos sin correspondencia permanecen como pendientes de asociación. Con sesión administrativa, la biblioteca del Atlas y las fichas también permiten buscar y consultar documentos internos. La consulta pública conserva su filtro de publicación verificada.

## CLI para preparación reproducible

```powershell
.venv/Scripts/python.exe manage.py import-layer "C:/ruta/capa.gpkg" --activate --accept-warnings --reason "Versión local de revisión"
.venv/Scripts/python.exe manage.py import-documents "C:/ruta/document-manifest.json" --publish-verified
.venv/Scripts/python.exe manage.py import-document-sources "C:/ruta/area-document-links.json"
.venv/Scripts/python.exe manage.py add-review-notes "C:/ruta/cross-source-review-notes.json"
```

El importador documental solo vincula nombres exactos normalizados o alias explícitos. El informe de importación queda en `instance/document-import-report.json`. `--publish-verified` afecta únicamente documentos con acceso público marcado como verificado en el manifiesto. Antes de desplegar debe revisarse su correspondencia con la categoría e instrumento de la nueva capa.

## Pruebas

```powershell
.venv/Scripts/python.exe -m pytest -q --basetemp="C:/ruta/escribible/pruebas-atlas"
```

Incluyen autenticación y protección CSRF, límite de intentos, importación/confirmación/restauración, ámbito territorial, continuidad de IDs, restricción de documentos privados, validación de PDF y revocación de sesiones.

## Preparación futura de Railway

La aplicación ya incluye un Dockerfile Python/Gunicorn, pero no se desplegó. Antes de publicar:

- Montar un volumen persistente en `/data` y configurar `ATLAS_DATA_DIR=/data`. Asegurar que el usuario `atlas` del contenedor pueda escribir en él. No depender del disco efímero para SQLite, archivos y versiones.
- Definir `ATLAS_SECRET_KEY` mediante la configuración de secretos y `ATLAS_SECURE_COOKIES=1` bajo HTTPS. Si no se define clave, se conserva una en el directorio persistente; no se incluye en el repositorio.
- Respaldar el directorio de datos con un procedimiento consistente para SQLite y mantener una política de retención de versiones/documentos.
- Resolver los pendientes geoespaciales y documentales, crear o migrar el administrador de producción y confirmar el despliegue con el usuario.

El contenedor escucha `PORT` (8000 por defecto), usa un proceso Gunicorn con cuatro hilos y conserva un único directorio de datos. Para crecimiento a varios procesos o instancias se recomienda migrar metadatos y archivos a base de datos/almacenamiento externos y centralizar los límites de acceso.

## Importación corporativa de noviembre de 2026

Acceso confirmado con la cuenta institucional. Se registraron 139 documentos del Excel en las 68 áreas existentes, manteniendo 138 en revisión y publicando únicamente un ETJ con copia pública oficial idéntica. La importación es idempotente por área/título/enlace; no modifica permisos de Drive. La copia SQLite previa quedó en `instance/backups/before-corporate-documents-20261103.sqlite`.

Las lecturas autenticadas no renuevan la cookie en cada petición. Esto evita que una respuesta de lectura pendiente reponga la cookie después del cierre de sesión; la sesión mantiene una duración máxima de ocho horas. El cambio de contraseña revoca las otras sesiones.

Se aprobaron siete pruebas del backend y una prueba de navegador para consulta pública/interna, búsqueda, visor, archivos privados, inventario de carpetas y logout. Los resultados están en `revision/prueba-repositorio-drive.json`.

## Datos de decreto y fichas PDF

La pestaña Fichas de ANP edita fecha, publicación/instrumento, superficie del instrumento, vigencia y estado. Requiere sesión y CSRF; cada actualización queda auditada. Los datos se guardan por ID estable de área en `area_profiles` y se conservan entre versiones vectoriales. Un área nueva queda sin esos datos hasta capturarlos.

API: `/api/areas/general` devuelve contornos generales; `/api/areas/ID` resume el área y sus datos de referencia; `/api/areas/ID/geometry.geojson` y `.kml` exportan la vista solicitada; `/api/areas/ID/sheet.pdf` genera la ficha. `view` admite `general`, `zoning` y `subzones`. Los SIG originales solo se incluyen con `include_private=1` y sesión administrativa. El PDF solo consulta documentos públicos verificados. El nombre de la capa y sus observaciones de validación quedan reservados al catálogo administrativo.
