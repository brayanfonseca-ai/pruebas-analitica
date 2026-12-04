---
inclusion: always
---

# QA visual obligatoria antes de desplegar

Ningún cambio de interfaz se da por terminado ni se despliega solo con pruebas de API o `node --check`. Antes de
reportarlo y de subirlo a git:

1. **Desplegar en Docker** y comprobar que el servidor entrega la versión nueva.
2. **Abrir cada pantalla y cada modal tocados en un navegador real** (Edge sin interfaz por el protocolo DevTools
   sirve) con la sesión de un usuario de demostración, y **tomar capturas** a 1440×960.
3. **Revisar cada captura a ojo**: iconos con tamaño, nada cortado ni superpuesto, mismos componentes que el resto
   del hub (`q-greeting`, `cfg-tabs`, `cfg-bar`, `cn-card`, `cfg-modal`), estados vacíos y de carga claros.
4. **Recorrer el flujo principal como lo haría una persona**: crear, editar y guardar desde la interfaz, esperando
   a que carguen los datos. Un botón que no puede funcionar todavía debe verse deshabilitado.
5. **Cero errores de consola** (excepciones, `console.error` y recursos que fallan).
6. **Cada página nueva carga las mismas hojas de estilo que su página hermana** (por ejemplo `model.css`, que trae
   el modal compartido `q-modal`).
7. Borrar los datos y archivos de la prueba (regla de `limpieza.md`).

Si algo falla, se corrige y se repite la QA completa antes de entregar.
