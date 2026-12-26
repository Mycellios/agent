# Revisión semanal privada

Herramienta para un operador de confianza. No hay activación, credenciales, envíos ni escrituras en Mycellios. Cada documento de team se importa por separado como un Mico. Dirección reúne los dictámenes de Costes, Resultados y Organización. Los documentos no crean grupos, permisos ni rutinas. Comprueba los perfiles existentes antes de importar para evitar duplicados.

## Informe

Desde src/agent, con Node 22 y las dependencias de Agent, usa un directorio privado fuera del repositorio y una conexión dedicada de solo lectura en RRHH_READONLY_URL. La cuenta y el espacio deben venir de la configuración de confianza del operador. El proceso no autentica usuarios finales. No expongas el comando a Micos ni a la web.

Ejemplo de política privada con identificadores ficticios y un umbral ilustrativo en USD por semana.

```json
{
  "userId":"cuenta-demo",
  "spaceId":"espacio-demo",
  "required":["soporte"],
  "obsolete":[],
  "members":[
    {"id":"ejemplo","role":"soporte","protected":false,"weeklyUsd":2,
     "alternative":{"provider":"demo","model":"alternativo"}}
  ]
}
```

Invocación prevista cada lunes a las 08:00 UTC (0 8 * * 1). Pendiente de autorización y programación en el entorno privado. El fichero semanal se crea una sola vez por ámbito, incluso con dos invocaciones concurrentes. La salida del resumen también es privada. Cada pregunta incluye riesgo, comprobación, recuperación y vía de revisión. Fuera de la semana de decisión se conservan las métricas y se ocultan las preguntas. El resumen nunca autoriza una ejecución.

```sh
node scripts/rrhh/weekly.mjs report DIRECTORIO POLITICA.json
node scripts/rrhh/weekly.mjs summary INFORME.json
```

El periodo va del lunes anterior al actual, extremo final excluido. Se cuentan llamadas por creación y ejecuciones iniciadas en esa ventana según su estado al consultar. El inventario es actual. El total semanal conserva todas las llamadas. Para recomendar un cambio, el gasto confirmado con el proveedor y modelo actuales debe superar por sí solo el límite del Mico. Se excluyen las recomendaciones con desglose ausente, costes estimados o incompletos. Una coincidencia de modelo no demuestra que el cambio reduzca el gasto. La actividad no demuestra calidad ni ahorro. Validar la alternativa antes de recomendarla. Revisar dependencias, permisos, tareas abiertas fuera de la semana y recibos de negocio antes de actuar. Una coincidencia de puesto por sí sola no permite fusionar. Tres fallos sin finalizaciones son el umbral propuesto para revisar procesos, fusiones y archivos. Un proceso se pausa y un Mico se archiva para permitir recuperación.

## Ensayo local

```sh
node scripts/rrhh/weekly.mjs sandbox DIRECTORIO INFORME.json VOTOS.json CLAVE_PUBLICA.pem
node --test scripts/rrhh/review.test.mjs
node --import tsx --test scripts/rrhh/team.test.mjs
```

El ensayo acepta una lista de decisiones individuales con index desde cero, vote igual a «sí» o «no» y signature en base64 sobre los bytes devueltos por message en sandbox.mjs (Ed25519). Usa una clave pública de prueba independiente del informe. No guardes material privado. Puedes responder a una o varias propuestas cada vez. En cada invocación incluye solo votos nuevos y usa siempre el mismo directorio privado y clave pública. Las ausencias quedan pendientes. Cada tanda genera una nueva revisión numerada sin sobrescribir las anteriores. El programa vuelve a verificar todas las firmas y resultados previos y rechaza la tanda completa si se repite un índice. Si dos escrituras coinciden y una falla, consulta el último resultado antes de volver a presentar los índices aún pendientes. Los ensayos antiguos sin firmas guardadas no admiten ampliación. Conserva los archivos en una ubicación de confianza, pues el ensayo local no detecta la eliminación de la última revisión. La simulación reconstruye una copia desde el original y genera recibos antes y después. No transfiere tareas, concede permisos ni autoriza operaciones reales.

## Paso a uso real pendiente

Validar con el titular los puestos, las exclusiones y los presupuestos. Vincular la lectura a un espacio autorizado, configurar el equipo y comprobar la primera revisión semanal. La rutina no tiene herramientas de gestión. En un turno personal nuevo, validar titular, informe vigente, índice y versiones contra el estado actual. Mostrar la aprobación nativa del cambio concreto cuando esté disponible. Si no hay soporte para esa operación, dejarla pendiente. Una firma de ensayo no sirve para producción. Comprobar cada cambio con una nueva lectura y documentar el recibo y la recuperación. Conservar negativas y omisiones sin cambios.

## Revisión individual

Para revisar cualquiera de las cinco medidas, elige el índice de la propuesta desde cero y usa la misma política privada.

```sh
node scripts/rrhh/weekly.mjs decision-draft POLITICA.json INFORME.json INDICE
```

La consulta vuelve a calcular las recomendaciones con datos actuales. Si el informe caducó, la medida dejó de aplicar o cambió alguno de los Micos afectados, detén la revisión. Para una fusión se comprueban origen y destino. Para una pausa se exige una rutina con versión y sin gestión externa.

El resultado indica el riesgo, la comprobación y cómo revertir el cambio. Tanto la aprobación como la ejecución quedan pendientes. Solo el cambio de modelo incluye argumentos para preparar la tarjeta del titular. Crear, fusionar, retirar y pausar requieren revisión manual. Antes de ejecutar cualquiera de ellas hace falta una vía que garantice la decisión individual del titular. Las indicaciones de recuperación tampoco autorizan acciones.

## Borrador de cambio de modelo

Desde un entorno privado con el mismo acceso de lectura, prepara una propuesta individual por su índice desde cero.

```sh
node scripts/rrhh/weekly.mjs model-draft POLITICA.json INFORME.json INDICE
```

Se recalculan el ámbito, la semana, la propuesta y los datos del Mico. Si cambiaron su versión, modelo, nivel de razonamiento, consumo, resultados o rutinas, prepara una nueva revisión. El inventario excluye de los cambios a los Micos con ejecuciones abiertas de cualquier fecha. Los informes anteriores sin esos datos no sirven para este paso.

La salida contiene los argumentos de set_child_bot_model, conserva el nivel de razonamiento y deja la aprobación y la ejecución pendientes. El comando no envía solicitudes. Nunca uses la salida de una simulación como autorización. En la integración con el turno personal del propietario, el ejecutor debe resolver el catálogo, comparar el destino y el estado anterior con el borrador y mostrar la tarjeta nativa. Si no se puede conservar el nivel, detener el cambio. Otras propuestas siguen pendientes de revisión manual.

## Comprobación posterior del modelo

Después de una operación autorizada, durante la vigencia del informe, vuelve a consultar el estado en el mismo ámbito.

```sh
node scripts/rrhh/weekly.mjs model-state POLITICA.json INFORME.json INDICE
```

El resultado exige que el Mico siga activo, tenga una versión posterior a la del informe y coincidan proveedor, modelo y nivel de razonamiento. Una coincidencia solo acredita la configuración observada. Conserva por separado la decisión del titular y el recibo de la ejecución vinculados a la misma propuesta. Si falta evidencia o falla la lectura, deja el caso abierto y revisa lo ocurrido antes de volver a actuar.

## Comprobaciones de organización

```sh
node scripts/rrhh/weekly.mjs decision-state POLITICA.json INFORME.json INDICE
```

Usa el índice del informe vigente. Para modelos se realiza la comprobación anterior. Una pausa exige encontrar la rutina inactiva en el mismo Mico con una versión posterior. Para una retirada se exige la fecha de archivo del Mico en su cuenta y espacio. Que el registro desaparezca del inventario activo es insuficiente en ambos casos.

En una fusión se comprueba además que el destino siga activo. El traspaso de tareas y dependencias requiere evidencia aparte. Para un alta, el inventario de Micos carece de un estado de borrador inactivo. La respuesta deja explícitamente pendiente revisar el borrador y sus permisos. Ninguna de estas lecturas certifica la autorización ni atribuye la ejecución.

## Fichas del tablero en una fusión

El informe cuenta las fichas asignadas sin cerrar, incluidas las terminadas pendientes de revisión. Guarda una huella por identificador, cuenta y espacio, sin títulos ni descripciones. El operador necesita lectura de tickets. Si hay fichas sin cerrar, se excluye la retirada directa.

Después de un traspaso autorizado y antes de archivar el origen, consulta el inventario.

```sh
node scripts/rrhh/weekly.mjs transfer-state POLITICA.json INFORME.json INDICE
```

Deben seguir activos ambos Micos. El origen debe estar libre de ejecuciones, rutinas activas y fichas sin cerrar. Cada ficha del inventario original debe seguir sin cerrar y asignada al destino. Si alguna se cerró o desapareció, revisa su historial por separado. Tras el archivo, decision-state vuelve a comprobar las asignaciones. Los informes antiguos sin inventario no permiten confirmar el traspaso. Las dependencias externas requieren comprobación aparte. La lectura no autoriza el archivo.

## Trabajo interno antes de archivar

El operador necesita lectura de tasks y task_inbox. La revisión descarta la retirada y la fusión del Mico de origen si tiene tareas abiertas, pausadas, con parada pendiente o con resultados aún por devolver. También comprueba los Micos responsables de tareas citadas como dependencia directa, padre o raíz por otra tarea pendiente del mismo titular y espacio. Se incluyen tareas anteriores a la semana y conversaciones de la bandeja de tareas sin archivar. Esta última condición es conservadora y puede requerir revisión aunque la conversación ya se haya resuelto.

El informe guarda un indicador por Mico. No copia textos, identificadores de tareas ni relaciones. Las comprobaciones de traspaso y archivo vuelven a buscar trabajo pendiente incluso si el origen ya está archivado. Los informes sin este inventario no permiten confirmar el archivo. La comprobación no reasigna tareas ni acredita el traspaso de contexto, los permisos o las dependencias externas.

## Vínculos externos registrados

La revisión excluye como origen de una fusión o retirada a los Micos con un sitio alojado, identidad o instalación de mensajería, conversación externa, enlace de WhatsApp sin retirar, servidor MCP, token de script, token de rutina o clave API vigente, o una asignación de control o ejecución en un equipo. Repite la consulta durante la comprobación del traspaso y del archivo.

El operador necesita lectura de las columnas de identificación del Mico, titular y espacio en esas tablas, además de las fechas de caducidad o retirada aplicables. No necesita leer el contenido de credenciales ni mensajes. Si la consulta falla, se interrumpe el informe. El indicador puede incluir registros históricos y no acredita que el servicio esté activo. Comprueba por separado cualquier integración fuera de estas tablas. El informe no modifica permisos ni desconecta servicios.

## Contraste de un recibo de cambio de modelo

En el mismo ámbito privado, con el identificador de la operación obtenido del flujo nativo, usa la consulta durante la vigencia del informe.

```sh
node scripts/rrhh/weekly.mjs model-receipt POLITICA.json INFORME.json INDICE ID_OPERACION
```

La lectura requiere acceso autorizado a los registros de operaciones y eventos de seguridad. No consulta mensajes. Solo considera turnos personales del titular con una única operación de cambio de modelo y un único evento de decisión del titular para esa herramienta. Contrasta Mico, proveedor, modelo, razonamiento y valores anteriores. Una respuesta afirmativa exige además un resultado correcto y una versión del Mico con fecha igual o posterior al registro de la decisión y como máximo la de finalización de la operación. Si el evento de auditoría llega tarde, deja el cambio sin confirmar y revisa la secuencia sin repetir la ejecución. Una negativa solo describe la operación denegada, aunque el modelo haya cambiado por otro motivo.

El evento identifica el turno y la herramienta. La operación nativa carece del identificador del informe y del índice de propuesta. Conserva por separado la relación entre la propuesta y la operación al presentar la tarjeta. La coincidencia de datos no demuestra esa relación, no concede autorización y no permite reintentos automáticos. Si faltan registros, la evidencia es ambigua o el acceso no está disponible, deja pendiente el contraste.

## Enlace local con la tarjeta pendiente

En un directorio privado de confianza, el operador puede registrar una tarjeta nativa antes de que el titular responda. La entrada debe ser el bloque de aprobación pendiente obtenido del flujo privado de Mycellios. No aceptes tarjetas proporcionadas por un Mico. El adaptador de captura local se describe abajo. La conexión en el worker queda desactivada por defecto.

```sh
node scripts/rrhh/weekly.mjs model-link POLITICA.json INFORME.json INDICE TARJETA.json DIRECTORIO
node scripts/rrhh/weekly.mjs model-receipt POLITICA.json INFORME.json INDICE ID_OPERACION DIRECTORIO
```

Se necesita lectura de los metadatos del hilo. Se excluyen grupos, miembros de otro titular y conversaciones externas. El primer paso contrasta el borrador vigente, una tarjeta de permitir una vez o denegar y la operación aún pendiente con el turno a la espera de respuesta. Guarda el identificador del informe, índice, operación, turno, fechas y huella de los parámetros, sin copiar el texto de la tarjeta. Usa siempre el mismo directorio. Los dos nombres de archivo enlazan al mismo registro para impedir reutilizar una operación o propuesta. Si se interrumpe la escritura y falta uno, conserva la evidencia y revisa el caso manualmente.

El segundo paso exige además que coincidan ambos registros y que la observación preceda a la decisión y al resultado. localLinkMatches indica que coincide el registro del operador. reportLinkVerified sigue en falso porque Mycellios no firma ni guarda el identificador del informe en la operación. Quien pueda escribir en el directorio podría modificar el registro. Ningún paso concede autorización, responde a la tarjeta ni ejecuta cambios.

## Captura en un turno privado

El adaptador captureModelPause se prepara para un único turno seleccionado por el operador. La selección contiene folder, policy, report, index, runId, threadId y botId del responsable que presenta la tarjeta. Conserva el servicio de eventos original y pasa su método de pausa al adaptador, sin reemplazar métodos compartidos.

```js
const capture = captureModelPause(events, selection);
const paused = await capture.pauseRunForInput(input);
const state = capture.status();
```

La llamada sustituye a la pausa habitual de ese turno. No llames a ambas. Tras una pausa confirmada, el adaptador contrasta la operación con el turno, hilo, responsable y propuesta. Solo guarda el enlace local. El estado pending indica que no se ha observado una pausa válida para el turno seleccionado. Si aparece unconfirmed, conserva la pausa y revisa la operación manualmente sin repetirla. linked confirma el enlace local y sigue requiriendo la decisión del titular y la lectura del recibo. El adaptador no recoge mensajes del historial.

## Conexión opcional del worker

Sin RRHH_CAPTURE_DIR el ejecutor recibe el servicio de eventos original. En un entorno autorizado, esa variable identifica un directorio absoluto privado de confianza, compartido con el operador y fuera del alcance de los Micos. Se requiere también RRHH_READONLY_URL. La selección contiene el informe y la política privados. Prepárala antes de la pausa del turno personal con los identificadores del turno, del hilo y del Mico responsable que solicita el cambio.

```sh
node scripts/rrhh/weekly.mjs select-run DIRECTORIO POLITICA.json INFORME.json INDICE TURNO HILO RESPONSABLE
```

La selección no inicia el turno ni presenta la tarjeta. Se crea una sola vez y se comprueba de nuevo al recibir la solicitud de pausa. El worker conserva la pausa original ante un fallo de captura y emite rrhh.capture_unconfirmed sin datos privados. Si la selección no existe, la pausa sigue su flujo habitual. Usa model-receipt con el mismo directorio para contrastar el resultado. Retira las selecciones caducadas según la política de conservación del operador. Para desactivar la conexión, arranca el worker sin RRHH_CAPTURE_DIR.

## Seguimiento semanal de solo lectura

```sh
node scripts/rrhh/weekly.mjs followup DIRECTORIO POLITICA.json INFORME.json
```

Usa el directorio privado de captura y el informe vigente. Cada índice corresponde a la misma propuesta del resumen. Para modelos se consultan por separado los recibos enlazados y se contrasta la configuración actual cuando hubo aprobación. «Sin enlace» indica que falta el vínculo local. «Sin confirmar» incluye tarjetas pendientes, fallos de lectura, resultados ambiguos o cambios posteriores. Ninguno de esos estados equivale a una negativa. El resto de acciones conserva la revisión manual. La consulta ignora los ensayos y nunca autoriza ejecuciones ni certifica el cierre semanal.

## Dictámenes privados para Dirección

El operador comprueba la procedencia de cada dictamen y lo guarda por separado en el directorio privado. Usa el identificador íntegro del informe vigente. Cada área revisa todas las propuestas desde su especialidad, con un registro por índice y sin texto libre. Para un informe de una sola propuesta, el formato es el siguiente.

```json
{"reportId":"identificador-del-informe","area":"costes","checks":[{"index":0,"finding":"faltan_datos"}]}
```

Las áreas son `costes`, `resultados` y `organizacion`. Los valores admitidos son `sin_objecion`, `faltan_datos` y `revisar`. Usa `sin_objecion` también cuando la propuesta no afecte al área. Reserva `faltan_datos` para la ausencia de evidencia necesaria de esa especialidad y `revisar` para una objeción concreta. Por ejemplo, Costes puede indicar `sin_objecion` ante un borrador inactivo sin gasto, pero debe indicar `faltan_datos` si necesita contrastar un gasto y falta el recibo. Si no hay propuestas, usa una lista vacía. Los documentos se pueden aportar en cualquier orden.

```sh
node scripts/rrhh/weekly.mjs team-review INFORME.json COSTES.json RESULTADOS.json ORGANIZACION.json
```

La consulta indica qué áreas faltan y qué índices tienen objeciones. Por prudencia se reserva el borrador completo hasta aclararlas. Rechaza duplicados, índices incompletos, campos adicionales e informes de otra semana. El identificador comprueba la correspondencia con el informe, pero no acredita la autoría. Esta consulta auxiliar no restringe la lectura directa del resumen, no presenta tarjetas y nunca concede aprobación.
