-- Gateways de datos on-premises (agente saliente que ejecuta consultas en la red del cliente).
-- CreateTable
CREATE TABLE "data_gateways" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT,
    "name" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "token_hint" TEXT NOT NULL,
    "public_key" TEXT,
    "version" TEXT,
    "host_info" TEXT,
    "last_seen_at" TEXT,
    "created_at" TEXT NOT NULL,
    "revoked_at" TEXT,
    CONSTRAINT "data_gateways_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "data_gateways_token_hash_key" ON "data_gateways"("token_hash");

-- CreateIndex
CREATE INDEX "data_gateways_owner_id_idx" ON "data_gateways"("owner_id");
