# 16. Para usuarios avanzados: MCP y Swagger

Este capítulo es opcional. Sirve si quieres que una **herramienta de IA** opere PROTHEO por ti, o si necesitas conectar otro sistema.

## MCP: que un agente de IA use PROTHEO

**MCP** (Model Context Protocol) es un estándar para que asistentes de IA, como Kiro, usen herramientas externas. PROTHEO tiene un
servidor MCP que le da al asistente de IA las mismas capacidades que tú tienes en pantalla: listar y crear apps, cargar datos
(incluida la carga **Big data**), crear hojas, gestionar **espacios, grupos, publicación y colecciones**, ML, automatizaciones y
más.

- **Todo lo que se hace en PROTHEO se puede hacer desde el MCP.**
- El servidor entra con una cuenta (por defecto, la de demostración del administrador) y **respeta sus permisos y sus espacios**:
  si la cuenta no puede ver o editar algo, el MCP tampoco.
- Lo instala y configura quien administra el sistema (carpeta `mcp-server/`). Si cambias la contraseña de esa cuenta, hay que
  actualizarla también en la configuración del MCP.

Ejemplo de lo que puedes pedirle a un asistente conectado: «Crea un grupo "Vigía", agrégale a estas tres personas y dales el rol Ver
en el espacio Producción», o «Carga completa la tabla de vehículos de Athena con Big data y dime cuando termine».

Detalle técnico de las herramientas: [`docs/modulos/10-mcp.md`](../modulos/10-mcp.md) y [`mcp-server/README.md`](../../mcp-server/README.md).

## Swagger: la documentación interactiva de la API

**Swagger** es una página que lista todo lo que el servidor puede hacer por medio de la **API**, y te deja probarlo sin programar.
Es útil para equipos técnicos que quieren conectar PROTHEO con otros sistemas.

1. Abre `http://<dirección-del-servidor>/swagger-ui.html`.
2. Arriba a la derecha, el selector te deja elegir un **grupo**: *Todas*, *Autenticación y usuarios*, *Aplicaciones y hojas*, *Datos y
   script*, *Conexiones y big data*, *Espacios y colecciones*, *Cápsulas*, *Machine Learning*, *Agentes e IA*, *Automatización y
   alertas*, *Uso* y *Embebidos*.
3. **Autorizarte**: abre *Autenticación y usuarios*, despliega `POST /api/v1/auth/login`, pulsa **Try it out**, escribe tu correo y
   contraseña en el cuerpo (`{"email": "...", "password": "..."}`) y pulsa **Execute**. Copia el valor de `token` de la respuesta.
4. Pulsa **Authorize** (arriba a la derecha), pega el token y confirma. Ahora todas las pruebas se hacen con tu cuenta.
5. Despliega cualquier endpoint, pulsa **Try it out** y **Execute**.

> Lo que hagas en Swagger es **real**: crea y borra datos de verdad. Tu cuenta y sus permisos siguen mandando: sin permiso la
> respuesta es 403 y sin sesión, 401.

La descripción en formato OpenAPI (JSON) está en `/v3/api-docs`; sirve para generar clientes automáticamente.
