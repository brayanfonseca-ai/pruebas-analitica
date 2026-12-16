-- Permisos por pantalla: «Preparar datos» (data:prepare) y «Tablas y campos» (data:fields) se separan de «Modelado de datos».
-- Los roles guardados que ya tenían data:model los conservan, para que nadie pierda acceso con el cambio.
UPDATE "custom_roles" SET "permissions" = "permissions" || ',data:prepare,data:fields'
 WHERE (',' || "permissions" || ',') LIKE '%,data:model,%' AND (',' || "permissions" || ',') NOT LIKE '%,data:prepare,%';
UPDATE "role_permissions" SET "permissions" = "permissions" || ',data:prepare,data:fields'
 WHERE (',' || "permissions" || ',') LIKE '%,data:model,%' AND (',' || "permissions" || ',') NOT LIKE '%,data:prepare,%';
