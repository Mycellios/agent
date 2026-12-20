export function settingsMatch(item: { label: string; keywords?: string }, query: string): boolean {
  const clean = (value: string) =>
    value
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLocaleLowerCase();
  const content = clean(`${item.label} ${item.keywords ?? ""}`);
  return clean(query)
    .trim()
    .split(/\s+/)
    .every((word) => content.includes(word));
}
export const settingsKeywords: Record<string, string> = {
  general:
    "appearance theme language timezone sidebar density developer enter shortcut interface size agent steps stream tool images logo color background font compact actions external links analytics privacy telemetry metrics tipografia fuente colores fondo logotipo acciones compactas enlaces externos analitica privacidad metricas general apariencia tema idioma zona horaria densidad desarrollar teclado atajo tamaño interfaz pasos agente respuestas herramientas imágenes",
  "app-behavior":
    "application behavior startup quit login open background awake sleep battery restore workspace server reconnection comportamiento aplicacion inicio cierre iniciar sesion abrir segundo plano activo suspension bateria restaurar espacio trabajo reconexion servidores equipo",
  "dynamic-island": "dynamic island idle display size width height isla dinamica reposo pantalla ancho alto tamaño",
  "agent-dock": "mico dock position screen agents results automatic hide edge strip floating chat window panel posicion pantalla resultados ocultar borde flotante ventana",
  profile:
    "profile account name email password passkeys sso security delete usage cost tokens balance credits activity streak calendar statistics share models messages perfil cuenta nombre correo contraseña seguridad eliminar uso costes consumo creditos saldo actividad racha calendario estadisticas compartir modelos mensajes",
  notifications:
    "notifications alerts permission previews sound pause completion task click notificaciones avisos alertas permisos vista previa sonido pausa finalizacion tarea clic",
  "chat-apps":
    "chat apps messaging whatsapp telegram slack discord imessage sms connect number phone mensajeria mensajes conectar numero telefono aplicaciones chat",
  agents: "agents micos skills marketplace bots models connections queue steer instructions modelos conexiones mensajes tarea cola instrucciones habilidades scripts automation automatizacion plan nuevos chats commits coauthor language idioma preferences preferencias",
  models:
    "models muse qwen vast.ai credits créditos providers accounts api key oauth defaults backup reasoning tokens modelos proveedores cuentas claves predeterminado respaldo razonamiento límites",
  voice: "voice speech audio microphone transcription voz habla audio micrófono transcripción",
  confirmations:
    "approvals permissions rules tools safety aprobaciones confirmaciones permisos reglas herramientas",
  space: "space members invite rename delete espacio miembros invitar nombre eliminar",
  "space-providers": "providers models api keys proveedores modelos claves",
  "space-voice": "voice speech audio voz habla transcripción",
  "space-approvals": "permissions confirmations permisos reglas confirmaciones",
  "space-mcp": "mcp servers integrations tools servidores integraciones herramientas",
  "space-channels": "shared channels collaboration team chat canales compartidos colaboración equipo",
  "space-members":
    "members people invite invitation link email role admin owner leave remove miembros personas invitar invitacion enlace correo rol administrador propietario salir quitar",
  memory: "memory providers knowledge memoria conocimiento proveedores",
  usage: "usage cost tokens balance uso costes consumo créditos saldo",
  computer:
    "computer access sandbox local tools equipment equipo computadora ordenador acceso entorno archivos",
  mobile: "mobile iphone android install app phone pwa connection qr code sessions disconnect móvil teléfono instalar conexión codigo sesiones desconectar",
  updates:
    "updates version download release restart automatic install channel stable actualizaciones versión descarga novedades reiniciar automaticas instalar canal estable",
  billing: "billing payments subscription license servers credits factura facturacion pago suscripción licencia servidores creditos",
  "api-keys": "api keys key token developer openai compatible endpoint base url secret revoke claves clave api desarrollador secreto revocar",
  "api-plan": "api subscription plan mycellios go stripe checkout portal tokens balance debt developer suscripcion plan api pago portal saldo deuda desarrollador",
  "api-usage": "api usage requests tokens models keys developer uso api peticiones solicitudes modelos claves desarrollador",
  transfer: "transfer move export import backup migrate server self-hosted passphrase transferir mover exportar importar copia migrar servidor autoalojado contraseña",
  logs: "logs execution developer registros ejecución desarrollador",
};
