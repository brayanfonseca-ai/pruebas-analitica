# 14. Modelos de Machine Learning

**Machine Learning (ML)** es dejar que el computador **aprenda patrones de tus datos**: agrupar clientes parecidos, predecir cuánto
se venderá o detectar datos raros. En PROTHEO se hace con **experimentos**, sin escribir código.

Abre **Experimentos de ML** desde el botón de 9 puntos (o **Crear → Experimento de ML**). Necesitas el permiso correspondiente; si
no ves la sección, tu cuenta no lo tiene.

## Qué es un experimento

Un **experimento** apunta a una tabla (de cualquier app, o a una cápsula) y guarda cada entrenamiento que haces, para que puedas
comparar. Tiene tres pestañas:

- **Datos**: el perfil de cada variable (rangos, vacíos, tipos).
- **Modelado**: eliges un algoritmo, las variables y los ajustes, y entrenas.
- **Ejecuciones**: el historial de entrenamientos guardados, para abrirlos, **compararlos** o eliminarlos.

## Qué quieres hacer → qué algoritmo usar

| Quiero… | Familia | Algoritmos |
|---|---|---|
| Agrupar registros parecidos | Segmentación | K-Means, Jerárquico, DBSCAN |
| Entender qué variables se mueven juntas o encontrar rarezas | Exploración | PCA, Correlaciones, Anomalías, Reglas de asociación |
| **Predecir un número** (ventas, precio) | Regresión | Lineal, Ridge, Lasso, Polinómica, Árbol, Bosque aleatorio, Gradient Boosting, KNN |
| **Predecir una categoría** (¿se irá el cliente? sí/no) | Clasificación | Logística, Naive Bayes, Árbol, Bosque aleatorio, Gradient Boosting, KNN |
| Proyectar una serie en el tiempo | Series | Pronóstico |
| Que PROTHEO pruebe varios y elija el mejor | AutoML | AutoML de regresión o de clasificación |

Si dudas, empieza con **AutoML**.

## Pasos básicos

1. Crea el experimento y elige la tabla.
2. En **Modelado**, elige el algoritmo y las **variables**. Para predecir, indica también la **variable objetivo**.
3. Entrena. Verás las métricas de calidad: en **verde** buena, **ámbar** aceptable, **rojo** débil.
4. Usa **Probar un caso** para estimar el resultado con valores nuevos.
5. Cada entrenamiento se guarda en **Ejecuciones**.

## Llevar el resultado a una app

El botón **Asociar a…** lleva el resultado a una app: crea una tabla `ML_…` con el resultado por registro (el segmento, la
predicción, la probabilidad…) enlazada con tus datos, y una **hoja con gráficos de ML** (mapa de clusters, curva ROC, etc.) que el
asistente puede explicarte. Volver a asociar **reemplaza** esa tabla y hoja. También puedes **Exportar CSV**.

> Una app **publicada** es de solo lectura: lleva el resultado a la app de desarrollo y vuelve a publicar. Los experimentos no se
> copian al publicar.

## Con Big data

Si la tabla se cargó con **Big data**, el modelo se entrena con la **muestra de 20.000 filas**, no con todas las filas.
