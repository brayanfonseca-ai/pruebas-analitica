-- Uso de los tableros: cada vez que alguien abre una app (sheet_id vacío) o una de sus hojas. Alimenta el tablero
-- de uso de Inicio (visitas, personas, tendencia y tableros sin uso). Se borra con su app.

-- CreateTable
CREATE TABLE "app_views" (
    "id" TEXT NOT NULL,
    "app_id" TEXT NOT NULL,
    "sheet_id" TEXT,
    "user_id" TEXT,
    "viewed_at" TEXT NOT NULL,

    CONSTRAINT "app_views_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "app_views_app_id_viewed_at_idx" ON "app_views"("app_id", "viewed_at");

-- CreateIndex
CREATE INDEX "app_views_user_id_viewed_at_idx" ON "app_views"("user_id", "viewed_at");

-- AddForeignKey
ALTER TABLE "app_views" ADD CONSTRAINT "app_views_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE CASCADE ON UPDATE CASCADE;
