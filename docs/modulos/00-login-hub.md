# Módulo: Login y Hub (Inicio / Catálogo / Crear)

El punto de entrada y la navegación general antes de abrir una app.

## A nivel de usuario
- **Login** (`frontend/pages/index.html`): pantalla completa siempre oscura, con una **esfera de datos 3D** en canvas (520 puntos, constelación, anillo de escaneo, «consultas» que viajan entre puntos y una órbita) que gira y sigue al ratón; titular que se reescribe con efecto de decodificación («Tus datos, ahora piensan / responden en español / se presentan solos…»); tarjetas de señales (ventas, concentración, alerta); tarjeta de acceso de vidrio con borde animado y reloj; barra inferior con el **estado real del servidor** (latencia medida cada 10 s) y una cinta con lo que hace ZENTRA. Respeta «reducir movimiento». "Recordarme", mostrar/ocultar contraseña. **No muestra credenciales demo** a la vista. Credenciales de prueba: `admin@datasense.io` / `admin123`.
- **Inicio** (`frontend/pages/inicio.html`): **tablero de uso** de los tableros que la persona puede ver, con periodo de
  7, 30 o 90 días: visitas y personas activas con su tendencia frente al periodo anterior, tableros con uso y sin uso,
  visitas por día, «Volver a lo tuyo» (lo que la persona abrió hace poco), uso por tablero (visitas, personas,
  tendencia, mini serie diaria, hojas más vistas y última visita) y la lista de tableros que nadie abrió. Los
  administradores ven además «Quién más los usa».
- **Aplicaciones** (`frontend/pages/catalogo.html`): «Pregúntale a tus datos» y «Abiertas hace poco» (lo que antes estaba en
  Inicio) y la lista de todas las apps que la persona puede ver, con buscador, la casilla «solo mías» y el **filtro por
  espacio** (**Todas**, **Personal** y una pastilla por cada espacio compartido y gestionado); desde aquí abres una (va a
  `pages/app.html?app=<id>`). El menú «⋯» de cada tarjeta ofrece Mover a espacio…, Publicar…, Duplicar y los accesos a la app.
- **Espacios** (`frontend/pages/espacios.html`), **Colecciones** (`hub.html?page=colecciones`): ver
  [24 · Espacios, grupos, publicación y colecciones](./24-espacios-y-publicacion.md).
- **Lanzador de 9 puntos** (junto al avatar, todas las páginas): reemplaza el menú lateral del hub. Abre una cuadrícula
  de 3 columnas con todas las secciones (sin «favoritos»), como el de Google; el contenido usa todo el ancho.
  Dentro de una app se conserva su menú propio. El **logo** va centrado en la barra superior.
- **Crear** (`frontend/pages/crear.html`): tarjetas para crear Aplicación, Conexión de datos, etc., al estilo del Activity Center de Qlik.
- **Menú de perfil** (avatar arriba a la derecha): Ir al catálogo, Mi cuenta, Cerrar sesión, rol del usuario.
- **Depuración**: se retiraron las pantallas de relleno sin funcionalidad (Páginas, Alimentar, Favoritos, Mercado de datos, Productos de datos, Calidad de los datos, Asistentes, Automatizaciones, Alertas, Suscripciones, Información y Preparar datos) y las vistas «Próximamente» dentro de las apps.

## A nivel visual
- Paleta de la marca ZENTRA v1: petróleo `#123B4A`, secundario `#216477`, apoyo `#3E7C88`, detalle `#A7C7CE` y superficie `#E7EFF2` (`frontend/css/zentra.css`). El login conserva su composición con esos colores.
- Barra superior común (`q-topbar`): botón de apps, logo, buscador, iconos, avatar.
- Estilos en `frontend/css/hub.css`. El menú de perfil (`.q-prof-*`) es compartido por todas las páginas del hub vía `frontend/js/hub-nav.js` (`renderProfileMenu`).

## A nivel de desarrollo
- **Sesión**: el login llama a `POST /api/v1/auth/login` (contraseña verificada en el servidor) y guarda en `localStorage["ds.session"]` `{token,exp,userId,email,name,role,permissions}`. Cada petición lleva `Authorization: Bearer` (`js/api.js`); ante 401 se vuelve al login.
- **Guard**: cada página del hub y `app.js` hacen `if (!authService.isAuthenticated()) location.replace("index.html")`; el servidor vuelve a validar todo.
- **Navegación compartida**: `frontend/js/hub-nav.js` define las secciones (`NAV`, con su permiso `perm`) e iconos.
  `frontend/js/topbar.js` quita el menú lateral del hub (`html[data-chrome="launcher"]`) y monta el lanzador de 9 puntos
  (`#dsLaunch`) con esas secciones; estilos en `frontend/css/chrome.css`, que el mismo `topbar.js` carga en todas las
  páginas con barra superior.
- **Uso de los tableros**: tabla `app_views` (migración `20261210000000_uso_tableros`). `app.js` registra la apertura de la
  app y `app-hoja.js` la de cada hoja (`POST /api/v1/usage/views`, fuera de `/apps/{id}` para que un visualizador también
  cuente). Una persona suma como máximo una visita por app/hoja cada 10 minutos. `GET /api/v1/usage?days=N` devuelve el
  tablero (`usage/UsageService.java`), solo con las apps que la persona puede ver; un visualizador solo ve las hojas
  publicadas en «hojas más vistas». MCP: `get_usage` y `record_app_view`.
- **Roles/permisos y etapas**: ver [12 · Configuración, usuarios, permisos y etapas](./12-configuracion-seguridad.md) y, para espacios y publicación, [24](./24-espacios-y-publicacion.md). `authService.can(permiso)` oculta lo que no se puede usar.

## Archivos
`frontend/pages/index.html`, `frontend/pages/inicio.html`, `frontend/pages/hub.html`, `frontend/pages/catalogo.html`, `frontend/pages/crear.html`,
`frontend/js/auth.js`, `frontend/js/auth-service.js`, `frontend/js/store.js`, `frontend/js/hub-nav.js`,
`frontend/js/inicio.js`, `frontend/js/hub.js`, `frontend/js/catalogo.js`, `frontend/js/crear.js`, `frontend/js/topbar.js`,
`frontend/css/hub.css`, `frontend/css/chrome.css`, `frontend/css/inicio.css`,
`backend: usage/UsageController.java`, `usage/UsageService.java`, `database/prisma/migrations/20261210000000_uso_tableros`.
