# Módulo: Modelado de datos (entidad-relación)

Item **Datos → Modelado de datos** (atajo `Alt + Shift + M`). Sustituye al antiguo «Mapa de relaciones»; «Tablas y campos»
sigue aparte. Combina la vista de modelo de Power BI (relaciones explícitas campo A ↔ campo B con cardinalidad) con el motor
asociativo de Qlik (claves sintéticas, tablas de enlace). Como en Qlik, en las apps nuevas las tablas **se asocian solas por
los campos con el mismo nombre** (`auto_associate: true`). La casilla **Asociar por nombre de campo** de la barra lo apaga
(`PUT /settings`): entonces solo se unen por las relaciones que el usuario crea, y las asociaciones automáticas vigentes se
convierten en relaciones explícitas para que el modelo no cambie. Las apps creadas antes siguen apagadas hasta que se encienda.
Una asociación automática que ya cubre una relación explícita por el mismo campo no se duplica.

Referencias de diseño: Power BI [Model view](https://learn.microsoft.com/power-bi/transform-model/desktop-modeling-view) y
[Create and manage relationships](https://learn.microsoft.com/power-bi/transform-model/desktop-create-and-manage-relationships);
Qlik [Associating data in Data manager](https://help.qlik.com/en-US/sense/Subsystems/Hub/Content/Sense_Hub/LoadData/associating-data.htm),
[Synthetic keys](https://help.qlik.com/en-US/sense/Subsystems/Hub/Content/Sense_Hub/Scripting/synthetic-keys.htm) y
[Circular references](https://help.qlik.com/en-US/sense/Subsystems/Hub/Content/Sense_Hub/Scripting/circular-references.htm).

## A nivel de usuario
- Lienzo con una tarjeta por tabla: campos con tipo (Abc / 123 / Fecha), % de unicidad (distintos / filas con valor) y llave
  en las **claves candidatas** (todos los valores distintos y sin vacíos). Los campos que relacionan van primero.
- Tarjetas arrastrables por la cabecera; la posición se guarda. Zoom con `+ / −` y Ctrl + rueda, `⤢` encuadra, **Organizar**
  coloca por profundidad de relación (hechos a la izquierda, dimensiones a la derecha) y guarda.
- **Crear relación**: cada campo tiene un **puerto** (círculo en el borde de la tarjeta). Se hace clic en un campo y se arrastra:
  una línea SVG sigue al cursor y, al soltar sobre un campo de OTRA tabla, se crea la relación (aunque los campos se llamen
  distinto; una clave compuesta se arma con *Crear clave compuesta*). Alternativa: **Nueva relación** (diálogo con tabla/campo A y B
  y vista previa de cardinalidad y coincidencia). Sin relaciones, las tablas son independientes.
- Línea por relación con la cardinalidad en cada extremo (`1` / `*`) y una etiqueta con los campos (recortada al hueco entre
  tarjetas; el texto completo en el tooltip). Colores: relación, tabla de enlace; inactiva en discontinua.
- Clic en una línea (o en el panel **Relaciones**) la **selecciona**: aparece una barra con *Editar* (diálogo: cambiar campos,
  activar/desactivar) y *Borrar*; también Supr borra la seleccionada y Esc la deselecciona.
- Panel **Avisos del modelo**:
  - **Clave sintética** (un par de tablas unido por más de un campo) con *Crear clave compuesta*, *Crear tabla de enlace* y
    *Quitar «campo»* (borra solo esa relación).
  - **Referencia circular** (el grafo de tablas tiene un ciclo) con *Desactivar* cada relación del bucle.
  - **Relación rota** (tabla o campo que ya no existe tras recargar) con *Borrar*.
- **Sugerir relaciones** (botón de la barra, opt-in): el modelo no calcula ni aplica nada solo. Al pulsarlo (GET /suggestions)
  el panel lista candidatas con cardinalidad y % de coincidencia, y cada una se crea solo con *Crear*: campos de **nombre
  distinto** donde un lado es único y ≥ 90 % de los valores del otro están en él (solo entre tablas aún no conectadas, así no
  crea bucles) y campos con el **mismo nombre y tipo** (kind: same_name).
- Sin permiso `data:import` (o app de solo lectura) los botones se ven deshabilitados y no se puede arrastrar para relacionar.
  Con menos de dos tablas, *Nueva relación* y *Tabla de enlace* también se ven deshabilitados; sin tablas, el lienzo muestra
  el estado vacío con el enlace a *Carga de datos*.

## Formato persistido
Tabla `data_model` (`database/prisma/schema.prisma`, modelo `DataModel`; migración `20270105000000_modelado_datos`): una fila
por app, `app_id` + `doc_json`. El documento:

```json
{
  "version": 1,
  "positions": { "ventas": { "x": 40, "y": 40 } },
  "zoom": 1.0,
  "auto_associate": true,
  "relations": [
    { "id": "rel_…", "from_table": "ventas", "from_fields": ["id_prod"], "to_table": "productos", "to_fields": ["codigo"],
      "active": true, "origin": "manual", "created_at": "…" },
    { "id": "rel_…", "from_table": "ventas", "from_fields": ["fecha", "id_prod"],
      "to_table": "Link_ventas_presupuesto", "to_fields": ["%Key_Link_ventas_presupuesto"],
      "active": true, "origin": "link", "link_table": "Link_ventas_presupuesto" },
    { "id": "rel_…", "from_table": "Link_ventas_presupuesto", "from_fields": ["id_prod"], "to_table": "productos",
      "to_fields": ["codigo"], "active": true, "origin": "manual",
      "link_redirect": { "link": "Link_ventas_presupuesto", "side": "from", "table": "ventas" } }
  ],
  "auto_overrides": [
    { "left": "presupuesto", "right": "ventas", "field": "fecha", "state": "deleted", "by_link": "Link_ventas_presupuesto" }
  ],
  "link_tables": [
    { "name": "Link_ventas_presupuesto", "key": "%Key_Link_ventas_presupuesto", "tables": ["ventas", "presupuesto"],
      "fields": ["fecha", "id_prod"], "created_at": "…" }
  ]
}
```

- `origin`: `manual` (explícita), `composite` (clave compuesta, varios campos por lado), `link` (fuente → tabla de enlace; los
  campos de la fuente se unen con `|` y se comparan con la clave `%Key`).
- `auto_overrides`: estado de una asociación automática por nombre (`inactive` o `deleted`; ausente = activa). Su id en la API
  es `auto~TablaMenor~TablaMayor~campo`. `by_link` indica qué tabla de enlace la sustituyó.
- `link_tables` con `materialized: true` (las que se crean hoy): la tabla es real y vive en el script (ver «Llave compuesta y tabla
  de enlace en el script»); guarda `tables`, `fields`, `keys` {hecho: `Pk_Link_<hecho>`}, `script_tab` y `drop_common_fields`.
- `link_tables` sin `materialized` (apps anteriores, solo lectura compatible): solo la definición. Las filas (combinaciones distintas de `fields` en las tablas de origen, primera columna =
  clave `v1|v2|…`) se generan en cada consulta desde los datos actuales (`DataModel.buildLinkTable`), así una recarga no deja
  la tabla desfasada. Al crearla, las asociaciones automáticas de esos campos entre las fuentes (y entre la tabla de enlace y
  las fuentes) quedan `deleted`, y las relaciones fuente → dimensión pasan a salir de la tabla de enlace (su
  `link_redirect` guarda la tabla original; si dos quedan iguales, la repetida se desactiva). Quitar la tabla de enlace
  borra sus relaciones `link_table`, sus `auto_overrides` `by_link` y devuelve cada `link_redirect` a su tabla.

### Llave compuesta y tabla de enlace en el script (como Qlik)
- **Llave compuesta** (`POST /composite-key`): añade al script la pestaña `-- #pestaña Llave_<A>_<B>` con
  `CREATE OR REPLACE TABLE A AS SELECT *, COALESCE(CAST(f1 AS VARCHAR), '') || '|' || … AS "%Key_<A>_<B>" FROM A;` (y lo mismo
  para B), reconstruye las dos tablas (`ScriptController.buildScriptTables`) y guarda una versión del script. Las relaciones que
  unían el par se sustituyen por UNA relación `A.%Key_<A>_<B> ↔ B.%Key_<A>_<B>` (`origin: composite`, con `script_tab`,
  `source_fields_from/to` y las relaciones sustituidas en `replaced`). Los campos originales se conservan. Borrarla
  (`DELETE /relations/{id}` o `DELETE /composite-key/{id}`) quita la pestaña, reconstruye las tablas y devuelve las relaciones.
- **Tabla de enlace** (`POST /link-tables`, `{tables, fields?, name? = LINK_TABLE, drop_common_fields? = true}`): pestaña
  `-- #pestaña Link_Table` con `CREATE TABLE LINK_TABLE AS SELECT DISTINCT <comunes unidos con |> AS "Pk_Link_<Ti>", <comunes> FROM Ti
  UNION ALL BY NAME …` (uno por hecho) y, por hecho, `CREATE OR REPLACE TABLE Ti AS SELECT * EXCLUDE (<comunes>), <misma unión> AS
  "Pk_Link_<Ti>" FROM Ti` (sin `EXCLUDE` con `drop_common_fields: false`). Cada hecho queda relacionado solo con la tabla de enlace
  por su `Pk_Link`, las relaciones directas entre hechos por esos campos se suspenden (`suspended_by`) y las de las dimensiones
  (p. ej. el calendario por fecha) pasan a la tabla de enlace (`link_redirect`). Los objetos de las hojas que usaban
  `<hecho>.<común>` se reapuntan a `LINK_TABLE.<común>` (la respuesta trae `repointed_objects` y `warnings`).
  Quitarla (`DELETE /link-tables/{name}`) borra la pestaña y la tabla, reconstruye los hechos, devuelve los objetos al hecho y
  restaura las relaciones.
- Si el script no se puede ejecutar, se reconstruye con el script anterior y la API responde 400: el script no cambia.
- Límite: las tablas deben tener su sentencia `CREATE TABLE` en el script; si luego se renombra en Preparar datos un campo que
  usa la llave, hay que volver a crearla.

### Cuando una tabla sale del modelo
- **Borrada** (`DELETE /tables/{id}`, `DataController.deleteTable`) o **retirada por el script** (tablas huérfanas,
  `OrphanTables.retire`): `DataModelService.forgetTables` quita sus relaciones, sus `auto_overrides` y su posición, y las
  tablas de enlace que la usaban como origen (con sus relaciones; las `link_redirect` vuelven a su tabla y las suspendidas se
  reactivan). Nunca lanza: si falla, solo lo registra.
- **Ausente por otro motivo** (p. ej. a mitad de una recarga): el documento no se toca. El motor ignora las relaciones cuya
  tabla o campo no existe (`DataModel.links`) y el lienzo las muestra como «Relación rota» con *Borrar*; si la tabla vuelve
  con el mismo nombre, la relación vuelve a funcionar.

## Motor asociativo
- `DataModelService.prepare(appId, tablas)` añade las tablas de enlace y calcula los enlaces efectivos
  (`DataModel.links`): automáticos por nombre no quitados + relaciones explícitas activas y válidas.
- `DataModel.pairs` combina todos los enlaces de un mismo par de tablas en una clave compuesta (la «clave sintética» de Qlik).
- `QueryEngine.run`, `distribution` y `fieldStates` reciben esos enlaces (los usan `QueryController` `/query`,
  `/query/distribution` y `/fields/values`). Sin relaciones las tablas son independientes.
  `AskService.run` también los usa, así «Pregúntale a tus datos», las alertas (`measureValue`) y las automatizaciones
  (`measure`) cuadran con las hojas. Quedan solo por nombre de campo el escenario «qué pasaría si» de `InsightService` y la
  vista previa KPI de una medida maestra (`MasterController`).
- `associateKeep`: cada tabla con selecciones propias empuja su restricción por el grafo en anchura (cada tabla se alcanza
  una vez, sin volver atrás) y cada tabla queda con la intersección de lo que le llega de cada origen. Así un producto sin
  ventas pero con presupuesto sigue mostrando su meta.
- Medidas de una tabla con dimensión de otra: `withDim` busca el camino más corto (`DataModel.path`) y lleva la etiqueta de
  la dimensión salto a salto por las claves, también a través de la tabla de enlace.
- Las recomendaciones y asociaciones del `AssociationController` (`left`/`right`) siguen funcionando igual.

## API (`DataModelController`, `/api/v1/apps/{appId}/data-model`)
| Método y ruta | Qué hace |
|---|---|
| `GET` | Tablas (perfil de campos, `kind` table/link/ml, posición), relaciones (con `cardinality`, `match_from_pct`, `match_to_pct`, `state` active/inactive/deleted, `valid`), `link_tables`, `warnings` {`synthetic_keys`, `loops`, `broken_relations`}, `suggestions`, `zoom` |
| `POST /relations/preview` | Cardinalidad y coincidencia sin guardar |
| `POST /relations` | Crea (`from_table`, `from_field(s)`, `to_table`, `to_field(s)`, `active?`). 409 si ya existe |
| `PUT /relations/{id}` | Campos y/o `active`. Cambiar los campos de una automática la convierte en explícita |
| `DELETE /relations/{id}` | Borra la explícita; la automática queda `deleted`. Borrar una clave compuesta quita su pestaña del script y devuelve las relaciones que sustituía |
| `POST /composite-key` · `DELETE /composite-key/{relId}` | `{left, right, fields?}`: pestaña `Llave_<A>_<B>` con `%Key_<A>_<B>` en el script |
| `POST /link-tables` · `DELETE /link-tables/{name}` | Crea / quita una tabla de enlace real del script (`{tables, fields?, name?, drop_common_fields?}`) |
| `PUT /positions` | `{positions: {tabla: {x, y}}, zoom?}` (se fusiona) |
| `PUT /settings` | `{auto_associate: bool}`: asociar por nombre de campo. Al apagar devuelve `converted` (asociaciones que pasaron a relaciones) |

Permisos: lectura con `apps:view`; escritura con `data:model` (`Permissions.java`). En el frontend el item y la edición
dependen de `data:import`. Duplicar o publicar la app copia el documento (`AppCopier`).

## Paridad MCP
`get_data_model`, `preview_relation`, `create_relation`, `update_relation`, `delete_relation`, `create_composite_key`,
`delete_composite_key`, `create_link_table`, `delete_link_table`, `save_model_layout`, `set_auto_associate` en `mcp-server/src/tools/platform-tools.ts` (ver [10](./10-mcp.md)).

## Archivos
`frontend/js/app-modelo.js`, `frontend/css/modelado.css`, `frontend/js/api.js` (sección Modelado de datos),
`backend: engine/DataModel.java`, `engine/DataModelService.java`, `repo/DataModelRepository.java`,
`web/DataModelController.java`, `engine/QueryEngine.java` (`associateKeep`, `withDim`), `web/QueryController.java`,
`web/OrphanTables.java` y `web/DataController.java` (limpieza al retirar o borrar tablas), `frontend/js/app-menu.js` (acceso
«Modelado de datos» en el menú de la app del hub).
