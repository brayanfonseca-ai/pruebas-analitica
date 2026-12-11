# 12. Cápsulas

Una **cápsula** es una **tabla ya preparada** que guardas una vez, comprimida y con versiones, para que **cualquier app la use**
sin volver a la fuente de datos. Piensa en ella como un «archivo de datos oficial» y reutilizable.

**Para qué sirve**: si cinco apps necesitan la misma tabla de clientes, en lugar de extraerla cinco veces de la base de datos, la
conviertes en cápsula y las cinco la usan. Cuando la cápsula se actualiza, las apps reciben los datos nuevos.

Abre **Cápsulas** desde el botón de 9 puntos.

## Crear una cápsula

Con **Nueva cápsula** puedes empezar de tres maneras:

- **Desde una tabla de una app**: se guarda como se ve en la app (con sus renombres y columnas ocultas).
- **Desde un archivo** CSV o Excel.
- **Desde una conexión** (Athena, una base de datos SQL, S3…): se extrae sin pasar por una app. Usa **Validar extracción** para ver
  una vista previa antes de crearla.

Ponle un nombre único y, si quieres, descripción y etiquetas. Es **privada** por defecto.

> Una extracción desde una conexión tiene el mismo máximo de **200.000 filas** que una carga normal. Si necesitas más, filtra un
> periodo o trae los datos agrupados.

## Usar una cápsula en una app

En la cápsula, pulsa **Usar en app** y elige la app. Se crea una tabla alimentada por la cápsula. En el script aparece como
`LOAD * FROM [capsule://Nombre];` y **cada vez que se recarga la app, trae la versión más reciente**.

## Actualizar y versiones

- **Actualizar** publica una versión nueva con los datos actuales de su origen. Si viene de una conexión, vuelve a extraer con los
  mismos parámetros. Puedes llevar la versión nueva a todas las apps que la usan.
- Se conservan las **10 últimas versiones**. **Restaurar** vuelve a una anterior **sin perder nada** (crea una versión nueva).

## Compartir

Solo el dueño la comparte:

- con **personas**, con permiso de *ver y usar* o de *editar* (publicar versiones);
- o con **toda la organización**.

La pestaña **Acceso** muestra quién puede verla y por qué.

## Analizar sin cargar

La pestaña **Analizar** suma, promedia, cuenta y agrupa los datos de la cápsula **sin cargarla en una app**.

## Más usos

- **Machine Learning**: un experimento puede entrenar directamente sobre una cápsula (capítulo 14).
- **Agentes**: el agente «Analista de cápsulas» la describe, filtra y agrupa con cifras calculadas (capítulo 15).
- **Automatizaciones**: hay nodos para actualizar, leer y analizar cápsulas, y un disparador «Al actualizarse una cápsula»
  (capítulo 13).
