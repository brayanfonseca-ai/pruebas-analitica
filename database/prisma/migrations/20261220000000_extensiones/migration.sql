-- Extensiones de visualización (gráficas personalizadas) subidas como .zip, compatibles con las extensiones de Qlik
-- Sense (.qext + módulo AMD). Los archivos viven en {data-dir}/extensions/{id}/.
-- CreateTable
CREATE TABLE "extensions" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "version" TEXT,
    "author" TEXT,
    "icon" TEXT,
    "type" TEXT NOT NULL DEFAULT 'visualization',
    "entry" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT,
    "created_at" TEXT NOT NULL,
    "updated_at" TEXT NOT NULL,

    CONSTRAINT "extensions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "extensions_name_key" ON "extensions"("name");
