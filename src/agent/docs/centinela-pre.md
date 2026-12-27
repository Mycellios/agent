# Revisión privada de QA en PRE

El operador de PRE puede integrar `listenCentinelaPre(host, port, cert, key)` en un proceso de confianza. Solo escucha HTTPS en 127.0.0.1 y admite una asignación de menos de ocho minutos para el Centinela existente. La API pública y el proceso normal de Agent no cargan este módulo. No usar el ejecutor general, el canal de recuperaciones ni un proxy a Live. No se instalan servicios ni se cambian permisos.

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

El anfitrión de confianza debe disponer de acceso local al socket privado de Jarvis en /run/qa-authority-pre.sock. No conceder acceso a la cuenta normal de Agent, al Mico ni a Boat. Fijar la clave pública de la autoridad por una vía independiente. En PRE se admite únicamente la API de Ataula o Mycellios Agent. El controlador comprueba el repositorio exacto del destino asignado antes de conectar al socket. Una apertura no se puede transferir entre destinos.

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

El emisor autenticado de Mycellios, la custodia de claves por Mico, el registro
de revocación y la recepción autenticada del sobre en Jarvis son dependencias
externas pendientes. Esta biblioteca solo verifica evidencia y no registra,
activa ni renueva identidades.
