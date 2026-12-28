# Servidor MCP de ZENTRA

Servidor [MCP](https://modelcontextprotocol.io) standalone en TypeScript/Node que expone el backend REST de **ZENTRA** (clon local de Qlik Sense) como herramientas para un agente de IA. El servidor habla por **STDIO** y consume la API `/api/v1` del backend.

El servidor **no modifica el backend Java**: todas las tools se apoyan en endpoints REST existentes.

## Requisitos

- **Node.js 18 o superior** (se usa el `fetch` global; no se instala `node-fetch`).
- En este entorno Windows, `node`/`npm` pueden no estar en el PATH. Invocalos por **ruta absoluta**:
  - `"C:\Program Files\nodejs\node.exe"`
  - `"C:\Program Files\nodejs\npm.cmd"`
- El backend ZENTRA corriendo y accesible (por defecto en `http://localhost:8080`).

## Instalar dependencias

Desde la carpeta `mcp-server`:

```
"C:\Program Files\nodejs\npm.cmd" install
```

## Compilar (build)

```
"C:\Program Files\nodejs\npm.cmd" run build
```

Ejecuta `tsc` y genera el JavaScript en `dist/` (entrypoint en `dist/src/index.js`). La carpeta `dist/` es generada y no se versiona.

## Ejecutar

El servidor se comunica por STDIO (lo arranca el cliente MCP, no se usa de forma interactiva):

```
"C:\Program Files\nodejs\node.exe" dist/src/index.js
```

o con el script de npm:

```
"C:\Program Files\nodejs\npm.cmd" start
```

## Configuracion

La URL base del backend es configurable con la variable de entorno **`DATASENSE_BASE_URL`**:

- Si no se define, se usa `http://localhost:8080` por defecto.
- Se normaliza quitando la barra final (ej. `http://host:9000/` -> `http://host:9000`).

El backend exige sesión en toda la API. El MCP inicia sesión solo con **`DATASENSE_USER`** y **`DATASENSE_PASSWORD`**
(por defecto `admin@datasense.io` / `admin123`, la cuenta de demostración) y renueva el token si caduca. Con un usuario
que no sea administrador, las tools respetan sus permisos y etapas (el servidor responde 403/404 con el motivo). Si cambias
la contraseña del administrador, añade ambas variables en `env` de `mcp.json`.

## Conectar un cliente MCP

Copia el bloque de [`mcp.config.example.json`](./mcp.config.example.json) en la configuracion de tu cliente MCP y **ajusta las rutas**:

- `command`: ruta absoluta a `node.exe` (ej. `C:\\Program Files\\nodejs\\node.exe`).
- `args`: ruta absoluta a `dist/src/index.js`. Sustituye `<ABS>` por la ruta real donde clonaste el proyecto; por ejemplo, si el proyecto esta en `C:\proyectos\Preuba`, el valor seria `C:\\proyectos\\Preuba\\mcp-server\\dist\\src\\index.js`.
- `env.DATASENSE_BASE_URL`: URL del backend (por defecto `http://localhost:8080`).

En JSON los backslash de Windows se escapan como doble backslash (`\\`).

## Catalogo de tools

### Tools de contexto (lectura)

| Tool | Que hace | Endpoint |
| --- | --- | --- |
| `list_apps` | Lista todas las aplicaciones. | `GET /api/v1/apps` |
| `get_app` | Detalle de una aplicacion por `appId`. | `GET /api/v1/apps/{appId}` |
| `list_tables` | Lista las tablas de una aplicacion. | `GET /api/v1/apps/{appId}/tables` |
| `read_table` | Lee una tabla: `columns`, `rows` (total) y `preview`. | `GET /api/v1/apps/{appId}/tables/{tableId}` |
| `get_fields` | Campos (dimensiones y medidas) de una aplicacion. | `GET /api/v1/apps/{appId}/fields` |
| `get_field_values` | Valores distintos de un campo; con `selections` cada valor trae su estado asociativo (`selected`/`possible`/`alternative`/`excluded`, también entre tablas asociadas). | `POST /api/v1/apps/{appId}/fields/values` |
| `get_model` | Modelo de datos (grafo de nodos/enlaces/avisos). | `GET /api/v1/apps/{appId}/model` |
| `get_script` | Lee el script de carga. | `GET /api/v1/apps/{appId}/script` |
| `list_sheets` | Lista las hojas (dashboards). | `GET /api/v1/apps/{appId}/sheets` |
| `list_connections` | Lista las conexiones de datos. | `GET /api/v1/apps/{appId}/connections` |
| `ai_health` | Estado del agente de IA del backend. | `GET /api/v1/ai/health` |

> **ADVERTENCIA sobre `read_table`:** el campo `preview` esta **CAPADO a 50 filas** y **no** es el dataset completo. El total real de filas esta en `rows`. Para calculos o agregaciones sobre TODO el dataset usa la tool `run_query` (el motor agrega sin traer las filas).

### Tools de accion (ejecucion)

| Tool | Que hace | Endpoint |
| --- | --- | --- |
| `create_app` | Crea una aplicacion. | `POST /api/v1/apps` |
| `delete_app` | **Destructiva:** elimina una aplicacion y su contenido. | `DELETE /api/v1/apps/{appId}` |
| `run_query` | Query/agregacion sobre todo el dataset (KPI o labels+series; con `dimension2`, cruce `labels`×`labels2` con `matrix` en una sola consulta; con `dimensions` (1-8), tabla con dimensiones encadenadas en memoria, big data y consulta directa: `dimension_labels[k][fila]` + `series`; sin `measures` en la tabla simple, combinaciones distintas). | `POST /api/v1/apps/{appId}/query` |
| `query_distribution` | Distribución de una medida por grupo para caja y distribución: min, Q1, mediana, Q3, max, media, bigotes y atípicos (1,5×IQR), con `detail` opcional y `points`. | `POST /api/v1/apps/{appId}/query/distribution` |
| `set_script` | Guarda (reemplaza) el script de carga. | `PUT /api/v1/apps/{appId}/script` |
| `run_script` | Ejecuta el script y recarga el modelo. Cada `CREATE TABLE` produce su tabla; con `USE CONNECTION 'c'` la sentencia va a esa conexión con cualquier conector (SQL Server, Postgres, MySQL, Oracle, Redshift, Athena, gateway) y crea la tabla aunque sea nueva; con `-- #bigdata` encola la carga por segmentos y con `-- #directquery` registra la consulta directa, con el SELECT de la sentencia. | `POST /api/v1/apps/{appId}/script/run` |
| `create_sheet` | Crea una hoja/dashboard con objetos de visualizacion (en `table`, `dimension` como lista de hasta 8 campos: una columna por dimension; en `pivot`, hasta 4 dimensiones `{field, pivot:'row'\|'col'}` en Filas/Columnas y hasta 4 medidas, con subtotales y totales; ver `list_chart_types` → `datos.pivot`). Limitacion como Qlik en la 1.a dimension: `dimension: [{field, limit: {mode: top\|bottom\|gt\|ge\|lt\|le, n?, value?}}]`, sobre la primera medida. | `POST /api/v1/apps/{appId}/sheets` |
| `update_sheet` | Actualiza una hoja existente. | `PUT /api/v1/apps/{appId}/sheets/{sheetId}` |
| `create_connection` | Crea una conexion de datos (del usuario del MCP, privada hasta compartirla). | `POST /api/v1/connections` |
| `test_connection` | Prueba una conexion sin crearla. | `POST /api/v1/connections/test` |
| `ai_modelar` | IA: propone un modelado de datos. | `POST /api/v1/ai/modelar` |
| `ai_analizar` | IA: responde una pregunta sobre los datos. | `POST /api/v1/ai/analizar` |
| `ai_disenar` | IA: propone el diseno de un dashboard. | `POST /api/v1/ai/disenar` |

En `run_query` las medidas aceptan `agg` en `sum|count|avg|min|max` (default `sum`). Sin `dimension` el resultado es un KPI escalar (`QueryResult.value`); con `dimension` devuelve `labels` + `series`.

### Tools de plataforma (`src/tools/platform-tools.ts`)

Cubren el resto de la plataforma para que el agente pueda hacer **todo** lo que hace la UI (más de 190 tools en total; medidas, dimensiones y script en SQL; `run_query`, `create_sheet` y `update_sheet` aceptan medidas `{expression}` simples o compuestas):

| Grupo | Tools |
|---|---|
| Catalogos | `list_chart_types`, `list_ml_algorithms` |
| Uso de los tableros (Inicio) | `get_usage` (contexto: visitas, personas, tendencia, visitas por día, hojas más vistas, tableros sin uso; `GET /api/v1/usage`), `record_app_view` (acción: cuenta una visita a una app u hoja; `POST /api/v1/usage/views`) |
| Conexiones por usuario (privadas; se comparten) | `update_connection`, `get_connection_share_targets`, `share_connection` (más `create_connection`, `test_connection` y `delete_connection`, que ahora son del usuario) |
| Permisos por rol | `set_role_permissions`, `reset_role_permissions` |
| Versiones del script | `set_script` (con `message`), `list_script_versions`, `get_script_version`, `restore_script_version` |
| Notas para agente | `get_data_notes`, `update_data_notes`, `get_agent_context`, `suggest_data_notes` |
| Embedding | `list_embeds`, `create_embed` (una o varias hojas: `sheetIds`), `update_embed` (`sheetIds`), `rotate_embed_token`, `delete_embed` |
| Cápsulas | `list_capsules`, `get_capsule`, `create_capsule`, `create_capsule_from_file`, `create_capsule_from_connection` (desde Athena, SQL, S3, archivo web o REST), `refresh_capsule` (vuelve a extraer si viene de una conexión), `upload_capsule_version`, `preview_capsule`, `list_capsule_versions`, `restore_capsule_version`, `load_capsule_into_app`, `load_capsules_into_app` (varias de una vez; un bloque del script por tabla), `list_app_capsules`, `update_capsule`, `capsule_share_targets`, `share_capsule`, `capsule_audience`, `certify_capsule`, `delete_capsule`, `query_capsule` (analizar sin cargar en una app). ML sobre cápsulas: `create_experiment` con `capsuleId` y `retrain_experiment` |
| Conexiones realizadas | `list_all_connections`, `browse_connection`, `preview_connection`, `transform_preview`, `parse_load_script`, `load_connection` (mode + transform; máximo 200.000 filas, para más usa `start_big_load` en Athena), `delete_connection` |
| OneDrive / SharePoint (Microsoft 365) | `start_microsoft_auth` (`POST /api/v1/connections/microsoft/start`, ventana de inicio de sesión de Microsoft), `verify_microsoft_auth` (`POST /api/v1/connections/microsoft/verify`, canjea la dirección o el código), `create_onedrive_connection` (`POST /api/v1/connections`, connector `onedrive` o `sharepoint`, con `authRef` de la cuenta o app propia de Entra ID con client credentials), `test_onedrive_connection` (`POST /api/v1/connections/test` o, si ya está guardada, `POST /api/v1/connections/{connId}/browse`), `browse_onedrive` (`POST /api/v1/connections/{connId}/browse` con `path`), `load_onedrive_file` (`POST /api/v1/apps/{appId}/connections/{connId}/load` con `key` = ruta del archivo). Detalle en `docs/modulos/29-onedrive-sharepoint.md` |
| Datos | `upload_table` (Excel .xlsx/.xlsm/.xls o CSV/TSV/TXT, hasta 1 GB; `sheet`, `headerRow`, `uploadId`), `inspect_workbook` (hojas con filas y columnas), `load_workbook_sheets` (carga las hojas elegidas, una tabla y una pestaña de script por hoja), `discard_workbook_upload`, `list_orphan_tables`, `retire_orphan_tables` (tablas que el script ya no produce; con respaldo), `get_app_storage`, `delete_table`, `get_field_overrides`, `set_field_overrides` |
| Campos calculados | `list_calculated_fields`, `preview_calculated_field`, `create_calculated_field`, `update_calculated_field`, `delete_calculated_field` (fórmula por fila sobre una tabla: se materializa como una columna más, se reaplica al recargar y deja un bloque `#calculados` en el script; no disponible en big data ni consulta directa) |
| Asociaciones | `recommend_associations`, `list_associations`, `save_association`, `delete_association` |
| Modelado de datos | `get_data_model` (`GET /apps/{id}/data-model`), `preview_relation` (`POST …/data-model/relations/preview`), `create_relation` (`POST …/data-model/relations`, campo A ↔ campo B aunque se llamen distinto), `update_relation` (`PUT …/data-model/relations/{relId}`, campos o `active`), `delete_relation` (ACCION DESTRUCTIVA), `create_composite_key` (`POST …/data-model/composite-key`; pestaña `Llave_<A>_<B>` en el script con `%Key_<A>_<B>`), `delete_composite_key` (ACCION DESTRUCTIVA, `DELETE …/data-model/composite-key/{relId}`), `create_link_table` (`POST …/data-model/link-tables`; tabla real en la pestaña `Link_Table` con `Pk_Link_<hecho>`, `dropCommonFields` por defecto true), `delete_link_table` (ACCION DESTRUCTIVA; quita la pestaña y restaura campos y relaciones), `save_model_layout` (`PUT …/data-model/positions`), `set_auto_associate` (`PUT …/data-model/settings`, asociar por nombre de campo como Qlik) |
| Preparar datos | `list_prepare_tables` (`GET /apps/{id}/prepare`), `get_prepare_steps` (`GET …/prepare/{tableId}`), `save_prepare_steps` (`PUT …/prepare/{tableId}/steps`; tipos `merge` = Combinar consultas y `map` = Mapear valores / `ApplyMap` de Qlik `{column, with_table, key, value, as, default?, replace?}`), `preview_prepare` (`POST …/prepare/{tableId}/preview`), `apply_prepare` (`POST …/prepare/{tableId}/apply`, reescribe el script editando el único `CREATE TABLE` de la tabla; `warnings` si quedan `CREATE OR REPLACE` antiguos sin plegar), `reset_prepare` (ACCION DESTRUCTIVA), `unify_tables` (`POST …/prepare/unify`, escribe un JOIN en el script), `derive_prepare_table` (`POST …/prepare/{tableId}/derive`: duplicar o referenciar una tabla, con `steps` opcionales para combinar / anexar / mapear como tabla nueva), `rename_prepare_table` (`POST …/prepare/{tableId}/rename`), `delete_prepare_table` (ACCION DESTRUCTIVA, `DELETE …/prepare/{tableId}`; 409 si otra tabla la lee) |
| Elementos maestros | `list_master_items`, `save_master_item` (medidas simples o compuestas: `Count([A]) / Count([B]) * 100`, `Sum(If(...))`, `Count(DISTINCT [x])`; con `levels` crea una dimensión jerárquica), `delete_master_item`, `parse_expression` |
| Dimensiones jerárquicas (drill-down) | `list_hierarchies`, `save_hierarchy` (`{name, description?, levels:['PAIS','DEPARTAMENTO','CIUDAD']}`; con `itemId` edita), `delete_hierarchy` (ACCION DESTRUCTIVA). Las mismas que la Capa de negocio (`logical_model_item`, `hierarchies`). En `create_sheet` se usan con `dimension: {source:'master', masterId}` |
| Variables | `list_variables`, `save_variable`, `delete_variable` (ACCION DESTRUCTIVA); `list_chart_types` incluye `cuadro_de_mando_props` (props.dash de Boton, Entrada variable, Deslizador, Selector de fechas, Animador, Informacion en LN, Imagen, Video, Menu, Linea y Texto) |
| Metricas certificadas | `certify_master_item` (requiere apps:publish), `list_master_item_versions`, `restore_master_item_version` |
| Comentarios | `list_comments`, `add_comment`, `resolve_comment`, `delete_comment` |
| Cuadernos de analisis | `list_notebooks`, `get_notebook`, `notebook_schema`, `save_notebook` (crear o actualizar), `delete_notebook`, `run_notebook_cell` (SQL de una tabla, perfil, Pareto/ABC, correlacion, atipicos o una celda guardada) |
| Preguntale / archivo a tablero | `ask_data`, `ask_suggestions`, `auto_dashboard` |
| Informes: historia de datos | `data_story` (solo lectura: diapositivas con titular-conclusion, datos de cada grafico, viñetas, «¿Como leerlo?» y notas; `mainMeasureId`, `mainDim`, `title`, `useAI` opcionales) |
| Agentes | `agent_catalog`, `list_agents`, `get_agent`, `save_agent`, `delete_agent`, `agent_chat` (respuesta + traza de herramientas), `list_agent_conversations` |
| Base de conocimiento | `knowledge_settings` (apagada por defecto), `knowledge_search`, `knowledge_docs`, `knowledge_graph`, `knowledge_add_note`, `knowledge_delete` |
| Roles y auditoria | `create_role`, `update_role`, `delete_role`, `get_effective_permissions`, `list_security_audit` |
| Que cambio / simular / actuar | `explain_change`, `find_rows`, `simulate_whatif`, `list_action_lists`, `save_action_list`, `run_action_list`, `delete_action_list`, `get_watchdog`, `set_watchdog`, `run_watchdog` |
| Automatizar | `get_schedule`, `set_schedule`, `delete_schedule`, `run_reload_now`, `list_reload_runs`, `list_alerts`, `save_alert`, `check_alert`, `delete_alert`, `get_data_health` |
| SQL, formato y ayuda de IA | `translate_expression`, `suggest_expression`, `convert_script` (+ `format` en `save_master_item`, `fmt` en `create_sheet`) |
| Automatizaciones por nodos | `list_flow_nodes`, `list_flow_templates`, `list_flows`, `get_flow`, `save_flow`, `delete_flow`, `set_flow_enabled`, `run_flow`, `list_flow_runs`, `get_flow_run`, `rotate_flow_webhook`, `list_flow_credentials`, `save_flow_credential`, `delete_flow_credential`, `test_flow_credential` |
| Modelo logico | `get_logical_model`, `set_logical_model`, `logical_model_action`, `logical_model_item` |
| Hojas | `delete_sheet`, `set_sheet_visibility`, `add_ml_chart` |
| Experimentos de ML | `list_experiments`, `create_experiment`, `get_experiment`, `update_experiment`, `delete_experiment`, `train_model`, `get_ml_run`, `delete_ml_run`, `associate_ml_run`, `ml_datasets` |
| Colecciones (solo organizan, no dan acceso) | `list_collections` (`GET /api/v1/collections`), `create_collection` (`POST /api/v1/collections`), `get_collection` (`GET /api/v1/collections/{id}`), `update_collection` (`PUT /api/v1/collections/{id}`), `add_app_to_collection` (`POST /api/v1/collections/{id}/items`), `remove_app_from_collection` (`DELETE /api/v1/collections/{id}/items/{appId}`), `delete_collection` (`DELETE /api/v1/collections/{id}`) |
| Grupos de usuarios | `list_groups` (`GET /api/v1/users/groups`), `create_group` (`POST /api/v1/users/groups`), `update_group` (`PUT /api/v1/users/groups/{id}`), `set_group_members` (`PUT /api/v1/users/groups/{id}/members`), `delete_group` (`DELETE /api/v1/users/groups/{id}`) |
| Espacios | `list_spaces` (`GET /api/v1/spaces`), `create_space` (`POST /api/v1/spaces`), `get_space` (`GET /api/v1/spaces/{id}`), `update_space` (`PUT /api/v1/spaces/{id}`), `delete_space` (`DELETE /api/v1/spaces/{id}`), `get_space_members` (`GET /api/v1/spaces/{id}/members`), `set_space_members` (`PUT /api/v1/spaces/{id}/members`) |
| Publicación y copias | `move_app_to_space` (`PUT /api/v1/apps/{id}/space`), `publish_app` (`POST /api/v1/apps/{id}/publish`: `mode` new o replace), `list_app_publications` (`GET /api/v1/apps/{id}/publications`), `duplicate_app` (`POST /api/v1/apps/{id}/duplicate`) |
| Big data (Athena) | `start_big_load` (`POST /api/v1/apps/{appId}/connections/{connId}/big-load`), `get_big_load` (`GET /api/v1/apps/{appId}/connections/big-loads/{jobId}`), `list_big_loads` (`GET /api/v1/apps/{appId}/connections/big-loads`), `cancel_big_load` (`DELETE /api/v1/apps/{appId}/connections/big-loads/{jobId}`). `get_big_load` devuelve `script` al terminar (sentencia sin LIMIT con marca `#bigdata`); `preview_connection` acepta `mode: "big"` |
| Consulta directa (Athena) | `load_direct_query` (`POST /api/v1/apps/{appId}/connections/{connId}/load` con `mode: "direct"`: guarda solo el esquema, sin descargar filas, y cuenta las filas reales de origen (`table.rows`, `rows_at`; `list_tables` las devuelve con `direct`); equivale a `load_connection` con `mode=direct`), `get_direct_query_stats` (`GET /api/v1/apps/{appId}/direct/stats`), `clear_direct_query_cache` (`DELETE /api/v1/apps/{appId}/direct/cache`). Luego `run_query` y `get_field_values` (con `limit` y `search`) sobre esa tabla se ejecutan como SQL de agregación en Athena (caché, deduplicación, cola y tope de filas en el servidor) y devuelven `direct` con caché, tiempo, bytes escaneados y avisos de partición. No hay `query_distribution`, dimensiones calculadas ni consultas entre tablas en este modo. Detalle en `docs/modulos/26-consulta-directa.md` |
| Usuarios y etapas | `get_current_user`, `get_security_catalog`, `list_users`, `create_user`, `update_user`, `reset_user_password`, `delete_user`, `set_app_stage` (compatibilidad: la etapa se deriva del espacio; para llevar una app a producción usa `publish_app`) |
| Gateways de datos | `list_gateways` (`GET /api/v1/gateways`), `create_gateway` (`POST /api/v1/gateways`; devuelve el token `gwt_…` una sola vez), `get_gateway_install` (descarga del agente `GET /api/v1/gateways/download` y comando de instalación listo para el servidor del cliente), `rename_gateway` (`PUT /api/v1/gateways/{id}`), `test_gateway` (`POST /api/v1/gateways/{id}/test`), `regenerate_gateway_token` (`POST /api/v1/gateways/{id}/token`), `revoke_gateway` (`POST /api/v1/gateways/{id}/revoke`), `delete_gateway` (`DELETE /api/v1/gateways/{id}`), `create_gateway_connection` (conexión SQL Server con `config.gatewayId`, `POST /api/v1/connections`). Detalle en `docs/modulos/27-gateway-datos.md` |
| Notificaciones | `list_notifications`, `mark_notifications_read`, `clear_notifications` (`/api/v1/notifications`; solo la campana del usuario del MCP: lo que hizo y lo que le concierne, nunca la actividad de otros) |
| Ayuda | `get_help` (lee `/help/ayuda.json`: manual técnico, FAQ, atajos; admite `query` y `section`) |

`create_sheet` / `update_sheet` aceptan cualquier tipo de objeto, incluidos los graficos de ML (`ml-clustermap`, `ml-silhouette`, `ml-roc`… con `props.ml = {experimentId, runId}`).

**Regla de paridad:** cada funcionalidad nueva de ZENTRA debe exponerse tambien aqui en el mismo cambio (ver `.kiro/steering/mcp-paridad.md`).

## Nota

El backend (carpeta `backend-springboot/`) **no se modifica**. Este servidor MCP es independiente y solo consume su API REST.
