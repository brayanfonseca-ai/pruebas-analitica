-- CreateTable
CREATE TABLE "capsules" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "tags" TEXT NOT NULL DEFAULT '',
    "color" TEXT,
    "owner_id" TEXT NOT NULL,
    "visibility" TEXT NOT NULL DEFAULT 'private',
    "source_kind" TEXT NOT NULL DEFAULT 'table',
    "source_app_id" TEXT,
    "source_table" TEXT,
    "current_version" INTEGER NOT NULL DEFAULT 0,
    "rows" INTEGER NOT NULL DEFAULT 0,
    "columns" INTEGER NOT NULL DEFAULT 0,
    "size_bytes" BIGINT NOT NULL DEFAULT 0,
    "raw_bytes" BIGINT NOT NULL DEFAULT 0,
    "schema_json" TEXT NOT NULL DEFAULT '[]',
    "certified" INTEGER NOT NULL DEFAULT 0,
    "certified_by" TEXT,
    "certified_at" TEXT,
    "refreshed_at" TEXT,
    "last_status" TEXT,
    "last_message" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "capsules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "capsule_versions" (
    "capsule_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rows" INTEGER NOT NULL,
    "columns" INTEGER NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "raw_bytes" BIGINT NOT NULL,
    "schema_json" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "message" TEXT NOT NULL DEFAULT '',
    "author_id" TEXT,
    "author_name" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "capsule_versions_pkey" PRIMARY KEY ("capsule_id","version")
);

-- CreateTable
CREATE TABLE "capsule_shares" (
    "capsule_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'view',
    "shared_by" TEXT,
    "created_at" TEXT NOT NULL,

    CONSTRAINT "capsule_shares_pkey" PRIMARY KEY ("capsule_id","user_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "capsules_name_key" ON "capsules"("name");

-- CreateIndex
CREATE INDEX "capsules_owner_id_idx" ON "capsules"("owner_id");

-- CreateIndex
CREATE INDEX "capsules_source_app_id_idx" ON "capsules"("source_app_id");

-- CreateIndex
CREATE INDEX "capsule_shares_user_id_idx" ON "capsule_shares"("user_id");

-- AddForeignKey
ALTER TABLE "capsules" ADD CONSTRAINT "capsules_source_app_id_fkey" FOREIGN KEY ("source_app_id") REFERENCES "apps"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capsule_versions" ADD CONSTRAINT "capsule_versions_capsule_id_fkey" FOREIGN KEY ("capsule_id") REFERENCES "capsules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "capsule_shares" ADD CONSTRAINT "capsule_shares_capsule_id_fkey" FOREIGN KEY ("capsule_id") REFERENCES "capsules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Restricciones que Prisma no modela (se mantienen a mano).
ALTER TABLE "capsules" ADD CONSTRAINT "capsules_visibility_check" CHECK ("visibility" IN ('private', 'org'));
ALTER TABLE "capsule_shares" ADD CONSTRAINT "capsule_shares_access_check" CHECK ("access" IN ('view', 'edit'));
