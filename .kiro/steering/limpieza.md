---
inclusion: always
---

# Repositorio limpio: solo lo que el desarrollo necesita para funcionar

Exigencia del usuario, permanente. Al terminar **cada** tarea:

1. **Borra todo lo temporal que creaste**: scripts de prueba o de ayuda (`_tmp_*`, `qa-*`, `*.test.*` sueltos),
   archivos de salida (`_*.txt`, logs), clientes MCP de verificación, capturas y perfiles de navegador.
   Verificar está bien; dejar el material de la verificación, no.
2. **No agregues** datos de ejemplo, colecciones de Postman, maquetas, scaffolds, código comentado ni archivos
   «por si acaso». Si algo solo sirve para probar, no entra al repositorio.
3. **No dejes artefactos de compilación ni dependencias instaladas** que el flujo normal regenera
   (`backend-springboot/target/`, `database/node_modules/`). Excepción: `mcp-server/node_modules` y
   `mcp-server/dist`, que usa el cliente MCP de Kiro.
4. **Datos del usuario**: antes de borrar cualquier dato (bases, CSV de `data/tables/`), haz y comprueba un respaldo
   en `backups/` y avísale. Nunca borres `.env`.
5. Si quitas algo, quita también sus referencias en `docs/`, `README.md` y `frontend/help/ayuda.json`.
