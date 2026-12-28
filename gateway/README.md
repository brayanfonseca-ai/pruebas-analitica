# ZENTRA Gateway (gateway de datos on-premises)

Agente ligero que se instala en **un equipo de la red del cliente** que ya llega a su SQL Server. Sirve cuando ZENTRA
(en la nube, p. ej. un EC2 de AWS) **no ve** la red interna del cliente: el gateway se conecta **hacia afuera** a
ZENTRA por HTTPS, recoge las peticiones (probar, explorar, vista previa, cargar) y las ejecuta en el SQL Server local.

- No hay que abrir puertos de entrada, crear VPN ni publicar el SQL Server.
- Solo ejecuta consultas de **lectura** (`SELECT` / `WITH`); rechaza `INSERT`, `UPDATE`, `EXEC`, `INTO`, etc.
- Las contraseñas de la base viajan **cifradas** con la clave pública del gateway; la clave privada nunca sale del equipo.
- Nunca escribe contraseñas, tokens ni sentencias SQL en su registro.

Guía completa (arquitectura, seguridad, límites y solución de problemas): `docs/modulos/27-gateway-datos.md`.

## Requisitos del equipo

| Requisito | Detalle |
|---|---|
| Sistema | Windows 10/11 o Windows Server 2016+ (también funciona en Linux/macOS con `node src/agent.js`) |
| Node.js | 18 o superior (https://nodejs.org, instalador LTS) |
| Red de salida | HTTPS (443) directo hacia la URL de ZENTRA. Esta versión no usa proxy HTTP explícito: si la red obliga a pasar por un proxy, hay que permitir la salida directa a esa URL |
| Red interna | Acceso TCP al SQL Server (1433 o el puerto de la instancia; UDP 1434 si usas `SERVIDOR\INSTANCIA` sin puerto) |
| Usuario SQL | Recomendado: un login con solo `db_datareader` en las bases que se van a cargar |

## Instalación (Windows, como servicio)

1. En ZENTRA: **Conexiones → Gateways → + Nuevo gateway**. Copia el token `gwt_…` (solo se muestra una vez).
2. En la misma ventana pulsa **Descargar gateway (.zip)** (`GET /api/v1/gateways/download`) y descomprímelo en el
   equipo del cliente en `C:\ZENTRA` (queda `C:\ZENTRA\gateway`).
3. Abre **PowerShell como Administrador** y pega el comando que muestra ZENTRA (ya trae la dirección y el token):

   ```powershell
   cd C:\ZENTRA\gateway
   powershell -ExecutionPolicy Bypass -File .\install-service.ps1 -Url https://protheo.tu-empresa.com -Token gwt_xxxxx
   ```

   Si ZENTRA se publica solo por **http** (por IP, sin certificado), agrega `-AllowInsecureHttp`: el token y los datos
   viajan sin cifrar, por eso el instalador lo exige expresamente y el agente lo avisa en su registro.

   Opcional: `-AllowedHost 10.0.0.5,sql01.miempresa.local` limita a qué servidores SQL puede conectarse el gateway.

   El script instala las dependencias (`npm install`), escribe `gateway.config.json` y genera `gateway.keys.json`
   (los dos solo los leen SYSTEM y los administradores) y crea la tarea programada **ZENTRA Gateway**, que arranca con el equipo y se reinicia sola.
4. En ZENTRA el gateway pasa a **En línea** en unos segundos.
5. Crea la conexión: **Conexiones → + Nueva conexión → Microsoft SQL Server**, elige el gateway en
   **Conectar vía gateway** y escribe el servidor **tal como lo ve el equipo del gateway** (`10.0.0.5`,
   `SQL01\SQLEXPRESS`, `sql01,1433`).

Para quitarlo: `powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1` y revoca el gateway en ZENTRA.

## Prueba rápida sin instalar el servicio

```bat
copy gateway.config.example.json gateway.config.json
rem edita url y token en gateway.config.json
start-gateway.bat
```

`start-gateway.bat` instala dependencias la primera vez y vuelve a levantar el agente si se detiene.

## Configuración (`gateway.config.json`)

| Clave | Por defecto | Para qué |
|---|---|---|
| `url` | — | Dirección de ZENTRA (HTTPS). También `ZENTRA_URL` |
| `token` | — | Token `gwt_…` del gateway. También `GATEWAY_TOKEN` |
| `workers` | 2 | Trabajos simultáneos (ZENTRA admite 2 por gateway por defecto) |
| `batchRows` | 2000 | Filas por lote enviado a ZENTRA (máx. ~1,5 MB por lote) |
| `maxRowsPerJob` | 1 000 000 | Tope de filas de una consulta normal (probar, vista previa, cargas parcial/todo) |
| `maxRowsBigJob` | 50 000 000 | Tope de filas de una carga big data |
| `queryTimeoutSeconds` | 600 | Tiempo máximo de una consulta normal en el SQL Server |
| `bigQueryTimeoutSeconds` | 14400 | Tiempo máximo de una carga big data (4 h) |
| `connectTimeoutSeconds` | 15 | Tiempo máximo para abrir la conexión al SQL Server |
| `allowedHosts` | `[]` | Servidores SQL permitidos (vacío = cualquiera). Admite `*.dominio.local` |
| `allowInsecureHttp` | `false` | Admite una `url` http (sin cifrar). Úsalo solo si ZENTRA aún no tiene https; lo escribe `-AllowInsecureHttp` |

Archivos que crea el agente en esta carpeta (no se copian a otro equipo ni se suben a git):
`gateway.config.json` (token), `gateway.keys.json` (par de claves RSA del equipo) y `logs/gateway.log`.

## Registro

`logs/gateway.log` (rota a `gateway.log.1` al pasar de 5 MB). Ejemplo:

```
2027-01-05T10:00:00.000Z [INFO] ZENTRA Gateway 1.0.0 · SRV-BI01 · node v22.11.0
2027-01-05T10:00:05.120Z [INFO] test 3f2a9c1b correcto en 85 ms
2027-01-05T10:01:12.400Z [INFO] big data 8d1e44aa: 250000 filas en 9123 ms
```
