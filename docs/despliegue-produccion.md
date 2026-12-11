# Despliegue en producción (AWS EC2)

PROTHEO corre en una máquina Ubuntu 24.04 de AWS con Docker. Los mismos tres contenedores del entorno local:
`protheo-postgres`, `protheo-db-migrate` (migraciones, corre y termina) y `protheo` (aplicación en el puerto 80).

| Dato | Valor |
|---|---|
| Servidor | `ubuntu@18.188.106.193` (2 vCPU, 3,8 GB RAM + 4 GB swap, disco 19 GB) |
| Código | `/opt/protheo` (clon de `feature/informes-logico-datos`) |
| Configuración | `/opt/protheo/.env` (permisos 600, nunca en git) |
| Datos de tablas | `/opt/protheo/backend-springboot/data` (dueño: usuario `app` del contenedor, uid 999) |
| Base de datos | volumen Docker `protheo-pgdata` |
| Respaldos | `/var/backups/protheo` (diario 02:30, se guardan 14 días) |

## Entrar al servidor (desde Windows)

```powershell
ssh -i "$env:USERPROFILE\Documents\maquina_virtual\bi-analitica-qa.pem" ubuntu@18.188.106.193
```

## Publicar una versión nueva

**Antes de cada despliegue se respalda la base de datos.** Las migraciones de Prisma se aplican solas al arrancar y algunas
cambian datos (por ejemplo, la de espacios y grupos movió las apps de cada etapa a su espacio), así que el respaldo es el
único camino de vuelta si hay que deshacerlas.

```bash
cd /opt/protheo
# 1. Respaldo previo (queda junto a los diarios; anota el nombre para un posible retroceso)
sudo mkdir -p /var/backups/protheo
sudo docker exec protheo-postgres pg_dump -U protheo -d protheo | gzip | sudo tee /var/backups/protheo/db-previo-$(date +%Y%m%d-%H%M).sql.gz > /dev/null
ls -lh /var/backups/protheo | tail -3            # comprueba que el archivo no está vacío
git rev-parse --short HEAD                        # anota el commit actual (para retroceder)

# 2. Desplegar
git pull --ff-only
sudo docker compose up -d --build     # unos 3 minutos; las migraciones se aplican solas
sudo docker compose ps                # protheo y protheo-postgres «Up»
```

En un equipo de desarrollo con Windows el mismo respaldo se hace con `.\scripts\respaldar-bd.ps1` (deja `backups/protheo-<fecha>.dump`;
ver [base-de-datos.md](./base-de-datos.md#respaldos)).

## Retroceder un despliegue

Si la versión nueva falla, se vuelve al commit anterior (el que se anotó antes de desplegar):

```bash
cd /opt/protheo
git checkout <commit-anterior>                    # p. ej. el que mostró git rev-parse antes del despliegue
sudo docker compose up -d --build                 # reconstruye la imagen con el código anterior
sudo docker compose ps
sudo docker compose logs --tail 100 protheo       # confirma que arrancó bien
```

Esto devuelve **el código**. Las migraciones de la base **no se deshacen solas**: si el código anterior no funciona con el
esquema nuevo, o si la migración cambió datos que hay que recuperar, se restaura además el respaldo previo (sección
siguiente) **después** de volver al código anterior. Se pierde todo lo que se hizo en la plataforma desde el respaldo, así que
solo se hace si es imprescindible y se avisa al equipo. Para volver a la versión nueva más adelante: `git checkout <rama>` y
`git pull --ff-only`.

## Operación diaria

```bash
sudo docker compose logs -f --tail 200 protheo   # registro de la aplicación (Ctrl+C para salir)
sudo docker compose restart protheo              # reiniciar solo la aplicación
free -h; df -h /                                 # memoria y disco
ls -lh /var/backups/protheo                      # respaldos
```

Los contenedores tienen `restart: unless-stopped` y Docker arranca con la máquina: tras un reinicio de la
instancia PROTHEO vuelve solo.

## Restaurar un respaldo

```bash
cd /opt/protheo
sudo docker compose stop protheo
gunzip -c /var/backups/protheo/db-AAAAMMDD.sql.gz | sudo docker exec -i protheo-postgres psql -U protheo -d protheo
sudo tar -xzf /var/backups/protheo/data-AAAAMMDD.tar.gz -C /opt/protheo/backend-springboot
sudo docker compose start protheo
```

### Deshacer una migración (restaurar el respaldo previo)

El volcado en texto no trae `--clean`, así que la base se vacía antes de restaurar:

```bash
cd /opt/protheo
sudo docker compose stop protheo
sudo docker exec -i protheo-postgres psql -U protheo -d protheo -c "DROP SCHEMA public CASCADE; CREATE SCHEMA public;"
gunzip -c /var/backups/protheo/db-previo-AAAAMMDD-HHMM.sql.gz | sudo docker exec -i protheo-postgres psql -U protheo -d protheo
sudo docker compose up -d                          # db-migrate reaplica los permisos y arranca la aplicación
```

Con el código ya en el commit anterior, `db-migrate` solo aplicará las migraciones que ese código conoce. Los archivos de
tablas en `backend-springboot/data/` no cambian con una migración; si además hubo cargas big data o apps publicadas desde el
respaldo, sus carpetas quedan sin registro en la base y se pueden borrar a mano.

## Configuración de `.env` en producción

- `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`: generadas al instalar. No cambiarlas después: quedan fijas en el volumen.
- `PROTHEO_PORT=80`.
- `DATASENSE_ADMIN_EMAIL` / `DATASENSE_ADMIN_PASSWORD`: administrador inicial. Con ellas **no** se crean las
  cuentas de demostración (`admin123`, `editor123`, `viewer123`). Solo se usan cuando la base no tiene usuarios.
- `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, `DATASENSE_AI_REGION`: IA (Bedrock). Lo recomendable es
  reemplazarlas por un rol IAM de la instancia y borrarlas de `.env`.
- `DATASENSE_CONN_MAX_ROWS=200000`: máximo de filas por extracción. Con 3,8 GB de RAM no conviene subirlo;
  para más filas hay que agrandar la instancia (ver «Capacidad»). Para tablas de Athena de millones de filas existe la
  carga **big data** (abajo), que no tiene este tope.
- **Big data** (carga completa de tablas de Athena, ver [07](./modulos/07-conexiones.md)):
  - `DATASENSE_BIG_MEMORY=1GB`: memoria máxima del motor columnar DuckDB; lo que no cabe lo desborda a disco.
  - `DATASENSE_BIG_THREADS=2`: hilos del motor (en `application.yml`; no está en `docker-compose.yml`, se añade a `environment` si se quiere cambiar).
  - `JAVA_OPTS` ya trae `-XX:MaxRAMPercentage=55`: la JVM usa el 55 % de la RAM del contenedor y deja el resto a DuckDB,
    PostgreSQL y el sistema. Con 3,8 GB no subas `DATASENSE_BIG_MEMORY` de 1 GB; con una instancia de 16 GB puedes
    ponerlo en 4 GB y los hilos en 4.

## Red (Security Group de AWS)

Entrada necesaria: TCP 22 (solo desde la IP de la oficina) y TCP 80 (usuarios). Sin dominio, el acceso es por
HTTP: para HTTPS hace falta un dominio (o un balanceador de AWS con certificado de ACM).

## Capacidad

Cada tabla cargada vive en memoria mientras se usa. Con 3,8 GB caben con holgura extracciones de hasta
200.000 filas. En AWS la descarga desde Athena/S3 es mucho más rápida que desde una oficina, así que el límite
real es la memoria: para ~1.000.000 de filas por extracción hace falta una instancia de 16 GB (p. ej.
`t3.xlarge`) y subir `DATASENSE_CONN_MAX_ROWS`.

### Disco y big data

Una carga big data **no usa memoria por cada fila, usa disco**: Athena exporta la tabla a segmentos Parquet y PROTHEO los guarda
en el disco del servidor, en `/opt/protheo/backend-springboot/data/tables/<appId>/<tableId>.big/segmento-NNNNN.parquet`
(más una muestra de 20.000 filas en CSV). Con el disco de 19 GB hay poco margen:

- Antes de cargar una tabla grande, mira el espacio libre: `df -h /` y `du -sh /opt/protheo/backend-springboot/data`.
- PROTHEO se niega a empezar una carga si quedan menos de **2 GB libres**, pero eso no garantiza que la tabla entera quepa:
  el tamaño final es el del Parquet comprimido de la tabla y depende de los datos. Consulta en Athena el tamaño de la tabla
  (o carga antes una consulta acotada y mide su carpeta `.big`) antes de pedir la tabla completa.
- Mientras corre, la carga ocupa además una carpeta temporal `_carga-<id>.big` y DuckDB puede desbordar a `tables/_duckdb_tmp`.
- Publicar o duplicar una app que tiene tablas big data **copia** sus segmentos: cuenta el doble de disco.
- Para liberar espacio, elimina la tabla o la app desde la interfaz (borra sus segmentos). Si hace falta más disco,
  amplía el volumen de EBS y el sistema de archivos (`growpart` y `resize2fs`).
- Los respaldos diarios de `/var/backups/protheo` incluyen `data-*.tar.gz` de `data/`: con tablas big data crecerán mucho;
  revisa que el disco aguante 14 días de copias o excluye `*.big` del archivo.
