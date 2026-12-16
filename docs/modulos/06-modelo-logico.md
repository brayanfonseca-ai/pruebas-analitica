# Módulo: Modelo lógico (Business Logic)

Capa conceptual de metadatos sobre el modelo, equivalente a la **Lógica de negocio** de Qlik Sense. Define cómo se interpretan los campos para el análisis y el asistente.

## A nivel de usuario
Vista con pestañas (selector de vista → Lógica de negocio → **Modelo lógico**, `Alt+Shift+G`):
- **General**: tarjetas resumen — campos visibles/ocultos/excluidos, nº de grupos (calendario/medida/dimensión), jerarquías, períodos de calendario, y el estado habilitado/deshabilitado de la lógica. Botones **Restablecer** (regenera desde los datos) y **Habilitar/Deshabilitar la lógica**.
- **Campos y grupos**: tabla editable por clic — clasificación (**Dimensión / Medida / Fecha**), visibilidad (Visible/Oculto/Excluido), búsqueda de valores (sí/no) y **agregación por defecto** (Suma/Promedio/Conteo/—). Los cambios se guardan al instante.
- **Jerarquías**: crear rutas de desglose (p.ej. Región › Categoría) marcando campos en orden.
- **Períodos del calendario**: si hay un campo clasificado como fecha, crear períodos (Día/Mes/Trimestre/Año); si no hay fecha, lo indica.

## A nivel visual
- Tarjetas y tablas con acento azul de marca; modales para crear jerarquías y períodos. Estilos en `frontend/css/logico.css` (clases `lm-*`).

## A nivel de desarrollo
- Backend (ya era la fuente de verdad):
  - `LogicalModelController` — `GET` (genera default desde los datos + mezcla lo guardado + `summary` + `enabled`), `PUT`, `reset`, `enable`/`disable`, y CRUD de `groups/packages/hierarchies/behaviors/calendar-periods`. Contrato defensivo (404/400, nunca 500).
  - `LogicalModelService` — genera la lógica por defecto: `number→measure/sum`, `date→date`, `text→dimension`; respeta los **field-overrides** (display, tipo forzado, oculto); `merge` superpone los ajustes del usuario; `summarize` calcula los conteos.
  - `LogicalModelRepository` — tabla `logical_model` (doc JSON + enabled).
- Frontend: `frontend/js/app-logico.js` (vista con pestañas) + wrappers en `frontend/js/api.js` (`getLogicalModel`, `putLogicalModel`, `resetLogicalModel`, `enable/disableLogicalModel`, `addHierarchy`, `addCalendarPeriod`, …). Activado en el router de `frontend/js/app.js` (key `logico`).

## Documento del modelo
```
{ enabled, summary, fields:[{table, field, display, classification,
  type, visibility, dataValueSearch, defaultAggregation, hiddenByOverride}],
  groups[], packages[], hierarchies[], behaviors[], calendarPeriods[] }
```

## Nota de datos
La clasificación depende del **tipo inferido** del campo. Si una tabla quedó con
un tipo mal perfilado (p.ej. una dimensión de texto detectada como número),
recarga el origen limpio para que la clasificación sea correcta.

## Archivos
`frontend/js/app-logico.js`, `frontend/css/logico.css`,
`backend: web/LogicalModelController.java`, `engine/LogicalModelService.java`, `repo/LogicalModelRepository.java`.

## Interfaz actual

Pestañas **Resumen** (tarjetas por tipo y estado de la lógica), **Campos** (tipo, visibilidad y agregación por campo con guardado automático), **Jerarquías** y **Calendario**. Iconos SVG de línea y un color por tipo (dimensión azul, medida verde, fecha ámbar, jerarquía violeta); la lógica se activa con un interruptor. Estilos en `frontend/css/logico.css` (prefijo `lm-`).

## Dimensiones jerárquicas (drill-down)

**Un solo almacén.** Las jerarquías de la capa de negocio SON las dimensiones maestras jerárquicas de *Elementos maestros*: una fila de `master_items` con `kind = dimension` y `resolved_json = {hierarchy:true, table, field, levels:[{table, field, expr?}]}` (`table/field` repiten el primer nivel para los consumidores que solo leen una dimensión). `expression` guarda el texto «País > Departamento > Ciudad». El documento del modelo lógico ya no guarda jerarquías: `GET /logical-model` rellena `hierarchies` desde los maestros (`[{id, masterId, name, description, levels:[campo…]}]`) y `summary.hierarchies` las cuenta.

- **Causa del fallo anterior**: las jerarquías se guardaban solo dentro de `logical_model.doc_json` y nada las leía (ni *Elementos maestros*, ni el selector de dimensiones de un gráfico, ni el MCP, ni el motor de consulta).
- **Migración**: al leer el modelo lógico, las jerarquías heredadas del documento pasan a dimensiones maestras (resolviendo nombres para mostrar a campos reales). Las que no se pueden migrar (campo que ya no existe) se conservan marcadas «Sin migrar» para borrarlas.
- **API**: `POST|PUT|DELETE /logical-model/hierarchies[/{id}]` (`{name, description?, levels}`) y, equivalente, `POST|PUT /master-items` con `{kind:'dimension', name, description?, levels}`. Validación (400): mínimo 2 niveles, sin repetidos, campos existentes (o una dimensión calculada maestra). Editar crea una versión en el historial de la maestra. Código: `web/HierarchySupport.java`, `MasterController`, `LogicalModelController`.
- **UI**: pestaña *Jerarquías* de la Capa de negocio y «+ → Jerárquica» en *Elementos maestros → Dimensiones* de la hoja usan el mismo editor (`frontend/js/hierarchy-editor.js`): nombre, descripción y niveles que se añaden, ordenan y quitan.
- **MCP**: `list_hierarchies`, `save_hierarchy`, `delete_hierarchy`; `logical_model_item` con `collection=hierarchies` escribe en el mismo almacén.
