import { createHash } from "node:crypto";
import {
  canonicalHostedWebDbRules,
  HOSTED_WEB_CAPABILITIES,
  HOSTED_WEB_LIMITS,
  HostedWebBundle,
  HOSTED_WEB_COVER_FILES,
  HostedWebConnectorAllowlist,
  type HostedWebCapability,
  type HostedWebDbRule,
  HostedWebDbRules,
  type HostedWebConnectorGrant,
} from "@mycellios/contracts";
import { HOSTED_WEB_RUNTIME_DIR } from "./hosted-web-runtime.js";

export * from "./hosted-web-runtime.js";

const TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  ico: "image/x-icon",
  woff: "font/woff",
  woff2: "font/woff2",
};
export function staticFileType(path: string): string | undefined {
  return TYPES[path.split(".").at(-1)?.toLowerCase() ?? ""];
}
export function staticFilePath(path: string): boolean {
  return (
    path.length <= 240 &&
    !path.startsWith("_versions/") &&
    // The host serves its own runtime there; a bundle can never shadow it.
    path.split("/").every((part) => part.toLowerCase() !== HOSTED_WEB_RUNTIME_DIR) &&
    path
      .split("/")
      .every(
        (part) =>
          /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part) &&
          part !== "." &&
          part !== ".." &&
          !["node_modules", "private", "secrets"].includes(part.toLowerCase()),
      ) &&
    Boolean(staticFileType(path))
  );
}
/** Validate at every admission, never trust a browser filename or a saved JSON cast. */
export function admitStaticBundle(raw: unknown) {
  const parsed = HostedWebBundle.parse(raw);
  const paths = new Set<string>();
  let bytes = 0;
  let covers = 0;
  const files = parsed.files
    .map((file) => {
      if (!staticFilePath(file.path) || paths.has(file.path.toLowerCase()))
        throw new Error("Invalid or duplicate static file path.");
      paths.add(file.path.toLowerCase());
      if (
        file.base64.length % 4 !== 0 ||
        !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(file.base64)
      )
        throw new Error("Invalid file encoding.");
      const body = Buffer.from(file.base64, "base64");
      if (body.toString("base64") !== file.base64) throw new Error("Invalid file encoding.");
      if(Object.values(HOSTED_WEB_COVER_FILES).some(path=>path===file.path)) {
        covers++;
        const valid=file.path.endsWith(".png")?body.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])):
          file.path.endsWith(".jpg")?body[0]===255&&body[1]===216&&body[2]===255:
          body.toString("ascii",0,4)==="RIFF"&&body.toString("ascii",8,12)==="WEBP";
        if(covers>1||!valid)throw new Error("La app admite una sola carátula PNG, JPG o WebP válida.");
      }
      bytes += body.byteLength;
      if (body.byteLength > HOSTED_WEB_LIMITS.fileBytes || bytes > HOSTED_WEB_LIMITS.totalBytes)
        throw new Error("Static website exceeds its size limit.");
      // Secrets and build configuration have no place in a public static bundle.
      if (
        /\.(?:json|txt|html|css|m?js)$/i.test(file.path) &&
        /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|\b(?:sk-proj-|sk-ant-api03-|ghp_|github_pat_)[A-Za-z0-9_-]{16,}/.test(
          body.toString("utf8"),
        )
      )
        throw new Error("Remove credentials before uploading this website.");
      return { path: file.path, base64: file.base64 };
    })
    .sort((a, b) => a.path.localeCompare(b.path, "en"));
  if (!files.some((file) => file.path === "index.html"))
    throw new Error("The website needs an index.html at its root.");
  // Canonical order; omit an empty grant so existing bundles keep their digests.
  const granted = HOSTED_WEB_CAPABILITIES.filter((name) => parsed.capabilities?.includes(name));
  if (granted.length !== (parsed.capabilities?.length ?? 0))
    throw new Error("Duplicate app capability.");
  // Rules belong to `db`; rules without it would be a grant nobody can see in the editor.
  if (parsed.dbRules && !granted.includes("db"))
    throw new Error("Declare the db capability to add db rules.");
  const dbRules = parsed.dbRules?.length ? canonicalHostedWebDbRules(parsed.dbRules) : undefined;
  const connectors = admitConnectorAllowlist(granted, parsed.connectors);
  // Key order is part of the digest: capabilities, then dbRules, then connectors, then files.
  const bundle: HostedWebBundle = granted.length
    ? {
        capabilities: granted,
        ...(dbRules ? { dbRules } : {}),
        ...(connectors ? { connectors } : {}),
        files,
      }
    : { files };
  const digest = createHash("sha256").update(JSON.stringify(bundle)).digest("hex");
  return { bundle, digest, bytes };
}

/**
 * The connector allowlist is required with `connectors` and refused without it. Servers and
 * their tools are sorted so the same grant always has the same digest; duplicates are refused.
 */
function admitConnectorAllowlist(
  granted: readonly HostedWebCapability[],
  raw: HostedWebBundle["connectors"],
): HostedWebConnectorGrant[] | undefined {
  if (!granted.includes("connectors")) {
    if (raw) throw new Error("A connector allowlist needs the connectors capability.");
    return undefined;
  }
  if (!raw?.length) throw new Error("The connectors capability needs a connector allowlist.");
  const servers = new Set<string>();
  return raw
    .map((grant) => {
      if (servers.has(grant.server)) throw new Error("Duplicate connector in the allowlist.");
      servers.add(grant.server);
      const tools = [...grant.tools].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      if (new Set(tools).size !== tools.length)
        throw new Error("Duplicate connector tool in the allowlist.");
      // Composio meta tools run other tools by name, which would escape the allowlist.
      if (grant.server.startsWith("composio:") && tools.some((tool) => /^composio_/i.test(tool)))
        throw new Error("Composio meta tools cannot be allowlisted.");
      return { server: grant.server, tools };
    })
    .sort((a, b) => (a.server < b.server ? -1 : a.server > b.server ? 1 : 0));
}

/** The frozen connector allowlist of a bundle; anything malformed grants nothing. */
export function bundleConnectorAllowlist(bundle: unknown): HostedWebConnectorGrant[] {
  if (!bundleCapabilities(bundle).includes("connectors")) return [];
  const parsed = HostedWebConnectorAllowlist.safeParse(
    (bundle as { connectors?: unknown } | null)?.connectors,
  );
  return parsed.success ? parsed.data : [];
}

/** Response header is mandatory even for top-level navigation, SVG and JS assets. */
export const STATIC_WEB_CSP = [
  "sandbox allow-scripts",
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self' data:",
  // Play bundled or in-memory media (an app's own blob: URLs); never remote streams.
  "media-src 'self' blob: data:",
  "connect-src https:",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors *",
].join("; ");

const BASE_PERMISSIONS =
  "camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), clipboard-read=(), clipboard-write=()";

/** Exact capability names granted by a frozen bundle; anything unexpected grants nothing. */
export function bundleCapabilities(bundle: unknown): HostedWebCapability[] {
  const raw = (bundle as { capabilities?: unknown } | null)?.capabilities;
  return Array.isArray(raw)
    ? HOSTED_WEB_CAPABILITIES.filter((name) => raw.includes(name))
    : [];
}

/** The frozen bundle's `db` rules; anything malformed grants nothing (every path denied). */
export function bundleDbRules(bundle: unknown): HostedWebDbRule[] | undefined | null {
  const raw = (bundle as { dbRules?: unknown } | null)?.dbRules;
  if (raw === undefined) return undefined;
  const parsed = HostedWebDbRules.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/**
 * Only the sandbox token for each granted capability changes. Same-origin, forms,
 * popups, navigation, workers, frames and device permissions stay closed.
 */
export function staticWebHeaders(capabilities: readonly HostedWebCapability[] = []) {
  const csp = capabilities.includes("downloads")
    ? STATIC_WEB_CSP.replace("sandbox allow-scripts", "sandbox allow-scripts allow-downloads")
    : STATIC_WEB_CSP;
  return { csp, permissions: BASE_PERMISSIONS };
}

export function staticResponse(
  body: BodyInit | null,
  type: string,
  status = 200,
  capabilities: readonly HostedWebCapability[] = [],
) {
  const { csp, permissions } = staticWebHeaders(capabilities);
  return new Response(body, {
    status,
    headers: {
      "Content-Type": type,
      "Content-Security-Policy": csp,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": permissions,
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Cross-Origin-Resource-Policy": "cross-origin",
    },
  });
}
