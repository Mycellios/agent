import { appPath } from "../../lib/app-path";
export const encode = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};
export const decode = (base64: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
export const publishedWebPath = (slug: string) =>
  appPath(`/api/published-webs/${encodeURIComponent(slug)}/`);
export const issue = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "No se pudo completar la operación. Vuelve a intentarlo.";

export const CAPABILITY_LABELS = {
  downloads: "Descargar archivos",
  storage: "Guardar datos de cada usuario",
  files: "Guardar archivos grandes (vídeos, imágenes)",
  user: "Saber quién la usa (nombre y rol de las personas con acceso)",
  db: "Datos compartidos entre las personas con acceso",
  connectors: "Usar herramientas conectadas de quien la abre (solo las de la lista)",
  model: "Preguntar al modelo de Mycellios (lo paga quien la usa, con límite diario)",
  self: "Guardar una nueva versión de la propia página (solo quien puede interactuar)",
  room: "Presencia y mensajes entre las personas que tienen la app abierta",
  assets: "Imágenes compartidas de la versión publicada",
  video: "Grabar vídeos de demostración de un sitio público (lo paga quien la usa, tras ver el precio)",
} as const;
/** One line per server: `mcp:<slug>` or `composio:<toolkit>`, then its tool names. */
export function connectorAllowlistText(
  grants: ReadonlyArray<{ server: string; tools: readonly string[] }> | undefined,
): string {
  return (grants ?? []).map((grant) => [grant.server, ...grant.tools].join(" ")).join("\n");
}
export function parseConnectorAllowlist(text: string): Array<{ server: string; tools: string[] }> {
  return text
    .split("\n")
    .map((line) => line.trim().split(/[\s,]+/).filter(Boolean))
    .filter((parts) => parts.length > 0)
    .map(([server, ...tools]) => ({ server: server!, tools }));
}
/**
 * The iframe sandbox intersects the server's CSP sandbox: both must allow a token.
 * Without grants this stays exactly `allow-scripts`.
 */
export function hostedFrameAttributes(capabilities: readonly string[] | undefined) {
  return {
    sandbox: capabilities?.includes("downloads")
      ? "allow-scripts allow-downloads"
      : "allow-scripts",
  };
}
