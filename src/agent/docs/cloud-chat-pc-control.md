# Controlar el PC con un Mico de Nube

El titular puede pedir en el chat privado de su Mico que trabaje con las aplicaciones de su PC Windows x64. El Mico sigue en la nube. Puede ver las ventanas abiertas, abrir programas del menú Inicio, restaurar ventanas minimizadas, pulsar botones, elegir opciones, usar atajos y escribir.

El contenido de las ventanas que lee llega al servicio de Nube y puede quedar en el historial del chat. Lo escrito en los campos que Windows marca como contraseña se elimina antes de salir del PC.

## Antes de empezar

- La web, la API, el proceso que ejecuta el Mico y Mycellios Desktop deben incluir esta función. La sesión del titular debe estar abierta en el mismo servicio y espacio.
- En Desktop, **Usar apps de este PC** debe estar activo. Este flujo nunca activa ese permiso, vincula un equipo ni cambia el ordenador asignado al Mico.
- El Mico usa Pi y su chat privado principal. Grupos, proyectos, rutinas, webhooks y mensajes externos quedan fuera.

## Una petición

1. En el chat, abre **Ordenador → Usar apps de un PC**, elige el equipo, escribe la petición y envíala.
2. En el PC aparece una sola pregunta con el nombre del Mico, el equipo, la petición y la hora de fin. Elige **Permitir control** o **Rechazar**. Hay cuatro minutos para responder. Antes de permitirlo no se lee ni se abre nada.
3. Mientras el acceso está activo, un indicador visible en el PC muestra el Mico y el botón **Detener**. El titular puede seguir usando el ratón y el teclado.
4. Las acciones siguen los ajustes de aprobación del titular, igual que en un Mico de «Este PC». Cuando toca preguntar, la tarjeta del chat indica la ventana, el control y la acción.

El acceso termina al acabar la petición, al pulsar **Detener** en el chat o en el PC, al ocultar o cerrar el indicador, al desactivar el permiso, al perder la conexión o, como máximo, a los **30 minutos del envío**. Mientras dura, los Micos locales no pueden actuar en las aplicaciones de ese PC.

## Límites

- Mycellios, los gestores de contraseñas y los avisos de seguridad de Windows quedan excluidos. Tampoco puede usar una ventana del navegador cuyo título muestre Mycellios o un gestor de contraseñas, incluidas las páginas de Mycellios en GitHub. Se comprueba al leer y otra vez antes de cada acción.
- Las terminales habituales, el Administrador de tareas y el Editor del Registro quedan excluidos. La lista reconoce programas conocidos. No es un aislamiento completo. Un navegador o una terminal poco común puede no estar en ella, y un programa permitido, como el Explorador o un editor con terminal propia, puede ejecutar órdenes. Con «sin preguntar», esas acciones no muestran una tarjeta.
- El Mico usa la información de accesibilidad de cada programa. No recibe capturas de pantalla ni mueve el ratón. Los juegos, los lienzos y los programas sin esa información pueden quedar fuera de su alcance.
- Windows impide actuar en un programa abierto como administrador desde otro sin ese permiso.
- Algunos atajos del sistema están bloqueados, como cerrar la ventana con Alt+F4, abrir Ejecutar o cualquiera con la tecla Windows.
- No hay una herramienta directa para ejecutar órdenes. Los archivos se gestionan con el Explorador y los diálogos Abrir y Guardar.
- Detener impide nuevas acciones. No deshace lo que un programa ya recibió.

## Interrupciones

Si el PC se desconecta, el trabajo nunca pasa a otro equipo. **Recuperar petición como borrador** devuelve el texto al chat, sin permiso ni envío automático. Una acción sin confirmación se trata como dudosa. El Mico debe volver a leer la ventana antes de seguir. Una acción aprobada solo puede enviarse una vez al PC.

## Primera prueba en un PC real

Pendiente hasta disponer de una versión instalada y la autorización del titular. Usa archivos de prueba y mantén una copia.

1. Rechaza la primera petición y comprueba que nada se abre.
2. Pide abrir la Calculadora y hacer una suma. Después, editar y guardar una hoja de Excel de prueba.
3. Prueba una ventana minimizada, un nombre de programa ambiguo y el Explorador de archivos.
4. Comprueba que Mycellios y el gestor de contraseñas no aparecen, y que un campo de contraseña se lee sin su valor.
5. Prueba **Detener** en el chat y en el PC, el cierre del indicador, la pérdida de conexión y el vencimiento.
6. Con la escala real de pantalla, comprueba que la pregunta y el indicador se leen completos.
7. Repite con los ajustes de aprobación «preguntar» y «sin preguntar».

## Alcance técnico

`threads.cloudAppSend` crea la petición. La API comprueba en cada paso el titular, su sesión, el mensaje y la ejecución. El permiso temporal vive solo en la memoria de la API y de Desktop. El registro persistente guarda el estado, el equipo y el vencimiento, y no permite reanudar el acceso.

El ejecutor usa `pc_windows`, `pc_snapshot` y `pc_act`. Añade `open_app` y `restore` a `pc_act` solo en estos turnos. Antes de enviar una acción, la API comprueba que está registrada, en ejecución, con los mismos argumentos y sin enviar. Desktop solo acepta referencias de lecturas hechas en la misma sesión. `open_app` busca el nombre en la lista del menú Inicio de Windows y abre el identificador que da el propio sistema. El texto del Mico nunca se ejecuta.

## Prueba local aislada

Desde `src/agent`:

```sh
node --import tsx scripts/verify-simulated-pc.ts --cloud-apps
```

Usa PostgreSQL temporal, la API, el ejecutor, el canal y el controlador de Desktop reales. Simula el modelo, el equipo, los diálogos y el componente de Windows. No valida un PC físico.

## Vuelta atrás

Detén la sesión y comprueba el PC. Revierte el cambio en una rama y verifica juntos los paquetes afectados. No hay migraciones, ni se cambian asignaciones, documentos o historiales.
