# 9. Publicar a Producción y volver a publicar

**Publicar** es dejar una **copia final y de solo lectura** de tu app en un espacio de **Producción** (un *espacio gestionado*),
para que otras personas la consuman sin riesgo de que alguien la cambie por error.

## El recorrido completo

1. **Crea la app** en tu espacio Personal (capítulo 3) y cárgale datos.
2. **Muévela a un espacio compartido** (por ejemplo «Desarrollo») si quieres trabajarla en equipo (capítulo 2).
3. **Publícala** en un espacio gestionado (por ejemplo «Producción»).
4. Para cambiarla más adelante, **edita la app de desarrollo y vuelve a publicar** eligiendo *Reemplazar la versión publicada*.

## Qué necesitas para publicar

- Poder **editar** la app (ser su dueño o tener el rol *Editar* en su espacio).
- El rol **Publicar** o **Gestionar** en el espacio de producción de destino (o ser administrador).
- Solo se publican apps **Personales** o de un **espacio compartido**; una app que ya está publicada no se vuelve a publicar.

Si no tienes ningún espacio gestionado donde puedas publicar, el cuadro te lo dice: pide a un administrador que cree uno y te dé
el rol *Publicar* o *Gestionar*.

## Publicar por primera vez («como nueva»)

1. En la tarjeta de la app, abre el menú **⋯** y elige **Publicar…** (también está en la barra superior, dentro de la app).
2. En **Espacio gestionado (producción)**, elige el destino.
3. Deja marcado **Publicar como nueva**. Puedes cambiar el **Nombre de la copia publicada**.
4. Pulsa **Publicar**. Verás ««Mi app» publicada en «Producción» · v1».

PROTHEO crea una **copia** completa de tu app: sus datos, hojas, script, modelo y elementos maestros. **Todas las hojas de la copia
quedan publicadas**, de modo que los Visualizadores pueden verlas. Tú sigues siendo el dueño de la copia publicada.

**No se copian**: las visitas, los comentarios, tus cuadernos personales, las alertas, las cargas programadas ni los experimentos de ML.

## Volver a publicar («reemplazar»)

Cuando cambies la app de desarrollo y quieras actualizar lo publicado:

1. Abre **⋯ → Publicar…** en la app **de desarrollo**.
2. Elige el mismo espacio y marca **Reemplazar la versión publicada**.
3. En **Versión que se reemplaza**, elige la copia (se ve su nombre y «vN»). Si solo hay una, ya viene elegida.
4. Pulsa **Reemplazar versión**.

La copia **conserva su identidad**: los enlaces, los tableros incrustados, los comentarios y las alertas siguen funcionando, y el
**número de versión sube en uno** (v1 → v2). Quien ya usaba la app verá los cambios la próxima vez que la abra.

## Cómo reconocer una app publicada

- En la tarjeta aparece la insignia **Publicada · v2** y el nombre del espacio gestionado.
- En la app original aparece **Tiene versión publicada**.
- Al abrir una copia publicada ves un aviso: *«Versión publicada en «Producción» · v2. Para cambiarla edita la app de desarrollo y
  vuelve a publicar»*, y desaparecen las opciones de edición.

## Quién hace qué con una app publicada

| Rol en el espacio de producción | Puede |
|---|---|
| **Ver** y **Contribuir** | Abrirla y explorarla |
| **Operar** | Abrirla y **recargar sus datos** |
| **Publicar** | Publicar y reemplazar versiones (necesita también *Ver* para abrirla) |
| **Gestionar** | Todo lo anterior, y eliminar la copia y administrar los miembros |

## Hojas publicadas y Visualizadores

Un **Visualizador** solo ve **hojas publicadas**. Al publicar la app (nueva o reemplazando), **todas las hojas de la copia quedan
publicadas**. Si una hoja no debe llegar a Producción (por ejemplo, un borrador de trabajo), elimínala de la app de desarrollo
antes de publicar.

## Si algo no sale como esperabas

- «No puedo editar una app publicada»: es normal. **Edita la de desarrollo y vuelve a publicar.**
- «No veo la opción Publicar…»: no la ves si la app ya es una copia publicada, o si tu cuenta no puede editar apps.
- «No tengo dónde publicar»: falta un espacio gestionado con tu rol *Publicar* (pídelo a un administrador).
- «La app publicada no tiene original»: pasa con las apps que ya estaban en Producción antes de que existieran los espacios. Para
  cambiarla, **duplícala**, edita la copia y **publícala como nueva**.
