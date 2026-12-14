-- Variables de la app (objetos Entrada variable, Deslizador, Botón y sustitución $(nombre) en expresiones).
-- CreateTable
CREATE TABLE "app_variables" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" TEXT NOT NULL DEFAULT '',
    "description" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "app_variables_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "app_variables_app_id_name_key" ON "app_variables"("app_id", "name");

-- AddForeignKey
ALTER TABLE "app_variables" ADD CONSTRAINT "app_variables_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;
