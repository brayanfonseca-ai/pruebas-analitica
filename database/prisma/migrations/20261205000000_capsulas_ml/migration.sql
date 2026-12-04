-- Experimentos de ML sobre cápsulas: la fuente de un experimento puede ser la tabla de una app (app_id + table_ref)
-- o una cápsula (capsule_id), sin cargarla en ninguna app. Si se borra la cápsula, el experimento se conserva con
-- sus ejecuciones y avisa que perdió su fuente.

-- AlterTable
ALTER TABLE "ml_experiments" ALTER COLUMN "app_id" DROP NOT NULL,
ADD COLUMN     "capsule_id" TEXT;

-- CreateIndex
CREATE INDEX "ml_experiments_capsule_id_idx" ON "ml_experiments"("capsule_id");

-- AddForeignKey
ALTER TABLE "ml_experiments" ADD CONSTRAINT "ml_experiments_capsule_id_fkey" FOREIGN KEY ("capsule_id") REFERENCES "capsules"("id") ON DELETE SET NULL ON UPDATE CASCADE;
