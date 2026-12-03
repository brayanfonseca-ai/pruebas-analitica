-- Permisos del usuario de la aplicación (protheo_app): solo lectura y escritura de filas.
-- No puede crear, alterar ni borrar tablas: la estructura la gobiernan las migraciones de Prisma.
-- Idempotente: se ejecuta tras cada «prisma migrate deploy» (servicio db-migrate).
GRANT USAGE ON SCHEMA public TO protheo_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO protheo_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO protheo_app;
-- El historial de migraciones es de Prisma, no de la aplicación.
REVOKE ALL ON TABLE _prisma_migrations FROM protheo_app;
