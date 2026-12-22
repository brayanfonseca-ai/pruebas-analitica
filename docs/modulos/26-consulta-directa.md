# Consulta directa (Athena sin almacenar datos)

Documento de diseño y guía del modo de carga **Consulta directa** para conexiones Amazon Athena. Se elige en el asistente de carga junto a Parcial, Muestra y Big data.

## Decisión

Al cargar una tabla en este modo **no se descarga ninguna fila**. PROTHEO guarda solo el esquema (campos, tipos, claves de partición) y una muestra mínima para la vista previa. Cada objeto de la hoja (KPI, barras, línea, tabla, tabla dinámica, panel de filtrado…) traduce su consulta a SQL de agregación (`GROUP BY`, `SUM/COUNT/COUNT DISTINCT/AVG/MIN/MAX`, `WHERE` con las selecciones), la ejecuta en Athena y recibe solo el resultado agregado. El resto del sistema (frontend, MCP) usa los mismos endpoints `POST /query` y `POST /fields/values`; la tabla marcada como directa se resuelve en el servidor.

Para contener el coste y la carga del servidor:

| Mecanismo | Qué hace | Ajuste |
|---|---|---|
| Caché en memoria (LRU) | Clave = conexión + SQL normalizado (las selecciones van dentro del SQL, ordenadas). Un acierto no llega a Athena. | `DATASENSE_DIRECT_CACHE_TTL` (s, 300), `DATASENSE_DIRECT_CACHE_MB` (32) |
| Caché negativa | Un error por límite de bytes se recuerda 60 s: Athena cobra los bytes de una consulta cancelada, no se repite. | fijo |
| Deduplicación | N peticiones idénticas simultáneas (varios objetos, varios usuarios) comparten una sola consulta. | siempre activa |
| Cola de concurrencia | Máximo de consultas simultáneas por conexión; el resto espera su turno. | `DATASENSE_DIRECT_CONCURRENCY` (3) |
| Tiempo máximo | Pasado el plazo se cancela la consulta en Athena (`StopQueryExecution`). | `DATASENSE_DIRECT_TIMEOUT` (s, 60) |
| Tope de filas | Una consulta devuelve como máximo N grupos (tabla de detalle); si se corta, el objeto lo indica. | `DATASENSE_DIRECT_MAX_ROWS` (5000) |
| Poda de particiones | Una selección sobre una clave de partición va en el `WHERE` con el tipo nativo (sin `CAST`), para que Athena lea solo esa partición. Si una consulta no filtra por partición, el objeto avisa. | automático |
| Reutilización de resultados de Athena | `ResultReuseConfiguration` con edad máxima configurable; cubre el caso de reinicio del servidor o de varias instancias. | `DATASENSE_DIRECT_REUSE_MIN` (60; 0 = apagado) |
| Una sola pasada para dos dimensiones | La tabla dinámica usa `GROUPING SETS`: celdas y totales en una consulta. | automático |
| Tabla simple con varias dimensiones | `DirectSql.chain`: `GROUP BY` de todas las dimensiones (una fila por combinación) en una consulta, con la misma caché, cola y tope de filas; devuelve `dimension_labels[k][fila]` como el motor en memoria. Sin medidas equivale a `SELECT DISTINCT`. Pasado el tope se corta y se avisa (`warning` y aviso de la consulta). | automático |
| Valores de campo | `SELECT DISTINCT` con `LIMIT` y búsqueda `LIKE`; una sola consulta por campo (sin la de «excluidos»). | `limit`, `search` |

## Alternativas comparadas

| Producto | Cómo lo hace | Qué tomamos / qué no |
|---|---|---|
| **Qlik Sense, Direct Query** ([límites](https://help.qlik.com/en-US/cloud-services/Subsystems/Hub/Content/Sense_Hub/DirectQuery/limitations-direct-query.htm), [sentencia `DIRECT QUERY`](https://help.qlik.com/en-US/sense/November2025/Subsystems/Hub/Content/Sense_Hub/Scripting/ScriptRegularStatements/direct-query.htm)) | Cada objeto genera SQL de agregación contra la base. Las agregaciones no se limitan; las consultas de filas llevan `LIMIT n` (tabla hasta 100 000). Una sola base. Sin modelo asociativo verde/blanco/gris: los datos se filtran, no se seleccionan. El panel de filtros no muestra excluidos en gris ni permite ordenar. Sin extensiones ni búsqueda difusa. Caché solo si se activa. | Tomamos el modelo completo: SQL de agregación por objeto, `LIMIT` en filas, filtrado en vez de selección asociativa, una tabla/base por consulta, aviso de lo no soportado. |
| **Power BI, DirectQuery** ([guía del modelo](https://learn.microsoft.com/en-us/power-bi/guidance/directquery-model-guidance), [cuándo usarlo](https://learn.microsoft.com/en-us/power-bi/connect-data/desktop-directquery-about), [agregaciones](https://learn.microsoft.com/hi-in/power-bi/transform-model/aggregations-advanced), [modos de almacenamiento](https://learn.microsoft.com/en-us/power-bi/transform-model/desktop-storage-mode)) | Una consulta por visual contra el origen; el rendimiento depende del origen. Modo **Dual** (tabla importada y en vivo según el visual), **tablas de agregaciones** (resumen en memoria que responde antes de ir al origen) y **reducción de consultas** (los filtros se aplican con un botón, no a cada clic). | Tomamos la idea de caché de resultados y de no repetir consultas. **Agregaciones y Dual no se implementan** en esta versión: exigirían modelar tablas resumen y mantenerlas; con 3 proyectos piloto no compensa. Queda como evolución (ver «Limitaciones»). |
| **Tableau, conexión en vivo vs extracto** ([live o extract](https://help.tableau.com/current/pro/desktop/en-us/perf_extracts.htm), [caché y frescura](https://help.tableau.com/current/server/en-gb/data_freshness_policy.htm)) | En vivo = consulta al origen; extracto = copia comprimida. El servidor cachea resultados de consulta y permite fijar una política de frescura. | Tomamos la caché con TTL configurable y el botón de refrescar. El «extracto» es el modo Big data que ya existe. |
| **Athena** ([reutilizar resultados](https://docs.aws.amazon.com/athena/latest/ug/reusing-query-results.html), [precios](https://aws.amazon.com/athena/pricing/), [límites por consulta del workgroup](https://docs.aws.amazon.com/athena/latest/ug/workgroups-setting-control-limits-cloudwatch.html), [partition projection](https://docs.aws.amazon.com/athena/latest/ug/partition-projection.html)) | 5 USD por TB escaneado, redondeo a 1 MB y mínimo de 10 MB por consulta; las consultas fallidas no se cobran, las canceladas sí. El límite de bytes por consulta del workgroup cancela la consulta que lo supera. | Reutilización de resultados se pide por consulta (hasta 7 días). Solo funciona dentro del mismo workgroup y si la petición no sustituye la ubicación de salida del workgroup. |

Alternativas descartadas para esta etapa:

1. **Todo con Big data (extracto Parquet en el servidor).** Es el modo ya existente. Con un servidor de 3,8 GB de RAM y ~9 GB libres de disco, una tabla de decenas de GB no cabe, y cada recarga cuesta un `UNLOAD` completo. Sigue siendo mejor para tablas pequeñas o medianas consultadas muchas veces.
2. **Tablas de agregaciones y modo Dual.** Mejor latencia y menor coste, pero requieren diseñar y refrescar resúmenes. Se dejan para una fase siguiente.
3. **Consultas sin caché.** Cada clic de cada usuario pagaría un escaneo. Descartado.

## Cuándo elegir cada modo

| Modo | Filas en PROTHEO | Frescura | Coste Athena | Disco/RAM del servidor | Asociación entre tablas |
|---|---|---|---|---|---|
| Parcial / Muestra | primeras N / N al azar (máx. 200 000) | la de la carga | una consulta por carga | RAM (CSV en memoria) | sí |
| Big data | todas, en Parquet local | la de la carga | un `UNLOAD` por carga | disco (tabla completa) | solo dentro de la tabla |
| **Consulta directa** | ninguna (esquema y muestra) | del momento (con caché, 5 min) | una consulta por objeto y selección nueva | solo la caché (≤ 32 MB) | **no** |

## Estimación de coste (Athena)

Fórmula: `coste = bytes escaneados × 5 USD / 1 TB`, con mínimo de 10 MB por consulta (≈ 0,00005 USD).

Los bytes escaneados dependen de las **columnas leídas** (Parquet es columnar) y de las **particiones** que sobreviven al `WHERE`. Una agregación toca solo las columnas del gráfico.

Ejemplo de referencia: tabla de 1 M de filas, 30 columnas, ~150 MB en Parquet; un gráfico lee 3 columnas ≈ 15 MB → 0,000075 USD por consulta.

| Escenario (3 proyectos) | Consultas/día | Con caché y deduplicación (≈ 65 % menos) | Bytes por consulta | Coste mensual aprox. |
|---|---|---|---|---|
| Piloto ligero: 3 proyectos × 10 sesiones × 40 consultas | 1 200 | 420 a Athena | 15 MB | ≈ 0,1 USD |
| Uso intenso: 3 × 30 sesiones × 80 consultas | 7 200 | 2 500 a Athena | 15 MB | ≈ 0,6 USD |
| Tabla de 20 GB sin particionar (cada consulta lee 2 GB) | 1 200 | 420 | 2 GB | ≈ 126 USD |
| La misma tabla con partición por año/mes y selección de un mes | 1 200 | 420 | ≈ 170 MB | ≈ 11 USD |

Son cálculos con supuestos, no mediciones en Athena. Lo que decide el coste es el tamaño por consulta: **particionar y seleccionar por partición** pesa más que cualquier caché. Con el límite de bytes del workgroup «Vigía», una consulta que lo supera se cancela (se cobra lo escaneado) y PROTHEO muestra el mensaje y no la repite durante 60 s.

## Carga del servidor (EC2 de 3,8 GB para 3 proyectos)

- **Disco:** cero por tabla. Solo `meta.json` (pocos KB) y la muestra de la vista previa.
- **RAM:** caché acotada (32 MB por defecto) más el resultado de cada consulta en vuelo (agregados de hasta 5 000 grupos, cientos de KB). Sin DuckDB ni Parquet en este camino.
- **CPU:** casi nula; el hilo de la petición espera a Athena (sondeo con espera creciente, 0,3 → 2 s). La cola limita a 3 consultas simultáneas por conexión, de modo que 3 proyectos nunca ocupan más de 3 hilos esperando por conexión.
- **Red:** respuestas de KB.
- Una carga Big data de una tabla grande exige ≥ 2 GB libres y descarga todo; la consulta directa no.

## Qué no soporta (como Qlik) y cómo se muestra

- **Asociación entre tablas:** una consulta que mezcla campos de una tabla directa con campos de otra tabla responde con un error claro («la consulta directa no asocia tablas»). Las selecciones sobre campos de otras tablas no se aplican a un objeto directo y el objeto lo avisa.
- **Estados asociativos:** el panel de filtrado solo distingue seleccionado y posible; no hay «excluido» en gris.
- **Dimensiones calculadas y medidas con funciones** que no sean aritmética entre agregaciones: se rechazan con un mensaje.
- **Diagrama de caja y de distribución:** necesitan filas, no agregados. Se rechazan.
- **Transformar (pasos del asistente):** no se aplican; para filtrar o renombrar usa una consulta SQL propia.
- **Tablas:** el detalle se corta en `DATASENSE_DIRECT_MAX_ROWS` grupos y el objeto lo indica. La **Tabla simple** admite varias dimensiones encadenadas (columnas) y puede no tener medida (combinaciones distintas); todas las dimensiones deben ser de la misma tabla directa, si no responde el aviso «la consulta directa no asocia tablas» en vez de quitar columnas.

## Script

La tabla queda marcada con la línea previa al bloque, igual que `#bigdata`:

```sql
LIB CONNECT TO 'Athena';

-- #directquery Consulta directa: no se descargan filas; cada objeto consulta Athena.
[ventas]:
LOAD *;
SQL SELECT * FROM "analitica"."ventas";
```

Al ejecutar el script, una tabla marcada se **vuelve a registrar** (se actualiza el esquema); nunca descarga filas.

**Tabla nueva desde el script**: un bloque `USE CONNECTION 'Athena'; -- #directquery` + `CREATE TABLE otra AS SELECT …, CASE WHEN … AS riesgo FROM (…) AS origen;`
que aún no existe en el modelo se registra en consulta directa al ejecutar, con el SELECT completo de la sentencia como
consulta (`DirectLoadService.register` con `query`; el `FROM` del esquema queda `(SELECT …) AS "t"`). Con una consulta no se
detectan claves de partición: para la poda, mejor una tabla registrada desde Conexiones realizadas. Lo mismo con
`-- #bigdata` (carga completa por segmentos con esa consulta). Preparar datos sigue en el modo anterior para estas tablas: su
consulta va entera al origen y reescribirla desde los pasos no es viable sin cambiar el coste en Athena.

**Simulador**: con `DATASENSE_DIRECT_SIMULATOR` activo, también la carga big data de Athena (UNLOAD) se simula: DuckDB
exporta el mismo SQL a un segmento Parquet (`LocalDirectRunner.exportParquet`).

## API

| Ruta | Uso |
|---|---|
| `POST /apps/{appId}/connections/{connId}/load` con `mode: "direct"` | Registra la tabla en modo directo (esquema, particiones y muestra de 100 filas). |
| `POST /apps/{appId}/query`, `/fields/values` | Sin cambios de contrato. En tablas directas la respuesta trae `direct` con `engine`, `cache`, `ms`, `bytes_scanned`, `reused`, `truncated`, `partition_warning`, `warnings`. `/fields/values` admite además `search` y `limit`. |
| `GET /apps/{appId}/direct/stats` | Aciertos de caché, consultas ejecutadas, deduplicadas, bytes escaneados, cola. |
| `DELETE /apps/{appId}/direct/cache` | Vacía la caché (forzar datos nuevos). |

## Verificación y límites de lo probado

Tabla de prueba: 1 000 008 filas en 24 particiones `year=/month=` (CSV, ~63 MB). Resultados contra la verdad calculada leyendo los archivos: KPI, barras, selecciones con poda de partición, `COUNT(DISTINCT)`, `FILTER (WHERE …)`, `ROUND` y la tabla dinámica (`GROUPING SETS`) coinciden. Hoja de 8 objetos: 11 consultas al abrirla, con 3 simultáneas como máximo; quitar y volver a poner el mismo filtro: 0 consultas nuevas y 22 aciertos de caché; 10 peticiones idénticas a la vez: 1 ejecución. Con un límite simulado de 3,5 MB el gráfico sin filtro de partición muestra el mensaje del workgroup y, al seleccionar un año, se dibuja.

No hay credenciales de Athena. Las pruebas de punta a punta usan un **sustituto con DuckDB** detrás de la misma interfaz (`DirectRunner`), activado con `DATASENSE_DIRECT_SIMULATOR=<carpeta>` (apagado por defecto). Prueba el traductor SQL, la caché, la deduplicación, la cola, el tope de filas, la poda de particiones y el mensaje de límite de bytes (simulado). **No prueba** el cliente real: autenticación, `ResultReuseConfiguration`, `StopQueryExecution`, ni el texto exacto que Athena devuelve al superar el límite del workgroup. Eso falta por ejecutar contra el workgroup «Vigía».
