# 5. La carga de datos

La **carga de datos** es el script que le dice a PROTHEO **qué tablas cargar**. Si usas el selector de datos o
subes archivos, PROTHEO lo escribe por ti. No tienes que programar, pero conviene saber dónde está y qué hace cada botón.

Ábrela en **Datos → Carga de datos**.

## La pantalla

- **Arriba**: el nombre «Carga de datos · *pestaña activa*» y los botones **Historial**, **Ver una vista previa de los datos**,
  **Guardar script**, **⛁ Fuentes** y **▶ Ejecutar script**.
- **Centro**: las **pestañas** y el editor con el código (con números de línea). Una etiqueta te dice si el script está
  **auto-generado**, **editado** o **editado (sin guardar)**.
- **Historial**: el registro completo de cada ejecución (botón «↻ Historial» de la barra). Los datos que quedaron se revisan en **Preparar datos**.
- **Comentarios**: siempre con `--` (botón `--` o Ctrl+/). Al descomentar también se quitan los `//` antiguos.
- **DataFiles → Crear cápsula**: abre el asistente de nueva cápsula para guardar una tabla preparada y reutilizarla en cualquier app.
- **A la derecha**: el panel **Fuentes** con las conexiones.

## Las pestañas del script

Un script largo se ordena en pestañas, por ejemplo una para traer los datos, otra para transformarlos y otra para el modelo.

- **+** (al lado de las pestañas): **agrega una pestaña**. Te pide un nombre y la crea al final.
- **×** (en cada pestaña, cuando hay más de una): **elimina la pestaña**. Antes aparece una ventana que dice «¿Está seguro de que
  quiere eliminar la pestaña «…»?» y cuántas líneas de código se borrarán. Confirma con **Eliminar** o desiste con **Cancelar**.
- Cada pestaña es una **sección** con su propio texto, como en Qlik: al elegir una, el editor muestra **solo** el código de esa
  pestaña. Lo que escribes se une al resto del script al guardar o ejecutar; las otras pestañas no cambian.
- Cada tabla o cada hoja de Excel que cargas crea **una pestaña nueva** con su propio bloque `CREATE TABLE … read_file(…)`,
  sin tocar las que ya existen.
- La primera pestaña se llama **Main** (o la que traiga el script) y no desaparece al agregar otras.

> Eliminar o agregar una pestaña **no se guarda solo**: pulsa **Guardar script** para conservar el cambio.

Si eliminas la pestaña de una tabla (o vacías el script), esa tabla **sale del modelo la próxima vez que ejecutes el
script**, como en Qlik: el modelo tiene solo lo que el script carga. PROTHEO te avisa al eliminar la pestaña, al guardar y
antes de ejecutar, y en **Tablas y campos** muestra las tablas pendientes con el botón **Retirar del modelo**. Sus datos
quedan en un respaldo del servidor y la sección se puede recuperar desde el historial de versiones.

## Guardar y ejecutar

- **Guardar script**: guarda el texto. Cada cambio queda en el historial de versiones, así que puedes volver atrás.
- **▶ Ejecutar script**: ejecuta el script y reconstruye el modelo: trae las tablas, aplica las transformaciones y calcula las
  relaciones. Aparece la ventana **Cargando tus datos** con el avance, y al terminar un resumen de tablas, filas y campos con
  accesos a **Ver tablas y campos** y **Modelado de datos**.
- Si una tabla vino de una conexión, la ejecución **la vuelve a traer de la fuente**. Si es una tabla **Big data**, la recarga
  corre en segundo plano.
- **Ver una vista previa de los datos**: muestra las tablas resultantes sin volver a ejecutar.
- **↻ Historial**: lista de las ejecuciones de esta sesión (cuándo, y si salió bien o con error).

## Escribir a mano (opcional)

El script se escribe en **SQL**: una instrucción `CREATE TABLE nombre AS SELECT … FROM …` por tabla. Si tu app tiene un script
en la **sintaxis anterior** (estilo Qlik), verás una etiqueta «Sintaxis anterior» y el botón **Convertir a SQL**, que lo traduce
sin cambiar el resultado; revísalo y guárdalo.

Algunos trucos:

- `--` al inicio de una línea la **comenta**: un campo comentado en una tabla de una conexión **no se carga**.
- `Ctrl` + `/` comenta o descomenta las líneas seleccionadas.
- `Ctrl` + `F` busca en todo el entorno: script, tablas, campos, notas, hojas y conexiones.

## Panel Fuentes

Con **⛁ Fuentes** abres y cierras el panel. Contiene **Insertar plantilla**, **+ Crear conexión**, el buscador y la lista
**Conexiones realizadas**. Cada conexión tiene sus iconos para **seleccionar y cargar datos** y para **eliminarla** (solo si es
tuya).
