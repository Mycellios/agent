function clean(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase()
    .trim();
}

/** A complete field name such as Spanish “tema” should not also match “sistema”. */
export function settingsFieldMatch(query: string, labels: string[]) {
  const term = clean(query);
  return /^[\p{L}\p{N}]+$/u.test(term) && labels.some((label) => clean(label) === term);
}

export function settingsMatch(
  item: { label: string; keywords?: string },
  query: string,
  wholeWord = false,
): boolean {
  const content = clean(`${item.label} ${item.keywords ?? ""}`);
  const term = clean(query);
  if (wholeWord) return content.split(/[^\p{L}\p{N}]+/u).includes(term);
  return term.split(/\s+/).every((word) => content.includes(word));
}
export const settingsKeywords: Record<string, string> = {
  general:
    "language timezone sidebar density suggest next message chat order conversations developer enter shortcut agent steps stream tool images compact actions external links analytics privacy telemetry metrics acciones compactas enlaces externos analitica privacidad metricas general idioma zona horaria densidad sugerir siguiente mensaje orden conversaciones desarrollador teclado atajo pasos agente respuestas herramientas imágenes",
  appearance:
    "appearance theme system light dark interface size zoom logo color background font code preview chat apariencia tema sistema claro oscuro tamaño interfaz tipografia fuente codigo colores fondo logotipo vista previa chat",
  "app-behavior":
    "application behavior startup quit login open background awake sleep battery restore workspace server reconnection comportamiento aplicacion inicio cierre iniciar sesion abrir segundo plano activo suspension bateria restaurar espacio trabajo reconexion servidores equipo",
  "dynamic-island":
    "dynamic island idle display size width height isla dinamica reposo pantalla ancho alto tamaño",
  "agent-dock":
    "mico dock position screen agents results automatic hide edge strip floating chat window panel posicion pantalla resultados ocultar borde flotante ventana",
  profile:
    "profile account name email password passkeys sso security delete usage cost tokens balance credits activity streak calendar statistics share models messages export download data perfil cuenta nombre correo contraseña seguridad eliminar uso costes consumo creditos saldo actividad racha calendario estadisticas compartir modelos mensajes exportar descargar datos",
  proactivity:
    "proactivity proactive follow up follow-up followups spending daily limit credits suggestions private alerts timing time zone topics sources chats gmail github drafts mailbox checks composio primary mico reminders history proactividad proactivo seguimientos seguimiento límite diario gasto créditos sugerencias alertas privadas horario zona horaria temas fuentes privados borradores correo buzón comprobaciones principal recordatorios historial follow-ups looks deadlines calendar email outlook apps connections skills routines workflows morning brief open loops evening check matinal informe mañana asuntos revisión vespertina mirada proactiva revisiones pendientes calendario conexiones habilidades rutinas flujos avisos resumen jmail jchat jarvis pending items",
  notifications:
    "notifications alerts permission previews sound pause completion task click notificaciones avisos alertas permisos vista previa sonido pausa finalizacion tarea clic",
  "chat-apps":
    "chat apps messaging whatsapp telegram slack discord imessage sms connect number phone mensajeria mensajes conectar numero telefono aplicaciones chat",
  agents:
    "agents micos reviews reminders recordatorios revisiones skills marketplace bots models connections queue steer instructions modelos conexiones mensajes tarea cola instrucciones habilidades scripts automation automatizacion plan nuevos chats commits coauthor language idioma preferences preferencias",
  models:
    "models muse qwen vast.ai credits créditos providers accounts api key oauth defaults backup reasoning tokens modelos proveedores cuentas claves predeterminado respaldo razonamiento límites",
  voice:
    "voice speech audio microphone transcription language dictation playback speed recording voices voz habla audio micrófono transcripción idioma dictado reproducción velocidad grabación voces",
  confirmations:
    "approvals permissions rules tools safety aprobaciones confirmaciones permisos reglas herramientas",
  "space-mcp":
    "mcp apps gmail calendar outlook mail servers integrations tools correo calendario aplicaciones servidores integraciones herramientas",
  "archived-chats":
    "archived chats archive restore delete micos groups archivados archivo restaurar eliminar grupos",
  memory: "memory providers knowledge memoria conocimiento proveedores",
  usage: "usage cost tokens balance uso costes consumo créditos saldo",
  computer:
    "computer access sandbox local tools equipment equipo computadora ordenador acceso entorno archivos",
  mobile:
    "mobile iphone android install app phone pwa connection qr code sessions disconnect móvil teléfono instalar conexión codigo sesiones desconectar",
  updates:
    "updates version download release restart automatic install channel stable actualizaciones versión descarga novedades reiniciar automaticas instalar canal estable",
  billing:
    "billing payments subscription license servers credits factura facturacion pago suscripción licencia servidores creditos",
  "api-keys":
    "api keys key token developer openai compatible endpoint base url secret revoke claves clave api desarrollador secreto revocar",
  "api-plan":
    "api subscription plan mycellios go stripe checkout portal tokens balance debt developer suscripcion plan api pago portal saldo deuda desarrollador",
  "api-usage":
    "api usage requests tokens models keys developer uso api peticiones solicitudes modelos claves desarrollador",
  transfer:
    "transfer move export import backup migrate server self-hosted passphrase transferir mover exportar importar copia migrar servidor autoalojado contraseña",
  logs: "logs execution developer registros ejecución desarrollador",
};

export type ProactivityDestination = "apps" | "skills" | "routines" | "workflows" | "mail" | "calendar" | "gmail" | "googlecalendar" | "outlook";
export function proactivityPath(botId: string, target: ProactivityDestination) {
  const path = "/app/" + encodeURIComponent(botId);
  if (target === "routines" || target === "workflows") return path + "?view=" + target;
  const params = new URLSearchParams({
    view: "marketplace",
    market: target === "skills" ? "skills" : "apps",
  });
  if (target === "skills") params.set("suggest", "proactivity");
  else if (target !== "apps")
    params.set(
      "integration",
      target === "mail" || target === "calendar" ? "discover-" + target : target,
    );
  return path + "?" + params.toString();
}
