import { Agent, get } from "node:http";
const ORIGIN = "https://www.mycellios.com";

// Source, Vite internals, dependencies (workspace packages arrive through @fs) and web/public.
const ASSET =
  /^(?:(?:src|node_modules|public|@fs|@id|app-launch|audio|cadencia|licenses|mycellios|providers)\/.|@vite\/(?:client|env)$|@react-refresh$|(?:apple-touch-icon\.png|favicon(?:-16x16|-32x32)?\.(?:png|ico)|icon-(?:192|512)\.png|html-viewer\.html|preview-bridge\.js|theme\.js|site\.webmanifest)$)/;

// Client routes from apps/web App.tsx. OAuth, SSO and integration callbacks are left out on purpose.
const PAGE =
  /^(?:(?:sign-in|sign-up|forgot-password|reset-password|qa-sign-in|quick-ask|join|integrations\/setup|onboarding(?:\/[^/.]+)?|demo\/[a-z0-9-]{8,64}(?:\/present)?|app(?:\/(?:artifacts(?:\/[^/]+)?|(?:g|run)\/[^/]+|[^/]+))?)\/?)?$/;

const FLAG = /^$/;
const QUERY: Record<string, RegExp> = {
  v: /^[\w.-]{1,64}$/,
  t: /^\d{1,16}$/,
  import: FLAG,
  raw: FLAG,
  url: FLAG,
  inline: FLAG,
  "no-inline": FLAG,
  direct: FLAG,
  used: FLAG,
  init: FLAG,
  worker: FLAG,
  sharedworker: FLAG,
  worker_file: FLAG,
  type: /^(?:module|classic)$/,
  "html-proxy": FLAG,
  index: /^\d{1,4}$/,
};

function viteQuery(search: string) {
  if (!search) return true;
  const seen = new Set<string>();
  return search
    .slice(1)
    .split("&")
    .every((part) => {
      const equals = part.indexOf("=");
      const key = equals < 0 ? part : part.slice(0, equals);
      const value = equals < 0 ? "" : part.slice(equals + 1);
      if (seen.has(key) || !Object.hasOwn(QUERY, key)) return false;
      seen.add(key);
      return QUERY[key]!.test(value);
    });
}

/**
 * Path to ask the local Vite server for in Desktop Dev with HMR, or null when the
 * request is not UI. Navigations never carry their query to the local server.
 */
export function devUiPath(request: Request): string | null {
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const url = new URL(request.url);
  if (url.origin !== ORIGIN || url.username || url.password) return null;
  // Vite decodes paths, so encoded separators or dots could escape the checks below.
  if (/%(?:2e|2f|5c|00)|\/\//i.test(url.pathname)) return null;
  if (url.pathname !== "/agent" && !url.pathname.startsWith("/agent/")) return null;
  const path = url.pathname.slice("/agent/".length);
  if (ASSET.test(path)) return viteQuery(url.search) ? url.pathname + url.search : null;
  const html = request.headers.get("accept")?.includes("text/html");
  return html && PAGE.test(path) ? "/agent/" : null;
}

// The development module graph opens hundreds of simultaneous requests. Keep
// loopback sockets bounded and consume each response before handing it to Electron.

const connections = new Agent({ keepAlive: true, maxSockets: 24 });
export function loadDevAsset(route: string, method: string, key: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const request = get({
      host: "127.0.0.1", port: 5194, path: route, method, agent: connections,
      headers: { "x-dev-ui": key, accept: route === "/agent/" ? "text/html" : "*/*" },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk: Buffer) => chunks.push(chunk));
      response.on("error", reject);
      response.on("end", () => {
        const status = response.statusCode ?? 502;
        if (status >= 300 && status < 400) return resolve(new Response(null, { status: 502 }));
        const empty = method === "HEAD" || status === 204 || status === 205;
        resolve(new Response(empty ? null : new Uint8Array(Buffer.concat(chunks)), { status, headers: {
          "content-type": response.headers["content-type"] ?? "application/octet-stream",
          "cache-control": "no-store", "x-content-type-options": "nosniff",
        } }));
      });
    });
    request.on("error", reject);
    request.setTimeout(90000, () => request.destroy(new Error("Dev UI timed out")));
  });
}
