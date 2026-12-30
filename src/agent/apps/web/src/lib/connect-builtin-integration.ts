import type { McpServer, McpServerConfigInput } from "@mycellios/contracts";
import type { BuiltinIntegration } from "../pages/marketplace/builtin-integrations";
import type { RpcClient } from "./rpc";
import { connectMcpOauth } from "./mcp-connect";
import { builtinKey } from "../pages/marketplace/builtin-integrations";

/** Accounts a person can keep for one app. Each one is its own MCP server row, so there is no schema limit; this keeps the list readable. */
export const BUILTIN_ACCOUNT_LIMIT = 5;

export type BuiltinConnectOptions = {
  /** Sign in again to, or replace the key of, this registered account instead of the first one. */
  serverId?: string;
  /** Register one more account at the same address; the existing ones are left alone. */
  addAccount?: boolean;
  /** Name of the new account. Defaults to the app name followed by its number. */
  label?: string;
  /** Aborting it closes the sign-in window and leaves nothing half-registered. */
  signal?: AbortSignal;
};

const ownServers = (app: BuiltinIntegration, servers: readonly McpServer[]) => servers.filter(server => server.endpoint === app.endpoint);

/** The next free slug of an additional account: `app-<slug>-2`, `app-<slug>-3`… */
function nextAccountSlug(app: BuiltinIntegration, servers: readonly McpServer[]): { slug: string; number: number } {
  const taken = new Set(servers.map(server => server.slug));
  for (let number = 2; ; number += 1) {
    const slug = `app-${app.slug}-${number}`;
    if (!taken.has(slug)) return { slug, number };
  }
}

function accountConfig(app: BuiltinIntegration, existing: McpServer | undefined, typed: string | undefined, fields: { slug: string; name: string }, enabled = true): McpServerConfigInput {
  const header = builtinKey(app);
  return { slug: fields.slug, name: fields.name, description: existing?.description ?? "", transport: "streamable_http", endpoint: app.endpoint,
    enabled, headers: { ...Object.fromEntries((existing?.headerKeys ?? []).map(name => [name, ""])),
      ...(typed ? { [header.header]: `${header.prefix}${typed}` } : {}) } };
}

/** Uses the bound Space client throughout; registering an app never approves a Mico implicitly.
 * A personal key replaces the browser sign-in for apps that accept either. By default the first registered
 * account is reused; `options` signs in again to one account or adds another. */
export async function connectBuiltinIntegration(app: BuiltinIntegration, client: RpcClient, key?: string,
  authorize = connectMcpOauth, options: BuiltinConnectOptions = {}) {
  const { signal } = options;
  if (signal?.aborted) return false;
  const run = () => registerAndVerify(app, client, key, authorize, options);
  if (!signal) return run();
  // Release the dialog even if a transport ignores abort. Keep listening for an in-flight
  // write's receipt so that only the account added by this attempt can be discarded.
  return new Promise<boolean>((resolve, reject) => {
    const cancel = () => resolve(false);
    signal.addEventListener("abort", cancel, { once: true });
    void run()
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", cancel));
  });
}

async function registerAndVerify(
  app: BuiltinIntegration,
  client: RpcClient,
  key: string | undefined,
  authorize: typeof connectMcpOauth,
  options: BuiltinConnectOptions,
) {
  if (app.auth === "key" && !key?.trim()) throw new Error("An API key is required.");
  const typed = app.auth !== "oauth" ? key?.trim() : undefined;
  const registered = ownServers(
    app,
    await client.mcp.servers.list(undefined, { signal: options.signal }),
  );
  if (options.signal?.aborted) return false;
  const adding = Boolean(options.addAccount);
  if (adding && registered.length >= BUILTIN_ACCOUNT_LIMIT) throw new Error(`At most ${BUILTIN_ACCOUNT_LIMIT} accounts can be connected.`);
  const existing = adding ? undefined : options.serverId ? registered.find(server => server.id === options.serverId) : registered[0];
  if (options.serverId && !adding && !existing) throw new Error("This account is no longer connected.");
  let fields = { slug: existing?.slug ?? `app-${app.slug}`, name: existing?.name ?? app.name };
  if (adding) {
    const next = nextAccountSlug(app, registered);
    // A first registration keeps the plain app name; later ones carry a label so the accounts can be told apart.
    fields = registered.length
      ? { slug: next.slug, name: options.label?.trim().slice(0, 120) || `${app.name} ${next.number}` }
      : { slug: `app-${app.slug}`, name: options.label?.trim().slice(0, 120) || app.name };
  }
  const config = accountConfig(app, existing, typed, fields);
  let server = existing;
  if (!server) server = await client.mcp.servers.create(config);
  else if (typed || !server.enabled) server = await client.mcp.servers.update({ id: server.id, config });
  // A new account that never got authorized is removed again, so a cancelled attempt leaves nothing half-registered.
  const serverId = server.id;
  let discarded = false;
  const discard = async () => {
    if (!adding || discarded) return;
    discarded = true;
    try {
      await client.mcp.servers.remove({ id: serverId });
    } catch {
      /* The next list shows what is left. */
    }
  };
  // The provider or health check can stay pending even after local cancellation.
  options.signal?.addEventListener("abort", discard, { once: true });
  try {
    if (options.signal?.aborted) {
      await discard();
      return false;
    }
    if (!typed) {
      const result = await authorize(server.id, client, options.signal);
      if (options.signal?.aborted || result === "cancelled") {
        await discard();
        return false;
      }
      if (result === "authorization_not_requested")
        throw new Error("The provider did not complete authorization.");
    }
    const tested = options.signal
      ? await client.mcp.servers.test({ id: server.id }, { signal: options.signal })
      : await client.mcp.servers.test({ id: server.id });
    if (options.signal?.aborted) {
      await discard();
      return false;
    }
    if (tested.health.status !== "ok")
      throw new Error(tested.health.message || "The connection could not be verified.");
  } catch (error) {
    await discard();
    throw error;
  } finally {
    options.signal?.removeEventListener("abort", discard);
  }
  return true;
}

/** Gives one registered account a new label. Its sign-in, key and Mico access are untouched. */
export async function renameBuiltinAccount(app: BuiltinIntegration, client: RpcClient, server: McpServer, label: string): Promise<McpServer> {
  const name = label.trim().slice(0, 120);
  if (!name) throw new Error("An account name is required.");
  return client.mcp.servers.update({ id: server.id, config: accountConfig(app, server, undefined, { slug: server.slug, name }, server.enabled) });
}

/** Removes one registered account: its saved sign-in or key goes with it, and so does any Mico's access to it. */
export async function removeBuiltinAccount(client: RpcClient, server: McpServer): Promise<void> {
  await client.mcp.servers.remove({ id: server.id });
}
