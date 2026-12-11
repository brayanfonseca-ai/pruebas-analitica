# 15. Agentes y el asistente (la estrellita)

PROTHEO incluye inteligencia artificial que **lee tus datos reales**. Nunca inventa cifras: si no puede comprobar un dato, lo dice.

> La IA usa Amazon Bedrock. Si ves «El motor de IA no tiene credenciales de AWS», avisa a quien administra el servidor.

## La estrellita (el asistente flotante)

Es el botón con una estrella ✦ en las pantallas de la app. Al pulsarlo se abre una conversación. **Cambia de rol según dónde
estés**:

| Dónde estás | Rol del asistente | Qué hace por ti |
|---|---|---|
| En una **hoja** (vista) | Analista | Responde preguntas sobre el tablero y los indicadores, con datos reales |
| En **Editar hoja** | Diseñador | Propone y **crea** gráficos o un tablero completo a partir de una instrucción |
| En el **Script de datos** | Ingeniero de datos | Propone el modelo y el script de carga; puede aplicarlo y ejecutarlo si se lo confirmas |
| En **Informes** | Asesor de informes | Ayuda a armar el informe |

Ejemplos de preguntas: «¿Cuáles son las ventas por región?», «Arma un tablero con ventas por mes y por producto».

El asistente **te pide confirmación** antes de reemplazar el contenido del script o de ejecutar la carga.

## Pregúntale a tus datos

En **Aplicaciones**, la caja **Pregúntale a tus datos** responde preguntas en español con cifras calculadas por el motor, y explica
cómo se calcularon. Es la forma más rápida de resolver una duda puntual sin abrir ninguna hoja.

## Agentes

Un **agente** es un especialista de IA con un rol (analista, vigía de riesgos, narrador, estratega…), una app y unas herramientas
**de solo lectura**. Abre **Agentes** desde el botón de 9 puntos.

- En la **galería** ves las plantillas y tus agentes.
- En el **estudio** configuras el agente: su descripción, instrucciones propias, su memoria y las herramientas que puede usar.
- En el **probador** conversas con él. Cada respuesta muestra la **traza** (qué herramientas usó y qué devolvieron) y las **fuentes**.

Ejemplos: «¿Por qué subió Andina?» (explica qué segmento causó el aumento) o «¿Qué pasa si subimos precios un 5 %?» (compara el
antes y el después).

Crear agentes requiere un permiso especial; usarlos, otro más básico.

## Notas para agente

Cuanto mejor describas tus datos, mejores respuestas. En **Notas para agente** escribes qué significa cada tabla y columna y con
qué se cruza. Esas notas las leen el asistente y los agentes.
