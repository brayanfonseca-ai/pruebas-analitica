# Módulo: Asistente de IA "estrellita"

Un asistente conversacional flotante (botón ✦) integrado en los módulos, impulsado por **Amazon Bedrock · Nova Micro**. Cambia de rol (persona) según dónde se abre.

## A nivel de usuario
- Botón flotante ✦ siempre visible dentro de una app. Abre un panel de chat moderno (estilo Copilot/Gemini).
- **Personas** según el contexto:
  - *Ingeniero de datos* (Editor de carga): propone modelo (estrella/copo/araña), llaves y script.
  - *Analista* (Hoja/vista): responde preguntas sobre el tablero y las selecciones, con datos reales.
  - *Diseñador* (Hoja/edición): propone y **crea** gráficos, KPIs y dashboards; puede construir uno completo.
- Respuestas con **Markdown** renderizado.
- Botón **Ampliar** (pantalla completa) con **historial de conversaciones** (crear, cambiar, renombrar, eliminar), persistido por app.
- Cuando el agente propone una acción (p.ej. "crear dashboard"), aparece un botón para **ejecutarla** en la hoja.

## A nivel visual
- FAB con gradiente/acento azul de marca y glow sutil; panel con burbujas, estado "pensando", textarea con autosize. En fullscreen, barra lateral de historial. Estilos en `frontend/css/estrellita.css` (clases `star-*`).

## A nivel de desarrollo
- Frontend: `frontend/js/estrellita.js` — `mountEstrellita(opts)` devuelve `cleanup()` con `.setPersona(...)`. Consumido por `app-editor.js` (una instancia) y `app-hoja.js` (una instancia que alterna analista/diseñador). Render Markdown seguro; historial en `localStorage`.
- Backend:
  - `AiController` — `POST /ai/modelar`, `/analizar`, `/disenar`; `GET /ai/health`; `GET /ai/status` (resuelve las credenciales de AWS sin llamar al modelo: `{ok, region, model, profile, credentials: ok|missing|error, message}`; tool MCP `ai_status`). Sin credenciales, el error es un mensaje corto en español (`ai/AwsCredentialErrors.java`); configuración en el README principal, sección «Credenciales de AWS (IA, Athena y S3)». Contrato defensivo: errores → `{ok:false}` 200, nunca 500. Puede devolver `action` (plan de acción) que el frontend ejecuta (`applyPlan`).
  - `BedrockService` — invoca Nova Micro vía **Converse API**, con el *inference profile* `us.amazon.nova-micro-v1:0` en `us-east-2`. Credenciales con `DefaultCredentialsProvider` (`~/.aws`). Lazy client; todo envuelto en try/catch.
- Config (`application.yml`, `datasense.ai.*`): región, model-id, profile, agent-name (`prueba`), max-tokens — por variables de entorno con defaults.

## Si el motor de IA no está disponible
- **Mensajes claros**: `ai/AwsCredentialErrors.java` clasifica el fallo de AWS y muestra una frase corta: faltan los
  tokens, vencieron, no son válidos, sin permiso sobre Bedrock, servicio saturado, sin red o modelo no disponible. El
  detalle técnico solo va al registro del servidor. Lo mismo para las conexiones Athena/S3.
- **Motor local** (`ask/LocalAnalyst.java`): el analista de las hojas (`/ai/analizar`) y los agentes siguen
  respondiendo sin IA generativa. Usan el intérprete de preguntas de PROTHEO (`AskService`) sobre los datos de la app
  y la descripción de las cápsulas, así que las cifras son exactas aunque la redacción sea simple. Cada respuesta
  termina con una nota que explica por qué («faltan los tokens de acceso del motor de IA»). La respuesta lleva
  `local: true` y el agente reporta `brain: "Motor local de PROTHEO"`. Estas respuestas no se guardan en la base de
  conocimiento. Modelar y Diseñar necesitan el modelo y solo muestran el mensaje.

- **Permisos de Athena**: si las credenciales existen pero IAM niega la acción, la conexión dice qué permiso falta
  (p. ej. «no tiene permiso «athena:ListDatabases»…»), con `AwsCredentialErrors.deniedAction`.

## Prompts (personas)
Los system prompts son **conversacionales y abiertos pero anclados a datos**: saludan breve, responden lo que se pregunta, no vuelcan estructura enlatada, no inventan cifras, y distinguen cada medida por su nombre.

## Datos verificados (anclaje)
Los modelos pequeños (Nova Micro) inventaban campos y totales. Para evitarlo:
- **Analista** (`/ai/analizar`): antes de llamar a Bedrock, `LocalAnalyst.facts(appId, pregunta)` añade al prompt las
  tablas con su número real de filas, los campos reales con su tipo y, si el intérprete de PROTHEO entiende la
  pregunta, la cifra ya calculada. El modelo solo redacta.
- **Agentes**: si el agente tiene «Preguntar a los datos», PROTHEO calcula la pregunta con `AskService` y la pone en
  el prompt como dato exacto. Si la respuesta copia el encabezado, se quita antes de mostrarla.
- **Herramienta «registros»**: ignora los campos que son expresiones (`count(*)`) y, si un campo no existe, reintenta
  con todas las columnas. Así siempre devuelve el total real en lugar de fallar.

## Archivos
`frontend/js/estrellita.js`, `frontend/css/estrellita.css`,
`backend: web/AiController.java`, `ai/BedrockService.java`, `ai/AwsCredentialErrors.java`, `ask/LocalAnalyst.java`,
`resources/application.yml`.
