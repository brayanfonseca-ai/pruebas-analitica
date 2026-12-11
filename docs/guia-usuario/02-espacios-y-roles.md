# 2. Espacios y roles: qué puede hacer cada persona

En PROTHEO **quién ve y quién edita una aplicación depende del espacio donde está**. Es el mismo modelo de Qlik Cloud.

## Los tres lugares donde puede estar una app

| Lugar | Cómo se llama su etapa | Quién la ve | Para qué sirve |
|---|---|---|---|
| **Personal** | Personal | Solo tú (y los administradores) | Tu borrador privado. Toda app nueva empieza aquí |
| **Espacio compartido** | Desarrollo | Las personas que son miembros del espacio | Construir y probar en equipo |
| **Espacio gestionado** | Producción | Las personas que son miembros del espacio | Consumir la versión final, **de solo lectura** |

Los administradores ven y hacen todo en todos los espacios.

## Roles en un espacio compartido (desarrollo)

| Rol | Qué puede hacer |
|---|---|
| **Gestionar** | Todo lo de Editar, y además agregar o quitar miembros, renombrar y eliminar el espacio |
| **Editar** | Abrir y cambiar las apps del espacio (datos, hojas, script) y mover apps hacia él |
| **Ver** | Abrir las apps, sin cambiarlas |

## Roles en un espacio gestionado (producción)

| Rol | Qué puede hacer |
|---|---|
| **Gestionar** | Abrir, publicar, recargar datos, eliminar copias y administrar los miembros |
| **Publicar** | Publicar apps en el espacio. **Por sí solo no permite abrirlas**: necesita también *Ver* |
| **Contribuir** | Abrir las apps publicadas |
| **Ver** | Abrir las apps publicadas |
| **Operar** | Abrir las apps y **recargar sus datos** (sin poder editarlas) |

Una app publicada es de **solo lectura para todos**: nadie cambia sus hojas ni su script. Solo se actualiza volviendo a
publicar desde la app de desarrollo (capítulo 9).

## Los roles se suman

Una persona puede recibir acceso de tres formas a la vez: directamente, por un **grupo** y por **«Todos los usuarios»**. Sus
roles en el espacio son **la suma** de todos.

> Ejemplo: «Todos los usuarios» tiene *Ver* y tu grupo «Vigía» tiene *Editar*. Si estás en «Vigía», puedes ver y editar.

## Roles de tu cuenta (otra cosa distinta)

Además del rol *dentro de un espacio*, cada cuenta tiene un **rol general**: **Administrador**, **Desarrollador** o **Visualizador**
(y los que tu organización cree). Ese rol decide, por ejemplo, si puedes crear apps o espacios. Las dos cosas se combinan: para
hacer algo necesitas **el permiso general y el rol en el espacio**.

- Un **Visualizador** solo ve **las hojas publicadas** de cada app.
- Un **Desarrollador** construye apps, datos y hojas.
- Un **Administrador** gestiona usuarios, grupos y todo lo demás.

## La pantalla Espacios

Abre **Espacios** desde el botón de 9 puntos.

1. Verás dos grupos: **Espacios compartidos (desarrollo)** y **Espacios gestionados (producción)**. Cada tarjeta dice el tipo,
   **tus roles**, cuántas apps y cuántos miembros tiene.
2. Usa el buscador para encontrar un espacio. **Personal · N apps** te lleva a tus apps personales.
3. Haz clic en una tarjeta para abrir el espacio: ves sus aplicaciones y, si gestionas el espacio, los botones **Miembros**,
   **Editar** y **Eliminar** (deshabilitados si no tienes el rol).

### Crear un espacio

1. Pulsa **+ Crear espacio**. (Está deshabilitado si no tienes permiso para crear.)
2. Escribe el **nombre** (debe ser único), elige el **tipo** y, si quieres, una descripción.
   - **Compartido (desarrollo)**: puede crearlo cualquier persona que pueda crear aplicaciones.
   - **Gestionado (producción)**: solo un administrador.
3. Pulsa **Crear espacio**. Quedas como dueño, con todos los roles.

El tipo no se puede cambiar después. Un espacio solo se puede eliminar **cuando no tiene apps**: primero muévelas o elimínalas.

### Dar acceso a otras personas

1. Abre el espacio y pulsa **Miembros**.
2. En el buscador escribe el nombre de una persona o de un grupo, o elige **Todos los usuarios**, y pulsa **+ Agregar**.
3. Marca los **roles** de cada miembro en la tabla. Cada miembro necesita al menos uno.
4. Pulsa **Guardar miembros**.

Para quitar a alguien, usa el icono de papelera de su fila y guarda.

### Mover una app a un espacio

En la tarjeta de la app, menú **⋯ → Mover a espacio…**: elige **Personal** o un espacio compartido y pulsa **Mover**. Necesitas
poder editar la app y el rol *Editar* o *Gestionar* en el destino. Devolver una app a Personal solo lo hace su dueño. A un
espacio gestionado **no se mueve**: se publica (capítulo 9).

### Duplicar una app

**⋯ → Duplicar** crea una copia llamada «Copia de …» en **tu espacio Personal**, donde eres la dueña o el dueño. Sirve para
probar cambios sin tocar la original.
