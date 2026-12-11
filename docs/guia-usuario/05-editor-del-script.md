# 5. El script de datos

El **script de datos** es el texto que le dice a PROTHEO **qué tablas cargar y cómo prepararlas**. Si usas el selector de datos o
subes archivos, PROTHEO lo escribe por ti. No tienes que programar, pero conviene saber dónde está y qué hace cada botón.

Ábrelo en **Datos → Script de datos**.

## La pantalla

- **Arriba**: el nombre «Script de datos · *pestaña activa*» y los botones **Historial**, **Ver una vista previa de los datos**,
  **Guardar script**, **⛁ Fuentes** y **▶ Ejecutar script**.
- **Centro**: las **pestañas** y el editor con el código (con números de línea). Una etiqueta te dice si el script está
  **auto-generado**, **editado** o **editado (sin guardar)**.
- **Abajo**: dos pestañas, **Vista previa** (las tablas que quedaron) y **Resultado** (el registro de la última ejecución).
- **A la derecha**: el panel **Fuentes** con las conexiones.

## Las pestañas del script

Un script largo se ordena en pestañas, por ejemplo una para traer los datos, otra para transformarlos y otra para el modelo.

- **+** (al lado de las pestañas): **agrega una pestaña**. Te pide un nombre y la crea al final.
- **×** (en cada pestaña, cuando hay más de una): **elimina la pestaña**. Antes aparece una ventana que dice «¿Está seguro de que
  quiere eliminar la pestaña «…»?» y cuántas líneas de código se borrarán. Confirma con **Eliminar** o desiste con **Cancelar**.
- Un clic en el nombre de una pestaña te lleva a su código.
- La primera pestaña se llama **Main** y no desaparece al agregar otras.

> Eliminar o agregar una pestaña **no se guarda solo**: pulsa **Guardar script** para conservar el cambio.

## Guardar y ejecutar

- **Guardar script**: guarda el texto. Cada cambio queda en el historial de versiones, así que puedes volver atrás.
- **▶ Ejecutar script**: ejecuta el script y reconstruye el modelo: trae las tablas, aplica las transformaciones y calcula las
  relaciones. Aparece la ventana **Cargando tus datos** con el avance, y al terminar un resumen de tablas, filas y campos con
  accesos a **Ver tablas y campos** y **Mapa de relaciones**.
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
