# 4. Cargar datos

Hay dos caminos: subir un **archivo** o usar una **conexión** a una fuente externa (por ejemplo Amazon Athena o S3). Los dos
empiezan en **Datos → Script de datos**.

## Opción A: subir un archivo (Excel o CSV)

1. En **Script de datos**, pulsa **⛁ Fuentes** (arriba a la derecha) para abrir el panel de fuentes.
2. En **DataFiles**, pulsa el icono **▦** (*Seleccionar datos*). Se abre la ventana **Seleccionar archivo**.
3. Arrastra el archivo a la zona punteada o haz clic para elegirlo (`.xlsx`, `.xls` o `.csv`, hasta 50 MB).
4. Verás «Cargada: nombre (N filas, M columnas)». Pulsa **▶ Ejecutar script** para que el modelo se arme.

Si subes otra vez un archivo con el mismo nombre, la tabla se **reemplaza** (no se duplica).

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

**A la izquierda, el explorador**: la base de datos (en Athena) y la lista de tablas o archivos, con buscador. Haz clic en una
tabla para elegirla.

**Arriba, qué traer**:

| Campo | Qué hace |
|---|---|
| **Tabla** / **Archivo** | La tabla elegida (también puedes escribir su nombre) |
| **Extracción** | Cuántas filas traer (ver abajo) |
| **Cantidad de filas** | El número de filas para *Parcial* y *Muestra aleatoria* |
| **Tabla destino en el modelo** | Cómo se llamará la tabla en tu app (si lo dejas vacío usa el mismo nombre) |
| **Consulta SQL propia** | Opcional: una consulta que reemplaza la tabla elegida (para traer un periodo o datos ya agrupados) |

**Los modos de Extracción**:

| Modo | Para qué sirve |
|---|---|
| **Todo (sin límite)** | Trae todas las filas, hasta un máximo de **200.000**. Si la tabla es más grande, te avisa antes de descargar |
| **Parcial (primeras N filas)** | Las primeras N filas. Es el modo por defecto en bases de datos |
| **Muestra aleatoria (N filas)** | N filas al azar |
| **Big data: toda la tabla por segmentos (sin límite)** | Solo en Amazon Athena. Para tablas de millones de filas (ver más abajo) |

**Validar extracción**: pulsa este botón antes de cargar. Trae una muestra real de 50 filas **sin cargarlas** y te dice si la
tabla existe y si el resultado es el esperado. Si la fuente da un error (por ejemplo «TABLE_NOT_FOUND»), lo verás tal cual.

**Las cuatro pestañas de trabajo**:

- **Vista previa**: la muestra ya transformada. En el encabezado de cada columna puedes **incluirla o quitarla** (casilla),
  **renombrarla** y elegir su **tipo** (Automático, Texto, Entero, Decimal, Fecha).
- **Transformar**: limpieza columna por columna (recortar espacios, MAYÚSCULAS, minúsculas, qué hacer con los vacíos),
  **columnas calculadas** (por ejemplo `[Altas] - [Bajas]`), **filtro de filas** y **quitar duplicados**. Los **Pasos** aplicados
  se ven arriba y cada uno se deshace con ✕.
- **Ver script**: el código que se añadirá a tu script, generado por lo que elegiste.
- **Editar script**: si sabes SQL, modifícalo a mano y pulsa **Aplicar script**; el asistente visual se actualiza.

**Para terminar**, abajo a la derecha:

- **Cargar datos**: trae los datos con lo elegido y deja el código en el script. Está deshabilitado hasta que valides la extracción.
- **Insertar script**: solo agrega el bloque al script, sin traer datos todavía.
- **Cancelar**.

Si vuelves a cargar la misma tabla, la **reemplaza**. Y cuando ejecutas el script, las tablas que vienen de una conexión se
vuelven a traer con los mismos parámetros.

## Cuando la tabla es enorme: Big data (solo Athena)

Si al cargar ves el mensaje **«La carga no se completó · máximo 200.000 filas»**, la tabla es demasiado grande para una carga
normal. En Athena tienes una salida: **Big data**.

### Cómo se usa

1. Abre la conexión de Athena, elige la base y la tabla.
2. En **Extracción**, elige **Big data: toda la tabla por segmentos (sin límite)**. La *Cantidad de filas* se desactiva.
3. Pulsa **Validar extracción** (muestra una página de unas 1.000 filas para revisar las columnas).
4. Pulsa **Cargar datos**.

Abajo se lee: «Se cargará: toda la tabla, por segmentos y en segundo plano».

> Los pasos de **Transformar** (columnas calculadas, filtros…) **no se aplican** en Big data. Si necesitas acotar los datos, escribe
> una **Consulta SQL propia** antes de cargar.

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

Abre **Datos → Tablas y campos** para ver las tablas con sus columnas y una vista previa, y **Datos → Mapa de relaciones** para
ver cómo se conectan (capítulo 6).
