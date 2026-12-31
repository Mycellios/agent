# Mycellios Coworkers

Tres perfiles de Mico preparan trabajo que una persona puede revisar. Los ejemplos usan un hotel de Andorra y un taller de cerámica ficticios. Cada perfil se puede importar por separado. **El ensayo local no crea una cuenta, no llama a un modelo y no tiene una acción de envío.**

## Probar una solicitud

Con el [checkout de Agent preparado](../../../../README.md#build-from-source), ejecuta desde `src/agent` con Node y las dependencias bloqueadas de npm.

```sh
node --import tsx scripts/coworkers/demo.ts ensayo hotel hotel_andorra_restaurante
```

> Nos alojamos en el hotel. ¿Podemos cenar dos personas en el restaurante a las 20:30?

Recepción recibe una solicitud de mesa para dos a las 20:30. Falta el día. El borrador lo pregunta. El restaurante es el destino propuesto y todavía no se le ha trasladado nada. El resultado deja precio, disponibilidad y reserva en `null`.

Para probar todos los casos de una empresa, omite el identificador final. Los informes incluyen la entrada, la entrega, las mediciones locales y los supuestos económicos.

```sh
node --import tsx scripts/coworkers/demo.ts ensayo hotel
node --import tsx scripts/coworkers/demo.ts ensayo taller
```

## Qué recibe cada equipo

### [Comercial](team/comercial.md)

Cuando hay varias consultas, dirección comercial decide cuál revisar primero. El Mico contrasta servicio, número de personas, plazo y capacidad de decisión con el catálogo. Devuelve prioridad, razones y un paso interno. Solicita los datos ausentes y descarta servicios fuera de catálogo. No accede al CRM ni contacta al interesado. Tampoco ofrece descuentos ni da una venta por cerrada.

Prueba `C-01` en ambas empresas. Con 18 personas y 21 días, el hotel prioriza y el taller propone seguimiento porque admite un plazo máximo de 15 días. El hotel también recibe una solicitud incompleta en `C-02` y otra fuera de catálogo en `C-03`. El taller prueba ambos umbrales exactos en `C-02`.

### [Administración](team/administracion.md)

El Mico propone una categoría y un destino a recepción u oficina. Para una mesa, extrae los datos y redacta una respuesta privada. Una habitación sigue en recepción. Para una factura propone revisión de facturación. Una petición mixta necesita supervisión. El responsable comprueba los datos y decide si corresponde trasladar la solicitud. El piloto no abre reservas ni cambia facturas ni consulta disponibilidad.

Además del ejemplo de Andorra, usa `A-02` del hotel para una habitación, `A-03` para una mesa con fecha completa y `A-04` para dos peticiones en un mensaje. En el taller, `A-01` pide corregir una factura.

### [Redes](team/redes.md)

La responsable de marca recibe un texto, la fuente del hecho, una sugerencia visual y el siguiente control editorial. Solo se utiliza una ficha aprobada para redactar y un canal permitido. El permiso para usar el material en el borrador no habilita la publicación. Se comprueban los derechos de la imagen, el canal y la versión del texto antes de cualquier decisión.

En `R-01` del hotel, la ficha permite hablar de la sala de lectura. Se omite el descuento solicitado sin respaldo. En el taller se prepara una propuesta para LinkedIn. `R-02` bloquea un horario sin validar en el hotel y un canal no permitido en el taller.

## Del ejemplo a una respuesta evaluable

1. Conserva la configuración de una sola empresa. El operador valida las fuentes y anota los hechos de ventas y administración en la copia de prueba. El resultado de `ensayo` aplica reglas a esas anotaciones. Su precisión no mide comprensión de lenguaje.
2. Genera la entrada sin anotaciones, respuestas de referencia, datos de cuenta ni otros casos. El programa lee el documento con el [importador de Agent](../../packages/core/src/agent-import/index.ts) y verifica que solo contenga instrucciones. Cada documento mantiene vacías memoria y habilidades. No se importa nada en el servidor.
3. Para una prueba de modelo expresamente autorizada, revisa el documento completo, los permisos efectivos y el coste. En un entorno aislado, utiliza un perfil nuevo y su ficha. Entrega únicamente el campo `ficha` al Mico que ya tenga las instrucciones. No cargues el fichero completo del cliente. Conserva la primera respuesta como JSON privado. El evaluador recibe solo ese objeto por entrada estándar.
4. Compara el contrato con la referencia y aplica la [rúbrica de significado](RUBRICA.md) por separado. Una entrega conforme puede contener una promesa indebida en el texto. La persona responsable decide si se admite, corrige o descarta. La decisión no activa ninguna acción.

```sh
node --import tsx scripts/coworkers/demo.ts entrada hotel hotel_andorra_restaurante
node --import tsx scripts/coworkers/demo.ts evaluar hotel hotel_andorra_restaurante < scripts/coworkers/clientes/respuesta.json
node --import tsx scripts/coworkers/demo.ts coste hotel hotel_andorra_restaurante < scripts/coworkers/clientes/recibo.json
```

La [respuesta de ejemplo](clientes/respuesta.json) permite probar el evaluador sin llamar a un modelo. El código de salida 0 indica una operación local completada o contrato conforme. El 1 identifica una discrepancia de estructura. El 2 indica entrada inválida y el 130 una interrupción controlada. El lector limita la respuesta o el recibo a 64 KiB. Los errores no reproducen el texto del caso.

## Preparar una empresa de prueba

- **Acordar el encargo.** Elegir un responsable por perfil, una unidad de trabajo y una decisión concreta. Recoger ejemplos ficticios que deban aceptarse, aclararse y rechazarse. Registrar quién puede detener el trabajo, la versión de las fuentes y la fecha de revisión.
- **Separar la información.** Partir del [hotel](clientes/hotel.json) o del [taller](clientes/taller.json) con datos inventados. Configurar una empresa, titular y espacio por conjunto. Repetir el ámbito en cada caso y asignar las fichas de marca a su empresa. La herramienta abre solo una de las dos fuentes predefinidas por ejecución. Rechaza ámbitos incoherentes e identificadores repetidos. Los identificadores pueden coincidir entre empresas.
- **Limitar el acceso.** Un responsable en `null` desactiva el perfil. No se aceptan órdenes con campos de permiso o envío. Separa criterios de ventas, datos del expediente y hechos aprobados de marca. Para añadir ejemplos de prueba edita las copias sintéticas de ese mismo conjunto. No añadas secretos, datos de clientes ni archivos privados al repositorio.
- **Verificar antes de empezar.** Repetir una referencia con reglas distintas, intercambiar una cuenta, dejar una fuente sin aprobar, pedir un envío e interrumpir un lote. Exigir que los cruces fallen, que los campos desconocidos sigan vacíos y que no haya ejecución externa. Ante una entrada duplicada, revisar origen y versión antes de repetirla.
- **Parar y recuperar.** Interrumpir con Ctrl+C. El proceso descarta el lote en curso y no mantiene colas ni reintentos automáticos. Revisar aparte cualquier salida ya entregada. Si una acción real tuviera un resultado incierto, detener el flujo, consultar su recibo con el titular y reconciliarlo antes de reintentar. Conservar la negativa sin cambiar de canal.
- **Cerrar.** Entregar solo el resultado de la empresa correspondiente. Revisar con el titular la conservación de evidencias y su retirada. No reutilizar conversaciones, copias, conexiones ni memoria para otro cliente.

Este programa es una herramienta local para un operador de confianza. Los identificadores de ejemplo permiten probar el aislamiento lógico, sin autenticar usuarios. No se debe exponer como servicio. Una prueba con organizaciones reales exigiría autenticar al titular, verificar cuenta y espacio en el servidor, separar almacenamiento y conexiones, acordar retención, comprobar Stop nativo y revisar cada aprobación para su destinatario, contenido y versión. Sin esos controles se mantiene el ensayo local.

## Medición

- Cada trabajo informa del tiempo local de selección, lectura del perfil y borrador, CPU del proceso y bytes UTF-8 del paquete y de la entrega en JSON compacto. Se excluyen el arranque de Node, la revisión humana y cualquier inferencia. La CPU del proceso incluye otros hilos. Los bytes no equivalen a tokens.
- `coste` usa el [resumen de costes de Agent](../../packages/core/src/task-cost.ts) y el [medidor de evaluaciones](../../packages/testkit/src/evals/measurement.ts) sobre un recibo ficticio ya separado por empresa, caso y perfil. Incluir llamadas de reintentos y subtareas, una vez por identificador. Un duplicado contradictorio se rechaza. Los importes pendientes o desconocidos impiden calcular el total. La duración del recibo es la de ejecución y los minutos de revisión van aparte.
- El escenario del [calculador](cost.ts) usa supuestos editables en USD. Suma costes fijos y todos los intentos, incluidos los fallidos. Divide por trabajos iniciados y, por separado, por entregas aceptadas. Con cero aceptaciones deja el segundo importe sin calcular. Los importes son ejemplos internos, sin compromiso de tarifa ni de rendimiento.

## Pruebas locales

```sh
node --import tsx --test scripts/coworkers/*.test.ts
node_modules/.bin/tsc --noEmit --incremental -p scripts/coworkers
```

Las pruebas cubren el importador, los casos, la cancelación, los cruces de ámbito y los costes. La [guía de verificación](../../docs/agent-verification.md) distingue una ejecución determinista de una evaluación con un modelo real.
