-- Grupos de usuarios, espacios (compartidos y gestionados, como en Qlik Cloud), publicación de apps y colecciones
-- como simple organización. La etapa de una app (apps.stage) pasa a derivarse de su espacio.

-- AlterTable
ALTER TABLE "apps" ADD COLUMN     "published_at" TEXT,
ADD COLUMN     "published_by" TEXT,
ADD COLUMN     "publish_version" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "source_app_id" TEXT,
ADD COLUMN     "space_id" TEXT;

-- AlterTable
ALTER TABLE "collections" ADD COLUMN     "owner_id" TEXT;

-- CreateTable
CREATE TABLE "user_groups" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "user_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_group_members" (
    "group_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,

    CONSTRAINT "user_group_members_pkey" PRIMARY KEY ("group_id","user_id")
);

-- CreateTable
CREATE TABLE "spaces" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT,
    "owner_id" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "spaces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "space_members" (
    "space_id" TEXT NOT NULL,
    "principal_type" TEXT NOT NULL,
    "principal_id" TEXT NOT NULL,
    "roles_json" TEXT NOT NULL DEFAULT '[]',
    "created_at" TEXT NOT NULL,

    CONSTRAINT "space_members_pkey" PRIMARY KEY ("space_id","principal_type","principal_id")
);

-- CreateTable
CREATE TABLE "collection_items" (
    "collection_id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "collection_items_pkey" PRIMARY KEY ("collection_id","app_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "user_groups_name_key" ON "user_groups"("name");

-- CreateIndex
CREATE INDEX "user_group_members_user_id_idx" ON "user_group_members"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "spaces_name_key" ON "spaces"("name");

-- CreateIndex
CREATE INDEX "collection_items_app_id_idx" ON "collection_items"("app_id");

-- CreateIndex
CREATE INDEX "apps_space_id_idx" ON "apps"("space_id");

-- CreateIndex
CREATE INDEX "apps_source_app_id_idx" ON "apps"("source_app_id");

-- AddForeignKey
ALTER TABLE "apps" ADD CONSTRAINT "apps_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "apps" ADD CONSTRAINT "apps_source_app_id_fkey" FOREIGN KEY ("source_app_id") REFERENCES "apps"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_group_members" ADD CONSTRAINT "user_group_members_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "user_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_group_members" ADD CONSTRAINT "user_group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "space_members" ADD CONSTRAINT "space_members_space_id_fkey" FOREIGN KEY ("space_id") REFERENCES "spaces"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------------------------------------------
-- Datos existentes: las etapas pasan a ser espacios, con la misma visibilidad que tenían.
--   desarrollo -> espacio compartido «Desarrollo» (todos los usuarios con rol «edit»)
--   produccion -> espacio gestionado «Producción» (todos los usuarios con rol «view»)
--   personal   -> sin espacio
-- Las colecciones existentes eran visibles para todos: las que no tienen dueño pasan a públicas.
-- ---------------------------------------------------------------------------------------------------------------
INSERT INTO "spaces" ("id", "name", "type", "description", "owner_id", "created_at", "updated_at")
VALUES
  (md5('protheo-space-desarrollo'), 'Desarrollo', 'shared', 'Espacio compartido de desarrollo: aquí se construyen las apps antes de publicarlas.',
   (SELECT "id" FROM "users" WHERE "role" = 'admin' ORDER BY "created_at" LIMIT 1),
   to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  (md5('protheo-space-produccion'), 'Producción', 'managed', 'Espacio gestionado de producción: apps publicadas, de solo lectura para quien las consume.',
   (SELECT "id" FROM "users" WHERE "role" = 'admin' ORDER BY "created_at" LIMIT 1),
   to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

INSERT INTO "space_members" ("space_id", "principal_type", "principal_id", "roles_json", "created_at")
VALUES
  (md5('protheo-space-desarrollo'), 'all', '*', '["edit"]', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')),
  (md5('protheo-space-produccion'), 'all', '*', '["view"]', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));

UPDATE "apps" SET "space_id" = md5('protheo-space-desarrollo') WHERE "stage" = 'desarrollo';
UPDATE "apps" SET "space_id" = md5('protheo-space-produccion') WHERE "stage" = 'produccion';

UPDATE "collections" SET "visibility" = 'publica' WHERE "owner_id" IS NULL;
