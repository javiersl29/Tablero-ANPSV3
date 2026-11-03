# Documentos en el análisis de superficie y aviso público · 3 de noviembre de 2026

La ficha del análisis de la superficie dibujada incluye Documentos de las ANP intersectadas. Se agrupan por ID de área, evitando repetir documentos cuando el dibujo toca varias zonas o fragmentos de la misma ANP. Cada área ofrece sus documentos consultables, la ficha del ANP y la descarga de la ficha PDF. Al abrir y cerrar un PDF, el análisis permanece disponible; la reapertura de la medición reconstruye sus accesos documentales. El mismo componente cubre el análisis de archivos vectoriales subidos. Si no hay intersección, se informa y no se conservan documentos del análisis anterior.

Se mantiene la distinción de acceso: los visitantes consultan documentos públicos verificados; la sesión administrativa puede consultar los instrumentos internos ya registrados. No se modificaron permisos ni visibilidad de documentos.

El aviso aclara que el portal facilita información pública y no constituye dictamen técnico o jurídico, autorización, certificación ni resolución administrativa. Indica posibles discrepancias y revisión/actualización continua. Remite a la Dirección de Áreas Naturales Protegidas y Especies Prioritarias de la Secretaría de Medio Ambiente y Desarrollo Territorial, mediante areasnaturales.semadet@jalisco.gob.mx.

El aviso aparece al pie del portal, en la ficha de resultados del análisis y en los PDF de ANP. Su texto y contacto se conservan en static/informacion-publica.json y se reutilizan al generar el portal y los PDF.

Validación: ocho pruebas de backend aprobadas, con comprobación del aviso y correo en PDF. La prueba Edge dibujó una superficie real en La Primavera, identificó una sola área a pesar de sus fragmentos, consultó los dos documentos públicos, verificó el visor y el regreso al análisis, reabrió los resultados sin duplicar documentos y comprobó un polígono sin intersecciones. Sin errores JavaScript. Se renderizó el PDF con el aviso y se comprobó el enlace mailto. Las pruebas móviles comprobaron ausencia de desbordamiento y visibilidad del contacto.

No se desplegó en Railway.
