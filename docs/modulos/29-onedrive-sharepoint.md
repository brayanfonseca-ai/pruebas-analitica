# 29 · OneDrive y SharePoint (Microsoft 365)

Conector de archivos que lee CSV, TSV, TXT y Excel (.xlsx, .xlsm, .xlsb, .xls) de OneDrive o de una biblioteca de
SharePoint mediante **Microsoft Graph** y los convierte en tablas del modelo, por el mismo camino que un archivo
subido o un objeto de S3.

## Diseño

- **Autenticación: credenciales de aplicación (OAuth2 «client credentials»)** con una app registrada en
  Microsoft Entra ID (antes Azure AD). PROTHEO pide el token a
  `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` con `scope=https://graph.microsoft.com/.default`.
- **Por qué no el flujo delegado (authorization code + refresh token)**: las conexiones de PROTHEO son un JSON de
  configuración que se prueba, se comparte entre usuarios y se usa sin nadie delante (recarga de script, cápsulas,
  automatizaciones). No existe ningún endpoint de retorno OAuth en el backend, y un refresh token delegado caduca o se
  revoca cuando el usuario cambia la contraseña, lo que rompería las recargas desatendidas. El coste del flujo de
  aplicación es que un administrador de Microsoft 365 debe conceder el consentimiento y que la app ve todos los
  OneDrive/sitios del inquilino (salvo con `Sites.Selected`). Por eso PROTHEO solo pide permisos de **lectura**.
- **Un ejecutor, dos conectores**: `onedrive` (unidad de un usuario, de un sitio o un Drive ID) y `sharepoint`
  (sitio + biblioteca). Código: `engine/connect/MsGraphClient.java` (HTTP, token, errores, reintentos) y
  `engine/connect/MsGraphExecutor.java` (test, browse, load).
- **Secretos**: `clientSecret` se guarda en `data_connections.config_json` como el resto de credenciales y la API lo
  devuelve enmascarado (`ConnectionRepository.SECRET`). Al editar, el valor enmascarado conserva el guardado. Nunca
  se escribe en logs ni en mensajes de error. El token vive solo en memoria y se renueva un minuto antes de caducar.

## Configuración (`config`)

| Campo | Obligatorio | Uso |
|---|---|---|
| `tenantId` | sí | ID de directorio (GUID) o dominio `empresa.onmicrosoft.com` |
| `clientId` | sí | ID de aplicación (GUID) |
| `clientSecret` | sí | **Valor** del secreto de cliente |
| `userPrincipalName` | OneDrive: uno de los tres | Correo del dueño del OneDrive → `/users/{upn}/drive` |
| `driveId` | OneDrive: uno de los tres | Drive ID (`b!…`), tiene prioridad → `/drives/{id}` |
| `siteUrl` | SharePoint: sí | `https://<empresa>.sharepoint.com/sites/<sitio>` → `/sites/{host}:/{ruta}` |
| `library` | no | Biblioteca del sitio por nombre (vacío = la principal) |
| `folder` | no | Carpeta inicial; si se indica, no se puede explorar ni cargar fuera de ella |

## API

| Acción | Ruta | Graph |
|---|---|---|
| Probar (sin guardar) | `POST /api/v1/connections/test` `{connector, config}` | token + unidad + `children` de la carpeta inicial |
| Crear | `POST /api/v1/connections` | valida formato (GUID, URL de SharePoint, rutas sin `..`) sin llamar a Microsoft |
| Explorar | `POST /api/v1/connections/{id}/browse` `{path?}` | `/drives/{id}/root/children` o `/drives/{id}/root:/{path}:/children` (paginado con `@odata.nextLink`) |
| Vista previa | `POST /api/v1/connections/{id}/preview` `{key}` | descarga y lee 50 filas |
| Cargar | `POST /api/v1/apps/{appId}/connections/{id}/load` `{key, tableName?}` | `/drives/{id}/root:/{key}:` (tamaño) y `/content` |

`browse` devuelve `{ok, level:"folder", drive, path, parent, root, items:[{name, label, folder, type, size, modified}]}`;
`name` es la ruta completa del archivo y es lo que se manda como `key`.

### Errores y límites

- 401 → se pide un token nuevo una vez; si vuelve a fallar se informa que revisen tenant, client id y secreto.
- 403 → mensaje con los permisos necesarios y el recordatorio del consentimiento de administrador.
- 404 → usuario, sitio, biblioteca, carpeta o archivo no encontrado.
- 429 / 503 / 504 → se respeta `Retry-After` hasta 30 s por espera y 4 intentos; si pide más, se avisa
  «Espera N s y vuelve a intentarlo» sin bloquear la petición.
- Errores de Entra ID (`AADSTS7000215` secreto inválido, `AADSTS7000222` secreto caducado, `AADSTS700016` app no
  encontrada, `AADSTS90002` tenant no encontrado, `AADSTS65001` falta consentimiento) traducidos al español.
- La descarga (`/content`) responde 302 a una URL prefirmada: se sigue a mano, sin la cabecera `Authorization`, y solo
  si es `https` hacia un host público.
- Máximo 100 MB por archivo (se comprueba con el tamaño de Graph antes de descargar) y 200.000 filas por extracción,
  como el resto de conexiones.

## Interfaz

- **Conexiones → Catálogo → Microsoft**: tarjetas «Microsoft OneDrive» y «Microsoft SharePoint» con distintivo
  *Disponible*. El formulario incluye una guía desplegable para registrar la app y los campos de la tabla anterior.
  «Probar conexión» llama a `/connections/test`.
- **Editor de carga → Seleccionar datos**: el explorador muestra la ruta de carpetas («‹ Subir» y migas), las
  subcarpetas (clic para abrir) y los archivos con casilla para marcarlos; cada archivo marcado se carga como una tabla.
- El script de carga queda como `FROM [lib://<conexión>/<ruta>]`, igual que S3.

## Registrar la aplicación en Azure

1. Portal de Azure → **Microsoft Entra ID** → **Registros de aplicaciones** → **Nuevo registro** (solo esta organización;
   no hace falta URI de redirección).
2. Copiar **Id. de aplicación (cliente)** e **Id. de directorio (inquilino)**.
3. **Certificados y secretos** → **Nuevo secreto de cliente** → copiar el **Valor**.
4. **Permisos de API** → **Microsoft Graph** → **Permisos de aplicación** → `Files.Read.All` y `Sites.Read.All`
   (o `Sites.Selected` y conceder el sitio concreto con `POST /sites/{id}/permissions`).
5. **Conceder consentimiento de administrador** para el inquilino.

## MCP

`create_onedrive_connection`, `test_onedrive_connection`, `browse_onedrive`, `load_onedrive_file`; además
`browse_connection` acepta `path` y `preview_connection` / `load_connection` aceptan `key`. Ver [10](./10-mcp.md).

## Estado

Probado contra un servidor Graph simulado (token, caché del token, paginación, carpetas, descarga con 302, 401, 403,
404, 429 con `Retry-After`, errores AADSTS, límites de carpeta y tamaño). Falta la prueba contra un inquilino real de
Microsoft 365.
