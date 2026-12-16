-- Preparar datos → Unificar: receta de la tabla unificada (tabla base y combinaciones) para reconstruirla en cada carga.
ALTER TABLE "table_prepare" ADD COLUMN IF NOT EXISTS "recipe_json" TEXT;
