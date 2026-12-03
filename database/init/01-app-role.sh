#!/bin/sh
# Se ejecuta UNA sola vez, cuando PostgreSQL inicializa un volumen vacío.
# Crea el usuario con el que se conecta el backend (protheo_app): solo DML, sin DDL.
# El dueño del esquema es POSTGRES_USER (protheo), que es quien aplica las migraciones de Prisma.
set -e

: "${APP_DB_USER:=protheo_app}"
: "${APP_DB_PASSWORD:?Falta APP_DB_PASSWORD}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
     -v app_user="$APP_DB_USER" -v app_pass="$APP_DB_PASSWORD" -v owner="$POSTGRES_USER" -v db="$POSTGRES_DB" <<'EOSQL'
CREATE ROLE :"app_user" LOGIN PASSWORD :'app_pass';
GRANT CONNECT ON DATABASE :"db" TO :"app_user";
-- Nadie más que el dueño crea objetos en el esquema público.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO :"app_user";
-- Las tablas y secuencias que creen las migraciones (como dueño) quedan accesibles a la app.
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES FOR ROLE :"owner" IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
EOSQL

echo "Usuario de aplicación '$APP_DB_USER' creado."
