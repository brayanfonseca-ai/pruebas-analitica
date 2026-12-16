# 16 · Automatizar: carga programada, alertas y salud de datos

Vista **Automatizar · alertas y salud** de cada app (selector de vistas → *Operar*, atajo `Alt+Shift+T`). La ve cualquiera que vea la app; programar la carga exige *Importar datos* (`data:import`).

> Para flujos más completos (recargar y luego consultar, pasar el resultado a un agente de IA y enviarlo por correo, WhatsApp o Teams) usa **Automatizaciones por nodos** ([18](./18-automatizaciones.md)). Pueden arrancar al recargar los datos o al dispararse una de estas alertas.

## Salud de datos
Puntaje 0–100 (Buena ≥ 85, Regular ≥ 60, Mala) con los problemas ordenados por gravedad y una recomendación:
- **Crítico** (−25 c/u): tabla vacía; perdió ≥ 50 % de filas frente a la carga anterior; la última carga programada falló.
- **Advertencia** (−8 c/u, máx. −48): perdió ≥ 20 % de filas; columna totalmente vacía o con ≥ 50 % vacíos; ≥ 5 % de filas duplicadas; números mezclados con texto en una columna casi numérica; datos más recientes con más de 120 días; carga programada atrasada o con advertencias.
- **Aviso** (−2 c/u, máx. −10): 20–50 % vacíos; columnas con un único valor (agrupadas por tabla); pocos duplicados; datos de 45–120 días; app sin carga programada.
- Por tabla muestra filas, variación frente a la carga anterior (`table_loads`), fecha de carga y dato más reciente.

## Carga programada
- Frecuencias: **cada N minutos** (5–10080), **cada hora**, **diaria** a una hora, **semanal** (día + hora). Una por app.
- Corre el mismo «Cargar datos» del editor (re-extrae de las conexiones) **con los permisos de quien la guardó**. Si esa persona ya no existe o está inactiva, la ejecución falla y queda registrado.
- **Avisarme**: solo si falla (por defecto), siempre o nunca → evento en la campana de quien programó. Si tras la carga hay problemas críticos de salud, también avisa.
- **Ejecutar ahora** y **Historial de cargas** (manuales desde el editor, programadas y «ejecutar ahora», con estado, duración y detalle; se guardan las últimas 60).
- El reloj del servidor (`AutomationService.tick`, cada 30 s) ejecuta lo que toca; la próxima ejecución se fija antes de correr.

## Alertas
- Medida: **expresión fx** (simple o compuesta, p. ej. `Count([FECHA RETIRO]) / Count([CEDULA]) * 100`) o una **medida maestra** (las certificadas con ✓).
- Condición: `>`, `≥`, `<`, `≤`, `=`, `≠` o **cambia más de X %** respecto a la revisión anterior. Filtro opcional (campo + valores).
- Revisión: **cada vez que se recargan los datos** (por defecto) o **cada N minutos**.
- Al **dispararse** y al **resolverse** avisan en la campana de su dueño (no se repite mientras siga disparada). Estados: *Disparada*, *En calma*, *Error* (la medida ya no se puede calcular) y *Sin revisar*.
- Son personales: cualquiera que vea la app (también un visualizador en Producción) crea las suyas; editar o borrar una ajena exige ser administrador o tener `apps:publish`.

## Campana
La tiene **todo usuario** y cada campana es **solo de esa persona**, administrador incluido: nunca muestra la actividad de otros.

**Qué entra en la campana de una persona**

| Grupo | `kind` | Cuándo | Para quién (`user_id`) |
|---|---|---|---|
| Su actividad | `app`, `publish`, `sheet`, `table`, `master`, `connection`, `collection`, `experiment`, `run` | Al crear el objeto (UI, API REST o MCP) | Quien hizo la petición |
| Alertas y recargas | `alert`, `alert_ok`, `reload`, `reload_fail`, `health` | Al dispararse/resolverse la alerta o terminar la carga programada | Dueño de la alerta / de la programación |
| Agente de guardia | `insight` | Al revisar tras una carga o a diario | Dueño del agente |
| Flujos | `flow` | Nodo «Aviso en la campana» | Dueño del flujo |
| Cápsulas | `capsule`, `capsule_fail` | Al compartirla / al fallar su actualización | Destinatario / dueño |
| Dirigido a ella | `share_space`, `share_connection`, `comment` | Al añadirla a un espacio (directo o por grupo), compartirle una conexión o comentar en su app | El destinatario, nunca quien actúa |

**Cómo se registra.** Un único punto, `repo/ActivityLog.java`, escribe en `automation_events` con el `user_id` de la persona a quien pertenece el evento:
`record(userId, …)` (dueño explícito), `recordAsActor(…)` (usuario autenticado de la petición en curso; en hilos de fondo
no hay actor y no se escribe nada) y `notifyOthers(recipients, actorId, …)` (avisos dirigidos, excluye a quien actúa).
Lo llaman los repositorios que crean los objetos (`AppRepository`, `AppCopier`, `SheetRepository`, `TableRepository`,
`MasterItemRepository`, `ConnectionRepository`, `CollectionRepository`, `ExperimentRepository`, `SpaceRepository`,
`CommentRepository`), así UI, API y MCP pasan por el mismo camino. Los servicios de fondo (`AutomationService`,
`WatchdogService`, `FlowEngine`, `CapsuleService`) usan `NotificationRepository.addEvent(…, ownerId)`, que delega en `ActivityLog.record`.

**Histórico.** Antes la campana se derivaba de `created_at` de las tablas, sin autor, y el administrador veía todo. Eso se
retiró. Al abrir la campana por primera vez tras el arranque se atribuyen los últimos 30 días solo donde hay dueño fiable
(`apps.owner_id`, `collections.owner_id`, `data_connections.owner_id`, ids `bf-*`, idempotente y sin duplicar lo que ya
registró `ActivityLog`). Hojas, tablas, maestros y ML anteriores no tienen autor y no se atribuyen a nadie.

**Lectura por usuario.** `notification_state` guarda `<userId>:read_all_at` y `<userId>:cleared_at`; `notification_reads`,
`<userId>|<nid>`. «Marcar todo como leído» y «Vaciar» (que no borra datos) solo afectan a quien los pulsa, y el contador `unread` es propio.
Al borrar una cuenta (`UserRepository.delete`) se borran sus eventos y su estado de lectura.
Los avisos emergentes de `topbar.js` salen del mismo feed y omiten lo que la persona acaba de hacer ella misma.

No hay vista global de actividad en la campana. Para cambios de seguridad (roles, permisos, cuentas) está la auditoría (`GET /users/audit`, permiso `audit:view`).

## API
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/apps/{id}/schedule` | `{schedule \| null, runs}` |
| PUT/DELETE | `/apps/{id}/schedule` | `{frequency, interval_minutes?, time_of_day?, weekday?, notify?, enabled?}` (`data:import`) |
| POST | `/apps/{id}/schedule/run` | Ejecuta la carga ahora → `{ok, status, message, log, tables, alerts_checked}` |
| GET | `/apps/{id}/reload-runs?limit=` | Historial de cargas |
| GET/POST | `/apps/{id}/alerts` | Lista / crea `{name, expression \| master_id, op, threshold, selections?, check_mode?, interval_minutes?, enabled?}` |
| PUT/DELETE | `/apps/{id}/alerts/{alertId}` | Edita / borra (dueño o `apps:publish`) |
| POST | `/apps/{id}/alerts/{alertId}/check` | Revisa ahora |
| GET | `/apps/{id}/health` | Salud de datos |
| GET | `/notifications?limit=&unread=` | Campana propia `{items, unread, total}` (todo usuario, `dashboard:view`) |
| POST | `/notifications/read-all`, `/notifications/{id}/read`, `/notifications/clear` | Estado de lectura de quien llama |

Tablas: `schedules`, `reload_runs`, `table_loads`, `alerts`, `automation_events`.

## MCP
`get_schedule`, `set_schedule`, `delete_schedule`, `run_reload_now`, `list_reload_runs`, `list_alerts`, `save_alert`, `check_alert`, `delete_alert`, `get_data_health`; `list_notifications` devuelve la campana del usuario del MCP (ids `evt:*`).

## Archivos
`backend-springboot/.../automation/AutomationService.java`, `HealthService.java`, `AutomationController.java`; `repo/NotificationRepository.java`, `web/NotificationController.java`, `web/ScriptController.java` (`runAs` + evento `ReloadDone`); `frontend/js/app-automatizar.js`, `topbar.js`, `css/theme.css` (sección 36).
