#!/usr/bin/env bash
# Despliegue de PROTHEO/ZENTRA en el servidor. Se ejecuta DENTRO del servidor, en /opt/protheo.
#
#   cd /opt/protheo && ./scripts/deploy.sh
#
# Hace, en orden:
#   1. Respaldo de la base de datos (pg_dump) en backups/, con la fecha.
#   2. Trae los cambios del repositorio (git pull --ff-only: no mezcla, solo avanza).
#   3. Reconstruye y levanta los contenedores.
#   4. LIMPIA la caché de build y las imágenes viejas de Docker.
#
# El paso 4 es lo que evita que el disco se llene con cada despliegue: la caché de build
# y las imágenes antiguas se acumulan en cada «--build» y, si no se borran, saturan el disco
# hasta que la carga Big Data deja de funcionar (exige 2 GB libres). Con este paso el disco
# se mantiene solo y no hay que limpiarlo a mano.
set -euo pipefail
cd "$(dirname "$0")/.."

echo "==> 1/4  Respaldo de la base de datos"
mkdir -p backups
STAMP="$(date +%Y%m%d-%H%M%S)"
docker compose exec -T postgres pg_dump -U protheo protheo | gzip > "backups/protheo-${STAMP}.sql.gz"
echo "    backups/protheo-${STAMP}.sql.gz"
# Conserva solo los 7 respaldos más recientes (evita que los backups llenen el disco a su vez).
ls -1t backups/protheo-*.sql.gz 2>/dev/null | tail -n +8 | xargs -r rm -f

echo "==> 2/4  Traer cambios del repositorio"
git pull --ff-only

echo "==> 3/4  Reconstruir y levantar"
docker compose up -d --build

echo "==> 4/4  Limpiar Docker (caché de build e imágenes huérfanas)"
docker image prune -f
docker builder prune -f

echo "==> Listo. Disco:"
df -h / | tail -1
