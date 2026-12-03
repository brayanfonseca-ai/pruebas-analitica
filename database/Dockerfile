# PROTHEO · migraciones de base de datos (Prisma).
# Contenedor de un solo uso: aplica las migraciones pendientes y asegura los permisos del usuario de la
# aplicación. Luego termina.
FROM node:22-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /db
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY prisma ./prisma

USER node
CMD ["sh", "-c", "npx prisma migrate deploy && npm run -s grants"]
