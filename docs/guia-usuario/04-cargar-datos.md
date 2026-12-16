# 4. Cargar datos

Hay dos caminos: subir un **archivo** o usar una **conexión** a una fuente externa (por ejemplo Amazon Athena o S3). Los dos
empiezan en **Datos → Carga de datos**.

## Opción A: subir un archivo (Excel o CSV)

1. En **Carga de datos**, pulsa **⛁ Fuentes** (arriba a la derecha) para abrir el panel de fuentes.
2. En **DataFiles**, pulsa el icono **▦** (*Seleccionar datos*). Se abre la ventana **Seleccionar archivo**.
3. Arrastra el archivo a la zona punteada o haz clic para elegirlo (Excel `.xlsx`, `.xlsm`, `.xlsb`, `.xls` o texto `.csv`, `.tsv`, `.txt`; hasta 1 GB por archivo, `.xls` hasta 50 MB). Si es un libro de Excel se abre una ventana con **todas sus hojas** (nombre, filas, columnas y una vista previa): marca las que quieres cargar, revisa el nombre de cada tabla y, si hace falta, la **fila de encabezados** de cada hoja (también con clic en una fila de la vista previa), y pulsa **Confirmar carga**. Cada hoja marcada queda como una tabla separada y con su propia pestaña en el script. Las macros de un `.xlsm` o `.xlsb` no se ejecutan: solo se leen los valores. Un archivo grande puede tardar varios minutos; se procesa uno a la vez.
4. Verás «Cargada: nombre (N filas, M columnas)». Pulsa **▶ Ejecutar script** para que el modelo se arme.

Si el nombre de una tabla ya existe en la app, la ventana de hojas lo marca en rojo y no deja confirmar hasta que lo cambies.

## Opción B: usar una conexión

Una **conexión** guarda cómo llegar a una fuente (servidor, base, credenciales). Es **tuya y privada**: solo la ves tú y las
personas con quienes la compartas.

### Crear una conexión

1. En **⛁ Fuentes**, pulsa **+ Crear conexión** (o ve a **Crear → Conexión de datos**).
2. Elige el conector de la lista (Amazon S3, Amazon Athena, PostgreSQL, MySQL, SQL Server, Oracle, archivo web, API REST…).
3. Llena los campos y pulsa **Probar conexión**. La prueba es real: si algo está mal, verás el mensaje del servidor.
4. Pulsa **Crear**. La conexión aparece en **Conexiones realizadas** y se abre el selector de datos.

Para administrarlas (editar, compartir, eliminar) abre **Conexiones** desde el botón de 9 puntos.

### El selector de datos

En **Conexiones realizadas**, haz clic en una conexión: se abre la ventana **Seleccionar datos**. Es parecida a Power Query de
Excel.

**A la izquierda, el explorador**: la base de datos (en Athena) y la lista de tablas o archivos, con buscador. Marca la
**casilla** de cada tabla que quieras traer (puedes marcar varias; «Todas las visibles» / «Ninguna»). Un clic en el nombre
muestra su vista previa.

**Arriba, qué traer**:

| Campo | Qué hace |
|---|---|
| **Tabla** / **Archivo** | La tabla elegida (también puedes escribir su nombre) |
| **Extracción** | Cuántas filas traer (ver abajo) |
| **Cantidad de filas** | El número de filas para *Parcial* y *Muestra aleatoria* |
| **Consulta SQL propia** | Opcional: una consulta que reemplaza la tabla elegida (para traer un periodo o datos ya agrupados) |

**Los modos de Extracción**:

| Modo | Para qué sirve |
|---|---|
| **Todo (sin límite)** | Trae todas las filas, hasta un máximo de **200.000**. Si la tabla es más grande, te avisa antes de descargar |
| **Parcial (primeras N filas)** | Las primeras N filas. Es el modo por defecto en bases de datos |
| **Muestra aleatoria (N filas)** | N filas al azar |
| **Big data: toda la tabla por segmentos (sin límite)** | Solo en Amazon Athena. Para tablas de millones de filas (ver más abajo) |
| **Consulta directa** | Solo en Amazon Athena. No descarga filas: cada gráfico consulta Athena (con caché) |

**Vista previa**: un clic en el nombre de una tabla o **Validar extracción** trae una muestra real de 50 filas **sin
cargarlas**, para ver que la tabla existe y tiene lo esperado. Si la fuente da un error (por ejemplo «TABLE_NOT_FOUND»), lo
verás tal cual. Esta ventana solo carga: no cambia tipos, nombres ni valores (eso será de **Preparar datos**).

**Para terminar**, abajo a la derecha: **Confirmar carga** trae cada tabla marcada con el modo elegido (una detrás de otra) y
añade **una pestaña de script por tabla** al final, sin tocar las que ya tienes. Si una tabla ya tiene un bloque en el
script, PROTHEO pregunta si reemplazar solo ese bloque, añadir otra pestaña o no tocar el script. **Cancelar** cierra sin
cargar.

Cuando ejecutas el script, las tablas que vienen de una conexión se vuelven a traer con los mismos parámetros.

## Cuando la tabla es enorme: Big data (solo Athena)

Si al cargar ves el mensaje **«La carga no se completó · máximo 200.000 filas»**, la tabla es demasiado grande para una carga
normal. En Athena tienes una salida: **Big data**.

### Cómo se usa

1. Abre la conexión de Athena, elige la base y la tabla.
2. En **Extracción**, elige **Big data: toda la tabla por segmentos (sin límite)**. La *Cantidad de filas* se desactiva.
3. Pulsa **Validar extracción** (muestra una página de unas 1.000 filas para revisar las columnas).
4. Pulsa **Cargar datos**.

Abajo se lee: «Se cargará: toda la tabla, por segmentos y en segundo plano».

> Si necesitas acotar los datos (un periodo, unas columnas), escribe una **Consulta SQL propia** antes de cargar.

### Qué muestra la ventana de progreso

Se abre la ventana **Cargando tus datos** con un recorrido (Preparar → Conectar → Traer datos → Modelo listo) y una línea de
estado que se actualiza cada pocos segundos:

1. «En cola…»: otra carga big data está corriendo. Solo se hace **una a la vez**.
2. «Athena está exportando la tabla en segmentos Parquet…»: Athena prepara los datos. Puede tardar minutos.
3. «Descargando segmentos: 12 de 40 · 850 MB»: el servidor baja los archivos. Es la parte más larga.
4. «Contando filas y preparando la muestra…»: último paso.
5. Al terminar: **«Tus datos están listos»** con una tarjeta de la tabla (filas y campos) y el mensaje «Tabla X cargada completa:
   N filas en M segmentos».

**Puedes cerrar la ventana**: la carga **sigue en segundo plano** y la tabla aparece al terminar. Si falla, verás **«La carga no
se completó»** con el motivo; los datos anteriores se conservan.

### Qué cambia al usar Big data

- Los **gráficos, indicadores y valores de los filtros** se calculan sobre **todas las filas**.
- Las vistas que miran fila por fila (la vista previa de la tabla, el perfil de campos, el modelo, los modelos de ML) usan una
  **muestra de 20.000 filas**.
- Las medidas compuestas (por ejemplo, un cociente entre dos conteos) y las consultas que cruzan varias tablas también usan la
  muestra, no todas las filas.
- Cada vez que ejecutas el script, la tabla grande se **vuelve a cargar en segundo plano**.
- Necesitas **al menos 2 GB libres** en el disco del servidor; si no, la carga avisa y no empieza. Pregunta a quien administra el
  servidor antes de cargar tablas muy grandes.

## Después de cargar

Abre **Datos → Tablas y campos** para ver las tablas con sus columnas y una vista previa, y **Datos → Modelado de datos** para
ver cómo se conectan (capítulo 6).
