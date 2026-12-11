# 11. Grupos y acceso (para administradores)

Este capítulo es para quien administra PROTHEO (rol **Administrador**). Explica cómo dar acceso a mucha gente sin hacerlo persona
por persona.

## Qué es un grupo

Un **grupo** es una lista de personas con un nombre, por ejemplo **«Vigía»** o **«Finanzas»**. En vez de agregar a cada una a
un espacio, agregas el grupo una vez. Cuando alguien entra o sale del grupo, su acceso cambia solo.

Los **permisos generales** de cada persona (qué puede hacer en PROTHEO) siguen viniendo de su **rol de cuenta**. El grupo solo
define su rol **dentro de un espacio**.

## Crear un grupo

1. Ve a **Configuración** (botón de 9 puntos) y abre la pestaña **Grupos**.
2. Pulsa **+ Nuevo grupo**.
3. Escribe el **Nombre** (único) y, si quieres, una **Descripción**. Pulsa **Crear grupo**.
4. En la fila del grupo, pulsa el icono de **personas** (*Gestionar miembros*), marca a las personas (hay buscador por nombre o
   correo) y pulsa **Guardar miembros**.

Cada fila muestra el nombre, la descripción y los miembros. Con los otros iconos puedes **Editar** el grupo o **Eliminarlo**.

> Al **eliminar un grupo** sus miembros pierden el acceso que ese grupo les daba a los espacios. Las personas **no se borran**.

## Dar acceso a un espacio

1. Abre **Espacios** y entra al espacio.
2. Pulsa **Miembros**.
3. Busca el grupo (o a una persona, o elige **Todos los usuarios**) y pulsa **+ Agregar**.
4. Marca sus roles. En un espacio **compartido**: *Gestionar*, *Editar*, *Ver*. En uno **gestionado**: *Gestionar*, *Publicar*,
   *Contribuir*, *Ver*, *Operar*.
5. Pulsa **Guardar miembros**.

**Los roles se suman**: una persona tiene la suma de los roles que le dieron directamente, por sus grupos y por «Todos los
usuarios». Si quieres quitarle un permiso, debes quitárselo en todos esos sitios.

## Un modelo recomendado

| Espacio | Tipo | Quién | Roles |
|---|---|---|---|
| Desarrollo | Compartido | Grupo «Desarrolladores» | *Editar* |
| Desarrollo | Compartido | Jefes de proyecto | *Gestionar* |
| Producción | Gestionado | Grupo «Desarrolladores» | *Publicar* + *Ver* |
| Producción | Gestionado | Todos los usuarios | *Ver* |
| Producción | Gestionado | Grupo «Soporte de datos» | *Operar* |

Con eso, cualquier persona consume lo publicado, los desarrolladores construyen y publican, y soporte puede recargar los datos
sin poder cambiar nada.

## Espacios que ya existen

Al actualizar PROTHEO, las apps que estaban en las etapas *Desarrollo* y *Producción* pasaron a dos espacios con el mismo nombre
(«Desarrollo» compartido y «Producción» gestionado), con **Todos los usuarios** como miembro (*Editar* en Desarrollo y *Ver* en
Producción). Todo quedó visible como antes. Cuando quieras controlar más el acceso, **quita «Todos los usuarios»** de esos
espacios y agrega grupos.

## Otras tareas de administración

En **Configuración** también están **Usuarios** (crear, activar, restablecer contraseña), **Roles** y **Matriz de permisos** (qué
puede hacer cada rol), **Auditoría** (quién cambió qué) y **Etapas y publicación** (todas las apps con su espacio, dueño y hojas
publicadas).
