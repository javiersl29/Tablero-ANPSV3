# Subzonas federales y salida del aislamiento · 3 de noviembre de 2026

Se creó y activó una nueva versión de la capa. En el atributo SUBZONA, los registros con ADMIN=Federal y valor normalizado Sin asignar se cambiaron a Zona de Amortiguamiento, siguiendo la instrucción del usuario. En la fuente estos valores eran N/A.

- 104 registros modificados en la fuente completa; 97 pertenecen al ámbito Jalisco.
- 37 nombres de área afectados en la fuente completa.
- Se compararon los 473 registros antes y después: la única columna de datos modificada fue SUBZONA en esos 104 registros. No se modificó ZONA ni ADMIN.
- Geometrías, superficies, número de áreas y estadísticas territoriales permanecen iguales.
- Se conservaron los 149 documentos asociados y los metadatos de decreto.
- La versión anterior queda archivada y restaurable desde Administración; el archivo original adjuntado por el usuario no fue sobrescrito.
- Se entregó ANP_Jalisco_subzonas_federales_actualizadas.gpkg como copia con los atributos corregidos.

El problema de salida combinaba la permanencia del encuadre cercano al área, el contexto de zonificación y varias rutas independientes de restablecimiento. Se centralizó la salida: elimina el ID de aislamiento y la búsqueda, cancela la búsqueda pendiente, limpia filtros y rangos, vuelve a polígonos generales y nivel administrativo y centra Jalisco. La ficha del área seleccionada permanece abierta.

Se agregó una franja visible con el nombre del ANP aislada y el botón Salir del aislamiento. El botón Aislar ANP de la ficha se convierte en Salir del aislamiento mientras está activa. Restablecer, el botón del panel de filtros y Ver todas las ANP usan la misma operación.

Pruebas Edge aprobadas para las cinco acciones de salida, en las que se recuperan 465 registros/68 contornos, búsqueda vacía, ningún aislamiento activo, vista general y encuadre inicial. Se comprobó la salida después de una búsqueda pendiente y desde subzonificación. El API público confirma cero registros federales con SUBZONA=Sin asignar; los registros de otros niveles no se reclasificaron. Sin errores JavaScript.

No se modificó Railway.
