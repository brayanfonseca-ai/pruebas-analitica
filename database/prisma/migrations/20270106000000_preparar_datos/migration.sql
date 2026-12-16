-- Preparar datos: pipeline de pasos aplicados por tabla (estilo Power Query).
-- CreateTable
CREATE TABLE "table_prepare" (
    "app_id" TEXT NOT NULL,
    "table_id" TEXT NOT NULL,
    "steps_json" TEXT NOT NULL DEFAULT '[]',
    "applied_at" TEXT,
    "raw_path" TEXT,
    "state" TEXT NOT NULL DEFAULT 'draft',
    "updated_at" TEXT NOT NULL,
    CONSTRAINT "table_prepare_pkey" PRIMARY KEY ("table_id")
);

-- CreateIndex
CREATE INDEX "table_prepare_app_id_idx" ON "table_prepare"("app_id");

-- AddForeignKey
ALTER TABLE "table_prepare" ADD CONSTRAINT "table_prepare_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "table_prepare" ADD CONSTRAINT "table_prepare_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;
