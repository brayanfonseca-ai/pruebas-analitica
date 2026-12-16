-- Modelado de datos (entidad-relación): un documento JSON por app con posiciones, relaciones explícitas,
-- estado de las asociaciones automáticas y tablas de enlace.
-- CreateTable
CREATE TABLE "data_model" (
    "app_id" TEXT NOT NULL,
    "doc_json" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,
    CONSTRAINT "data_model_pkey" PRIMARY KEY ("app_id")
);

-- AddForeignKey
ALTER TABLE "data_model" ADD CONSTRAINT "data_model_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;
