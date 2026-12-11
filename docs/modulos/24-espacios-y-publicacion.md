# 24 · Espacios, grupos, publicación y colecciones

PROTHEO sigue el modelo de **Qlik Cloud** para decidir quién ve y quién edita cada aplicación. Un **espacio** es un lugar
con miembros y roles; una app vive en un espacio (o en ninguno) y su **etapa** (Personal · Desarrollo · Producción) se
**deriva del espacio**. Para llevar una app a Producción no se le cambia la etapa: se **publica una copia** en un espacio
gestionado. Las **colecciones** solo organizan: no dan acceso a nadie.

Todo lo aplica el servidor en cada petición (`AccessService` + `AuthInterceptor`); la interfaz solo oculta o deshabilita lo
que no se puede usar. Los permisos globales de [12](./12-configuracion-seguridad.md) (por ejemplo `apps:create`,
`apps:edit`, `users:manage`) se siguen exigiendo **además** del rol que la persona tenga en el espacio.

## A nivel de usuario

### Los tres lugares donde puede vivir una app

| Lugar | Etapa que se muestra | Quién la ve | Para qué |
|---|---|---|---|
| **Personal** (sin espacio) | Personal | Solo su dueño y los administradores | Toda app nueva nace aquí |
| **Espacio compartido** | Desarrollo | Los miembros del espacio, según su rol | Construir y probar en equipo |
| **Espacio gestionado** | Producción | Los miembros del espacio, según su rol | Consumir versiones publicadas, de solo lectura |

El administrador ve y hace todo en todos los espacios. Cada espacio tiene un **dueño** (quien lo crea), que es miembro
implícito con todos los roles.

### Roles de un espacio compartido (desarrollo)

| Rol (como se ve en pantalla) | Qué permite |
|---|---|
| **Gestionar** (`manage`) | Todo lo de Editar, más cambiar los miembros del espacio, renombrarlo y eliminarlo (si está vacío) |
| **Editar** (`edit`) | Abrir las apps del espacio, editarlas (datos, hojas, script) y mover apps al espacio |
| **Ver** (`view`) | Abrir las apps del espacio, sin cambiarlas |

### Roles de un espacio gestionado (producción)

| Rol (como se ve en pantalla) | Qué permite |
|---|---|
| **Gestionar** (`manage`) | Abrir, publicar, operar, cambiar los miembros, eliminar las copias publicadas y el espacio |
| **Publicar** (`publish`) | Publicar apps en el espacio. **Por sí solo no deja abrir** las apps: hace falta además *Ver* |
| **Contribuir** (`contribute`) | Abrir las apps publicadas (pensado para añadir hojas propias; hoy la copia publicada sigue de solo lectura) |
| **Ver** (`view`) | Abrir las apps publicadas |
| **Operar** (`operate`) | Abrir las apps y **recargar sus datos** (ejecutar el script y la carga programada), sin poder editarlas |

Una app publicada es de **solo lectura para todos**. Las únicas excepciones son: recargar los datos (rol *Operar*, *Gestionar*
o dueño) y borrar la copia (*Gestionar* o dueño).

### Miembros: personas, grupos y «Todos los usuarios»

En **Espacios → (abrir un espacio) → Miembros** se da acceso a tres tipos de miembro:

- **Usuario**: una persona concreta.
- **Grupo**: un conjunto de personas creado en **Configuración → Grupos** (por ejemplo «Vigía»).
- **Todos los usuarios**: cualquier persona con cuenta en PROTHEO.

**Los roles se suman.** Los roles de una persona en un espacio son la unión de los que tiene directamente, los de cada grupo
al que pertenece y los de «Todos los usuarios». Ejemplo: si «Todos los usuarios» tiene *Ver* y el grupo «Vigía» tiene
*Editar*, quien esté en «Vigía» puede ver y editar. Cada miembro necesita al menos un rol.

### Quién puede crear espacios

- **Compartido**: cualquier persona con el permiso *Crear aplicaciones* (`apps:create`).
- **Gestionado**: solo un administrador.
- El nombre es único. Un espacio solo se elimina si **no tiene apps** (muévelas o elimínalas antes). El tipo no se cambia
  después de crearlo.

### Pantalla Espacios

Menú de 9 puntos → **Espacios** (`pages/espacios.html`).

- La lista agrupa **Espacios compartidos (desarrollo)** y **Espacios gestionados (producción)**. Cada tarjeta muestra el
  tipo, tus roles, el número de apps y de miembros. Buscador por nombre y botón **+ Crear espacio**. El botón
  **Personal · N apps** lleva a Aplicaciones.
- El detalle de un espacio (`espacios.html?space=<id>`) muestra sus aplicaciones y los botones **Miembros**, **Editar** y
  **Eliminar** (solo quien gestiona). En **Miembros** se busca a quién agregar (usuario, grupo o «Todos los usuarios»), se
  marcan sus roles y se pulsa **Guardar miembros**.

### Mover una app entre Personal y un espacio compartido

Menú **⋯** de la tarjeta de la app → **Mover a espacio…** (o desde la miga de la barra superior dentro de la app).

- Necesitas poder editar la app y el rol *Editar* o *Gestionar* en el espacio de destino.
- Devolver una app a **Personal** solo lo hace su dueño o un administrador.
- **A un espacio gestionado no se mueve**: se publica una copia. Una copia publicada tampoco se puede mover.

### Publicar a Producción

Menú **⋯** → **Publicar…** (o desde la miga de la app). Se elige un **espacio gestionado** donde tengas el rol *Publicar* o
*Gestionar* y un modo:

- **Publicar como nueva**: crea una **copia profunda** con su propio id (puedes darle otro nombre). Queda con versión 1,
  el publicador como dueño y **todas sus hojas publicadas**.
- **Reemplazar la versión publicada**: reescribe el contenido de una copia que ya existe en ese espacio **conservando su
  id** (los enlaces, embeds, comentarios, alertas y estadísticas de uso siguen funcionando) y **suma 1 a la versión**. Si
  hay varias copias en el espacio hay que elegir cuál reemplazar.

Qué se copia: tablas y sus datos (incluidas las tablas grandes *big data*), hojas y objetos, elementos maestros y sus
versiones, script y su historial, asociaciones, orígenes de las tablas, preparación de campos, modelo lógico y notas para el
agente. **No** se copian visitas, comentarios, cuadernos personales, alertas, listas de acción, vigilante, cargas
programadas, experimentos de ML ni embeds.

La copia publicada es de **solo lectura**: dentro de la app se muestra un aviso («Versión publicada en «…» · vN. Para
cambiarla edita la app de desarrollo y vuelve a publicar») y desaparecen las vistas de edición. Se cambia **editando la app
original y volviendo a publicar** (modo *Reemplazar*). En la tarjeta de la app original aparece «Tiene versión publicada».

### Duplicar

Menú **⋯** → **Duplicar** crea una copia en **tu espacio Personal** (eres su dueño) llamada «Copia de …». Copia lo mismo que
publicar, pero no es una publicación: no guarda original ni versión. Requiere `apps:create`.

### Etapa derivada del espacio y `PUT /stage`

| Espacio de la app | Etapa |
|---|---|
| Ninguno | `personal` |
| Compartido | `desarrollo` |
| Gestionado | `produccion` |

El endpoint antiguo `PUT /api/v1/apps/{id}/stage` se conserva por compatibilidad y funciona así:

- `personal`: saca la app de su espacio compartido (solo su dueño).
- `desarrollo`: la mueve al espacio compartido por defecto **«Desarrollo»** (si no existe, lo crea con «Todos los usuarios»
  como *Editar*).
- `produccion`: responde **400**; hay que usar `POST /apps/{id}/publish`.
- Una app que ya está en un espacio gestionado no cambia de etapa.

### Migración de las apps existentes

La migración `20261215000000_espacios_grupos` convirtió las etapas anteriores en espacios con la **misma visibilidad** que
tenían:

| Antes | Ahora |
|---|---|
| Etapa *Desarrollo* | Espacio compartido **«Desarrollo»**, con «Todos los usuarios» como *Editar* |
| Etapa *Producción* | Espacio gestionado **«Producción»**, con «Todos los usuarios» como *Ver* |
| Etapa *Personal* | Sin espacio |

Las apps que estaban en Producción pasaron tal cual (no son copias: no tienen original ni versión) y quedan de solo
lectura. Las colecciones que no tenían dueño pasaron a **públicas**. El dueño de ambos espacios es el primer administrador.

### Colecciones

Una **colección** agrupa apps para encontrarlas rápido. **Organiza, no da acceso**: poner una app en una colección no se la
muestra a nadie; cada persona ve dentro de la colección solo las apps que su espacio le permite abrir.

- **Privada** (solo su dueño) o **Pública** (la ven todos). El administrador ve todas.
- Solo el dueño (o un administrador) la edita, la elimina o cambia sus apps. Para agregar una app hay que poder verla.
- Se gestionan en el menú de 9 puntos → **Colecciones** (`hub.html?page=colecciones`): **+ Crear colección**, abrirla,
  **+ Agregar dashboard**, quitar con el icono de papelera, **Editar** y **Eliminar**. Eliminar una colección no borra apps.

### Grupos

En **Configuración → Grupos** (solo administradores, permiso `users:manage`): **+ Nuevo grupo**, buscador, y por grupo los
iconos de **Gestionar miembros**, **Editar** y **Eliminar**. Los permisos de cada persona siguen viniendo de su rol; el grupo
solo define su rol **dentro de un espacio**. Al eliminar un grupo se quita de los espacios donde tenía acceso (las personas
no se borran). Los cambios quedan en la auditoría.

## A nivel visual

- Espacios usa los mismos componentes que el resto del hub: `q-greeting`, `cfg-bar`, `cn-card`, `cfg-modal` y las
  pastillas `ds-stage` (colores por etapa). Estilos en `frontend/css/hub.css`, `model.css` y `theme.css`.
- El catálogo (**Aplicaciones**) tiene pastillas de filtro por espacio: **Todas · Personal · cada espacio compartido · cada
  espacio gestionado**, y la casilla «solo mías».
- Las tarjetas de app muestran el espacio, «Publicada · vN» en una copia y «Tiene versión publicada» en el original.

## A nivel de desarrollo

### Datos (migración `20261215000000_espacios_grupos`)

| Tabla / columna | Contenido |
|---|---|
| `spaces` | `id, name (único), type (shared\|managed), description, owner_id` |
| `space_members` | `space_id, principal_type (user\|group\|all), principal_id ('*' para todos), roles_json` |
| `user_groups`, `user_group_members` | Grupos y sus miembros (borrado en cascada) |
| `apps.space_id` | Espacio de la app (`NULL` = personal) |
| `apps.source_app_id` | Original de una copia publicada |
| `apps.publish_version`, `published_at`, `published_by` | Versión de la copia (0 = no es copia) |
| `collections.owner_id`, `collection_items` | Dueño de la colección y sus apps (`position`) |

`apps.stage` sigue existiendo, pero se **deriva** del espacio.

### Reglas (`auth/AccessService.java`)

- Roles de una persona = unión de directos + grupos + `all` (`SpaceRepository.rolesOf`). El administrador cuenta como dueño.
- `canSee`: administrador, dueño de la app, o rol que abre en el tipo de espacio (compartido: owner, manage, edit, view;
  gestionado: owner, manage, contribute, view, operate; **no** `publish`).
- `canWrite`: personal = su dueño; compartido = owner, manage o edit; gestionado = solo lectura salvo `DELETE /apps/{id}`
  (manage/dueño) y `POST /script/run`, `POST /schedule/run`, `/schedule` (operate, manage o dueño).
- `canReload`: igual, para recargas fuera de una petición HTTP (automatizaciones).
- `visibleSheets`: un visualizador (sin `sheets:edit` ni `sheets:publish`) solo recibe hojas con visibilidad `publica`.

### Endpoints

| Método | Ruta | Descripción |
|---|---|---|
| GET | `/spaces` | Espacios de los que eres miembro (admin: todos), con `my_roles`, `members_count`, `apps_count` |
| POST | `/spaces` | `{name, type, description?}`. Compartido: `apps:create`; gestionado: administrador. 409 si el nombre existe |
| GET / PUT / DELETE | `/spaces/{id}` | Ver, editar `{name, description}` (no el tipo) y eliminar (409 si tiene apps). Editar y borrar: dueño, `manage` o admin |
| GET / PUT | `/spaces/{id}/members` | Lista (el dueño primero) y **reemplazo** de miembros `[{principal_type, principal_id, roles}]` |
| GET | `/spaces/share-targets` | `{users, groups}` a los que se puede dar acceso (solo quien crea o gestiona espacios) |
| GET / POST | `/users/groups` | Lista y alta `{name, description?, user_ids?}` (`users:manage`) |
| GET / PUT / DELETE | `/users/groups/{id}` | Detalle, edición `{name?, description?}` y borrado (lo quita de los espacios) |
| PUT | `/users/groups/{id}/members` | `{user_ids}` reemplaza los miembros |
| PUT | `/apps/{id}/space` | `{space_id\|null}`: mueve entre Personal y espacios compartidos |
| POST | `/apps/{id}/publish` | `{space_id, mode: new\|replace, target_app_id?, name?}` → 201 (new) o 200 (replace) con la `AppOut` de la copia |
| GET | `/apps/{id}/publications` | `{source, copies}` (solo lo que puedes ver) |
| POST | `/apps/{id}/duplicate` | `{name?}` → 201, copia en tu espacio personal |
| PUT | `/apps/{id}/stage` | Compatibilidad: ver arriba |
| GET / POST | `/collections` | Públicas y propias; alta `{name, description?, visibility: privada\|publica}` |
| GET / PUT / DELETE | `/collections/{id}` | Detalle, edición y borrado (dueño o admin) |
| POST / DELETE | `/collections/{id}/items`, `/collections/{id}/items/{appId}` | Agregar `{app_id}` y quitar una app |

`AppOut` incluye `space_id, space_name, space_type, source_app_id, publish_version, published_at, published_by`.

### Clases

- `web/SpaceController`, `web/GroupController`, `web/AppSpaceController`, `web/CollectionController`.
- `web/AppCopier`: copia profunda en una transacción (`copyToNew` para publicar como nueva y duplicar, `replaceContent` para
  reemplazar). Reescribe los ids internos (tablas, elementos maestros, hojas) en expresiones y documentos. Al reemplazar,
  empareja las hojas por `props.source_sheet_id` y los elementos maestros por tipo + nombre, para conservar sus ids. Los
  archivos de las tablas anteriores se borran solo cuando la transacción se confirma; si falla, se limpian los copiados.
- `repo/SpaceRepository`, `repo/GroupRepository`, `repo/CollectionRepository`.

### Frontend

`js/espacios.js` + `pages/espacios.html`, `js/publish-modal.js` (modales **Publicar** y **Mover**), `js/app-menu.js` (menú ⋯),
`js/catalogo.js` (filtro por espacio), `js/app.js` (miga con espacio y aviso de solo lectura), `js/hub.js` (Colecciones),
`js/configuracion.js` (pestaña Grupos).

### MCP (paridad)

`list_groups`, `create_group`, `update_group`, `delete_group`, `set_group_members`; `list_spaces`, `create_space`,
`get_space`, `update_space`, `delete_space`, `get_space_members`, `set_space_members`; `move_app_to_space`, `publish_app`,
`list_app_publications`, `duplicate_app`, `set_app_stage` (compatibilidad); `list_collections`, `create_collection`,
`get_collection`, `update_collection`, `add_app_to_collection`, `remove_app_from_collection`, `delete_collection`. Detalle y
rutas en [10](./10-mcp.md).

## Limitaciones

- El rol *Contribuir* de un espacio gestionado abre las apps, pero hoy no permite añadir hojas propias a una copia publicada.
- Una app migrada a «Producción» no tiene original, así que no hay a qué volver a publicar. Para cambiarla se **duplica**
  (queda en Personal), se edita y se **publica como nueva**; después se elimina la antigua si ya no se necesita.
- Los experimentos de ML siguen filtrándose por el permiso `ml:run`, no por el espacio de su app.
