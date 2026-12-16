# Módulo: Gateway de datos (SQL Server en la red del cliente)

Cuando PROTHEO corre en la nube (por ejemplo un EC2 de AWS) y el SQL Server está en la red interna del cliente, PROTHEO
no puede abrir esa conexión. El **gateway** es un agente pequeño que el cliente instala en un equipo de su red que sí ve el
SQL Server. El agente se conecta **hacia afuera** a PROTHEO por HTTPS, recibe las peticiones y las ejecuta en el SQL Server
local. Es el mismo modelo que el *On-premises data gateway* de Power BI.

## A nivel de usuario

### Crear un gateway
1. **Conexiones → pestaña Gateways → + Nuevo gateway**, con un nombre (por ejemplo «Oficina Bogotá»).
2. PROTHEO muestra el token `gwt_…` **una sola vez**. Se copia y se entrega a quien instala el agente.
3. Cada tarjeta muestra el estado (**En línea**, **Desconectado**, **Pendiente** hasta la primera señal, **Revocado**), la
   última señal, la versión del agente, el equipo y cuántas conexiones lo usan. Acciones: **Probar**, **Renombrar**,
   **Nuevo token**, **Revocar** y **Eliminar**.

### Instalar el agente en el cliente
Pasos completos en [`gateway/README.md`](../../gateway/README.md). Resumen:

1. Equipo Windows de la red del cliente con Node.js 18 o superior y acceso TCP al SQL Server.
2. Copiar la carpeta `gateway/` (por ejemplo a `C:\PROTHEO\gateway`).
3. PowerShell como administrador:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install-service.ps1 -Url https://protheo.tu-empresa.com -Token gwt_xxxxx
   ```
   Opcional: `-AllowedHost sql01.miempresa.local,10.0.0.5` para limitar a qué servidores puede conectarse.
4. En unos segundos el gateway aparece **En línea** en PROTHEO.

Red necesaria: solo **salida HTTPS (443)** del equipo hacia PROTHEO. No se abre ningún puerto de entrada, no hace falta VPN ni
publicar el SQL Server. Esta versión no usa un proxy HTTP explícito.

### Crear una conexión vía gateway
**Conexiones → + Nueva conexión → Microsoft SQL Server**. En **Conectar vía gateway** se elige el gateway. El servidor se
escribe **como lo ve el equipo del gateway** (`10.0.0.5`, `SQL01\SQLEXPRESS`, `sql01,1433`). El resto (usuario, contraseña,
base, autenticación SQL o de Windows, cifrado) es igual que en la conexión directa. Desde ahí todo funciona igual: **Probar**,
explorar esquemas y tablas, vista previa, carga parcial, muestra, todo y **Big data**.

El formulario valida antes de llamar al servidor: servidor obligatorio (nombre o IP, sin espacios ni `http://`), puerto entero
entre 1 y 65535 (opcional; vacío = 1433), base, usuario y contraseña (y dominio con autenticación de Windows, que es el único
caso en que se muestra ese campo). El campo con el problema se marca en rojo. **Probar conexión** y **Crear** se deshabilitan
mientras la prueba está en curso. Conectando por **IP con cifrado**, el agente usa un nombre TLS neutro (Node no admite una IP como
SNI); con «Confiar en el certificado del servidor» desactivado y una IP, el certificado no puede validarse: usa el nombre del servidor.

### Conexión directa a SQL Server (sin gateway)
Sirve cuando PROTHEO sí ve el servidor. Admite `SERVIDOR\INSTANCIA`, `SERVIDOR,PUERTO`, `tcp:SERVIDOR` y `SERVIDOR:PUERTO`,
autenticación SQL o de Windows (`authType`, `domain`), `encrypt` y `trustServerCertificate`. Los errores salen en español con
la causa probable: servidor o puerto inalcanzable (con la sugerencia de usar un gateway), inicio de sesión rechazado, base
inexistente, certificado no confiable, instancia con nombre sin SQL Browser.

### Límites y errores claros
- Cargas normales: máximo 200.000 filas (`DATASENSE_CONN_MAX_ROWS`). Para más, el modo **Big data**.
- El gateway solo ejecuta `SELECT` / `WITH`. Rechaza `INSERT`, `UPDATE`, `DELETE`, `EXEC`, `INTO` y similares.
- Si el gateway está desconectado, la conexión responde «El gateway … está desconectado» en lugar de quedarse esperando.

## A nivel de desarrollo

### Arquitectura
```
 Cliente (red interna)                          PROTHEO (nube)
 ┌──────────────┐   HTTPS saliente   ┌───────────────────────────┐
 │ Agente       │ ─── poll (≈20 s) ─▶│ GatewayAgentController    │
 │ gateway/     │ ◀── trabajo ─────── │   /api/v1/gateway-agent   │
 │ (Node.js)    │ ─── lotes ────────▶│ GatewayService (colas)    │
 └──────┬───────┘                    └────────────┬──────────────┘
        │ TCP 1433                                │ JdbcExecutor (conector sqlserver con gatewayId)
   ┌────▼─────┐                                   ▼
   │ SQL Srv  │                         probar · explorar · vista previa · cargar · big data
   └──────────┘
```
El transporte es **long-polling HTTPS** (no WebSocket): pasa por proxies y balanceadores normales y no exige conexiones
persistentes. El agente pregunta cada ~20 s; mientras ejecuta trabajos largos envía señales de vida.

- **Registro y token**: `POST /api/v1/gateways` crea el gateway y devuelve el token `gwt_…` en claro una sola vez. La base
  guarda solo el hash (SHA-256) y una pista de los últimos caracteres (`data_gateways`, migración
  `database/prisma/migrations/20270105000000_gateways`).
- **Peticiones**: `GatewayService.call()` encola un trabajo (`ping`, `test`, `browse`, `query`) para el gateway; el agente lo
  recoge en `POST /gateway-agent/poll`. Los resultados llegan por `POST /gateway-agent/jobs/{id}/chunk` como lotes
  (`columns`, `rows`, `done`, `error`), que PROTHEO consume en streaming hacia el `RowSink` de la carga. Si PROTHEO cancela, la
  respuesta al lote trae `cancel:true` y el agente detiene la consulta.
- **Conector**: `engine/connect/JdbcExecutor` envía las operaciones del conector `sqlserver` al gateway cuando `config.gatewayId`
  está presente. `BigLoadService` escribe los lotes a CSV y luego a Parquet (mismo flujo que Athena).
- **Estado**: En línea si hubo señal en los últimos 60 s; Desconectado si no; Pendiente si nunca se conectó; Revocado.
- **Límites en PROTHEO** (`application.yml`, valores por defecto): `datasense.gateway.max-concurrent` 2 trabajos por gateway,
  `job-timeout-seconds` 900, `big-timeout-seconds` 14400, `idle-timeout-seconds` 120 (sin lotes). Si el agente no recoge un
  trabajo a tiempo, se reintenta una vez. El agente confirma cada trabajo con un lote `ack` apenas lo recibe; si PROTHEO no
  recibe esa confirmación en 10 s (por ejemplo, el agente se reinició y dejó una petición de polling colgada que «se llevó» el
  trabajo), lo reencola en vez de esperar los 120 s de inactividad.
- **Límites en el agente** (`gateway.config.json`): `workers`, `batchRows`, `maxRowsPerJob`, `maxRowsBigJob`,
  `queryTimeoutSeconds`, `bigQueryTimeoutSeconds`, `connectTimeoutSeconds`, `allowedHosts`. Detalle en `gateway/README.md`.

### Seguridad
- Autenticación del agente con `Authorization: Bearer gwt_…`; las rutas `/gateway-agent/**` no usan sesión de usuario.
- **Revocar** o **Nuevo token** invalida el anterior al instante; el agente con el token viejo recibe 401 y se detiene.
- Cada gateway es de su dueño (permiso `connections:share`). Las conexiones que lo usan se comparten como cualquier otra.
- La **contraseña de la base** se cifra en PROTHEO con la clave pública RSA del gateway (OAEP SHA-256 + AES-256-GCM,
  `GatewayCrypto`). La clave privada nace en el equipo del cliente (`gateway.keys.json`) y no sale de él. Los secretos se
  muestran como `••••••` en la API.
- El agente valida que la consulta sea de solo lectura (`guard.js`), aplica `allowedHosts` y no escribe contraseñas, tokens ni
  SQL en `logs/gateway.log` (`log.js`).
- En producción el agente exige HTTPS; `allowInsecureHttp` solo vale para `localhost`.

### Archivos
- Backend: `gateway/GatewayController.java`, `GatewayAgentController.java`, `GatewayService.java`, `GatewayRepository.java`,
  `GatewayCrypto.java`; `engine/connect/JdbcExecutor.java` (SQL Server directo y vía gateway); `web/GlobalConnectionController.java`
  (valida `gatewayId`).
- Agente: `gateway/src/agent.js`, `sql.js`, `guard.js`, `secrets.js`, `config.js`, `log.js`; `install-service.ps1`,
  `uninstall-service.ps1`, `start-gateway.bat`.
- Frontend: pestaña Gateways en `frontend/js/conexiones.js`, selector en `frontend/js/connections.js`, llamadas en
  `frontend/js/api.js`, estilos en `frontend/css/connections-hub.css`.
- MCP: ver [10](./10-mcp.md).

### API
| Método | Ruta | Descripción |
|---|---|---|
| GET | `/api/v1/gateways` | Gateways propios con estado, última señal y conexiones que los usan |
| POST | `/api/v1/gateways` | `{name}` → `{gateway, token}` |
| PUT | `/api/v1/gateways/{id}` | Renombrar |
| POST | `/api/v1/gateways/{id}/token` | Token nuevo (el anterior deja de valer) |
| POST | `/api/v1/gateways/{id}/revoke` | Revocar |
| DELETE | `/api/v1/gateways/{id}` | Eliminar |
| POST | `/api/v1/gateways/{id}/test` | Ping al agente y tiempo de ida y vuelta |
| POST | `/api/v1/gateway-agent/poll` · `/heartbeat` · `/jobs/{id}/chunk` | Solo para el agente (token de gateway) |

## Solución de problemas
| Síntoma | Causa probable |
|---|---|
| El gateway queda en **Pendiente** | El equipo no llega a PROTHEO por HTTPS, o el token / la URL están mal en `gateway.config.json` |
| **Desconectado** | El servicio se detuvo o el equipo se apagó: revisa la tarea «PROTHEO Gateway» y `logs/gateway.log` |
| «Inicio de sesión rechazado» | Usuario o contraseña incorrectos; o el servidor solo admite autenticación de Windows |
| «La base de datos … no existe … o no tiene permiso» | Nombre de base mal escrito, o el usuario no puede abrirla |
| «No se pudo abrir la conexión» | El equipo del gateway no llega al servidor: nombre, puerto o firewall; escribe el servidor como lo ve ese equipo |
| Instancia con nombre sin respuesta | SQL Browser (UDP 1434) cerrado: usa `SERVIDOR,PUERTO` |
| «Host no permitido» | El servidor no está en `allowedHosts` del gateway |
| Certificado no confiable | Activa «Confiar en el certificado» o instala el certificado en el equipo del gateway |

## Limitaciones conocidas
- Solo Microsoft SQL Server; otros motores no usan gateway.
- Sin proxy HTTP explícito en el agente.
- Los trabajos pendientes viven en memoria: si se reinicia PROTHEO se pierden y la carga en curso falla (se vuelve a lanzar).
- Con varias instancias de PROTHEO detrás de un balanceador, el agente y el usuario deben llegar a la misma instancia (el
  estado de los trabajos es local a cada proceso).
