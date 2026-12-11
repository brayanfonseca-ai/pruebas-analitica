# 6. El modelo de datos

Después de cargar datos, PROTHEO arma un **modelo**: el conjunto de tablas y la forma en que se conectan. Entenderlo evita
sorpresas en los gráficos.

## Tablas y campos

Abre **Datos → Tablas y campos**.

- Ves cada tabla cargada con su número de filas, sus **campos** (columnas) y una **vista previa**.
- Para cada campo puedes **renombrarlo**, **cambiar su tipo** (Texto, Número o Fecha) y **ocultarlo**. Pulsa **Aplicar cambios**
  para guardar. Los datos de origen **no se borran**: es solo la forma en que se muestran.
- Si PROTHEO adivinó mal un tipo (por ejemplo, un número que quedó como texto), cámbialo aquí.
- Si cargaste una tabla con **Big data**, la vista previa y el perfil de campos se calculan sobre una **muestra de 20.000 filas**;
  los gráficos usan todas las filas.

## Mapa de relaciones

Abre **Datos → Mapa de relaciones**. Verás cada tabla como una caja con sus campos y **líneas** entre las tablas que se conectan.

La regla es simple: **dos tablas se conectan automáticamente cuando tienen un campo con el mismo nombre**. Por ejemplo, si
«Ventas» y «Clientes» tienen ambas el campo «ID Cliente», quedan unidas por él. Gracias a eso, cuando seleccionas un cliente en un
gráfico, también se filtran sus ventas.

Usa el zoom para acercar o alejar el mapa.

### Aviso de llave sintética

Si dos tablas comparten **más de un** campo con el mismo nombre, PROTHEO lo marca como una **llave sintética**. No es un error
grave, pero puede dar resultados confusos. La solución casi siempre es **renombrar** uno de los campos repetidos (en **Tablas y
campos**) para que solo quede uno en común, o combinarlos en uno solo en el script.

## Capa de negocio

**Datos → Capa de negocio** (el modelo lógico) te deja **describir** el modelo: qué campos son dimensiones o medidas, cómo se
agrupan, qué jerarquías hay (por ejemplo Región › País › Ciudad) y los periodos de calendario. El asistente la usa para entender
mejor tus datos. Es opcional.

## Notas para agente

En **Notas para agente** (botón de 9 puntos) escribes qué significa cada columna y con qué se cruza. Esas notas las leen el
asistente de IA y los agentes para responder mejor.
