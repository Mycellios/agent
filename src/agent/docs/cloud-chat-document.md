# Compartir un documento con un Mico de Nube

Esta primera versión permite leer y reemplazar el texto de **una ventana del Bloc de notas** abierta por el titular en Windows x64. El Mico sigue en Nube. El titular conserva el ratón, el teclado y la decisión de guardar el documento. Usa un texto de prueba, sin datos sensibles. El título y el contenido compartidos llegan al servicio de Nube y pueden quedar en el historial del chat. Detener el acceso impide nuevas operaciones. Los cambios ya aplicados y el historial se conservan.

## Antes de empezar

- Se necesita la misma versión compatible de la web, la API, el proceso que ejecuta el Mico y Mycellios Desktop. La sesión del titular debe estar abierta en el mismo servicio y espacio. El Mico de Nube usa Pi y su chat privado principal. Esta función queda fuera de grupos, proyectos, tareas, rutinas y mensajes externos.
- La instalación debe disponer ya del canal de Desktop y del componente de accesibilidad verificado de Windows x64. Solo aparecen equipos autorizados por su titular, conectados y con **Usar apps de este PC** activo. Este flujo nunca concede ese permiso, cambia el ordenador asignado ni vincula otro equipo.
- Si falta el equipo o el ajuste, conserva la petición. Revisa en el equipo que tienes la versión correcta y que la cuenta sigue conectada. No uses un equipo de sustitución ni habilites permisos generales para completar la prueba.

## Primera prueba en el equipo elegido por el titular

La comprobación en Windows queda pendiente hasta disponer de una instalación autorizada. El titular realiza los siguientes pasos.

1. Abre en el Bloc de notas un documento de prueba con un título reconocible y el texto «Reunión de equipo · jueves a las 09:00». Mantén una copia aparte. Mantenlo visible con una sola pestaña y evita ventanas con el mismo título.
2. En el chat del Mico, abre **Ordenador → Usar apps de un PC**. Elige expresamente el equipo en **Elige un PC**. En **Petición para el Bloc de notas**, escribe «En la ventana elegida del Bloc de notas, reemplaza el texto por “Reunión de equipo · viernes a las 10:30”». Pulsa **Enviar petición**.
3. Comprueba localmente el equipo, el Mico, la petición y la hora de fin. La primera vez, pulsa **Rechazar**. El documento debe quedar intacto. Recupera la petición como borrador y vuelve a elegir el equipo para probar el caso aceptado.
4. En el PC, comparte solo la ventana de prueba. Antes de la lectura debe aparecer el indicador con el Mico, el título, la hora de fin y **Detener**. Si no puedes identificar la ventana, cancela.
5. Revisa en el chat la propuesta completa. Aprueba una vez y compara en el PC el texto actual con el nuevo. Solo **Reemplazar una vez** permite el cambio. Cerrar o cancelar el diálogo lo rechaza. Las preferencias de aprobación automática quedan fuera de este flujo.
6. Comprueba el texto visible, incluidos los acentos y la hora. El Mico solo recibe confirmación si Desktop vuelve a leer exactamente el resultado. El elemento editado queda en memoria del Bloc de notas. Decide personalmente si lo guardas o descartas.

El plazo máximo es de **tres minutos desde el envío**, incluidas las esperas. Termina antes al concluir el turno, detener, revocar, perder el canal o cambiar la identidad autorizada. Puedes detener desde el chat con el panel cerrado o desde el indicador del PC. Ocultar o cerrar el indicador interrumpe la sesión. Para retirar el permiso persistente, desactiva **Usar apps de este PC** en los ajustes de Desktop.

## Interrupciones y recuperación

- Si el PC deja de estar disponible antes del envío, el borrador permanece en el chat abierto. Un borrador sin enviar vive en memoria y se pierde al recargar o cambiar de identidad.
- Cuando la petición ya existe, **Recuperar petición como borrador** recupera el texto del mensaje original. Elige el equipo y vuelve a enviar si procede. Una reconexión o un reinicio nunca renuevan la autorización ni reenvían una edición.
- Si se corta la conexión durante una escritura, comprueba el resultado en el PC antes de volver a pedirla. Para deshacer una edición ya realizada, revierte el cambio en el Bloc de notas o recupera la copia original. Stop no deshace una escritura que la aplicación ya recibió.
- Para validar la retirada, prueba en sesiones distintas **Detener** en el chat, cerrar el indicador durante la confirmación, rechazar una edición, modificar el texto a mano mientras la propuesta espera y dejar caducar la sesión. En todos esos casos una confirmación tardía debe quedar sin efecto. Verifica también el caso de un PC desconectado mientras otro está disponible.

## Alcance técnico

La operación se crea desde `threads.cloudAppSend`. La API comprueba el titular, su sesión, el mensaje de usuario y la ejecución antes de admitir cada interacción. La marca del turno solo restringe sus herramientas. La autorización temporal vive en la API y en Desktop. El registro persistente refiere al mensaje y guarda el estado, el equipo y el vencimiento. No contiene una autorización reutilizable. Un proceso de ejecución separado utiliza el canal interno autenticado del producto. La API y Desktop negocian esta capacidad en el canal de cuenta existente. En instalaciones con el canal desactivado la función queda indisponible.

Desktop ofrece al Mico un alias para la ventana elegida y una referencia de un solo uso para su contenido. Se permiten `pc_windows`, `pc_snapshot` y `pc_act` con `set_value`. No hay capturas de pantalla, apertura de archivos, pulsaciones, clics, comandos, navegación ni guardado automático. El proceso, el identificador de ventana, la instancia cuando está disponible, el título y el valor anterior se vuelven a comprobar. Cualquier resultado ambiguo requiere comprobación local.

La [respuesta de una lectura de ventana](https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.3.1/crates/core/src/commands/snapshot.rs) incluye su identificador y su título. Desktop coteja ambos con la selección local. El filtro admite un único campo editable reconocido con identificador de automatización `RichEditBox` o `15` y operación `SetValue`. El máximo de la petición, del documento y del reemplazo es de 4000 unidades de texto UTF-16 cada uno. Es una lista conservadora que requiere validación en la versión concreta del Bloc de notas. Una ventana ambigua, varios campos, un diálogo, una lectura incompleta o un control protegido cancelan la edición. No hay alternativa mediante teclado.

La versión fijada de [agent-desktop para Windows](https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.3.1/crates/windows/src/tree/roles.rs) puede representar un documento editable como `textfield`. La proyección tiene en cuenta los [estados de accesibilidad](https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.3.1/crates/windows/src/tree/states.rs) y la [omisión de estados vacíos](https://raw.githubusercontent.com/vercel-labs/agent-desktop/v1.3.1/crates/core/src/tree/node_presentation.rs). La prueba física debe comprobar el identificador del editor, la lectura, las acciones admitidas, los saltos de línea, el foco del diálogo y la visibilidad de **Detener** con la escala real de pantalla. Un control incompatible debe quedar inaccesible.

## Prueba local aislada

Desde `src/agent`, con las dependencias y el cliente Prisma de la versión de trabajo preparados, ejecuta el siguiente comando a través de la cola del equipo cuando corresponda.

```sh
node --import tsx scripts/verify-simulated-pc.ts --cloud-apps
```

El ejercicio usa PostgreSQL temporal, la API y el canal de cuenta en memoria, el ejecutor real, el controlador de Desktop y el adaptador de accesibilidad. Simula el modelo, el equipo, los diálogos y el componente de Windows. Comprueba el rechazo de otros destinos y rutinas, ambas aprobaciones, Stop, la revocación, la pérdida de capacidad, la recuperación del texto tras un reinicio simulado y una sola escritura verificada. El modo sin argumentos conserva la prueba del ordenador simulado anterior.

## Vuelta atrás del producto

Primero detén la sesión y comprueba el documento. Para retirar esta versión en desarrollo, revierte el cambio de compartición en una rama limpia y vuelve a verificar los paquetes afectados en conjunto. La versión anterior conserva el ejercicio simulado. El cambio no añade migraciones, no cambia las asignaciones del Mico y no requiere borrar documentos, cuentas ni historiales.
