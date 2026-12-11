import type { McpServer } from "@mycellios/contracts";
import { expect, it } from "vitest";
import { MARKETING_INTEGRATIONS } from "../../../../../../contracts/marketing-integrations";
import { BUILTIN_INTEGRATIONS, builtinConnection, builtinGuide, builtinPrompts, builtinServer, builtinServers, integrationCatalog } from "./builtin-integrations";
it("provides a local catalog when no managed provider is configured", () => {
 const items = integrationCatalog([], []); expect(items.length).toBe(BUILTIN_INTEGRATIONS.length); expect(items.length).toBe(28);
 expect(items.map(item => item.slug)).toEqual(expect.arrayContaining(["github", "linear", "figma", "canva", "render", "composio-connect", "postiz", "typefully"]));
 expect(items.every(item => !item.connected && !item.noAuth)).toBe(true);
 expect(BUILTIN_INTEGRATIONS.every(app => app.endpoint.startsWith("https://"))).toBe(true);
});
it("preserves managed connections without duplicating their app", () => {
 const managed = { connectorId: "managed", slug: "linear", name: "Linear", logo: null, connected: true, noAuth: false };
 const items = integrationCatalog([managed], []); expect(items.filter(item => item.slug === "linear")).toEqual([managed]);
});
it("does not call a registered, disabled, failed or unauthorized server connected", () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 const server = { endpoint: app.endpoint, enabled: true, oauthStatus: "connected", health: { status: "ok" } } as McpServer;
 const connected = (value: McpServer) => integrationCatalog([], [value]).find(item => item.slug === "linear")!.connected;
 expect(connected(server)).toBe(true);
 expect(connected({ ...server, enabled: false })).toBe(false);
 expect(connected({ ...server, oauthStatus: "reconnect" })).toBe(false);
 expect(connected({ ...server, health: { ...server.health, status: "error" } })).toBe(false);
});
it("counts a stored key as connected for apps that accept either sign-in or a key", () => {
 const app = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 expect(app.auth).toBe("oauth-or-key"); expect(app.endpoint).toBe("https://connect.composio.dev/mcp");
 const server = { endpoint: app.endpoint, enabled: true, oauthStatus: "not_required", hasSecret: true, health: { status: "ok" } } as unknown as McpServer;
 expect(integrationCatalog([], [server]).find(item => item.slug === app.slug)!.connected).toBe(true);
 const oauthOnly = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 expect(integrationCatalog([], [{ ...server, endpoint: oauthOnly.endpoint }]).find(item => item.slug === "linear")!.connected).toBe(false);
});
it("describes Composio and the posting apps with optional guides, and other apps with none", () => {
 const composio = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 const guide = builtinGuide(composio)!;
 expect(guide.uses.length).toBeGreaterThanOrEqual(4); expect(guide.faq.length).toBeGreaterThanOrEqual(5);
 expect(guide.sources.every(source => source.url.startsWith("https://docs.composio.dev/"))).toBe(true);
 expect(guide.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/); expect(builtinPrompts(composio)).toHaveLength(3);
 for (const slug of ["postiz", "typefully", "buffer", "blotato", "trypost", "bulkpublish", "metricool", "restream"]) {
  const app = BUILTIN_INTEGRATIONS.find(entry => entry.slug === slug)!;
  expect(builtinGuide(app)!.summary).toContain(app.name); expect(builtinPrompts(app)[0]).toContain(app.name);
  expect(builtinGuide(app)!.sources).toEqual([{ label: `${app.name} website`, url: app.website }]);
 }
 const linear = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 expect(builtinGuide(linear)).toBeUndefined(); expect(builtinPrompts(linear)).toEqual([]);
});
it("reads the connection of a built-in app from its registered server", () => {
 const linear = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 const composio = BUILTIN_INTEGRATIONS.find(app => app.slug === "composio-connect")!;
 const server = { endpoint: linear.endpoint, enabled: true, oauthStatus: "connected", hasSecret: false, health: { status: "ok" } } as unknown as McpServer;
 expect(builtinConnection(linear, undefined)).toEqual({ status: "idle", via: null });
 expect(builtinConnection(linear, { ...server, oauthStatus: "none" })).toEqual({ status: "idle", via: null });
 expect(builtinConnection(linear, server)).toEqual({ status: "connected", via: "sign-in" });
 expect(builtinConnection(linear, { ...server, oauthStatus: "reconnect" })).toEqual({ status: "attention", via: null, reason: "sign-in" });
 expect(builtinConnection(linear, { ...server, enabled: false })).toEqual({ status: "attention", via: "sign-in", reason: "disabled" });
 expect(builtinConnection(linear, { ...server, health: { status: "error" } } as McpServer)).toEqual({ status: "attention", via: "sign-in", reason: "unreachable" });
 // A stored secret only counts for apps that accept a key.
 expect(builtinConnection(linear, { ...server, oauthStatus: "none", hasSecret: true })).toEqual({ status: "idle", via: null });
 expect(builtinConnection(composio, { ...server, endpoint: composio.endpoint, oauthStatus: "none", hasSecret: true })).toEqual({ status: "connected", via: "key" });
});
it("picks the working server when an app address is registered twice", () => {
 const linear = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 const stale = { id: "a", endpoint: linear.endpoint, enabled: true, oauthStatus: "reconnect", health: { status: "ok" } } as McpServer;
 const working = { id: "b", endpoint: linear.endpoint, enabled: true, oauthStatus: "connected", health: { status: "ok" } } as McpServer;
 const other = { id: "c", endpoint: "https://example.com/mcp" } as McpServer;
 expect(builtinServer(linear, [other, stale, working])?.id).toBe("b");
 expect(builtinServer(linear, [other, stale])?.id).toBe("a");
 expect(builtinServer(linear, [other])).toBeUndefined();
});

it("takes the server address, sign-in, links, guide and prompts of described apps from the shared contract", () => {
 for (const item of MARKETING_INTEGRATIONS) {
  const app = BUILTIN_INTEGRATIONS.find(entry => entry.slug === item.slug)!;
  expect(app, item.slug).toBeTruthy();
  expect(app.endpoint).toBe(item.endpoint); expect(app.auth).toBe(item.auth); expect(app.name).toBe(item.name);
  expect([app.website, app.privacyUrl, app.termsUrl]).toEqual([item.website, item.privacyUrl, item.termsUrl]);
  // Without a locale the guide reads as the contract's English text, with the app name filled in.
  const guide = builtinGuide(app)!;
  expect(guide.summary).toBe(item.summary.replaceAll("{name}", item.name));
  expect(guide.faq.map(entry => entry.question)).toEqual(item.faq.map(entry => entry.question.replaceAll("{name}", item.name)));
  expect(guide.sources.map(source => source.url)).toEqual(item.sources.map(source => source.url));
  expect(builtinPrompts(app)).toEqual(item.prompts.map(prompt => prompt.replaceAll("{name}", item.name)));
  expect(JSON.stringify(guide)).not.toContain("{name}");
 }
 for (const app of BUILTIN_INTEGRATIONS.filter(entry => !MARKETING_INTEGRATIONS.some(item => item.slug === entry.slug))) {
  expect(app.website ?? app.privacyUrl ?? app.termsUrl ?? app.version).toBeUndefined();
 }
});
it("lists every account of an app, oldest first, ignoring other addresses", () => {
 const linear = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 const make = (id: string, createdAt: string, endpoint = linear.endpoint) => ({ id, slug: `app-${id}`, endpoint, createdAt }) as McpServer;
 expect(builtinServers(linear, [make("late", "2026-03-01"), make("other", "2026-01-01", "https://example.com/mcp"), make("early", "2026-02-01")]).map(server => server.id)).toEqual(["early", "late"]);
 expect(builtinServers(linear, [])).toEqual([]);
});
it("lets a working account decide the state when another is signed out", () => {
 const linear = BUILTIN_INTEGRATIONS.find(app => app.slug === "linear")!;
 const base = { endpoint: linear.endpoint, enabled: true, health: { status: "ok" } };
 const out = { ...base, id: "a", oauthStatus: "reconnect" } as McpServer; const ok = { ...base, id: "b", oauthStatus: "connected" } as McpServer;
 expect(builtinConnection(linear, builtinServer(linear, [out, ok]))).toEqual({ status: "connected", via: "sign-in" });
 expect(integrationCatalog([], [out, ok]).find(item => item.slug === "linear")!.connected).toBe(true);
 expect(integrationCatalog([], [out]).find(item => item.slug === "linear")!.connected).toBe(false);
});
