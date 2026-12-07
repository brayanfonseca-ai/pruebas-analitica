-- Cápsulas creadas desde una conexión (Athena, SQL, S3, API…): se guarda la conexión y los parámetros de la
-- extracción (tabla o consulta, base, modo, límite y transformaciones) para volver a extraer al actualizar.
-- Si se borra la conexión, la cápsula conserva sus versiones y avisa que perdió su origen.

-- AlterTable
ALTER TABLE "capsules" ADD COLUMN     "source_conn_id" TEXT,
ADD COLUMN     "source_params" TEXT;

-- CreateIndex
CREATE INDEX "capsules_source_conn_id_idx" ON "capsules"("source_conn_id");

-- AddForeignKey
ALTER TABLE "capsules" ADD CONSTRAINT "capsules_source_conn_id_fkey" FOREIGN KEY ("source_conn_id") REFERENCES "data_connections"("id") ON DELETE SET NULL ON UPDATE CASCADE;
