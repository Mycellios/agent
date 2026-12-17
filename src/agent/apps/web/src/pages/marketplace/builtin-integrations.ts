import type { ConnectionCatalogItem, McpServer } from "@mycellios/contracts";
import { marketingIntegration, type MarketingIntegration } from "../../../../../../contracts/marketing-integrations";
import { guideFromContract, promptsFromContract, type IntegrationGuide } from "./integration-guide";
/** How a typed key reaches the server: one header, optional value prefix. */
export type BuiltinIntegrationKey = { header: string; prefix: string; placeholder?: string };
/** `oauth-or-key` offers the provider's browser sign-in first and a personal key as the alternative. */
export type BuiltinIntegration = { slug: string; name: string; endpoint: string; logo: string;
  auth: "oauth" | "key" | "oauth-or-key"; key?: BuiltinIntegrationKey;
  /** Page of the provider where the person copies a personal key. When set, the connect dialog leads with
   * "open that page, paste the key" (it opens in the normal browser, so password managers work) and keeps
   * the in-app sign-in as the quiet alternative. */
  keyPage?: string;
  /** Optional plain-language help and example requests shown on the app's page and in the connect dialog. */
  guide?: () => IntegrationGuide; prompts?: () => string[];
  /** Optional public pages of the provider, shown in the page's information section. */
  website?: string; privacyUrl?: string; termsUrl?: string;
  /** Optional published version of the integration, shown beside its category when the catalog knows it. */
  version?: string };
/** An app described by the shared contract (`src/contracts/marketing-integrations.ts`): its server address, sign-in
 * method, links, guide and example requests come from there, so this page and the public one never disagree. */
function described(slug: string, logo: string, key?: BuiltinIntegrationKey): BuiltinIntegration {
  const item = marketingIntegration(slug) as MarketingIntegration;
  return { slug, name: item.name, endpoint: item.endpoint, logo, auth: item.auth, ...(key ? { key } : {}),
    website: item.website, privacyUrl: item.privacyUrl, termsUrl: item.termsUrl,
    guide: () => guideFromContract(item), prompts: () => promptsFromContract(item) };
}
const BEARER_KEY: BuiltinIntegrationKey = { header: "Authorization", prefix: "Bearer " };
/** Key settings for an app that accepts one; the default is an `Authorization: Bearer` token. */
export function builtinKey(app: BuiltinIntegration): BuiltinIntegrationKey { return app.key ?? BEARER_KEY; }
// Public provider metadata from the reference app's plugin catalog (2026-11-10).
// (reference source)
// GitHub and remote Figma use their vendors' documented endpoints.
export const BUILTIN_INTEGRATIONS: readonly BuiltinIntegration[] = [
  {
    "slug": "canva",
    "name": "Canva",
    "endpoint": "https://mcp.canva.com/mcp",
    "logo": "https://static.canva.com/static/images/apple-touch-icon-180x180.png",
    "auth": "oauth"
  },
  {
    "slug": "linear",
    "name": "Linear",
    "endpoint": "https://mcp.linear.app/mcp",
    "logo": "https://linear.app/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "notion",
    "name": "Notion",
    "endpoint": "https://mcp.notion.com/mcp",
    "logo": "https://www.notion.so/images/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "atlassian",
    "name": "Atlassian",
    "endpoint": "https://mcp.atlassian.com/v2/mcp",
    "logo": "https://www.atlassian.com/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "todoist",
    "name": "Todoist",
    "endpoint": "https://ai.todoist.net/mcp",
    "logo": "https://www.todoist.com/static/apple-touch-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "trello",
    "name": "Trello",
    "endpoint": "https://mcp.trello.com/v1",
    "logo": "https://trello.com/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "sentry",
    "name": "Sentry",
    "endpoint": "https://mcp.sentry.dev/mcp",
    "logo": "https://sentry.io/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "gitlab",
    "name": "GitLab",
    "endpoint": "https://gitlab.com/api/v4/mcp",
    "logo": "https://gitlab.com/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "vercel",
    "name": "Vercel",
    "endpoint": "https://mcp.vercel.com",
    "logo": "https://vercel.com/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "cloudflare",
    "name": "Cloudflare",
    "endpoint": "https://mcp.cloudflare.com/mcp",
    "logo": "https://developers.cloudflare.com/favicon.png",
    "auth": "oauth"
  },
  {
    "slug": "supabase",
    "name": "Supabase",
    "endpoint": "https://mcp.supabase.com/mcp",
    "logo": "https://supabase.com/favicon/favicon.ico",
    "auth": "oauth"
  },
  {
    "slug": "neon",
    "name": "Neon",
    "endpoint": "https://mcp.neon.tech/mcp",
    "logo": "https://neon.com/apple-touch-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "prisma",
    "name": "Prisma",
    "endpoint": "https://mcp.prisma.io/mcp",
    "logo": "https://www.prisma.io/apple-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "netlify",
    "name": "Netlify",
    "endpoint": "https://netlify-mcp.netlify.app/mcp",
    "logo": "https://www.netlify.com/favicon/apple-touch-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "railway",
    "name": "Railway",
    "endpoint": "https://mcp.railway.com",
    "logo": "https://railway.com/apple-touch-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "clickup",
    "name": "ClickUp",
    "endpoint": "https://mcp.clickup.com/mcp",
    "logo": "https://clickup.com/favicons/apple-touch-icon.png",
    "auth": "oauth"
  },
  {
    "slug": "github",
    "name": "GitHub",
    "endpoint": "https://api.githubcopilot.com/mcp/",
    "logo": "https://github.githubassets.com/favicons/favicon.svg",
    "auth": "key"
  },
  {
    "slug": "render",
    "name": "Render",
    "endpoint": "https://mcp.render.com/mcp",
    "logo": "https://dashboard.render.com/favicon-light.png",
    "auth": "key"
  },
  {
    "slug": "figma",
    "name": "Figma",
    "endpoint": "https://mcp.figma.com/mcp",
    "logo": "https://static.figma.com/app/icon/1/favicon.ico",
    "auth": "oauth"
  },
  { ...described("composio-connect", "https://composio.dev/favicon.ico", { header: "x-consumer-api-key", prefix: "", placeholder: "ck_…" }),
    keyPage: "https://dashboard.composio.dev/" },
  described("postiz", "https://postiz.com/favicon.ico"),
  described("typefully", "https://typefully.com/icon/apple-icon.png"),
  described("buffer", "https://buffer.com/favicon.ico"),
  described("blotato", "https://www.blotato.com/favicon.ico"),
  described("trypost", "https://trypost.it/favicon.ico"),
  described("bulkpublish", "https://bulkpublish.com/favicon.ico"),
  described("metricool", "https://metricool.com/favicon.ico"),
  described("restream", "https://restream.io/favicon.ico"),
];
/** Composio personal (consumer) keys start with `ck_`; project keys start with `ak_` and do not work on Connect. */
export type KeyCheck = "empty" | "project-key" | "ok";
export function checkComposioKey(value: string): KeyCheck {
  const key = value.trim();
  if (!key) return "empty";
  return key.startsWith("ak_") ? "project-key" : "ok";
}
/** The guide shown for an app, when the shared contract describes it. */
export function builtinGuide(app: BuiltinIntegration): IntegrationGuide | undefined { return app.guide?.(); }
export function builtinPrompts(app: BuiltinIntegration): string[] { return app.prompts?.() ?? []; }
export const BUILTIN_CONNECTOR = "builtin-mcp";
/** What the person sees for a built-in app: how it is connected and whether it still works. */
export type BuiltinConnection =
  | { status: "idle"; via: null }
  | { status: "connected"; via: "sign-in" | "key" }
  /** Registered but not usable: the sign-in expired, the server is off or it did not answer. */
  | { status: "attention"; via: "sign-in" | "key" | null; reason: "sign-in" | "disabled" | "unreachable" };

/** The one rule for "connected": enabled, answering, and authorized by a sign-in or (for apps that take one) a key. */
export function builtinConnection(app: BuiltinIntegration, server: McpServer | undefined): BuiltinConnection {
  if (!server) return { status: "idle", via: null };
  const via = server.oauthStatus === "connected" ? "sign-in" : app.auth !== "oauth" && server.hasSecret ? "key" : null;
  if (via && server.enabled && server.health.status === "ok") return { status: "connected", via };
  if (server.oauthStatus === "reconnect") return { status: "attention", via: null, reason: "sign-in" };
  if (via) return { status: "attention", via, reason: server.enabled ? "unreachable" : "disabled" };
  return { status: "idle", via: null };
}

/** Every account registered for a built-in app (one MCP server each), oldest first. */
export function builtinServers(app: BuiltinIntegration, servers: readonly McpServer[]): McpServer[] {
  return servers.filter(server => server.endpoint === app.endpoint)
    .sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.slug.localeCompare(b.slug));
}

/** The registered MCP server of a built-in app; a working one wins when the address is registered twice. */
export function builtinServer(app: BuiltinIntegration, servers: readonly McpServer[]): McpServer | undefined {
  const own = servers.filter(server => server.endpoint === app.endpoint);
  return own.find(server => builtinConnection(app, server).status === "connected") ?? own[0];
}

export function integrationCatalog(managed: ConnectionCatalogItem[], servers: McpServer[]): ConnectionCatalogItem[] {
  const slugs = new Set(managed.map(item => item.slug.toLowerCase()));
  return [...managed, ...BUILTIN_INTEGRATIONS.filter(app => !slugs.has(app.slug)).map(app => ({
    connectorId: BUILTIN_CONNECTOR, noAuth: false, slug: app.slug, name: app.name, logo: app.logo,
    connected: servers.some(server => server.endpoint === app.endpoint && builtinConnection(app, server).status === "connected"),
  }))];
}
