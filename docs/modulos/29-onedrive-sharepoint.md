# 29 · OneDrive y SharePoint (Microsoft 365)

Conector de archivos que lee CSV, TSV, TXT y Excel (.xlsx, .xlsm, .xlsb, .xls) de OneDrive o de una biblioteca de
SharePoint mediante **Microsoft Graph** y los convierte en tablas del modelo, por el mismo camino que un archivo
subido o un objeto de S3.

## Diseño

- **Forma normal: «Autenticar con Microsoft» con la cuenta de la persona (acceso delegado), como en Qlik.**
  Igual que en Qlik: se pulsa **Autenticar** y se abre la ventana de Microsoft (correo y contraseña, con selector de
  cuenta). Al entrar, Microsoft deja la ventana en una página en blanco cuya dirección lleva el código
  (`https://login.microsoftonline.com/common/oauth2/nativeclient?code=…`). La persona copia esa dirección (o solo el
  código), la pega en ZENTRA y pulsa **Verificar** (al pegar la dirección completa se verifica sola). ZENTRA muestra
  **Estado: Autenticado**, el usuario y la fecha (como «Account details» de Qlik) y propone el nombre
  «OneDrive - correo». **Actualizar** repite el inicio de sesión (para cambiar de cuenta o si caducó). No se escribe
  tenant ni nada más.
  - Flujo OAuth2 de **código de autorización con PKCE** para cliente público (`/organizations/oauth2/v2.0/authorize`,
    `prompt=select_account`, `code_challenge_method=S256`; el canje en `/token` usa el `code_verifier`, sin secreto).
    El `state` es el `authRef`: si la dirección pegada es de otro inicio de sesión, se rechaza.
  - **Por qué la página de Microsoft y no una propia:** Qlik devuelve a su página https. Microsoft solo admite
    direcciones de retorno https (o localhost) y ZENTRA se publica por http en una IP; la página `nativeclient` es de
    Microsoft, https y sirve para cualquier cliente público.
  - **Aplicación de ZENTRA, no del cliente:** se usa una sola aplicación pública registrada una vez
    (`DATASENSE_MS_CLIENT_ID`, sin secreto). Cada organización no registra nada; la primera vez la persona acepta los
    permisos de lectura (si su organización exige aprobación del administrador, Microsoft lo indica al entrar).
  - **Permisos delegados (solo lectura):** `offline_access openid profile User.Read Files.Read.All Sites.Read.All`. La
    conexión ve lo mismo que la cuenta que inició sesión.
  - **El token nunca va al navegador:** el navegador solo recibe `authRef` (id del inicio de sesión, válido 30 min y
    solo para quien lo empezó). Al probar, crear o editar la conexión, el servidor lo cambia por el refresh token
    (`MicrosoftAuth.resolve`), que se guarda en `config.refreshToken` (enmascarado en la API, como los demás secretos)
    junto a `authMode: delegated`, `tenantId` (el del token), `accountUpn`, `accountName` y `authenticatedAt`.
  - **Recargas sin nadie delante:** el acceso se renueva con el refresh token (`grant_type=refresh_token`). Si
    Microsoft entrega uno nuevo, se guarda en la conexión (`ConnectionRepository.replaceRefreshToken`). Si la sesión
    caduca o se revoca (`invalid_grant`, por ejemplo tras cambiar la contraseña), el error pide pulsar «Actualizar».
  - Unidad: sin `siteUrl` ni `driveId`, el OneDrive de la cuenta (`/me/drive`).
- **Avanzado: aplicación propia (OAuth2 «client credentials»)** con una app registrada en Microsoft Entra ID por la
  organización: campos Tenant ID, Client ID y secreto en la sección «Avanzado» del formulario. ZENTRA pide el token a
  `https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token` con `scope=https://graph.microsoft.com/.default`.
  Requiere consentimiento de administrador y ve todos los OneDrive/sitios del inquilino (salvo con `Sites.Selected`).
  Las conexiones creadas antes de este cambio siguen funcionando así.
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

## Activar «Autenticar con Microsoft» (una sola vez, administrador de ZENTRA)

1. Portal de Azure → **Microsoft Entra ID** → **Registros de aplicaciones** → **Nuevo registro**. Nombre «ZENTRA».
   Tipos de cuenta: **Cuentas en cualquier directorio organizativo (multiinquilino)**, o «solo esta organización» si
   solo se usará con cuentas de la propia empresa. Sin URI de redirección.
2. **Autenticación** → **Agregar una plataforma** → **Aplicaciones móviles y de escritorio** → marcar
   `https://login.microsoftonline.com/common/oauth2/nativeclient` → Configurar. En **Configuración avanzada**,
   **Permitir flujos de clientes públicos: Sí** → Guardar.
3. **Permisos de API** → **Agregar un permiso** → **Microsoft Graph** → **Permisos delegados**: `Files.Read.All`,
   `Sites.Read.All`, `User.Read` y `offline_access`. (Opcional: «Conceder consentimiento de administrador» para que nadie
   de la organización tenga que aceptarlos.)
4. Copiar el **Id. de aplicación (cliente)** y definirlo en el servidor: `DATASENSE_MS_CLIENT_ID=<id>` en el `.env` de
   `/opt/protheo` y `sudo docker compose up -d protheo`. No hay secreto. Si la app es de un solo inquilino, definir
   también `DATASENSE_MS_TENANT=<id del directorio>`.

Sin `DATASENSE_MS_CLIENT_ID` el botón aparece deshabilitado con este aviso y sigue disponible la aplicación propia.

| Acción | Ruta |
|---|---|
| ¿Está activo? | `GET /api/v1/connections/microsoft/config` → `{enabled}` |
| Abrir la ventana de Microsoft | `POST /api/v1/connections/microsoft/start` → `{authRef, authorizeUrl}` |
| Verificar lo pegado | `POST /api/v1/connections/microsoft/verify` `{authRef, code}` (dirección completa o solo el código) → `{status: authenticated, account}`; 400 con el motivo |
| Crear / probar / editar | `config.authRef` en `POST /connections`, `POST /connections/test`, `PUT /connections/{id}` |

## Registrar la aplicación propia en Azure (avanzado)

1. Portal de Azure → **Microsoft Entra ID** → **Registros de aplicaciones** → **Nuevo registro** (solo esta organización;
   no hace falta URI de redirección).
2. Copiar **Id. de aplicación (cliente)** e **Id. de directorio (inquilino)**.
3. **Certificados y secretos** → **Nuevo secreto de cliente** → copiar el **Valor**.
4. **Permisos de API** → **Microsoft Graph** → **Permisos de aplicación** → `Files.Read.All` y `Sites.Read.All`
   (o `Sites.Selected` y conceder el sitio concreto con `POST /sites/{id}/permissions`).
5. **Conceder consentimiento de administrador** para el inquilino.

## MCP

`start_microsoft_auth` (ventana de Microsoft), `verify_microsoft_auth` (canjea la dirección o el código), `create_onedrive_connection`
(con `authRef` o con aplicación propia), `test_onedrive_connection`, `browse_onedrive`, `load_onedrive_file`; además
`browse_connection` acepta `path` y `preview_connection` / `load_connection` aceptan `key`. Ver [10](./10-mcp.md).

## Estado

Probado contra un servidor Graph simulado (token, caché del token, paginación, carpetas, descarga con 302, 401, 403,
404, 429 con `Retry-After`, errores AADSTS, límites de carpeta y tamaño). Falta la prueba contra un inquilino real de
Microsoft 365.
