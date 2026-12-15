# Módulo: Servidor MCP (Model Context Protocol)

Un servidor **MCP en TypeScript** que expone PROTHEO como herramientas para agentes de IA (como Kiro). Permite a un agente obtener contexto de la plataforma y **operarla**: leer datos reales, consultar, crear hojas, etc.

## A nivel de usuario
- No es una pantalla: es un servicio que se conecta a un cliente MCP (p.ej. Kiro) vía `mcp.json`.
- Una vez conectado, el agente puede "ver" tus apps y datos y ejecutar acciones reales sobre el backend.
- Útil para que el asistente responda **con datos reales leídos por MCP**, no adivinando.

## A nivel de desarrollo
- Proyecto en `mcp-server/` (TypeScript, Node 26, `@modelcontextprotocol/sdk`, transporte **stdio**). Compila con `tsc` a `dist/`.
- Consume la API REST del backend (`DATASENSE_BASE_URL`, default `http://localhost:8080`).
- **Más de 190 herramientas** (el backend exige sesión: el MCP inicia sesión con `DATASENSE_USER` / `DATASENSE_PASSWORD`, por defecto el admin de demostración): cubren todo lo que hace la plataforma (regla de paridad en `.kiro/steering/mcp-paridad.md`: cada funcionalidad nueva debe exponerse también como tool).

| Grupo | Tools |
|---|---|
| Contexto (`context-tools.ts`) | `get_usage` (uso de los tableros de Inicio: visitas, personas, tendencia, hojas más vistas y tableros sin uso), `list_apps`, `get_app`, `list_tables`, `read_table`, `get_fields`, `get_field_values` (con `selections` devuelve el estado asociativo de cada valor: selected/possible/alternative/excluded), `get_model`, `get_script`, `list_sheets`, `list_connections`, `ai_health`, `ai_status` (credenciales de AWS de la IA, sin llamar al modelo) |
| Acción (`action-tools.ts`) | `record_app_view` (cuenta una visita a una app u hoja), `create_app`, `delete_app`, `run_query` (con `dimension2` cruza dos dimensiones en una consulta), `query_distribution` (cuartiles, bigotes y atípicos para caja/distribución), `set_script`, `run_script`, `create_sheet`, `update_sheet` (cualquier tipo de gráfico, incluidos los `ml-*`), `create_connection`, `test_connection`, `ai_modelar`, `ai_analizar`, `ai_disenar` |
| Catálogos | `list_chart_types` (datos + 19 gráficos de ML), `list_ml_algorithms` (24 algoritmos y sus params) |
| Conexiones realizadas | `list_all_connections`, `browse_connection`, `preview_connection`, `transform_preview`, `parse_load_script`, `load_connection` (modo all/partial/sample + `transform`: quitar/renombrar columnas, tipos, nulos, calculadas, filtro, duplicados; tope de 200.000 filas: para más, en Athena `start_big_load`), `delete_connection` |
| Datos | `upload_table` (CSV/Excel desde una ruta local), `delete_table`, `get_field_overrides`, `set_field_overrides` |
| Asociaciones | `recommend_associations`, `list_associations`, `save_association`, `delete_association` |
| Elementos maestros | `list_master_items`, `save_master_item` (medidas simples o **compuestas**), `delete_master_item`, `parse_expression` (devuelve `value`, y `formula`/`parts` si es compuesta) |
| Variables de la app | `list_variables` (`GET …/variables`), `save_variable` (crea con `name`/`value`, o edita con `variableId`; `POST|PUT …/variables[/{id}]`), `delete_variable` (**ACCIÓN DESTRUCTIVA**). Se usan como `$(nombre)` y en los objetos Entrada variable, Deslizador, Botón y Texto. Ver [05](./05-editor-hoja.md). El catálogo `list_chart_types` (`cuadro_de_mando_props`) describe `props.dash` de cada objeto del cuadro de mando para `create_sheet`/`update_sheet` |
| Métricas certificadas | `certify_master_item` (`POST …/master-items/{id}/certify`, requiere `apps:publish`), `list_master_item_versions`, `restore_master_item_version` (crea una versión nueva). Ver [05](./05-editor-hoja.md) |
| Pregúntale / archivo a tablero | `ask_data` (`POST /apps/{id}/ask`: respuesta + cómo se calculó + consulta + objeto de hoja), `ask_suggestions`, `auto_dashboard` (`POST /apps/{id}/auto-dashboard`). Ver [15](./15-preguntale-y-autotablero.md) |
| Informes: historia de datos | `data_story`: arma la misma historia que Informes → Historia y presentación (portada, KPIs, tendencia, Pareto, mezcla, rendimiento, alerta, hallazgos, anexo) con las medidas maestras y `/query`. Solo lectura; devuelve el JSON de las diapositivas (titular, datos del gráfico, viñetas, «¿Cómo leerlo?», notas). Opcionales: `mainMeasureId`, `mainDim`, `title`, `useAI` (resumen con Bedrock). El PDF y la presentación se generan en el navegador. Ver [08](./08-informes.md) |
| Agentes de IA | `agent_catalog`, `list_agents`, `get_agent`, `save_agent`, `delete_agent` (ACCIÓN DESTRUCTIVA), `agent_chat` (`POST /agents/{id}/chat`: respuesta, traza de herramientas y fuentes), `list_agent_conversations`. Ver [22](./22-agentes-conocimiento.md) |
| Base de conocimiento | `knowledge_settings` (apagada por defecto; activar, fuentes, retención), `knowledge_search` (BM25), `knowledge_docs`, `knowledge_graph` (red y detalle de entidad), `knowledge_add_note`, `knowledge_delete` (ACCIÓN DESTRUCTIVA). Ver [22](./22-agentes-conocimiento.md) |
| Roles y auditoría | `create_role`, `update_role`, `delete_role` (ACCIÓN DESTRUCTIVA), `get_effective_permissions`, `list_security_audit`. Ver [12](./12-configuracion-seguridad.md) |
| Automatizar | `get_schedule`, `set_schedule`, `delete_schedule` (ACCIÓN DESTRUCTIVA), `run_reload_now`, `list_reload_runs`, `list_alerts`, `save_alert`, `check_alert`, `delete_alert` (ACCIÓN DESTRUCTIVA), `get_data_health`. Ver [16](./16-automatizar.md) |
| Qué cambió · simular · actuar | `explain_change`, `find_rows`, `simulate_whatif`, `list_action_lists`, `save_action_list`, `run_action_list` (con `send` envía datos a un webhook), `delete_action_list` (ACCIÓN DESTRUCTIVA), `get_watchdog`, `set_watchdog`, `run_watchdog`. Ver [17](./17-que-cambio-simular-actuar.md) |
| SQL, formato y ayuda de IA | `translate_expression` (SQL ⇄ sintaxis anterior), `suggest_expression` (IA, ≤ 500 caracteres, expresión SQL validada), `convert_script` (script de carga SQL ⇄ sintaxis anterior, sin guardar); `save_master_item` acepta `format` y `create_sheet`/`update_sheet` aceptan `fmt` por medida. Ver [19](./19-sql-formato-ia.md) |
| Automatizaciones por nodos | `list_flow_nodes` (catálogo de 23 nodos, parámetros y tipos de credencial), `list_flow_templates`, `list_flows`, `get_flow`, `save_flow` (crear/reemplazar el grafo `{nodes, edges}`), `delete_flow` (ACCIÓN DESTRUCTIVA), `set_flow_enabled`, `run_flow` (envía de verdad), `list_flow_runs`, `get_flow_run`, `rotate_flow_webhook`, `list_flow_credentials`, `save_flow_credential`, `delete_flow_credential` (ACCIÓN DESTRUCTIVA), `test_flow_credential`. Ver [18](./18-automatizaciones.md) |
| Comentarios | `list_comments`, `add_comment` (con `point` y `selections` opcionales), `resolve_comment`, `delete_comment` (ACCIÓN DESTRUCTIVA). Ver [05](./05-editor-hoja.md) |
| Cuadernos de análisis | `list_notebooks`, `get_notebook`, `notebook_schema` (tablas y columnas), `save_notebook` (crear sin `notebookId` / actualizar con él; `cells` reemplaza la lista), `delete_notebook` (ACCIÓN DESTRUCTIVA), `run_notebook_cell` (SQL de una tabla, perfil, Pareto/ABC, correlación o atípicos; también una celda guardada con `notebookId` + `cellId`). Ver [21](./21-cuaderno-analisis.md) |
| Medidas compuestas en consultas y hojas | `run_query` y `create_sheet`/`update_sheet` aceptan una medida `{expression: "Count([A]) / Count([B]) * 100"}`: el tool la valida con `/expressions/parse` y envía `formula` + `parts` |
| Modelo lógico | `get_logical_model`, `set_logical_model`, `logical_model_action` (reset/enable/disable), `logical_model_item` (grupos, paquetes, jerarquías, comportamientos, periodos) |
| Hojas | `delete_sheet`, `set_sheet_visibility`, `add_ml_chart` (valida que el gráfico aplique a la ejecución y busca hueco libre) |
| Experimentos de ML | `list_experiments`, `create_experiment`, `get_experiment`, `update_experiment`, `delete_experiment`, `train_model`, `get_ml_run`, `delete_ml_run`, `associate_ml_run` (tabla ML_ + hoja con gráficos), `ml_datasets` |
| Colecciones (solo organizan, no dan acceso) | `list_collections` (`GET /collections`), `create_collection` (`POST /collections`), `get_collection` (`GET /collections/{id}`), `update_collection` (`PUT /collections/{id}`), `add_app_to_collection` (`POST /collections/{id}/items`), `remove_app_from_collection` (`DELETE /collections/{id}/items/{appId}`), `delete_collection` (ACCIÓN DESTRUCTIVA, `DELETE /collections/{id}`). Ver [24](./24-espacios-y-publicacion.md) |
| Grupos de usuarios (`users:manage`) | `list_groups` (`GET /users/groups`), `create_group` (`POST /users/groups`), `update_group` (`PUT /users/groups/{id}`), `set_group_members` (`PUT /users/groups/{id}/members`, reemplaza los miembros), `delete_group` (ACCIÓN DESTRUCTIVA, `DELETE /users/groups/{id}`) |
| Espacios | `list_spaces` (`GET /spaces`), `create_space` (`POST /spaces`; gestionado solo administrador), `get_space` (`GET /spaces/{id}`), `update_space` (`PUT /spaces/{id}`), `delete_space` (ACCIÓN DESTRUCTIVA, `DELETE /spaces/{id}`, solo si está vacío), `get_space_members` (`GET /spaces/{id}/members`), `set_space_members` (`PUT /spaces/{id}/members`, reemplaza la lista de usuarios, grupos y «all» con sus roles) |
| Publicación y copias | `move_app_to_space` (`PUT /apps/{id}/space`, Personal ⇄ espacio compartido), `publish_app` (`POST /apps/{id}/publish`, `mode` new \| replace), `list_app_publications` (`GET /apps/{id}/publications`), `duplicate_app` (`POST /apps/{id}/duplicate`) |
| Big data (Athena) | `start_big_load` (`POST /apps/{id}/connections/{connId}/big-load`, tabla completa por segmentos), `get_big_load` (`GET …/connections/big-loads/{jobId}`), `list_big_loads` (`GET …/connections/big-loads`), `cancel_big_load` (`DELETE …/connections/big-loads/{jobId}`). `get_big_load` devuelve `script` al terminar (sentencia sin LIMIT con marca `#bigdata`, para `put_script`); `preview_connection` acepta `mode: "big"` y devuelve ese mismo script. Ver [07](./07-conexiones.md) |
| Consulta directa (Athena) | `load_direct_query` (`POST /apps/{id}/connections/{connId}/load` con `mode: "direct"`: registra el esquema sin descargar filas y cuenta las filas reales de origen con `COUNT(*)`: `table.rows`/`rows_at`; `list_tables` devuelve `rows`, `rows_at` y `direct`; equivale a `load_connection` con `mode=direct`), `get_direct_query_stats` (`GET /apps/{id}/direct/stats`: aciertos de caché, consultas ejecutadas, bytes escaneados, coste estimado, cola), `clear_direct_query_cache` (`DELETE /apps/{id}/direct/cache`). Después, `run_query` y `get_field_values` (con `limit` y `search`) sobre esa tabla se ejecutan como SQL de agregación en Athena y devuelven `direct` {cache, ms, bytes_scanned, warnings, partition_warning}. `preview_connection` con `mode=direct` devuelve el script con la marca `#directquery`. No admite `query_distribution`, dimensiones calculadas ni consultas que mezclen tablas. Diseño y límites en [26](./26-consulta-directa.md) |
| Conexiones por usuario | `create_connection` / `test_connection` (ya sin `appId` obligatorio), `update_connection`, `delete_connection` (solo el dueño), `get_connection_share_targets`, `share_connection`. Ver [07](./07-conexiones.md) |
| Permisos por rol | `set_role_permissions`, `reset_role_permissions`. Ver [12](./12-configuracion-seguridad.md) |
| Versiones del script | `set_script` (con `message`), `list_script_versions`, `get_script_version`, `restore_script_version`. Ver [13](./13-notas-agente.md) |
| Notas para agente | `get_data_notes`, `update_data_notes`, `get_agent_context`, `suggest_data_notes`. Ver [13](./13-notas-agente.md) |
| Embedding | `list_embeds`, `create_embed` (una o varias hojas: `sheetIds`), `update_embed` (`sheetIds` reemplaza las hojas), `rotate_embed_token`, `delete_embed`. Ver [14](./14-embedding.md) |
| Cápsulas | `list_capsules`, `get_capsule`, `create_capsule` (desde una tabla), `create_capsule_from_file`, `create_capsule_from_connection` (desde una conexión: Athena, SQL, S3, archivo web o REST, sin app), `refresh_capsule` (vuelve a extraer si la cápsula viene de una conexión), `upload_capsule_version`, `preview_capsule`, `list_capsule_versions`, `restore_capsule_version`, `load_capsule_into_app`, `list_app_capsules`, `update_capsule`, `capsule_share_targets`, `share_capsule` (view/edit + visibilidad), `capsule_audience`, `certify_capsule`, `delete_capsule`, `query_capsule` (filtrar, agrupar y calcular sin cargarla en una app). Integración: `create_experiment` con `capsuleId` (ML sobre la cápsula), `retrain_experiment`, la herramienta `capsulas` de `agent_chat` y los nodos «Analizar cápsula» y «Reentrenar modelo de ML» en `list_flow_nodes`. Ver [23](./23-capsulas.md) |
| Usuarios, permisos y etapas | `get_current_user`, `get_security_catalog`, `list_users`, `create_user`, `update_user`, `reset_user_password`, `delete_user`, `set_app_stage` (compatibilidad: la etapa se deriva del espacio; `produccion` responde 400, se usa `publish_app`); `set_sheet_visibility` publica hojas. Ver [12](./12-configuracion-seguridad.md) |
| Notificaciones | `list_notifications` (`GET /api/v1/notifications`; eventos de alertas/recargas del usuario y, para el administrador, la actividad de la plataforma), `mark_notifications_read` (una o todas), `clear_notifications` (vacía el panel, no borra datos) |
| Centro de ayuda | `get_help` (manual técnico, FAQ y atajos de `/help/ayuda.json`, con búsqueda y filtro por sección) |

- Verificado por stdio con un cliente MCP real: conexión Athena → explorar → vista previa → cargar → subir CSV → script con LIB CONNECT → recarga → experimento → K-Means y AutoML → Asociar a → añadir gráficos ML → hoja libre con `ml-elbow` + barras → limpieza.
- Manejo de error legible por herramienta; el server no cae si el backend falla.

## Cómo conectarlo
1. Construir: en `mcp-server/`, `npm install` y `npm run build` (Node de `C:\Program Files\nodejs`).
2. Añadir a `~/.kiro/settings/mcp.json` (sin borrar lo existente):
```json
{
  "mcpServers": {
    "datasense": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["<ruta-abs>/mcp-server/dist/src/index.js"],
      "env": { "DATASENSE_BASE_URL": "http://localhost:8080" },
      "transport": "stdio"
    }
  }
}
```
3. El backend debe estar corriendo en `:8080`. Reconectar los servidores MCP en el cliente.

## Requisitos de entorno
- Node.js + npm reales (instalados: Node 26 + npm 11 en `C:\Program Files\nodejs`). El `node` interno de la herramienta de IA NO sirve para compilar.

## Archivos
`mcp-server/src/index.ts`, `mcp-server/src/http-client.ts`, `mcp-server/src/tools/*`,
`mcp-server/mcp.config.example.json`, `mcp-server/README.md`.
