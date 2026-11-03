# Tema, popup y corrección del alcance de zonificación · 3 de noviembre de 2026

Se eliminó el botón de tema y su controlador; la interfaz queda en tema claro.

Se añadió un popup al hacer clic en un objeto del área aislada o en la única área filtrada. Muestra nombre, modalidad, nivel administrativo, municipios, superficie cartográfica y, según el nivel de detalle, zona y subzona. Conserva la ficha del ANP. Los campos de los objetos disueltos agregan sus municipios y atributos de forma explícita en vez de mostrar solo el primer registro. La superficie cartográfica es la unión geométrica del objeto.

Causa de la incidencia: setContext y los botones de detalle usaban la ficha consultada como criterio para volver a activar el aislamiento. Restablecer liberaba filtros e ID, pero la siguiente selección de Zona/Subzona llamaba otra vez a la función de aislar con el ANP anterior.

Corrección: el alcance cartográfico depende exclusivamente del ID de aislamiento activo. La selección de la ficha no lo reactiva. Se añadió una consulta global de geometrías por zona/subzona, agrupada siempre por ID de ANP, por lo que los esquemas traslapados siguen independientes. Tras restablecer, selector de color, pestañas y botones superiores muestran las áreas coincidentes con filtros. Los botones de la ficha se rotulan Zonificación/Subzonificación de esta ANP y son acciones explícitas de aislamiento. La ficha indica si es el ANP aislada o una referencia consultada con mapa sin aislamiento.

Validación: once pruebas del servidor aprobadas. Edge verificó ausencia del selector de tema, clics reales dentro del polígono y de una subzona, apertura y contenido del popup, su cierre al restablecer, selección posterior de Zona y Subzona sin elegir otro esquema, 68 IDs presentes en el detalle global y aislamiento únicamente al usar la acción de la ficha. También pasaron las pruebas de las cinco salidas de aislamiento.

No se modificaron archivos de la capa ni se publicó en Railway.
