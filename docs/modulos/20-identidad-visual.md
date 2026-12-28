# 20 · Identidad visual propia (fase 1: marco y nombres)

> **Vigente: marca ZENTRA v1** (kit `Kit_Marca_ZENTRA_v1`). Colores, tipografía, marco y paleta de gráficos los fija
> `frontend/css/zentra.css` (ver [arquitectura](../arquitectura.md#identidad-visual-y-temas-frontendcssthemecss--frontendjsthemejs)).
> Lo que este documento dice de acentos, fondos con rejilla o colores azul/dorado describe el tema anterior.

ZENTRA deja de imitar la interfaz de Qlik sin perder ninguna función. La fase 1 cambia lo que se ve en todas las pantallas: el marco (barra superior y menú) y los nombres.

## Marco común
- **Lanzador de 9 puntos en el hub.** El logo **ZENTRA** va centrado y lleva a Inicio en todas las páginas (`js/topbar.js`); el botón de 9 puntos junto al avatar abre todas las secciones y reemplaza el menú lateral del hub (ver [00](./00-login-hub.md)). Se quitó el subtítulo junto al logo («Analítica», «Aplicación», «Catálogo»).
- **Menú lateral dentro de la app.** El selector desplegable de vistas (Analizar / Narrar / Preparar…) se sustituyó por un menú lateral agrupado, igual al del hub: se pliega con **☰**, plegado muestra solo iconos con su nombre al pasar el cursor, y la elección se recuerda (`ds.side`). Arriba, **‹ Aplicaciones** vuelve a la lista.
- **Miga de la barra:** nombre de la app · espacio donde está (Personal, o el nombre de su espacio; la etapa Desarrollo / Producción se deriva de él) › sección actual. Desde la miga se abre **Mover a espacio…** y **Publicar…** ([24](./24-espacios-y-publicacion.md)).
- Cambiar de sección rápido ya no deja un error «Cannot set properties of null»: solo se pinta la última sección pedida (`app.js`, `viewSeq`).

## Nombres nuevos
| Antes (Qlik) | Ahora | Grupo del menú |
|---|---|---|
| Hoja | **Hojas** | Explorar |
| Qué cambió · simular · actuar | **Explicar y actuar** | Explorar |
| Informes | Informes | Comunicar |
| Experimentos de ML (dentro de la app) | **Modelos de ML** | Inteligencia |
| Editor de carga de datos | **Carga de datos** (antes «Script de datos») | Datos |
| Gestor de datos | **Tablas y campos** | Datos |
| Visor del modelo de datos | **Modelado de datos** (antes «Mapa de relaciones», ver [03](./03-modelo-datos.md)) | Datos |
| Modelo lógico | **Capa de negocio** | Datos |
| Automatizar · alertas y salud | **Automatizar** | Operar |
| Catálogo (hub) | **Aplicaciones** | — |
| Elementos maestros | **Medidas y dimensiones** | — |
| Editar hoja | **Diseñar** | — |
| Cargar datos | **Ejecutar script** | — |
| Secciones (del script) | **Pestañas** | — |
| Añadir datos / Conexiones de datos | **Fuentes / Conexiones** | — |

Las rutas y atajos no cambian (`#hoja`, `#editor`, `#datos`, `#modelo`, `#logico`…; `Alt + Shift + letra`), así que los enlaces guardados siguen funcionando. La API y el MCP no cambian.

## Otros ajustes
- **Inicio:** se quitaron los elementos decorativos sin función («Agregar widgets» y la pestaña «Personal»). Las secciones se llaman «Abiertas hace poco» y «Más aplicaciones».
- **Carga de datos:** se quitaron los botones sin función «Depurar» y «Añadir desde el catálogo de datos».
- **Hojas:** el rótulo automático de una medida pasa de `Sum(Ventas)` a «Suma de Ventas».
- **Mapa de relaciones:** los iconos de clave tienen su tamaño real (antes `hub.css` los estiraba) y cada relación se rotula con los campos que comparte, en lugar de «association».

## Archivos
`pages/app.html`, `js/app.js`, `js/topbar.js`, `js/hub-nav.js`, `pages/inicio.html`, `pages/catalogo.html`, `js/app-editor.js`, `js/app-datos.js`, `js/app-modelo.js`, `js/app-logico.js`, `js/app-menu.js`, `js/app-hoja.js`, `help/ayuda.json`, `css/theme.css` (sección «Identidad ZENTRA»).

## Fase 2: pantallas por dentro
### Carga de datos
- El editor ocupa todo el ancho. Las **pestañas** del script son pestañas horizontales encima del editor (con **+** para añadir una).
- **Fuentes** (plantillas y conexiones) es un cajón a la derecha que se abre con el botón **⛁ Fuentes** y se cierra con ✕. Se recuerda (`ds.ed.fuentes`); la primera vez se abre solo si la app no tiene script.
- Los mensajes (comentar líneas, insertar bloques, cargas) salen en una **barra de estado** al pie, visible aunque Fuentes esté cerrado.

### Hojas · modo Diseñar
- Al pulsar **Diseñar**, el menú lateral de la app se pliega solo y vuelve como estaba al pulsar **Listo** o al salir de la hoja (no cambia la preferencia guardada).
- El riel muestra solo iconos (nombre al pasar el cursor) y solo lo que funciona: **Gráficos, Campos, Medidas y dimensiones, Modelos de ML, Hojas**. El panel de elementos y el de propiedades son tarjetas.
- Se quitaron las maquetas sin función: Marcadores, Disparadores de información, Análisis, Variables, Tabla de origen, Expresión de título, Condición para mostrar, Opciones de estilo, Estados alternos, Acciones, Imágenes, Visualizaciones maestras, el botón ✨ y los botones *fx* deshabilitados. Los tipos de gráfico no disponibles ya no se listan.

### Barra de filtros y colores de selección
- La barra de selecciones es ahora **Filtros**: chips «Campo: valor» con ✕, y a la derecha deshacer, rehacer y **Limpiar**. Sin filtros muestra una pista.
- Panel de filtrado: **seleccionado** = degradado de la marca con ✓ (antes verde), **posible** = normal, **alternativo** = tinte suave, **excluido** = atenuado y tachado (antes gris). Los gráficos siguen atenuando lo no seleccionado.

### Mapa de relaciones
- Cada tabla es una tarjeta con franja de color (azul: datos; violeta: tablas de ML; gris: sin relación), icono, nombre y resumen «filas · campos · claves».
- Las **claves** (campos que relacionan tablas) van primero con la etiqueta CLAVE. La tarjeta tiene alto fijo y desplaza sus campos, así ya no se montan unas sobre otras.
- Fondo punteado, líneas y rótulos con el color de la marca.

Archivos de la fase 2: `js/app-editor.js`, `js/app-hoja.js`, `js/app-modelo.js`, `css/theme.css` (secciones «Identidad fase 2»).

## Fase 3: orden y acabado
- **Títulos de página**: color sólido, mismo tamaño y peso en todas las pantallas (antes el degradado partía la palabra en dos colores: «Cre|ar»). Subtítulo bajo el título en Crear, Colecciones, Analizar y Temas. Las cabeceras de Automatizaciones, Informes, Modelos de ML, Capa de negocio, Tablas y campos y Mapa de relaciones usan el mismo estilo (Automatizaciones ya no va dentro de una tarjeta).
- **Crear**: solo acciones reales, en tres grupos (Análisis · Inteligencia y automatización · Datos y conexiones) y según los permisos de cada persona. Se retiraron las tarjetas de relleno copiadas de Qlik («Rodear a», «Guion», «Nota», «Receta de tabla», «Base de conocimientos», «Asistente», «Producto de datos», «Conjunto de datos», «Cargar») y las repetidas. Nuevas: **De archivo a tablero**, **Colección** (abre el formulario), **Tablero incrustado** y **Notas para agente**. Toda la tarjeta es el botón.
- **Analizar**: ya no repite la lista de Aplicaciones; ahora es la galería de **cuadernos de análisis** de todas las apps, y cada app tiene la vista «Cuaderno de análisis» en Explorar (ver [21](./21-cuaderno-analisis.md)).
- **Textos**: trato de *tú* en todas partes (se corrigieron «No tiene», «Puede», «Suelte», «Haga clic», «Seleccione», «Arrástrelos», «Recargue»…); nombres nuevos en los mensajes que aún decían «Gestor de datos», «Editor de carga», «Modelo lógico» o «Cargar datos»; plurales correctos («1 crítico», «2 tablas cargadas» en vez de «crítico(s)», «tabla(s)»); porcentajes en español («100 %» en vez de «100.0%»); plantillas de informe en minúscula de oración («Resumen ejecutivo», «Análisis por región»); modo «Con el asistente».
- **Carga de datos**: se ocultó el selector de «espacios» (nombres fijos de ejemplo que no filtraban nada).
- **Tablas y campos**: el botón «Agregar datos» se veía blanco sobre blanco; ahora usa el color de la marca.
- **Informes / Modelos de ML**: títulos alineados con el menú («Informes», «Modelos de ML»).

## Fase 4: hojas adaptables y carga de datos ordenada
- **Cabecera de hoja sin banda de color.** Se quitó la barra degradada con «◆ DataSense · …». Ahora la hoja muestra título, descripción y una navegación en píldora «‹ 1 de N ›» sobre fondo transparente (`js/app-hoja.js` `renderTitle`, `css/hoja.css` `.ho-sheet-title`, `.ho-title-*`).
- **KPIs que se ajustan a cualquier pantalla.** El cuerpo de un KPI es un *container query*: el valor usa `clamp(14px, min(13cqw, 42cqh), 40px)` y no se corta en dos líneas, así crece o encoge con el tamaño real de la tarjeta, no con la ventana.
- **Etiquetas de valor en gráficos densos.** Si la etiqueta más ancha no cabe en el espacio de cada punto, solo se rotulan el máximo, el mínimo y el último valor de cada serie. Una etiqueta que pisaría a otra (de la misma serie o de otra) se baja debajo del punto o no se dibuja (`js/hoja-render.js`, `valueLabelsPlugin`).
- **Números cortos en ejes y etiquetas.** Con formato «Automático», ejes y etiquetas abrevian con un decimal (`111,5 k`, `2,3 M`) y el KPI con dos (`2,23 M`); de 100 en adelante sin decimales. El tooltip y el título (al pasar el cursor) del KPI muestran el valor completo. Las tablas muestran enteros sin decimales a partir de 100 (`fmtShort`).
- **Aspecto sobrio por defecto.** El acento por defecto es «Azul» (`#1f5fbf`, segundo tono `#3b7dc4`) con fondo liso; índigo, océano y los demás siguen disponibles en Apariencia. Las preferencias se guardan en `ds.accent.v2` / `ds.bg.v2` para que todos reciban el aspecto nuevo. La pantalla de acceso usa la misma gama de azules.
- **Gama de color empresarial.** Fuera de los grises, la interfaz usa cuatro familias en tonos apagados: azul (marca), dorado, naranja y rojo, cada una con marino/oscuro, base, media y clara. Los fondos y tintes muy claros se mantienen neutros. `PALETTE` de los gráficos: azul `#1f5fbf`, dorado `#b8902a`, naranja `#c46a2b`, rojo `#b54848` y variantes; siguen disponibles las paletas Azules, Vivos, Cálida, Fría, Pastel y Sobria, y todos los temas de acento (Azul por defecto, Índigo, Océano, Esmeralda, Atardecer, Magenta). Los colores por defecto antiguos guardados en objetos se pintan con el equivalente actual (`themeColor`).
- **Selector de color** (`js/color-picker.js`, como el de Qlik). Cada color del panel de propiedades (color del objeto, líneas de referencia, formas) es un botón con la muestra y el código hex; abre la paleta, colores neutros, un cuadro de saturación y brillo con barra de tono (también con flechas del teclado) y un campo hexadecimal. Se aplica al pulsar una muestra, Enter, «Listo» o al hacer clic fuera; Esc cancela. En «Colores y leyenda», «Colores» elige «Un solo color» o «Por dimensión» (con su paleta); la leyenda admite Automático, Derecha, Abajo, Izquierda y Arriba.
- **Botón del asistente.** Botón pequeño con icono de conversación abajo a la izquierda (sobre la barra lateral), del color de la superficie y sin animaciones; el nombre «Asistente» aparece al pasar el cursor. El chat se abre encima del botón.
- **Desplegable de filtros activos.** En la barra «Filtros», un clic en la píldora de un campo (p. ej. `region: Bogotá`) abre la lista de valores de ese campo con su estado (verde seleccionado, blanco posible, gris excluido), buscador y «Quitar». Cada clic añade o quita un valor sin cerrar la lista; se cierra con Esc o al hacer clic fuera (`openSelPopover` en `js/app-hoja.js`, estilos `.ho-selpop` en `css/hoja.css`).
- **Eje de categorías.** Las etiquetas no se giran; Chart.js salta las que no caben (`autoSkip`). El eje de valores muestra como mucho 6 marcas. En líneas y combinados el tooltip agrupa todas las series del mismo punto.
- **Aspecto en modo diseño** (Aspecto → Presentación / Colores y leyenda): «Paleta» (ZENTRA, Cálida, Fría, Pastel, Sobria; `PALETTES` en `js/chart-types.js`) para varias series y «Colorear por dimensión»; «Tamaño de letra» (pequeña, normal, grande) para ejes, leyenda y etiquetas; «Espaciado y relleno» (márgenes internos del gráfico); «Barra de desplazamiento» (el gráfico se ensancha a 56 px por categoría, 26 px en horizontal, y se desplaza).
- **Selector de datos (Seleccionar datos → Transformar).** Se reorganizó en tarjetas plegables (Columnas · Columnas calculadas · Filas), una abierta a la vez; los pasos aplicados son una tira de chips arriba en lugar de una columna lateral. Se retiró el texto «igual que un LOAD de Qlik» (`js/data-selector.js` `drawTransform`, `css/editor.css` `.ed-ds-card`, `.ed-ds-tf-steps`).

## Fase 5: nuevo nombre, ZENTRA
- El producto se llama **ZENTRA** (antes DataSense) en todas las pantallas, títulos de pestaña, ayuda, PDFs, textos de la IA, automatizaciones (remitente, `User-Agent` de webhooks, `source` del payload) y descripciones del MCP.
- **Logo nuevo**: un hexágono de datos con tres barras crecientes y una línea de tendencia con nodos; el último nodo late suavemente (se desactiva con «reducir movimiento»). Es el mismo dibujo en el favicon (`frontend/favicon.svg`, con fondo oscuro) y en la barra superior de cada página (SVG en línea, clase `q-logo-mark`), y más grande en el inicio de sesión. Estilos: `css/theme.css`, sección «Marca ZENTRA».
- **No cambian** (para no romper datos ni integraciones): el paquete Java `io.datasense`, la clase `DataSenseApplication`, las variables de entorno `DATASENSE_*`, el id `datasense` del servidor MCP en `mcp.json`, las claves `ds.*` del navegador y el valor interno `datasense` de la paleta.
- **Embedding**: el SDK expone `ZENTRA.embed(...)`; `DataSense.embed(...)` sigue funcionando como alias para los tableros ya incrustados.

## Modo oscuro: gráficos e indicadores legibles
- **Etiquetas de valor** de barras y líneas: el color se lee del tema en cada pintado (`#e2e8f0` en oscuro, `#334155` en claro) y llevan un halo del color del fondo para leerse sobre líneas y rejilla. Al cambiar de tema se repintan solas (`js/hoja-render.js`, `valueLabelsPlugin`).
- **Menos etiquetas cuando no caben**: se mide el ancho real de la etiqueta más larga (p. ej. «$ 9.522,5 M»); si no cabe entre puntos, solo se rotulan el máximo, el mínimo y el último.
- **KPIs**: el color elegido se pasa como `--kpi-c`; en oscuro se aclara mezclándolo con blanco (`color-mix`), así conserva el tono y queda con contraste ≈ 10:1. Comparación ▲ verde claro / ▼ rosa claro.
- **Tablas**: la fila «Totales», la fila seleccionada y el resaltado al pasar el cursor tenían fondos claros fijos; en oscuro usan las superficies del tema.
- Estilos en `css/theme.css`, sección «Modo oscuro · indicadores y tablas de la hoja».
