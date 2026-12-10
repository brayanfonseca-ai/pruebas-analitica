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

```bash
cd /opt/protheo
git pull --ff-only
sudo docker compose up -d --build     # unos 3 minutos; las migraciones se aplican solas
sudo docker compose ps                # protheo y protheo-postgres «Up»
```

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

## Configuración de `.env` en producción

- `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`: generadas al instalar. No cambiarlas después: quedan fijas en el volumen.
- `PROTHEO_PORT=80`.
- `DATASENSE_ADMIN_EMAIL` / `DATASENSE_ADMIN_PASSWORD`: administrador inicial. Con ellas **no** se crean las
  cuentas de demostración (`admin123`, `editor123`, `viewer123`). Solo se usan cuando la base no tiene usuarios.
- `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY`, `DATASENSE_AI_REGION`: IA (Bedrock). Lo recomendable es
  reemplazarlas por un rol IAM de la instancia y borrarlas de `.env`.
- `DATASENSE_CONN_MAX_ROWS=200000`: máximo de filas por extracción. Con 3,8 GB de RAM no conviene subirlo;
  para más filas hay que agrandar la instancia (ver «Capacidad»).

## Red (Security Group de AWS)

Entrada necesaria: TCP 22 (solo desde la IP de la oficina) y TCP 80 (usuarios). Sin dominio, el acceso es por
HTTP: para HTTPS hace falta un dominio (o un balanceador de AWS con certificado de ACM).

## Capacidad

Cada tabla cargada vive en memoria mientras se usa. Con 3,8 GB caben con holgura extracciones de hasta
200.000 filas. En AWS la descarga desde Athena/S3 es mucho más rápida que desde una oficina, así que el límite
real es la memoria: para ~1.000.000 de filas por extracción hace falta una instancia de 16 GB (p. ej.
`t3.xlarge`) y subir `DATASENSE_CONN_MAX_ROWS`.
