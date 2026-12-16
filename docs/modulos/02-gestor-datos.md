# Módulo: Gestor de datos (preparación visual)

Preparación de datos **por clics**, sin escribir script: renombrar campos, cambiar su tipo y ocultar columnas. Inspirado en el "Gestor de datos" de Qlik y en Power Query.

## A nivel de usuario
- Panel **"Preparar campos"** por tabla: para cada columna puedes
  - **Renombrar** (nombre de presentación),
  - **Cambiar el tipo** (Texto / Número / Fecha),
  - **Ocultar** la columna.
- Los datos de origen **no se borran**: es una capa de vista. Al aplicar, el cambio se refleja en el modelo y (según el diseño de correlación) en las hojas.
- Solo visible para quien puede editar datos (`data:import` / `charts:edit`).

## A nivel visual
- Tabla de campos con: nombre origen, campo de renombrar, selector de tipo, casilla "Ocultar", y botón "Aplicar cambios".
- Estilos en `frontend/css/model.css` (clases `q-fieldprep-*`). Acento azul de marca.

## A nivel de desarrollo
- Backend:
  - `FieldOverrideController` — `GET/PUT /apps/{appId}/tables/{tableId}/field-overrides`. Valida `forced_type ∈ {text,number,date}` (400 si inválido, nunca 500).
  - `FieldOverrideRepository` — tabla `field_overrides`.
  - `FieldOverrides` / `EffectiveFields` (engine) — aplican el override como **capa de vista**: `DataController` sirve la tabla con el rename/tipo/oculto; `ScriptController.generated` refleja los overrides.
- Frontend: `frontend/js/app-datos.js` + `api.getFieldOverrides/putFieldOverrides`.
- **Identidad estable**: el override cambia la *presentación* (display name, tipo efectivo), pero la *identidad* del campo sigue siendo la columna física. Así renombrar no rompe hojas ni queries que referencian la columna real.

## Relación con otros módulos
- El **Modelo lógico** lee estos overrides para su clasificación/visibilidad/display.
- La **Hoja** muestra el display del override en los rótulos (correlación editor↔hoja).

## Archivos
`frontend/js/app-datos.js`, `frontend/css/model.css`,
`backend: web/FieldOverrideController.java`, `repo/FieldOverrideRepository.java`,
`engine/FieldOverrides.java`, `engine/EffectiveFields.java`.

## Interfaz actual

La vista tiene dos pestañas. **Tablas**: resumen global (tablas, filas, columnas, completitud) y una tarjeta por tabla con los sub-paneles *Campos* (tipo, completitud, distintos, muestra), *Vista previa* (filas reales) y *Preparar campos* (renombrar, tipo, visible). **Asociaciones**: mapa SVG de tablas y enlaces, advertencias del modelo, recomendadas, activas y formulario de asociación personalizada. Estilos en `frontend/css/datos.css` (prefijo `dm-`); `frontend/css/model.css` conserva los estilos del visor del modelo.

## Campos calculados por fila (como «Añadir campo → Campo calculado» de Qlik)

### Qué había
- **Columnas calculadas de la carga**: `transform.computed` del asistente «Seleccionar datos» (`DataTransform`, sintaxis `[Campo]`, `If`, `&`, `Year`…). Se evalúan al extraer y quedan en el CSV; se editan en el asistente o en el bloque de la tabla del script.
- **Dimensiones calculadas** (`FieldRef.expr` y maestros `kind=dimension`): se evalúan en memoria en cada consulta; no son un campo de la tabla (no aparecen en «Tablas y campos»).
- No había forma de añadir una fórmula a una tabla ya cargada (p. ej. un archivo subido) ni de verla/editarla en «Tablas y campos».

### A nivel de usuario
- Cada tarjeta de tabla tiene el botón **Añadir campo calculado** (icono fx).
- En la pestaña *Campos*, los campos calculados llevan el icono **fx** y la etiqueta *calculado*; las columnas calculadas de la carga llevan *de la carga*. Al hacer clic en la fila se despliega la **fórmula**, los campos que usa y las acciones **Editar fórmula**, **Renombrar** y **Eliminar** (con confirmación). Las de la carga son de solo lectura aquí y enlazan a la Carga de datos, que es donde se editan.
- El editor es el **Estudio de expresiones** en modo fila (una fórmula SQL por fila, sin agregaciones; también acepta la sintaxis `[Campo]`), con nombre, nota, lista de campos de la tabla, funciones, ejemplos, ayuda de IA y **vista previa de las primeras filas** (valores de los campos usados y resultado, filas vacías y errores).
- Un campo calculado puede usar los campos calculados anteriores de la misma tabla.
- **Big data y consulta directa**: el botón queda deshabilitado con la explicación (no hay un CSV donde materializar la columna; las consultas se resuelven en DuckDB/Athena). Alternativa: columna calculada en la consulta de carga o dimensión calculada en la Capa de negocio.

### A nivel de desarrollo
- Persistencia: tabla `calculated_fields` (migración `20261230000000_campos_calculados`; `id, app_id, table_id, name, expr, description, position, created_at, updated_at`; único `(table_id, name)`; borrado en cascada con la tabla/app). `expr` se guarda como lo escribió la persona (SQL o sintaxis anterior); `position` fija el orden de evaluación.
- `repo/CalculatedFieldRepository`, `engine/CalculatedFields` (`apply`, `preview`, `without`, `nativeOf`) y `web/CalculatedFieldController`.
- **Materialización**: crear/editar/borrar reescribe el CSV de la tabla (`TableStore.save`) y vuelve a perfilar las columnas (`TableRepository.replaceColumns`). Por eso gráficos, filtros, asociaciones y el motor de consulta lo ven como cualquier campo. La evaluación usa `RowExpression` (la misma de las columnas calculadas del asistente).
- **Recarga**: `ScriptController.runAs` (y `reloadFromCapsule`) reaplican los campos tras traer los datos (`withCalculated`); `ConnectionController.load` conserva los campos al reemplazar la tabla. Si la fuente ya trae una columna con ese nombre, el campo se omite con una advertencia en el registro. `AppCopier` copia las definiciones.
- **Script**: tras cada cambio se añade/reemplaza **solo** el bloque `#calculados <tabla> … #fin calculados <tabla>` (comentarios `--` en SQL o `//` en la sintaxis anterior, con `CREATE TABLE … SELECT *, expr AS campo FROM tabla` / `LOAD *, expr AS [campo] RESIDENT [tabla]`) y se crea una versión del script. Es un reflejo informativo: la fuente de verdad es el modelo; editar la fórmula dentro del bloque no la cambia.
- API (permiso `data:model`): `GET|POST /apps/{appId}/tables/{tableId}/calculated-fields`, `POST …/preview`, `PUT|DELETE …/{fieldId}`. Mismas operaciones en el MCP (`list_/preview_/create_/update_/delete_calculated_field`).
- Archivos: `frontend/js/app-datos.js`, `frontend/js/expr-studio.js` (opciones `validate`, `noFormat`, `noGov`, `title`, `subtitle`, `footNote`, `deleteConfirm`), `frontend/css/datos.css`, `frontend/js/api.js`.

### Limitaciones conocidas
- Renombrar o borrar un campo calculado no reescribe las hojas que lo usan por su nombre.
- Las columnas calculadas de la carga se editan en el asistente/script; aquí solo se ven.
