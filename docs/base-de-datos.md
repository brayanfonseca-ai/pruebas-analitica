# Base de datos: PostgreSQL + Prisma

PROTHEO guarda sus metadatos en **PostgreSQL 16**, en la base **`protheo`**: apps, hojas, modelo, usuarios,
sesiones, conexiones, experimentos de ML, automatizaciones, agentes, conocimiento y auditoría. Los **datos** de cada
tabla cargada siguen en CSV (`backend-springboot/data/tables/<appId>/<tableId>.csv`), que es lo que lee el motor
analítico.

## Quién hace qué

| Pieza | Responsabilidad |
|---|---|
| **Prisma** (`database/`) | Define el esquema (`prisma/schema.prisma`), genera las migraciones SQL versionadas (`prisma/migrations/`) y las aplica (`prisma migrate deploy`). Es la **única** fuente de verdad de la estructura. |
| **Backend Java** | Se conecta por JDBC con un pool HikariCP y lee/escribe filas con `JdbcTemplate` y SQL parametrizado. **No crea ni altera tablas**: al arrancar solo comprueba que el esquema exista (`DatabaseConfig.SchemaInitializer`) y, si falta, se detiene con un mensaje que indica aplicar las migraciones. |
| **Contenedor `db-migrate`** | Corre en cada `docker compose up`: aplica migraciones pendientes y asegura los permisos de la aplicación (`prisma/grants.sql`). La aplicación no arranca hasta que termina bien. |

Prisma es una herramienta de Node.js; el backend es Java, así que Prisma gobierna el esquema y las migraciones y
Java usa el driver oficial de PostgreSQL.

## Usuarios de la base

| Usuario | Para qué | Permisos |
|---|---|---|
| `protheo` | Dueño del esquema. Lo usan Prisma (migraciones) y la administración. | Todos (superusuario del contenedor). |
| `protheo_app` | Con el que se conecta el backend. | Solo `SELECT/INSERT/UPDATE/DELETE` y uso de secuencias. Sin DDL, sin acceso a `_prisma_migrations`. |

- Las contraseñas viven en **`.env`** en la raíz (fuera de git). Plantilla: [`.env.example`](../.env.example).
  `POSTGRES_PASSWORD` es la de `protheo` y `APP_DB_PASSWORD` la de `protheo_app`.
- `protheo_app` se crea **una sola vez**, cuando PostgreSQL inicializa un volumen vacío
  (`database/init/01-app-role.sh`). Cambiar `APP_DB_PASSWORD` después exige
  `ALTER ROLE protheo_app PASSWORD '…'` o recrear el volumen.
- PostgreSQL publica el puerto solo en **`127.0.0.1:5432`**: la red local llega a la aplicación (8080), no a la base.

## Conectarse

**pgAdmin 4 Desktop** (interfaz gráfica): `winget install -e --id PostgreSQL.pgAdmin`. En pgAdmin:
*Register → Server…* · pestaña *General*: nombre `PROTHEO` · pestaña *Connection*: host `127.0.0.1`, puerto `5432`,
base `protheo`, usuario `protheo`, contraseña `POSTGRES_PASSWORD` de `.env` (marca «Save password»).

```powershell
# Consola SQL dentro del contenedor
docker exec -it protheo-postgres psql -U protheo -d protheo

# Desde una herramienta del equipo (DBeaver, pgAdmin, DataGrip…)
#   host 127.0.0.1 · puerto 5432 · base protheo · usuario protheo (o protheo_app) · contraseña de .env

# Explorador visual de Prisma (requiere Node.js)
cd database
npm install
$env:DATABASE_URL="postgresql://protheo:<POSTGRES_PASSWORD>@localhost:5432/protheo?schema=public"
npx prisma studio
```

## Tablas

| Grupo | Tablas |
|---|---|
| Aplicaciones y modelo | `apps`, `tables`, `columns`, `app_sheets`, `collections`, `master_items`, `master_item_versions`, `scripts`, `script_versions`, `associations`, `table_sources`, `field_overrides`, `logical_model` |
| Espacios, grupos y colecciones | `spaces` (compartidos y gestionados), `space_members` (usuario, grupo o todos, con sus roles en JSON), `user_groups`, `user_group_members`, `collection_items`; columnas `apps.space_id`, `source_app_id`, `publish_version`, `published_at`, `published_by` y `collections.owner_id` (migración `20261215000000_espacios_grupos`; ver [24](./modulos/24-espacios-y-publicacion.md)) |
| Machine Learning | `ml_experiments` (fuente: `app_id` + `table_ref`, o `capsule_id`), `ml_runs` |
| Seguridad | `users`, `sessions`, `role_permissions`, `custom_roles`, `security_audit` |
| Conexiones | `data_connections`, `connection_shares` |
| Notas para el agente | `app_notes`, `table_notes`, `column_notes` |
| Embedding | `embeds` |
| Análisis | `notebooks`, `comments` |
| Notificaciones | `notification_state`, `notification_reads`, `automation_events` |
| Automatización | `schedules`, `reload_runs`, `table_loads`, `alerts`, `action_lists`, `watchdogs`, `flows`, `flow_runs`, `flow_credentials` |
| Agentes y conocimiento | `agents`, `agent_conversations`, `knowledge_settings`, `knowledge_docs`, `knowledge_entities`, `knowledge_edges` |
| Cápsulas | `capsules` (origen: app y tabla, archivo, o conexión con `source_conn_id` → `data_connections` y `source_params` en JSON), `capsule_versions`, `capsule_shares` (los archivos `.pcap` van en `data/capsules/<id>/v<n>.pcap`) |

Convenciones del esquema (las que espera el SQL del backend):

- Ids de texto generados por la aplicación; fechas como texto ISO-8601 UTC; las sesiones guardan milisegundos (`bigint`).
- Indicadores 0/1 como `integer` y documentos JSON como `text` (columnas `*_json`).
- Borrar una app borra en cascada sus tablas, hojas, maestros, scripts, notas, embeds, cuadernos, alertas, etc.
- `columns.seq`, `field_overrides.seq` y `table_loads.seq` son autoincrementales: conservan el orden de inserción.
- `master_items.kind` solo admite `dimension` o `measure`; `capsules.visibility`, `private` u `org`; `capsule_shares.access`,
  `view` o `edit` (restricciones `CHECK` añadidas a mano en las migraciones).
- Secretos: `data_connections.config_json` y `flow_credentials.config_json` guardan credenciales de terceros. La API
  las enmascara; trata cualquier respaldo de la base como información sensible.

## Cambiar el esquema

1. Edita `database/prisma/schema.prisma`.
2. Con la base local arriba (`docker compose up -d postgres`):
   ```powershell
   cd database
   npm install
   $env:DATABASE_URL="postgresql://protheo:<POSTGRES_PASSWORD>@localhost:5432/protheo?schema=public"
   npx prisma migrate dev --name <descripcion-del-cambio>
   ```
   Esto genera `prisma/migrations/<fecha>_<nombre>/migration.sql`. **Súbelo a git.**
3. Ajusta el SQL del backend que use las columnas nuevas.
4. `docker compose up -d --build`: `db-migrate` aplica la migración antes de arrancar la aplicación.

Nunca edites a mano una migración ya aplicada. Para corregirla, crea una nueva.

## Respaldos

Los respaldos van a `backups/` en la raíz (fuera de git: contienen usuarios y credenciales de conexiones).

```powershell
.\scripts\respaldar-bd.ps1                     # crea backups/protheo-<fecha>.dump y comprueba que se lea
.\scripts\restaurar-bd.ps1                     # restaura el más reciente (pide confirmación: reemplaza la base)
.\scripts\restaurar-bd.ps1 -Archivo backups\protheo-20261203-160000.dump
```

El respaldo es un `pg_dump -Fc` (comprimido). La restauración detiene la aplicación, ejecuta `pg_restore --clean`,
vuelve a aplicar los permisos de `protheo_app` (servicio `db-migrate`) y arranca todo de nuevo.

Hasta diciembre de 2026 PROTHEO usaba SQLite. Sus datos se pasaron a PostgreSQL una sola vez; el primer respaldo
de `backups/` es el estado justo después de esa importación.

Respalda también `backend-springboot/data/tables/` (los CSV y, en las cargas big data, las carpetas `<tableId>.big` con los segmentos Parquet, que pueden ser grandes). `docker compose down` conserva los datos; 
`docker compose down -v` **borra el volumen `protheo-pgdata`** con toda la base.
