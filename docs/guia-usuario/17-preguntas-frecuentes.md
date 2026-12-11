# 17. Preguntas frecuentes y solución de problemas

Busca tu mensaje o tu problema en las secciones de abajo.

## Acceso y permisos

### No veo una aplicación que debería ver
Pide acceso al **espacio** donde está. Alguien con el rol **Gestionar** (o un administrador) debe agregarte, a ti o a tu grupo,
en **Espacios → el espacio → Miembros**. Recuerda:

- Una app **Personal** solo la ve su dueño.
- Estar en una **colección** no da acceso a la app.
- Si el espacio es de producción, necesitas al menos el rol **Ver**. El rol *Publicar* por sí solo no deja abrir.

### No puedo editar una aplicación publicada
Es lo esperado: una copia publicada en Producción es de **solo lectura para todos**. **Edita la app de desarrollo y vuelve a
publicar** con *Reemplazar la versión publicada* (capítulo 9). Si la app no tiene original, **duplícala** (queda en Personal),
edítala y publícala como nueva.

### Me sale «No tienes permiso para esta acción»
Tu rol general o tu rol en el espacio no incluyen esa acción. Pregunta a un administrador. Ejemplos: crear apps pide un permiso;
publicar pide el rol *Publicar* o *Gestionar* en el espacio de producción; crear un espacio gestionado solo lo hace un
administrador.

### Un visualizador no ve mi tablero
Revisa las tres condiciones: (1) la app está **publicada** en un espacio gestionado, (2) esa persona (o su grupo, o «Todos los
usuarios») es miembro del espacio con el rol *Ver*, y (3) la **hoja está publicada**.

### No me aparece el botón Crear, Espacios o Configuración
Tu cuenta no tiene ese permiso. **Configuración** es solo para administradores.

### Olvidé mi contraseña
Pide a un administrador que la restablezca en **Configuración → Usuarios**. Luego puedes cambiarla en **Mi cuenta** (menú de tu
avatar).

## Cargar datos

### «La carga no se completó · máximo 200.000 filas»
La tabla es demasiado grande para una carga normal (el límite es de 200.000 filas por extracción). Qué hacer:

1. Si la tabla es de **Amazon Athena**: en el selector de datos elige **Extracción → Big data: toda la tabla por segmentos (sin
   límite)** y pulsa **Cargar datos** (capítulo 4). Puedes cerrar la ventana de progreso: la carga sigue en segundo plano.
2. Si no es Athena: usa **Parcial** (las primeras N filas), **Muestra aleatoria**, o una **consulta SQL propia** que traiga un
   periodo (un año o un mes) o los datos ya agrupados.

### La carga Big data se queda en «En cola…»
Solo corre una carga big data a la vez. Espera a que termine la anterior (o pide que la cancelen).

### La carga Big data falla diciendo que faltan GB libres
El servidor necesita al menos **2 GB libres en disco** para empezar. Avisa a quien lo administra para liberar espacio o ampliar
el disco.

### Mis columnas calculadas o filtros no se aplicaron con Big data
Los pasos de **Transformar** no se aplican en Big data. Escribe una **Consulta SQL propia** que haga ese trabajo en Athena antes
de exportar.

### Cargué un archivo pero no veo la tabla en la hoja
Después de subir el archivo pulsa **▶ Ejecutar script** en el Script de datos para que el modelo se arme.

### La conexión a Athena falla
Revisa la región, la base de datos y el *workgroup* (debe tener una ubicación de salida en S3), y que las credenciales de AWS del
servidor estén vigentes. El mensaje de error del selector de datos indica la causa real.

### Me dice que no encuentra credenciales de AWS
El servidor no tiene credenciales de AWS válidas. Avisa a quien lo administra (si usan SSO, hay que volver a iniciar sesión de
AWS en el servidor).

## Modelo y gráficos

### Me aparece una «llave sintética»
Dos tablas comparten **más de un campo** con el mismo nombre. Renombra uno de ellos en **Datos → Tablas y campos** (capítulo 6).

### Un campo numérico aparece como texto
Hay celdas con texto mezcladas. Corrige el tipo en **Tablas y campos**, o limpia los datos en el selector de datos (pestaña
**Transformar**).

### Los números de un gráfico no cuadran con la tabla (Big data)
En una tabla Big data, los gráficos usan **todas las filas**, pero la **vista previa de la tabla es una muestra de 20.000 filas**.
Es normal que los totales de la vista previa no coincidan con los del gráfico.

### Un gráfico con una medida compuesta no refleja todas las filas (Big data)
Las medidas compuestas (por ejemplo, un cociente) y las consultas de varias tablas usan la **muestra**. Usa medidas simples
(suma, conteo, promedio…) de una sola tabla para obtener el cálculo sobre todas las filas.

## Script de datos

### Borré una pestaña sin querer
La eliminación no se guarda hasta que pulsas **Guardar script**. Si no la guardaste, recarga la página. Si ya la guardaste, abre el
**historial de versiones** del script y restaura la anterior.

### «Ejecutar script» tarda mucho
Una ejecución vuelve a traer de la fuente cada tabla que viene de una conexión. Con tablas grandes puede tardar; las tablas Big
data se recargan en segundo plano.

## Espacios y colecciones

### No puedo eliminar un espacio
Solo se eliminan espacios **vacíos**. Mueve o elimina primero sus aplicaciones, y necesitas el rol *Gestionar*.

### No puedo mover una app a un espacio de producción
Es lo esperado: a producción no se mueve, se **publica una copia** (capítulo 9). Y una copia publicada no se mueve.

### No me deja crear un espacio gestionado
Solo los administradores crean espacios gestionados. Un espacio compartido lo crea cualquiera que pueda crear aplicaciones.

### Mi colección parece vacía para mis compañeros
Una colección **no da acceso**: ven solo las apps a las que ya tienen acceso por su espacio.

## Asistente y datos

### El asistente de IA no responde
Necesita credenciales de AWS con acceso a Bedrock en el servidor. Avisa a quien lo administra.

### Hice cambios en el código y no se ven
Eso es para quien desarrolla: en el navegador, `Ctrl` + `F5`; los cambios en Java requieren reiniciar el servidor.

## ¿Sigues con dudas?

- Pulsa **?** (o `F1`) para el centro de ayuda con buscador.
- Pregunta en **Pregúntale a tus datos** o a la estrellita ✦.
- Comparte con un administrador el **mensaje exacto** que viste y lo que estabas haciendo.
