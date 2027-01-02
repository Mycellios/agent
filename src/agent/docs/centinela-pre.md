# Revisión privada de QA en PRE

El operador de PRE puede integrar `listenCentinelaPre(host, port, cert, key)` en un proceso de confianza. Solo escucha HTTPS en 127.0.0.1 y admite una asignación de menos de ocho minutos para el Centinela existente. La API pública y el proceso normal de Agent no cargan este módulo. No usar el ejecutor general, el canal de recuperaciones ni un proxy a Live. No se instalan servicios ni se cambian permisos.

## Entrada privada de una sola lectura

Desde la raíz instalada de Agent, el lanzador puede ejecutar `scripts/centinela-pre-review` bajo un UID dedicado de Linux. No hay unidad instalada. Este modo admite la asignación firmada de API sin capturas. El cliente web exige una lectura por imagen y queda fuera de este modo.

Para la aplicación firmada `ataula-api`, Pi recibe una sola herramienta con dos argumentos obligatorios, `qaRunId` y `challenge`. Debe consultar la asignación una vez. La respuesta conserva el reto exacto y declara `health`, `readiness` y `revision` como booleanos. El servicio del modelo y el ejecutor contrastan los tres controles con las pruebas. Exigen una comprobación por ruta y cotejan ambas revisiones con la candidata independientemente del estado HTTP. Rechazan cualquier discrepancia y todo dictamen `passed` con algún control falso. Un dictamen `failed` nunca se convierte en `passed`. No corrige las llamadas ni las respuestas del modelo.

Las instrucciones solo piden juzgar lo que las pruebas muestran. El servidor coteja el autor con la asignación firmada, así que el modelo no exige pruebas de autoría. `readiness` se decide con el resultado de `/api/v1/ready`, sin acreditar el estado de sus dependencias, como la base de datos. La nota indica lo que no se pudo comprobar.

El proceso privado exige la herramienta en la primera petición con `tool_choice: required` y la desactiva en la segunda con `tool_choice: none`. El servicio de modelo fija el esquema JSON de la segunda petición. Instalar juntos `scripts/centinela-pre-model.mjs`, `apps/api/src/centinela-pre-native.ts` y el módulo compartido `scripts/centinela-pre-controls.mjs`. Verificar las tres huellas antes de iniciar PRE. El modelo elige los controles y el veredicto. Se mantienen las comprobaciones de lectura, uso y coste.

El lanzador entrega dos sockets Unix de flujo ya conectados y autenticados, exclusivos de esa reserva. El descriptor 3 conecta con el supervisor de PRE. El 4 conecta con el lector independiente. Ambos intercambian un objeto JSON UTF-8 por línea y una sola respuesta por petición. El supervisor recibe `operation`, `connection` y `challenge`. Las operaciones son `lookup`, `limits`, `publicCheck` (añade `sandboxId`) y `settlement` (añade `sandboxId` y `runId`). Las respuestas deben proceder de los servicios de confianza descritos abajo. El lector acepta `read` y `revoke` según el contrato de `centinela-pre-reader.ts`. Si se cancela una lectura, se descarta su respuesta antes de retirar y comprobar el acceso en el mismo canal. Si vence el plazo de cierre de cinco segundos, la retirada queda sin confirmar. Perder un canal cancela el turno. El supervisor independiente sigue siendo responsable de la retirada y conciliación si muere el proceso.

Systemd entrega los archivos de credenciales de solo lectura `authority`, `tls-cert`, `tls-key`, `boat-key` y `review`, con modo 0440 de root y acceso por ACL para el servicio en su directorio de systemd. Para un lanzador privado se admite también el modo 0400 del UID de servicio. El último contiene el UID, puerto, directorio compartido de Boat, vínculo de Boat, concesión, asignación firmada, proveedor, modelo y endpoint conforme a `centinela-pre-review-process.ts`. El operador fija el proveedor Pi `local`, el modelo `centinela-qa` y una URL lógica en loopback. El nombre `local` es el del adaptador compatible con OpenAI: las peticiones no salen por TCP, sino por el socket privado del servicio de modelo.

## Modelo por OmniRoute

`scripts/centinela-pre-model.mjs` es el único proceso con la clave de OmniRoute. La unidad estática `scripts/qa-omniroute-pre.service` lo arranca con el usuario `qa-omniroute-pre`, recibe la clave como credencial cifrada y deja el socket `/run/qa-omniroute-pre/model.sock` solo para el grupo del ejecutor. No se habilita al arranque.

La clave es exclusiva de PRE y solo puede usar la lista `centinela-qa`: sin modelos directos, otras listas, rutas automáticas ni otros servicios. El servicio solo admite los dos turnos de una revisión de Ataula, una vez cada uno y en orden, ligados al reto de la asignación y a la llamada de herramienta que devolvió el primero. Añade el esquema de la decisión, desactiva caché, memoria y compresión y pide la respuesta sin streaming, porque solo así OmniRoute informa siempre de la ruta; después la entrega al ejecutor como streaming. Exige que responda `cx`, la suscripción, con `gpt-6-luna` o `gpt-6-sol`, los miembros que superaron el examen, y entonces declara coste cero. La cabecera de coste de OmniRoute es una estimación a precio de lista, no un cargo: debe estar presente. Sin proveedor o sin esa cabecera, con otro proveedor u otro modelo, con un cargo en el consumo o con una respuesta en caché, corta la conexión. Cambiar los miembros de la lista exige repetir el examen y actualizar el servicio.

## Contrato del controlador

El controlador se ejecuta fuera de Boat y del código de la candidata. Cada operación recibe exclusivamente capacidades de PRE. Si no existe cualquiera de las garantías siguientes, no iniciar el servicio.

- Obtener `grant` del registro autenticado de la autoridad de PRE tras verificar la asignación firmada y su vigencia. Vincular propietario, espacio, Mico, conexión, ejecución de QA, reto, permiso, herramienta y plazo. Generar una credencial aleatoria exclusiva de PRE con prefijo mycs_ o myck_ y 43 caracteres base64url. Conservar solo su SHA-256 hexadecimal en `tokenDigest`. El supervisor de Jarvis recibe la credencial y la CA de PRE por separado. La credencial nunca llega al modelo.
- `active` comprueba la autorización vigente, propietario, espacio, Mico activo e identidad de conexión en cada acceso. Exigir una única conexión privada de solo lectura sin permisos globales, proyectos u otras herramientas. Rechazar autorizaciones revocadas y estados desconocidos. Conectar `stop` a cancelaciones externas y al cierre del anfitrión.
- `boatState` es el directorio privado y persistente que comparte el supervisor nc-boat de la misma cuenta personal en Linux. Requiere guard.json, lock y util-linux flock. Evitar montajes separados del mismo nombre. `limits` consulta los límites actuales de esa cuenta sin caché y sin reintentos de escritura. El bloqueo coordina solo los clientes que usan el mismo archivo. Si un cliente externo puede consumir la cuota simultáneamente, exigir una reserva de cuenta común antes de habilitarlo. No confiar en la consulta como tope monetario del proveedor.
- `run` debe invocar el turno autenticado de Centinela en el espacio asignado y en una conversación privada nueva, sin herramientas implícitas, historial, instrucciones de recuperación ni conectores adicionales. Usar únicamente el catálogo recibido. El controlador debe aplicar la caducidad y Stop también en el proveedor, impedir recargas y gasto, y prohibir reintentos ante incertidumbre. Boat solo puede procesar material público. Mantener el modelo revisor, las imágenes privadas, el MCP y todas las credenciales fuera del entorno de Boat. El resultado nativo incluye reviewer, runId, conversationId y answer, sin campos adicionales.
- `read` llama al MCP privado de PRE con la conexión asignada y la herramienta jarvis_qa_assignment. Exigir una respuesta sin errores y un solo contenido. Para la consulta inicial devolver el JSON del texto y para una captura el único objeto de imagen PNG. Nunca aceptar resultados proporcionados por el solicitante HTTP.
- `revokeAndStop` debe retirar la conexión, verificar que la lectura ya se deniega, detener el trabajo reservado y cotejar el coste real del mismo turno. Devolver reviewer, runId, connection, challenge, revoked, stopped y charged. La ausencia de medición no equivale a coste cero. Si no se confirma el cierre, reconciliar manualmente el intento con el proveedor. El marcador persistente impide repetirlo.

El cliente de Jarvis consulta la identidad y envía primero la reserva y después el disparador del turno. El cuerpo de este último no decide la instrucción. El resultado solo se entrega tras leer las pruebas completas y confirmar cierre y coste cero. La firma corresponde al supervisor de Jarvis. Las pruebas locales interceptan el controlador y no acreditan ninguna autorización ni ejecución real.

El servidor deja de escuchar tras la primera lectura del resultado final, al caducar la asignación o al recibir Stop. Solo la entrega final dispone de un segundo para vaciar conexiones. El controlador recibe una señal separada para revocar y parar, con un máximo de cinco segundos. Si vence, el adaptador libera el bloqueo local sin escribir la marca de parada ni emitir dictamen. Conservar el intento y reconciliar el estado externo antes de continuar. El plazo limita la espera local y no acredita la parada externa.

## Proveedor nativo restringido

El anfitrión privado compone `listenCentinelaPre(nativePreHost(services), port, cert, key)`. Resolver las capacidades de `NativePreServices` dentro del proceso de confianza. No obtenerlas de un mensaje, del repositorio candidato ni de Boat. Mantener la clave pública de la autoridad fijada fuera de la asignación. Antes de editar, la autoridad autentica al operador individual, verifica que controla su clave Ed25519 y firma la apertura ligada a repositorio y base. La cuenta Git compartida no acredita esa identidad.

El proveedor verifica el reto y la firma de la asignación de Jarvis, consulta el registro de PRE para la identidad, el modelo y la operación exactos y usa el motor Pi con una conversación efímera sin historial y una única herramienta. El registro debe confirmar un límite de gasto cero y que todos los clientes con acceso a esa cuota respetan la misma reserva. Si no se puede probar, denegar la entrada. No montar el proveedor general de Boat en este turno.

La reserva de `@mycellios/adapters/boat-pre-budget` conserva el bloqueo de nc-boat y solo habilita una operación del anfitrión. Crear, preparar una máquina para instantánea, reanudar y recuperar requieren una reserva vigente de la cuenta y asignación exactas. `publicCheck` ejecuta exclusivamente la comprobación pública preseleccionada. Las pruebas privadas y la firma se quedan fuera de la máquina. El bloqueo de un directorio local no coordina otros equipos con almacenamiento distinto.

La respuesta requiere medición del modelo, parada verificada del equipo, liquidación sin cargo y revocación confirmada mediante una segunda lectura expresamente denegada por esa conexión. Un error de red no prueba revocación. Un intento sin parada confirmada necesita conciliación manual incluso tras vencer la ventana automática de exclusión de 15 minutos. Nunca repetir un envío incierto. La integración local usa servicios sintéticos y no instala el controlador, no configura el registro, no cambia permisos ni certifica el proveedor real.

## Respuestas asíncronas y límites

El anfitrión espera a que la máquina esté disponible dentro de `publicCheck`. Una recuperación puede tardar minutos. La operación `snapshot` prepara una máquina, sin guardar una instantánea. Si se pierde la respuesta a una reanudación o recuperación ya enviada, se solicita una sola parada del identificador conocido y el arranque queda sin acreditar.

La parada conserva el disco. Solo se repite la consulta de estado de la misma operación hasta confirmar `completed` y `archived`. Cinco segundos limitan la espera local para que el supervisor no retenga indefinidamente la reserva. Es un límite de seguridad sin medición del tiempo real de archivado. Antes de activar hay que medir si basta en PRE. Al vencer, bloquear el dictamen y reconciliar el intento. No forzar la parada ni descartar el disco.

El MCP puede devolver `structuredContent` junto al texto. El proveedor solo interpreta el contenido textual validado. Un 401 de Jarvis no acredita la causa de la denegación. El controlador debe verificar en el registro autenticado la revocación de la misma conexión y cotejar la lectura posterior denegada antes de representar el resultado como `403 revoked`. Sin ambas pruebas, no devolver esa confirmación.

## Solicitud de apertura antes de editar

El controlador privado llama a `requestPreOpening(host, { requestId })` en nombre del Centinela autenticado. El identificador opaco se asigna previamente. El Mico solo recibe ese identificador y el estado `opened`. Esto permite preparar una candidata y no acredita una revisión. Mantener la solicitud fuera del catálogo de herramientas del turno de revisión. No conectar este módulo al servidor público.

El anfitrión de confianza debe disponer de acceso local al socket privado de Jarvis en /run/qa-authority-pre.sock. No conceder acceso a la cuenta normal de Agent, al Mico ni a Boat. Fijar la clave pública de la autoridad por una vía independiente. En PRE solo se admiten la API de Ataula, Mycellios Agent y el coordinador de Mycellios. El controlador comprueba el repositorio exacto del destino asignado antes de conectar al socket. Agent y el coordinador comparten el mismo repositorio fijado. Mantener su nombre en el canal privado.

El destino de la reserva determina el formato del reto y del recibo, incluso si coinciden repositorio y base. Firmar el JSON compacto UTF-8 de cada arreglo, sin salto final. Rechazar cualquier otro formato sin reintentar con otra versión.

- La API de Ataula y Agent conservan `[domain,session,repository,baseSha,author,operatorKey]` con `qa-pre-possession-v1` para el reto y `qa-pre-open-v1` para el recibo.
- Solo `nucleus:mycellios:coordinator` usa `[domain,session,repository,target,baseSha,author,operatorKey]` con `qa-pre-possession-v2` y `qa-pre-open-v2`, respectivamente. Exigir ese destino exacto en ambas firmas.

- `claim` debe autenticar propietario, espacio y Centinela, consumir una única solicitud asignada antes de editar y reservar de forma persistente la operación, incluso ante pérdida de respuesta. Devolver la base desplegada comprobada, el operador individual y las claves públicas registradas por el custodio. Usar un vencimiento en milisegundos Unix de hasta ocho minutos. La rama principal observada no acredita la base.
- `active` debe confirmar la misma reserva vigente, sin revocación ni ediciones, en cada paso. Respetar Stop y el plazo total de nueve segundos en todas las capacidades. La autoridad comprueba su propio registro al abrir y al recibir la prueba.
- `bindSession` debe asociar de forma persistente y exclusiva la solicitud con la sesión del reto antes de entregar la prueba. Si se pierde el recibo, conciliar por esa sesión con el custodio. Un vínculo fallido impide firmar.
- `prove` entrega el reto exacto al operador registrado por un canal autenticado distinto del revisor. El operador debe comprobar la operación y su alcance antes de firmar. Solo vuelve la prueba Ed25519 en base64. Ninguna clave privada entra en Agent.
- `persist` guarda el recibo verificado en el historial privado de la operación de forma atómica y exclusiva, comprobando de nuevo la vigencia. Ante un error, conciliar con el registro de la autoridad antes de continuar. No emitir otra apertura automáticamente.

El recibo de apertura no incluye la clave del revisor. Al emitir la asignación posterior, cotejarla con el registro de la autoridad y la reserva original. Rechazar toda discrepancia. Si la rama principal y la base desplegada difieren, detener la preparación hasta resolver la procedencia de todo el intervalo. Nunca atribuir cambios previos al operador.

La revisión posterior requiere una asignación firmada independiente y el historial completo. La prueba local usa un socket temporal y claves efímeras. Falta conectar el registro real, el canal del operador y el almacenamiento del controlador antes del ensayo.

## Evidencia pública del Mico en PRE

El controlador privado puede verificar una acreditación con
`verifyPreMicoIdentity(host, evidence)` antes de entregar datos a la custodia.
No existe una ruta pública ni una herramienta de modelo. No usar datos de la
candidata para construir el anfitrión. Jarvis debe proporcionar por canal
autenticado la reserva de propietario, espacio y Mico, el reto aleatorio de 32
bytes en hexadecimal minúsculo y las fechas UTC ISO con milisegundos y Z.
Sincronizar los relojes de Jarvis, el emisor y el controlador antes del ensayo.
`createdAt` y `deadline` limitan la presentación del reto a 120 segundos.
`identityLimit` acota por separado la validez de la identidad.

El sobre estricto contiene `claim`, `issuerSignature` y `proof`. El emisor de
identidades de Mycellios debe autenticar al Mico existente en su espacio y
acreditar su clave pública individual. Firma con Ed25519 el JSON compacto UTF-8
sin salto final de este arreglo de cadenas, cuyos campos tras el prefijo son
exactamente los de `claim` en este orden.

```text
["qa-pre-mico-identity-v1",environment,userId,spaceId,reviewer,reviewerKey,challenge,issuedAt,expiresAt]
```

El servicio de claves de ese Mico demuestra posesión firmando el mismo arreglo
con el prefijo `qa-pre-mico-possession-v1`. Ambas firmas usan base64 estándar.
Las claves públicas son PEM SPKI canónico con LF final. Fijar desde fuentes
independientes las claves del emisor, la autoridad, el operador y el supervisor.
Ninguna se comparte con el Mico. La clave de recibos del supervisor no acredita
al revisor. Las claves privadas nunca llegan al modelo.

`lookup` consulta al emisor autenticado sin caché y devuelve únicamente
environment, userId, spaceId, reviewer, reviewerKey, active y validUntil.
Comprobar revocación incluso durante el consumo del reto. Usar un único
directorio persistente privado de la cuenta del controlador en Linux, con
creación exclusiva y sincronización de disco compartidas por todas las réplicas.
No borrar reservas ni reintentar tras una entrega incierta. Volver a llamar a
`assertActive()` antes de abrir, asignar y entregar el resultado. El destinatario
debe verificar por su cuenta las firmas y consumir el reto en su propio registro.

## Emisor privado de Mycellios para PRE

Solo un proceso de confianza de PRE puede componer
`preMicoIssuer(host, reservation)`. Obtener la reserva autenticada de Jarvis
fuera del modelo y fijar las claves de forma independiente. No montar el
emisor en la API pública ni entregarle solicitudes de mensajes o tokens de
scripts. No hay conexión a producción, creación de Micos ni alta automática.

Para habilitarlo, el administrador de identidad de Mycellios debe acreditar
al propietario, su espacio y el Mico existente y autorizar su clave individual.
Distribuir al custodio de Jarvis por otro canal autenticado la clave pública
Ed25519 del emisor. Aprovisionar en el servicio dos almacenes SecretStore de
PRE con credenciales y permisos separados, limitados a cargar el registro
del emisor y el del Mico respectivamente. Usar referencias de Infisical v1
o de almacenamiento cifrado v2 con su identificador de registro. Cada clave
privada se usa dentro del proceso de confianza para un único dominio de firma.
La clave de posesión pertenece a la identidad de servicio del Mico, nunca al
modelo ni al supervisor de recibos.

### Configuración previa del servicio de cuentas

Usar `preAccountConfig(host, metadata, proposal)` en el proceso privado y
antes de configurar Better Auth. La prueba de configuración de
`centinela-pre-issuer.test.ts` contiene un ejemplo reproducible sin red.
El administrador obtiene estos metadatos de un inventario autenticado vigente.

- `environment` vale `PRE`. `deployment`, `ownerId` y `spaceId` identifican
  el despliegue aislado, la cuenta personal y su espacio. `port` fija el puerto
  HTTPS local entre 1024 y 65535.
- `dedicated` contiene los identificadores canónicos de `database`, `sessions`,
  `cookieScope` y `signingSecret`. Usar solo referencias opacas. Verificar en
  el inventario que estos recursos son exclusivos de PRE. Los puertos por sí
  solos no aíslan las cookies. Usar un perfil de navegador dedicado.
- `sharedOrLive` enumera los identificadores canónicos de todos los recursos
  compartidos o de producción que se deben excluir. Resolver alias antes de
  comparar. Si el inventario es parcial o no se acredita su origen, detenerse.
  La función detecta coincidencias, pero no certifica el inventario.

El operador aporta a `host` las dos claves públicas verificadas por separado,
Stop y una única fuente de titularidad. Con cuentas aisladas se usa el lector
firmado `registry`. Solo el registro oficial puede usar Prisma de lectura.
La propuesta de alta procede del administrador. Se verifica el Centinela
original, su fecha de creación, el motor Pi, el espacio activo y la membresía
de propietario. Si esa relación no está disponible en PRE, detenerse hasta
disponer de una acreditación oficial verificable. No importar filas de Live,
crear una identidad sustitutiva ni usar una sesión de staging.

El resultado contiene opciones de Better Auth sin secretos y referencias de
recursos. El administrador debe cotejar los recursos efectivos con esas
referencias antes de conectar el servicio. No exponer rutas de registro,
emparejamiento o prueba. La preparación no inicia sesión ni aprueba el alta.

### Confirmación del propietario

Antes de publicar el alta, el administrador privado usa `preparePreEnrollment`
con el registro propuesto, las dos claves públicas fijadas por separado y un
directorio persistente privado para generaciones consumidas. El servicio de
cuentas debe mostrar al propietario el espacio, Centinela, las claves, la
generación y la vigencia del registro exacto. Por un canal autenticado,
`consumeOwnerApproval` consume una decisión personal única y devuelve
`action` igual a `centinela-pre-enroll`, `userId` de la cuenta autenticada,
`grantDigest` del registro aprobado y `approvedAt` en UTC. Nunca aceptar estos
datos de la candidata. La decisión debe tener menos de 120 segundos y ser
posterior o igual al inicio de vigencia. Si se pierde la respuesta, conciliar
con el servicio de cuentas antes de solicitar otra decisión.

El resultado contiene el JSON canónico y su huella para cotejo. La función
no publica el archivo, no fija la confianza del custodio y no da de alta
ninguna conexión. El adaptador privado `approvePreEnrollment` está sin montar. El responsable
de cuentas debe aportar una instancia de Better Auth exclusiva de PRE, el
identificador personal del propietario acreditado y el origen HTTPS privado
fijado en configuración. No usar cuentas de prueba, credenciales de Live ni
el origen declarado por el cliente. El navegador debe mostrar el registro
completo antes de confirmar y enviar a `/private/centinela-pre/enroll` un POST
del mismo origen, JSON compacto con `action` y `grantDigest` en ese orden,
con longitud explícita. Limitar el cuerpo antes de leerlo. La consulta local
de cuenta exige correo verificado y sesión de menos de 120 segundos, sin
caché ni renovación. No registrar cookies ni reenviar la petición. El proceso
privado conserva el resultado para el administrador, sin devolverlo al navegador.
El responsable de cuentas puede construir `privatePreApprovalRouter` en su
proceso aislado. La ruta solo admite HTTPS sobre 127.0.0.1 con puerto explícito
entre 1024 y 65535 y Better Auth bajo `/api/auth` del mismo origen. Comprobar
antes la procedencia de la instancia, la base y la separación de cookies y
secretos de PRE. El origen local por sí solo no acredita ese aislamiento.
La función no abre puertos ni monta el inicio de sesión. Usar una instancia
por propuesta y cerrar mediante Stop al retirar la autorización. El anfitrión
debe conservar el registro aprobado mediante `retain` de forma exclusiva y
duradera, respetando Stop. No publicar desde ese callback. El 204 solo confirma
la recepción privada. Conciliar cualquier resultado incierto antes de continuar.
Faltan la instalación en el servicio de cuentas y la decisión del propietario.
La aprobación de este registro no sustituye la de cada objeto Git en Frame.

Fijar `grantDigest` (SHA-256 hexadecimal de los bytes exactos) en configuración
protegida independiente de `grantPath`. El archivo lo publica el administrador
de Mycellios en un directorio de solo lectura para el servicio. Debe ser JSON
compacto UTF-8 sin salto final, en orden environment, userId, spaceId, reviewer,
reviewerKey, expiresAt, botCreatedAt, notBefore, issuerKey y generation. Usar
PRE, claves públicas canónicas, la fecha de creación original del Mico, las
fechas UTC del contrato y un UUID v4 nuevo por alta. Eliminar el archivo para
revocar. No restaurar altas retiradas ni reutilizar generaciones. No calcular
el pin desde la entrada recibida. Aislar el registro persistente de retos del
directorio de altas y compartirlo entre las réplicas de este emisor.

`issue()` comprueba en el registro oficial el espacio del propietario, la
membresía de propietario, el motor Pi y la fecha de creación del Mico. Reserva
el reto antes de firmar y comprueba la autorización entre ambas firmas y al
final. El resultado solo contiene el sobre público. Una retirada, revocación
de membresía o cambio de generación invalida `lookup(claim, signal)`, también
tras reiniciar. Retirar el alta antes de rotar o invalidar claves en los
almacenes. El estado del alta es la fuente de revocación, nunca la caché de
secretos. No repetir una emisión incierta.

La instalación real requiere la autorización de identidad de Mycellios,
las claves provisionadas, una conexión de solo lectura a los datos de identidad
de PRE y transporte privado autenticado para Jarvis. Las pruebas usan el
almacén cifrado del producto con claves efímeras y simulan la consulta Prisma.
No certifican la identidad real ni la activación del canal.

### Límites del emisor y conexión con la custodia

Las dos firmas acreditan la custodia de servicio de las claves. El mismo
proceso accede a ambas y no demuestra por sí solo que el Mico haya ejecutado
un turno. Comprobar que cada almacén tiene una identidad y permisos distintos.
Dos instancias del adaptador con las mismas credenciales no ofrecen aislamiento.
Para exigir independencia de procesos se necesita un firmante separado para
la clave del Mico.

El alta y sus directorios deben pertenecer a otra cuenta y ser inmutables para
el proceso emisor. Todas las réplicas deben ver el mismo archivo y registro
persistente. Una copia, un cambio de permisos o un nuevo montaje pueden invalidar
la evidencia incluso cuando su contenido coincide.

El intermediario de Jarvis debe comprobar la solicitud y su sesión, proyectar
solo los campos de la reserva de Agent y consultar el estado sin caché en cada
paso. La respuesta de vigencia no lleva firma. Antes de usarla se requiere un
canal privado autenticado en ambos sentidos y vinculado a la solicitud exacta.
Mantenerlo separado del envío de turnos. No hay transporte instalado por esta
biblioteca.

El adaptador opcional de pruebas escucha solo en 127.0.0.1 con TLS 1.3,
CA privada y huella SHA-256 del certificado cliente. Jarvis fija también
la huella del servidor y comprueba la sesión y los ámbitos. El anfitrión
vincula una única reserva al identificador de solicitud, aporta dos firmantes
independientes y cierra el canal al detenerse. Solo se admiten POST de emisión
y consulta de identidad, con un nonce nuevo en cada petición. Ante una respuesta
incierta se abandona la reserva. Nunca se vuelve a emitir con el mismo reto.

El ensayo de interoperabilidad usa QA_PRE_INTEROP_DIR, un directorio vacío
privado del mismo usuario. El cliente espera ready.json, usa los certificados
efímeros, comprueba ambas firmas y consulta con sesión nula y asignada. Escribe
done al terminar y el responsable del ensayo elimina su directorio temporal.
Cada proceso de firma genera su propia clave de prueba en memoria. Esto no
acredita el alta real de Centinela ni sustituye la separación de permisos en PRE.

### Montaje privado del emisor

El supervisor de PRE puede llamar a `mountPreIdentity` una vez por reserva.
La función no se carga al iniciar Agent. El supervisor aporta los datos de alta
y la reserva por una vía autenticada e independiente de la petición HTTPS.
Debe fijar la huella de la reserva completa de Jarvis antes de proyectar los
campos de Agent, las huellas de ambos certificados y la del alta de Mycellios.
Nunca construir esa referencia a partir de una petición del operador.

En un supervisor sin acceso al registro original, pasar a `mountPreIdentity`
un lector `registry` creado con `preOwnerRegistry` para esa misma huella del
alta y con un canal propio autenticado. Mantener las claves TLS de cuentas
fuera del supervisor. Se rechazan una huella distinta, la ausencia de lector
o la combinación con Prisma. Se exige una acreditación nueva antes de escuchar,
al reservar el reto, antes de cada firma, al terminar y en cada consulta de
vigencia. Si falla la acreditación, el montaje cierra el canal y se debe
conciliar la reserva con Jarvis.

El supervisor autentica los PID y UID del núcleo de dos procesos de firma
aislados y entrega sus canales ya vinculados. Cada proceso solo tiene acceso
a su propia clave. Los PID y UID declarados por el llamante no son prueba
de identidad. El supervisor debe volver a comprobar los procesos, sus permisos
y su continuidad en cada lectura, también ante reutilización de PID.
El controlador, el operador y los dos firmantes requieren cuentas distintas.
El controlador recibe únicamente su clave TLS, sin claves privadas de firma.

La función privada `current(requestId, nonce, signal)` consulta la custodia
vigente sin caché. Devuelve la misma vinculación inicial, el nonce recibido y
`active: true` solo mientras la autorización y los firmantes sigan vigentes.
Se contrasta antes de escuchar, durante la emisión y en cada consulta. El
supervisor debe propagar por Stop cualquier retirada aunque no haya tráfico.
Una discrepancia en la respuesta cierra el canal. La devolución de `close`
no acredita la retirada de la reserva en Jarvis.

La validación del turno de Codex, la decisión individual sobre el objeto Git
y el recibo de retirada corresponden a fuentes independientes. Este montaje
no crea cuentas, no registra claves y no sustituye esas comprobaciones.

### Acreditación personal antes de retener un alta

El administrador debe identificar ante el servicio de cuentas de Mycellios la
referencia oficial del espacio y del Centinela ya existente. La autoridad de
cuentas debe exponer una consulta autenticada de solo lectura apta para PRE
que confirme la identidad del titular, su rol de propietario, el espacio activo,
el identificador del Mico Pi, su fecha de creación y que sigue sin archivar.
El adaptador exige esas relaciones en el registro oficial. Si la cuenta
está aislada, configurar la consulta firmada descrita abajo. No insertar un segundo
Mico, importar filas de Live ni aceptar una URL, un correo o una declaración
del administrador como prueba. La autoridad también debe vincular la cuenta
personal verificada de PRE al identificador del titular.

Una vez acreditado el registro, el administrador fija por canales independientes
las claves públicas del emisor de identidad de Mycellios PRE y del Mico.
El titular debe autenticarse personalmente en el origen HTTPS privado de PRE
y revisar la propuesta dentro de los dos minutos siguientes. El proceso privado
puede llamar a `previewOwnerEnrollment` con la petición del mismo origen y
la propuesta de confianza. Mostrar al titular el entorno, el propietario, el
espacio, el Mico, la fecha de creación, ambas claves, la generación, la vigencia
y el resumen SHA-256 del registro. Mantener la respuesta fuera de cachés y
registros. El router privado de cuentas ofrece esta lectura en
`GET /private/centinela-pre/preview` con una sesión verificada del mismo
origen. Devuelve únicamente `grant` y `grantDigest` con caché prohibida.
La lectura no consume la decisión ni retiene el alta.

En el mismo origen privado, abrir `/private/centinela-pre/confirmar` desde
una ventana principal después de iniciar sesión. Esta página de administración
no ofrece una vía de acceso ni de registro. El documento exige una sesión
reciente del titular. La página recupera la propuesta mediante la vista previa,
coteja su huella y muestra los campos completos. La caducidad de la sesión o
de la propuesta retira los datos y la opción de confirmar. Cancelar no envía
una decisión. Si la respuesta se pierde, comprobar la retención administrativa
antes de volver a intentarlo.

El titular confirma expresamente esa propuesta mediante la acción
`centinela-pre-enroll` y su `grantDigest`. Si cambia algún dato, volver a
mostrar la propuesta. Antes de consultar el registro, el servicio comprueba la
decisión exacta y la sesión del titular. Tras la consulta vuelve a validar la sesión,
consume la generación una sola vez y retiene el registro para su publicación
administrativa por separado. La aprobación no habilita un turno. Para QA siguen
siendo obligatorias la firma del emisor de Mycellios PRE, la prueba de posesión
del Mico y la comprobación independiente de la reserva y de su retirada.

### Consulta privada de titularidad entre almacenes

La base aislada de cuentas de PRE debe permanecer sin filas de Micos. El
registro de titularidad de Mycellios conserva la relación original. Solo ese
registro ejecuta `attestPreOwner`, con su propio cliente Prisma de lectura,
la propuesta fijada por el administrador, una consulta de revocación vigente
y el firmante aislado del emisor. Se conserva `checkPreOwner` antes y después
de firmar. La operación no crea ni aprueba altas.

En el proceso aislado del emisor, `preOwnerSigner` construye la función de
firma para el canal privado del registro. La custodia autentica al proceso
de origen y aporta la huella, las dos claves públicas y los límites UTC
`notBefore` y `expiresAt` de la propuesta, la referencia protegida del emisor,
Stop y una consulta de vigencia independiente. El firmante solo recibe los
bytes de la consulta canónica. Comprueba el dominio, el plazo y el reto de
un uso antes de cargar la clave del emisor, y comprueba la vigencia antes y
después de firmar. Usar una instancia por propuesta. No exportar la clave,
compartirla con cuentas o recibir propuestas desde el cliente.

El proceso de cuentas puede llamar a `verifyPreOwnerNow` con la misma propuesta
de confianza y las claves y huella fijadas independientemente. En cada operación
genera un reto aleatorio de 32 bytes. La consulta transporta solo `grantDigest`
y `nonce` en hexadecimal minúsculo. La huella es el SHA-256 del JSON canónico
que utiliza el alta. El emisor firma este arreglo JSON compacto en UTF-8 sin
salto final, con fechas enteras en milisegundos Unix.

```text
["mycellios-pre-centinela-owner-v1",grantDigest,nonce,true,issuedAt,expiresAt]
```

La respuesta contiene esos dos identificadores, `active`, ambas fechas y
`signature` en base64 estándar. Exigir relojes sincronizados. La respuesta
vence en diez segundos como máximo y nunca después de la propuesta. La
verificación no devuelve datos personales ni un permiso reutilizable. Denegar
ante indisponibilidad, Stop, cambio de titular, revocación o firma inválida.
No reutilizar la respuesta ni aceptar un transporte elegido por el agente.

Para poner en uso la consulta, Mycellios debe conectar su registro oficial
a este contrato mediante un canal privado autenticado y con el emisor fijado
por una vía independiente. El supervisor de cuentas entrega `registry` con `grantDigest` y `query`
a la configuración, la vista previa y la aprobación, sin cliente Prisma.
Cada paso verifica una respuesta nueva, incluida una última consulta tras
consumir la generación. Si falla, no se entrega el alta. No mezclar ambas
fuentes ni recurrir a la base local al fallar la consulta. El identificador
personal de PRE debe coincidir con el titular acreditado. No se deduce una
equivalencia entre cuentas por correo. El transporte permanece sin montar
y la prueba de posesión sigue siendo independiente. No se consulta Live.

### Canal privado de titularidad

El supervisor del registro llama a `listenPreOwner` con la propuesta verificada,
el lector de titularidad, el firmante aislado y el estado de revocación.
El servicio escucha en un puerto efímero de 127.0.0.1. Solo admite POST
a `/qa/pre/owner` por TLS 1.3 mutuo. Usar una CA exclusiva de PRE, certificados
distintos para cliente y servidor y huellas SHA-256 verificadas por separado.
El certificado del servidor debe incluir 127.0.0.1 como dirección IP.
Las claves privadas se quedan en sus respectivos procesos.

El supervisor de cuentas construye `registry` con `preOwnerRegistry` a partir
del puerto autenticado, la huella del certificado servidor, la huella del alta
y sus propios materiales TLS. El cliente no sigue redirecciones. Entregar el
resultado a `preAccountConfig` y al controlador de aprobación. Solo
`verifyPreOwnerNow` valida la respuesta firmada. No usar el resultado bruto
de `query` como autorización.

Cada servidor corresponde a una propuesta y admite como máximo 1024 retos
distintos. Cerrar con Stop al expirar o revocar la propuesta. El servicio
no se inicia con la API pública. Las pruebas de transporte usan claves efímeras
y titularidad sintética. No instalan un registro, no vinculan una cuenta
personal ni acreditan una revisión de una candidata.

### Montaje por proceso sin arranque automático

El módulo privado `centinela-pre-owner-mount.ts` ofrece dos entradas. Ninguna
lee variables de entorno, busca credenciales ni se carga al arrancar Agent.
Cada supervisor recibe por separado la propuesta autenticada y la configuración
estricta de PRE con `environment`, `grantDigest`, `issuerKey`, `reviewerKey`,
`clientFingerprint` y `serverFingerprint`. Cada uno aporta únicamente su clave
TLS, su certificado y la CA de PRE que lo firma directamente. La señal Stop
debe incluir la retirada de custodia aunque no haya tráfico.

- En el registro de origen, `mountPreOwnerSource(host, config, proposal)`
  exige el lector Prisma oficial, la comprobación vigente `active` y el
  firmante aislado `signOwner`. Comprueba la titularidad antes de escuchar.
  Entrega solo el puerto y el cierre al supervisor. El supervisor debe comunicar
  ese puerto ligado a la propuesta por su canal autenticado.
- En cuentas, `mountPreOwnerAccounts(host, config, proposal, inventory)`
  añade a la configuración el puerto autenticado del registro. Requiere el
  inventario de recursos independiente, Better Auth privado del mismo origen,
  el directorio persistente de generaciones y la función de retención. Rechaza
  un cliente Prisma local. Tras verificar la titularidad remota devuelve la
  vista previa interna, el router privado de confirmación y el cierre. El
  anfitrión mantiene la propiedad del servidor de cuentas y de la sesión.

Ambos cierres cancelan el trabajo del montaje sin publicar el alta. También
se cierran al caducar la propuesta o los certificados locales. Los procesos
deben compartir el alcance de red de bucle local. El acceso al registro oficial y la autenticación
de los procesos corresponden al lanzador de confianza.

### Entrega privada del puerto

En Linux, el lanzador crea un par de sockets Unix de flujo exclusivo para
cada propuesta. Autentica y aísla los dos procesos y entrega a cada uno
solo su extremo como descriptor 3. Debe cerrar sus copias y evitar herencias
adicionales. No usar un archivo, un socket público ni el canal IPC general.
Cada proceso atiende una propuesta y reclama el descriptor una sola vez.

Usar `startPreOwnerSource(host, config, proposal)` en origen y
`startPreOwnerAccounts(host, config, proposal, inventory)` en cuentas.
Ambos reciben la configuración estricta sin puerto. El origen transmite
una vez el puerto efímero que acaba de abrir. Cuentas lo entrega al montaje
interno tras verificar la huella de la propuesta, ambas huellas TLS y la
caducidad. El mensaje de 34 bytes contiene el resumen SHA-256 de esos datos
con el dominio `pre-owner-port-v1` y dos bytes de puerto en orden de red.
El resumen vincula los datos. La autenticación procede del lanzador y el
acceso posterior al registro exige además TLS mutuo.

El canal permanece abierto como señal de continuidad. Stop, caducidad,
desconexión, datos adicionales o una discrepancia cancelan el montaje.
La escritura del puerto no confirma que cuentas haya completado el arranque.
La señal Stop externa debe incluir la revocación de la propuesta. No usar
entradas del navegador o del modelo como configuración.

### Lanzador de los dos supervisores en Linux

La custodia de confianza puede llamar a `supervise` en
`scripts/qa_pre_owner_launcher.py`. Es una biblioteca sin entrada de terminal.
No ejecutarla desde el modelo, el navegador o el servicio público. Antes de
llamar, la custodia debe obtener de su inventario autenticado dos módulos Node
ESM autocontenidos ya revisados, sus huellas SHA-256 independientes y sus
identidades de servicio. Los módulos no deben contener secretos. Cada uno
debe obtener sus dependencias oficiales dentro de su propia cuenta y llamar
solo a la entrada privada de su función. No se aceptan datos de la candidata
como origen de módulos, huellas, reloj, usuarios o autorizaciones.

Usar intérpretes de Python 3.11+ y Node administrados por el sistema, una unidad sin privilegios
adicionales al ejecutar los hijos y aislamiento de todo el grupo de procesos.
La custodia debe fijar dos UID y grupos distintos, sin administración ni
acceso a los datos de la otra cuenta. Debe confirmar el despliegue y la
vigencia del alta antes de arrancar. La custodia proporciona al lanzador
la misma huella `grantDigest` verificada que reciben ambos supervisores
(SHA-256 de la propuesta canónica en 64 caracteres hexadecimales minúsculos).
No calcular otra huella a partir de la solicitud de arranque. Verificar la
correspondencia entre la propuesta vigente y los dos módulos antes de llamar.

Todos los arranques de la misma autoridad deben usar el mismo directorio
privado persistente en un sistema de archivos local con creación exclusiva
y sincronización duradera. Proteger también sus directorios superiores.
Pasar la huella en `grant_digest` y el descriptor de lectura del directorio
en `custody_dir_fd`. El directorio debe tener modo 0700 y pertenecer al
usuario efectivo de custodia, distinto de ambos supervisores. La custodia
conserva el descriptor y debe cerrarlo al terminar.
El lanzador reserva la propuesta antes de iniciar el primer hijo. Conservar
la reserva tras un error, Stop, caducidad o reinicio. Si se pierde el
directorio o se restaura una copia anterior, suspender las aperturas hasta
conciliar las reservas con la autoridad. Una reserva solo acredita un intento.
El proceso padre necesita poder cambiar de usuario y grupo y detener ambos
hijos (CAP_SETUID, CAP_SETGID y CAP_KILL en Linux). No trasladar esas
capacidades a los hijos. Si falla la limpieza, la custodia debe cancelar el
grupo completo y comprobar su cierre antes de cualquier nuevo intento.
El límite `expires_ms` es el instante UTC
en milisegundos de la propuesta. La retirada externa debe activar el evento
`stop` y cancelar el grupo completo si el lanzador se pierde.

Los módulos verificados se entregan por la entrada estándar desde memoria
sellada. Los procesos reciben el par Unix como descriptor 3, sin entorno
heredado. Un fallo al iniciar o la salida de cualquiera detiene al otro.
El cierre del lanzador no acredita una firma, una retirada persistente ni
una conexión exitosa. El servicio de cuentas instalado para consultar permisos
personales no es un módulo de titularidad.

La prueba `scripts/qa_pre_owner_launcher_test.py` usa solo módulos sintéticos
en un contenedor desechable sin red, sin volúmenes del host, con Python 3.11+
y Node 24. No prueba las credenciales ni la titularidad reales.

## Confirmación del titular en Mycellios

Esta vía evita iniciar sesión en PRE. Mycellios comprueba a su propio titular y PRE recibe solo una prueba firmada. No necesita cuentas, sesiones, correo, perfil ni un cliente OpenID en PRE.

1. El administrador de PRE llama a `privateOwnerProof(host, proposal)` y obtiene un enlace personal, la huella de la propuesta y un router sin escucha. La propuesta viaja en el fragmento del enlace, que el navegador no envía al abrir la página. Entregar el enlace directamente al titular.
2. El titular abre el enlace en Mycellios con una sesión iniciada hace menos de cinco minutos. La página envía la propuesta a la API, que comprueba la propiedad vigente de Centinela, y muestra los datos completos.
3. Al confirmar, Mycellios vuelve a comprobar la sesión y firma `[domain,grantDigest,nonce,audience,issuedAt,expiresAt]`. La prueba caduca en menos de dos minutos y sirve solo para ese PRE, esa propuesta y ese reto.
4. El navegador vuelve a `https://127.0.0.1:PUERTO/private/centinela-pre/volver`. PRE verifica la firma con la clave pública fijada, consume el reto y consulta la titularidad antes y después de anotar la decisión. `retain` recibe el registro y la prueba. Publicar la vinculación sigue siendo una operación separada del administrador.

`officialOwner(pins, proof)` mantiene la comprobación en vivo durante la emisión. Cada consulta usa un reto nuevo y una respuesta firmada de diez segundos. Mycellios deniega si caduca la propuesta, se archiva el Mico, cambia la propiedad o se retira la clave. Cerrar la sesión después de confirmar no anula la decisión. Para retirarla antes de que caduque, eliminar el archivo de inscripción en PRE. No reintentar una confirmación incierta con la misma propuesta. Preparar una generación nueva tras conciliar el libro.

PRE necesita salida HTTPS hacia Mycellios en el proceso de cuentas y en el del emisor. El reloj de ambos equipos debe estar sincronizado, con un margen máximo de un segundo.

### Activación en Mycellios

La ruta no existe sin la clave. Una clave ausente o incorrecta la deja cerrada sin detener la API. Usar una clave exclusiva, distinta de las del emisor y del Mico.

```sh
openssl genpkey -algorithm ed25519 -outform DER | base64 -w0
```

Guardar el resultado en `MYCELLIOS_CENTINELA_OWNER_KEY` desde el gestor de secretos, sin mostrarlo en registros. Entregar a PRE solo la clave pública por una vía independiente. Limitar `expiresAt` de la propuesta a 24 horas. Para cerrar la ruta, retirar la variable y reiniciar la API. Las pruebas ya firmadas dejan de responder.
