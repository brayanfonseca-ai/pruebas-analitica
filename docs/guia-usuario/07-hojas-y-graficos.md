# 7. Hojas y gráficos

Una **hoja** es un tablero: una cuadrícula donde pones indicadores, gráficos, tablas y filtros. Una app puede tener varias hojas.

Ábrelas en **Explorar → Hojas**.

## Ver una hoja

Al abrir una hoja la ves tal cual quedó, con sus datos reales. Puedes hacer **selecciones** (capítulo 8). Si la app es una versión
publicada, solo puedes verla.

## Editar una hoja

> Necesitas poder editar la app. En una copia publicada no hay edición: edita la de desarrollo y vuelve a publicar (capítulo 9).

1. Pulsa **Editar hoja**. El botón cambia a **Listo**.
2. A la izquierda aparece el **riel de recursos**: Hojas, Marcadores, **Campos**, **Elementos maestros**, **Gráficos** y Variables.
3. **Arrastra** un tipo de gráfico a la cuadrícula.
4. **Arrastra un campo** sobre el gráfico para usarlo como **dimensión** (por qué se agrupa, por ejemplo «Región») o como
   **medida** (qué se calcula, por ejemplo «suma de Ventas»).
5. Selecciona un objeto para ver, a la derecha, sus **Propiedades**: título, dimensiones, medidas y estilo.
6. Mueve y cambia de tamaño los objetos con el ratón.
7. Pulsa **Listo** al terminar.

## Dimensiones y medidas

- **Dimensión**: lo que separa los datos en grupos. Suele ser texto o fecha: Región, Categoría, Mes.
- **Medida**: el número que se calcula por grupo: Suma de ventas, Promedio de precio, Conteo de clientes.
- **Elementos maestros**: dimensiones y medidas que defines **una sola vez** y reutilizas en varios gráficos, para que todos
  calculen igual. Se crean desde el riel **Elementos maestros**.
- Una medida o dimensión puede ser una **expresión**, por ejemplo `If([EDAD] >= 40, 'Mayor de 40', 'Menor de 40')`.

## Tipos de objetos

Indicadores (**KPI**), barras, líneas, áreas, tarta o dona, dispersión, tablas, tablas dinámicas, **paneles de filtro**, texto,
imágenes y gráficos de **Machine Learning** (capítulo 14), entre otros. El catálogo completo está en el riel **Gráficos**.

## Comentar un gráfico

Cualquiera que vea la app puede comentar un objeto. Los objetos con comentarios sin resolver muestran el icono **💬 N**; un clic
abre la conversación.

## Publicar una hoja

En el menú **«···»** de la hoja, **Publicar hoja** la deja visible para los **Visualizadores**; **Despublicar** la devuelve a
borrador. Un visualizador solo ve las hojas publicadas, y solo si tiene acceso al espacio de la app (capítulos 2 y 9). Al
publicar una app en Producción, todas sus hojas pasan a publicadas automáticamente.

## Informes en PDF

En **Comunicar → Informes** generas un informe PDF: con una **plantilla** (un clic), **desde una hoja** (repite sus indicadores y
gráficos) o con el **asistente** (conversando, con vista previa). También puedes armar una **historia de datos** con diapositivas
y presentarla en pantalla completa.

## Pregúntale a tus datos

En **Aplicaciones**, escribe una pregunta («¿Cuáles son las ventas por región?») y recibes la respuesta con cifras reales y cómo se calculó. Más detalle en el
capítulo 15.
