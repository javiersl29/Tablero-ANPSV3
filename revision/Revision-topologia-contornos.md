# Revisión de las líneas internas del disuelto · 3 de noviembre de 2026

## Diagnóstico

Se auditaron las 68 áreas de la consulta Jalisco. La representación anterior disolvía coordenadas que habían pasado por WGS84 y regresado a UTM, ajustaba una rejilla milimétrica y simplificaba el resultado. También dibujaba el borde de todos los anillos, incluidas fisuras extremadamente estrechas. Esto podía convertir huecos de área mínima en trazos interiores muy visibles.

## Corrección

- La unión por ANP ahora usa las coordenadas nativas del GeoPackage, proyectadas directamente a UTM 13N cuando corresponde. Se evita el viaje intermedio por WGS84 y el ajuste a una rejilla.
- Se eliminó la simplificación de los polígonos de relleno. Se mantienen todas sus partes y huecos.
- Se separó el relleno de su trazo de contorno. Solo el trazo decorativo utiliza un cierre de 0.05 m, por cada parte de polígono, y omite los contornos de huecos que no conservan interior al erosionar 0.05 m. Este tratamiento no se aplica al polígono real, su superficie, los atributos ni las intersecciones.
- No se descartan polígonos por su tamaño. Tampoco se rellenan huecos en la geometría de datos, se recortan áreas contra otras ANP ni se disuelven identificadores distintos. Una comprobación rechaza esa última operación.
- El visor, las vistas de detalle y los mapas del PDF utilizan la separación entre relleno y contorno. Las exportaciones conservan la geometría completa; GeoJSON incluye un miembro adicional display_outline, usado únicamente para dibujar y no como geometría jurídica o analítica.

## Comprobaciones de conservación

- 68 áreas, 465 registros de Jalisco y 149 documentos conservados.
- 233 partes poligonales y 655 huecos conservados en la geometría de relleno.
- 634 trazos de anillos subdecimétricos omitidos del contorno, en 16 áreas; sus huecos siguen presentes en la geometría.
- La diferencia simétrica entre cada relleno derivado y su unión nativa es 0 m². Por ello se mantienen también los traslapes entre áreas distintas.
- La transformación del GeoJSON de vuelta a UTM tiene distancia de Hausdorff inferior a 0.00001 m respecto a la geometría nativa.
- El SHA-256 del GeoPackage coincide con el de la versión activada anteriormente. No se modificaron el archivo vectorial, sus atributos ni sus registros.
- Once pruebas de backend aprobadas. Incluyen un enclave real, una fisura estrecha, una isla de tamaño muy pequeño, dos ANP superpuestas y la conservación de subzonas.
- Las pruebas Edge de vistas, ficha persistente, cinco salidas del aislamiento, medición, documentos y herramientas originales del Atlas pasaron sin errores JavaScript.
- Se revisaron visualmente Cóndiro-Canales, Manantlán y Colomos, así como un PDF de Manantlán.

Los límites municipales y las líneas de otros esquemas que efectivamente se traslapan no se eliminaron: no constituyen errores del disuelto. El ajuste es de representación; la fuente sigue disponible sin alteraciones.

No se desplegó en Railway.
