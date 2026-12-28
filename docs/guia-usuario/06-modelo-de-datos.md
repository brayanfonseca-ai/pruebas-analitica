# 6. El modelo de datos

Después de cargar datos, ZENTRA arma un **modelo**: el conjunto de tablas y la forma en que se conectan. Entenderlo evita
sorpresas en los gráficos.

## Tablas y campos

Abre **Datos → Tablas y campos**.

- Ves cada tabla cargada con su número de filas, sus **campos** (columnas) y una **vista previa**.
- Para cada campo puedes **renombrarlo**, **cambiar su tipo** (Texto, Número o Fecha) y **ocultarlo**. Pulsa **Aplicar cambios**
  para guardar. Los datos de origen **no se borran**: es solo la forma en que se muestran.
- Si ZENTRA adivinó mal un tipo (por ejemplo, un número que quedó como texto), cámbialo aquí.
- Si cargaste una tabla con **Big data**, la vista previa y el perfil de campos se calculan sobre una **muestra de 20.000 filas**;
  los gráficos usan todas las filas.

## Modelado de datos

Abre **Datos → Modelado de datos** (antes «Mapa de relaciones»). Es un lienzo como la vista de modelo de Power BI: una
**tarjeta por tabla** con sus campos, el tipo de cada uno (Abc, 123, Fecha) y su **% de unicidad**. La llave naranja marca una
**clave candidata** (todos los valores son distintos). Arrastra una tarjeta por su cabecera para moverla (la posición se
guarda); usa **+ / −**, **Ctrl + rueda** y **⤢ Encuadrar** para el zoom (la rueda sola desplaza el lienzo), y **Organizar** para colocarlas todas solas.

**Asociar por nombre de campo (como Qlik).** En las apps nuevas, dos tablas con un campo del mismo nombre se asocian solas por
él. Si no deben unirse, renombra el campo o quita esa asociación. Si comparten varios campos se forma una clave sintética, y el
panel de avisos te ofrece la clave compuesta o la tabla de enlace. Desmarca **Asociar por nombre de campo** en la barra para que
solo se unan por las relaciones que tú creas; las asociaciones que ya había quedan como relaciones normales. Las apps creadas
antes de este cambio tienen la casilla desmarcada: márcala para que se asocien por nombre.

**Relaciones propias (aunque los campos se llamen distinto).** Arrastra un campo de una tarjeta y suéltalo sobre el campo
equivalente de otra (p. ej. `ventas.id_prod` sobre `productos.codigo`), o pulsa **Nueva relación** y elige las dos tablas y
campos. ZENTRA muestra la **cardinalidad** detectada (1:1, 1:\*, \*:1, \*:\*) y el **% de coincidencia** antes de crearla.
La línea lleva la cardinalidad en cada extremo. Pulsa una línea (o la relación en el panel) para **seleccionarla**: una barra te deja **editarla o
borrarla** (también con la tecla Supr). **Sugerir relaciones** es opcional: solo propone uniones (por nombre igual o por valores
que coinciden) y no crea ninguna hasta que pulsas **Crear**.

### Avisos: clave sintética y referencia circular

- **Clave sintética**: dos tablas comparten **más de un** campo. El motor las une por la combinación de todos, pero suele ser
  un modelo confuso. Soluciones desde el aviso: **Crear clave compuesta** (una sola relación con todos los campos), **Crear
  tabla de enlace** o **Quitar** una de las relaciones. La clave compuesta conserva todos los campos en una sola relación.
- **Referencia circular**: una selección puede llegar a una tabla por dos caminos (p. ej. ventas → productos y
  presupuesto → productos, además de ventas ↔ presupuesto). Desactiva una relación del bucle o crea una tabla de enlace.

### Tabla de enlace (link table)

Para dos tablas de hechos que comparten varias dimensiones (p. ej. **ventas** y **presupuesto** por fecha y producto), pulsa
**Tabla de enlace**, marca las tablas y ZENTRA crea `Link_ventas_presupuesto` con todas las combinaciones de los campos
comunes y una clave `%Key_…`. Cada tabla de hechos se une a ella, y las relaciones de esas tablas con sus dimensiones (p. ej.
`id_prod ↔ codigo`) pasan a salir de la tabla de enlace. Así desaparecen la clave sintética y el bucle, y un gráfico con
«Ventas» y «Meta» por categoría cuadra. La tabla se recalcula con los datos en cada consulta; el icono de papelera de su
tarjeta la quita y reactiva las relaciones que reemplazaba. Al crearla, el lienzo se reorganiza con la tabla de enlace en
el centro.

Si borras una tabla o el script de carga la retira, sus relaciones (y la tabla de enlace que la usaba) se quitan del modelo
solas. Si una tabla falta solo por un momento (por ejemplo, a mitad de una recarga), su relación aparece como **Relación rota**
y vuelve a funcionar cuando la tabla regresa con el mismo nombre.

## Capa de negocio

**Datos → Capa de negocio** (el modelo lógico) te deja **describir** el modelo: qué campos son dimensiones o medidas, cómo se
agrupan, qué jerarquías hay (por ejemplo Región › País › Ciudad) y los periodos de calendario. El asistente la usa para entender
mejor tus datos. Es opcional.

## Notas para agente

En **Notas para agente** (botón de 9 puntos) escribes qué significa cada columna y con qué se cruza. Esas notas las leen el
asistente de IA y los agentes para responder mejor.
