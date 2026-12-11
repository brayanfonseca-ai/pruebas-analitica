# 13. Automatizaciones y alertas

Hay dos niveles. Empieza por el primero: es más sencillo y suele bastar.

## Nivel 1: Automatizar dentro de una app (alertas, cargas programadas y salud de datos)

Dentro de una app, abre **Operar → Automatizar**. Cualquier persona que vea la app puede entrar; programar la carga exige poder
importar datos.

### Salud de datos

Un puntaje de 0 a 100 (**Buena**, **Regular** o **Mala**) con los problemas encontrados ordenados por gravedad: tablas vacías, que
perdieron muchas filas respecto a la carga anterior, columnas casi vacías, duplicados, datos viejos y más. Cada problema trae una
recomendación.

### Carga programada

Hace que la app **se recargue sola** desde sus conexiones. Eliges la frecuencia: cada cierto número de minutos, cada hora, diaria a
una hora o semanal. Una por app.

- **Avisarme**: solo si falla (lo normal), siempre o nunca. El aviso llega a la **campana**.
- **Ejecutar ahora** la lanza en el momento, y el **Historial de cargas** muestra cada ejecución con su estado y duración.

> En una app publicada (Producción), quien tiene el rol **Operar** puede recargar los datos y programar la carga aunque no pueda
> editar la app.

### Alertas

Una **alerta** vigila un número y te avisa cuando se cumple una condición. Por ejemplo: «avísame si el % de retiros pasa de 5».

1. Crea la alerta eligiendo la **medida** (una expresión o una medida maestra).
2. Elige la **condición**: mayor que, menor que, igual, o «cambia más de X %» respecto a la revisión anterior. Puedes agregar un
   filtro.
3. Elige cada cuánto se revisa: cada vez que se recargan los datos o cada N minutos.

Cuando se dispara, y cuando vuelve a la normalidad, te avisa en la **campana**. Los estados son *Disparada*, *En calma*, *Error* y
*Sin revisar*. Las alertas son personales: las edita su dueño o un administrador.

## Nivel 2: Automatizaciones por nodos

Abre **Automatizaciones** desde el botón de 9 puntos. Es un lienzo donde conectas **nodos** (cajitas) como en un diagrama: un
**disparador** arranca el flujo y cada nodo hace una tarea y pasa el resultado al siguiente.

Ejemplos que ya vienen como **plantillas**:

- Recargar los datos cada día y avisar.
- Enviar por WhatsApp los empleados en riesgo.
- Informe semanal escrito por un agente analista.
- Una alerta que escribe en Teams o Slack y envía un CSV por correo.

Qué puedes hacer en el editor:

- Arrastrar nodos de la paleta (o hacer doble clic) y **conectarlos** tirando del punto derecho de un nodo hacia otro.
- Activar o pausar cada automatización con el **interruptor** de su tarjeta.
- Ver el **historial de ejecuciones** con el detalle de cada nodo.
- Guardar **credenciales** (🔑) para enviar correos, WhatsApp, Teams o Slack. Las contraseñas no se vuelven a mostrar.

> Atención: una automatización que envía correos o mensajes **envía de verdad** cuando se ejecuta. Pruébala primero con tu propio
> correo o teléfono.
