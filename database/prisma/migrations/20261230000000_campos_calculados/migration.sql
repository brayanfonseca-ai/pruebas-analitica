-- Campos calculados por fila de una tabla (Gestor de datos: Añadir campo → Campo calculado).
-- CreateTable
CREATE TABLE "calculated_fields" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "table_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "expr" TEXT NOT NULL,
    "description" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    CONSTRAINT "calculated_fields_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "calculated_fields_table_id_name_key" ON "calculated_fields"("table_id", "name");

-- CreateIndex
CREATE INDEX "calculated_fields_app_id_idx" ON "calculated_fields"("app_id");

-- AddForeignKey
ALTER TABLE "calculated_fields" ADD CONSTRAINT "calculated_fields_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "calculated_fields" ADD CONSTRAINT "calculated_fields_table_id_fkey" FOREIGN KEY ("table_id") REFERENCES "tables"("id") ON DELETE CASCADE ON UPDATE CASCADE;
