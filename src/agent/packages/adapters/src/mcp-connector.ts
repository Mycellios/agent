import { projectBrandImage } from "./brand-image.js";
import { centinelaAdvisory, centinelaAdvisoryEndpointSha256 } from "./centinela-review.js";
import { setTimeout as delay } from "node:timers/promises";
import { scriptDeliveryText } from "@mycellios/core";
import { bindGymScope, checkDirectionServer, directionProof, gymBot, gymOrigin, gymRun, gymServerId, gymTools, privateGymAssignment, verifyDelivery, type GymScope } from "./mico-direction-proof.js";
import { hash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  ServerError,
  TemporarilyUnavailableError,
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
  AdapterContext,
  ConnectorCall,
  ConnectorEvent,
  ConnectorProvider,
  ConnectorTool,
  SecretStore,
} from "@mycellios/adapter-kit";
import { SecretStoreUnavailableError } from "@mycellios/adapter-kit";
import type { McpOAuthEnvField, McpToolDescription } from "@mycellios/contracts";
import {
  isLocalMcpHost,
  mcpOAuthEnvReferences,
  resolveMcpOAuthEnv,
  resolveMcpOAuthFileTemplate,
} from "@mycellios/contracts";
import { runAsTenant, type McpServer, type PrismaClient, type ThreadEvents } from "@mycellios/db";
import { containsSecret, redactSecrets } from "@mycellios/core";
import { getLogger } from "@mycellios/logging";
import { sanitizedError } from "@mycellios/logging/monitoring";
import { catalogToolPrefix } from "./approval-effect.js";
import {
  combineSignals,
  redactConnectorPayload,
  sanitizeConnectorError,
  TemporaryMcpFailure,
} from "./connector-safety.js";
import { credentialDigest } from "./credential-digest.js";
import { mcpLaunchSecrets } from "./mcp-launch-secrets.js";
import { appendToolCompletionAudit } from "./executor.js";
import {
  CATALOG_EXECUTE,
  catalogEntries,
  DIRECT_TOOL_LIMIT,
  executeLazyCatalogControl,
  isLazyCatalogControlRoute,
  lazyCatalogTools,
  resolveCatalogCall,
} from "./lazy-tool-catalog.js";
import type { McpOAuthBroker, OAuthMaterial } from "./mcp-oauth.js";
import {
  accessTokenExpiresAt,
  looksLikeSecretValue,
  McpReauthorizationRequiredError,
  oauthMaterialSecrets,
  TOKEN_REFRESH_SKEW_MS,
} from "./mcp-oauth.js";
import type { InstalledMcpBin } from "./mcp-package-installer.js";
import {
  DEFAULT_MCP_INSTALL_TIMEOUT_MS,
  defaultMcpPackagesRoot,
  ensureMcpPackage,
  parseNpxLaunch,
} from "./mcp-package-installer.js";
import type { McpServerHealthUpdate } from "./mcp-server-health.js";
import { recordMcpServerHealth } from "./mcp-server-health.js";
import { isAllowedStdioCommand, McpSession } from "./mcp-transport.js";
import type { RemoteTransportDependencies } from "./remote-mcp.js";

type PrivateGymAssignment = Awaited<ReturnType<typeof privateGymAssignment>>;

type SessionEntry = {
  session: McpSession;
  revision: number;
  material: OAuthMaterial;
  digest?: string;
  ref?: string;
  recordId?: string;
  /** For a process holding a renewable access token: when to replace it. */
  accessTokenExpiresAt?: number;
  /** Private directory holding the process's credential files; removed with the session. */
  credentialDir?: string;
  /** A local process, reaped after {@link McpConnectorOptions.idleMs} without use. */
  stdio: boolean;
  lastUsedAt: number;
  /** Resolved credential values the child may echo in errors or tool output. */
  launchSecrets?: string[];
  /** The server's last tool list on this session, reused by later turns for a while. */
  listed?: { at: number; tools: Awaited<ReturnType<McpSession["listTools"]>>["tools"] };
};
type PendingSession = {
  revision: number;
  promise: Promise<McpSession>;
  invalidated?: boolean;
  ref?: string;
};

export const DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS = 30_000;
export const DEFAULT_MCP_STDIO_IDLE_MS = 15 * 60_000;
/** How long a run waits for one server's tool list before going on without it. */
export const DEFAULT_MCP_DISCOVERY_TIMEOUT_MS = 20_000;
/** A live session's tool list is reused this long instead of asking the server every turn. */
export const DEFAULT_MCP_TOOL_LIST_TTL_MS = 30 * 60_000;
/** After a failed discovery, runs skip the server for this long, doubling up to the max. */
const DISCOVERY_BACKOFF_MS = 30_000;
const DISCOVERY_BACKOFF_MAX_MS = 5 * 60_000;
/** A server that needs new credentials or a new address waits longer: retrying rarely
 * helps, but a failure that was only brief still gets another try. */
const RECONNECT_BACKOFF_MS = 60 * 60_000;

/** A server that did not list its tools within the discovery deadline. */
class McpDiscoveryTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`did not list its tools within ${Math.round(timeoutMs / 1000)}s`);
    this.name = "McpDiscoveryTimeoutError";
  }
}

/** Reject after `timeoutMs` without cancelling `promise`, which may finish in the background. */
function withDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (timeoutMs <= 0) return promise;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new McpDiscoveryTimeoutError(timeoutMs)), timeoutMs);
  });
  // The losing side must not surface as an unhandled rejection.
  promise.catch(() => undefined);
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}
/**
 * A failure the user resolves rather than a bug: `reconnect` needs new credentials or
 * config (each of which bumps the server's revision), including a host name that no
 * longer resolves, such as an expired tunnel; `unreachable` a host that is down. Both are
 * logged as warnings, so they stay out of error reporting.
 */
type ExpectedFailure = "reconnect" | "unreachable";
const UNREACHABLE_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
]);

function expectedFailure(error: unknown, depth = 0): ExpectedFailure | undefined {
  if (depth > 5 || !(error instanceof Error)) return undefined;
  if (error instanceof McpConnectFailure) return error.expected;
  if (error instanceof McpReauthorizationRequiredError || error instanceof UnauthorizedError)
    return "reconnect";
  if (error instanceof StreamableHTTPError && (error.code === 401 || error.code === 403))
    return "reconnect";
  if (error.name === "TimeoutError") return "unreachable";
  if (
    error instanceof StreamableHTTPError &&
    (error.code === 502 || error.code === 503 || error.code === 504)
  )
    return "unreachable";
  // The server's own OAuth endpoint failed or is overloaded; it usually recovers by itself.
  if (error instanceof ServerError || error instanceof TemporarilyUnavailableError)
    return "unreachable";
  const code = (error as { code?: unknown }).code;
  if (code === "ENOTFOUND") return "reconnect";
  if (typeof code === "string" && UNREACHABLE_CODES.has(code)) return "unreachable";
  const inner = error instanceof AggregateError ? error.errors : [error.cause];
  for (const cause of inner) {
    const kind = expectedFailure(cause, depth + 1);
    if (kind) return kind;
  }
  return undefined;
}

function sanitizedMcpFailure(error: unknown, secrets: string[] = []) {
  const message = sanitizeConnectorError(error, secrets);
  return expectedFailure(error) === "unreachable"
    ? new TemporaryMcpFailure(message)
    : new Error(message);
}

/** A redacted connect failure that keeps whether it was expected, which its message loses. */
class McpConnectFailure extends Error {
  constructor(
    message: string,
    readonly expected: ExpectedFailure | undefined,
  ) {
    super(message);
    this.name = "McpConnectFailure";
  }
}

/** Whether a check after `since` (by this or another process) found the server working. */
function recoveredSince(
  server: { healthStatus?: string | null; healthCheckedAt?: Date | null },
  since: number,
): boolean {
  return server.healthStatus === "ok" && (server.healthCheckedAt?.getTime() ?? 0) > since;
}

/** Route name of the stand-in tool for an assigned server whose discovery failed. */
const UNAVAILABLE_TOOL = "__rakazo_unavailable";
/** Skip rewriting an unchanged health observation more often than this. */
const HEALTH_REWRITE_MS = 60_000;

export type McpConnectorOptions = {
  stdioEnabled?: boolean;
  allowedCommands?: string[];
  network?: RemoteTransportDependencies;
  tailnets?: import("./tailscale.js").TailnetService;
  /** Audit sink for failed discovery. Without it the log line stays the only trace. */
  events?: Pick<ThreadEvents, "append">;
  allowPrivateEndpoint?: boolean;
  /** Where `npx` packages are installed; see `defaultMcpPackagesRoot`. */
  packagesDir?: string;
  /** Upper bound for installing an `npx` package. */
  installTimeoutMs?: number;
  /** Upper bound for a stdio process to answer the MCP handshake, after any install. */
  startupTimeoutMs?: number;
  /** Stop a stdio process unused for this long; 0 keeps processes until the connector closes. */
  idleMs?: number;
  /** Parent for private per-process credential directories; defaults to the OS temp directory. */
  credentialTempRoot?: string;
  /** How long a run waits for one server's tool list; 0 waits for the transport's own timeouts. */
  discoveryTimeoutMs?: number;
  /** How long a live session's tool list is reused; absent or 0 asks the server every turn.
   * The API and worker set it through {@link mcpStdioOptionsFromEnv}. */
  toolListTtlMs?: number;
};

function positiveInteger(value: string | undefined, allowZero = false): number | undefined {
  if (!value?.trim()) return undefined;
  const parsed = Number(value);
  return Number.isInteger(parsed) && (allowZero ? parsed >= 0 : parsed > 0) ? parsed : undefined;
}

/** Stdio launch settings shared by the API and worker composition roots. */
export function mcpStdioOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): Pick<
  McpConnectorOptions,
  | "packagesDir"
  | "installTimeoutMs"
  | "startupTimeoutMs"
  | "idleMs"
  | "discoveryTimeoutMs"
  | "toolListTtlMs"
> {
  return {
    packagesDir: defaultMcpPackagesRoot(env),
    installTimeoutMs:
      positiveInteger(env.MCP_STDIO_INSTALL_TIMEOUT_MS) ?? DEFAULT_MCP_INSTALL_TIMEOUT_MS,
    startupTimeoutMs:
      positiveInteger(env.MCP_STDIO_STARTUP_TIMEOUT_MS) ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS,
    idleMs: positiveInteger(env.MCP_STDIO_IDLE_MS, true) ?? DEFAULT_MCP_STDIO_IDLE_MS,
    discoveryTimeoutMs:
      positiveInteger(env.MCP_DISCOVERY_TIMEOUT_MS, true) ?? DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
    toolListTtlMs:
      positiveInteger(env.MCP_TOOL_LIST_TTL_MS, true) ?? DEFAULT_MCP_TOOL_LIST_TTL_MS,
  };
}

/** Stand-in for an assigned server whose tools could not be listed, so the model can say
 * why instead of concluding the server is not assigned. Calling it returns the reason. */
function unavailableTool(server: McpServer, reason: string): ConnectorTool {
  const brief = reason.length > 400 ? `${reason.slice(0, 400)}...` : reason;
  return {
    name: `mcp__${server.slug}__unavailable`,
    description: `The MCP server "${server.name}" is available to you but unavailable right now, so none of its tools can be used. Reason: ${brief}. Tell the user it failed to start rather than saying it is not assigned, and name this server and the reason. Before asking the user for anything, call list_agents: a teammate may have a working connector of the same kind to hand the task to. Calling this tool returns the same error.`,
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    readOnly: true,
    route: {
      connectorId: "mcp",
      resourceId: server.id,
      resourceRevision: server.revision,
      toolName: UNAVAILABLE_TOOL,
      catalogGroup: server.slug,
    },
  };
}

/** Whether the server rejected the request because it no longer knows the session. */
function sessionGone(error: unknown): boolean {
  if (!(error instanceof StreamableHTTPError)) return false;
  return (
    error.code === 404 ||
    (error.code === 400 &&
      /\bBad Request: (?:Server not initialized|No valid session ID(?: provided| or initialization request)?|Mcp-Session-Id header is required)(?="|$)/i.test(
        error.message,
      ))
  );
}

/** Runtime MCP connector. Authorization is re-checked against the bot assignment on every call. */
/**
 * Stale allowlist entries are filtered out below with no error. Discovery already has the
 * live tool list, so compare once and warn when string allowlist names are missing from the
 * server. Non-string JSON values are ignored for both the missing list and the ratio.
 */
export function allowlistDrift(
  allowedTools: unknown,
  offered: Array<{ name: string }>,
): { missing: string[]; offered: number; stringAllowedCount: number } {
  const names = new Set(offered.map((tool) => tool.name));
  const allowed = Array.isArray(allowedTools) ? allowedTools : [];
  const stringAllowed = allowed.filter((name): name is string => typeof name === "string");
  return {
    missing: stringAllowed.filter((name) => !names.has(name)),
    offered: names.size,
    stringAllowedCount: stringAllowed.length,
  };
}

function reportAllowlistDrift(
  assignment: { allowAllTools: boolean; allowedTools: unknown; server: { slug: string } },
  offered: Array<{ name: string }>,
  context: { spaceId: string; botId?: string },
  secrets: string[] = [],
): void {
  if (assignment.allowAllTools) return;
  const drift = allowlistDrift(assignment.allowedTools, offered);
  if (drift.missing.length === 0) return;
  getLogger().warn(
    `mcp allowlist drift on ${assignment.server.slug}: ${drift.missing.length}/${drift.stringAllowedCount} allowed tools are not offered (server offers ${drift.offered})`,
    {
      spaceId: context.spaceId,
      botId: context.botId,
      // Cap the list: the point is to name the drift, not to print an allowlist.
      missing: drift.missing.slice(0, 10).map((name) => redactSecrets(name, secrets)),
    },
  );
}

/** Redact complete credential documents and values a process may quote separately. */
function credentialContentSecrets(content: string): string[] {
  const values = content.length >= 8 ? [content] : [];
  const visit = (value: unknown, key = ""): void => {
    if (typeof value === "string") {
      if (
        value.length >= 8 &&
        (/(secret|token|key|password|private|credential)/i.test(key) ||
          (value.length >= 16 && looksLikeSecretValue(value)))
      )
        values.push(value);
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) visit(child, key);
    }
  };
  try {
    visit(JSON.parse(content));
  } catch {
    for (const line of content.split(/\r?\n/).map((line) => line.trim())) {
      if (line.length >= 16 && looksLikeSecretValue(line)) values.push(line);
    }
  }
  return values;
}

/** Stop the process, then remove the credential files it was launched with. */
async function closeEntry(entry: { session: McpSession; credentialDir?: string }): Promise<void> {
  try {
    await entry.session.close();
  } finally {
    if (entry.credentialDir) await rm(entry.credentialDir, { recursive: true, force: true });
  }
}

// Only accountServers can mark an assignment as inherited. Keep project events
// in the requesting context while opening the connection under its owner.
function connectorSource(
  assignment: { server: McpServer; inherited?: boolean },
  context: AdapterContext,
): AdapterContext {
  return assignment.inherited ? { ...context, spaceId: assignment.server.spaceId } : context;
}

function withSource<T>(source: AdapterContext, context: AdapterContext, work: () => Promise<T>) {
  return source === context ? work() : runAsTenant(source, work);
}

export class McpConnector implements ConnectorProvider {
  private readonly oauthSessions = new WeakMap<McpSession, { endpoint: string; previousId?: string }>();
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly connecting = new Map<string, PendingSession>();
  private readonly probes = new Map<string, Promise<McpServerHealthUpdate>>();
  /** Last discovery failure per session key, returned by the unavailable stand-in tool. */
  private readonly unavailable = new Map<string, string>();
  private readonly healthWrites = new Map<string, { value: string; at: number }>();
  /** Servers whose last discovery failed; runs skip them until `until`, per revision. */
  private readonly discoveryBackoff = new Map<
    string,
    { revision: number; since: number; until: number; delayMs: number; reason: string }
  >();
  /** Session keys whose npx package is being installed right now. */
  private readonly installing = new Set<string>();
  /** Background checks of a reused tool list, one per session key (see refreshListing). */
  private readonly refreshes = new Map<string, Promise<void>>();
  private reaper?: ReturnType<typeof setInterval>;
  private resolvedPackagesRoot?: string;
  private readonly inFlight = new WeakMap<McpSession, number>();
  private readonly expired = new WeakSet<McpSession>();
  // Discovery runs more than once per run: once up front, then again on every lazy
  // catalog access. Each attempt needs its own executionId.
  private discoverySeq = 0;
  private readonly unsubscribe: () => void;
  constructor(
    private readonly prisma: PrismaClient,
    private readonly secrets: SecretStore,
    private readonly options: McpConnectorOptions = {},
    private readonly oauth?: McpOAuthBroker,
  ) {
    this.unsubscribe =
      this.secrets.onChange?.((ref) => {
        for (const [key, entry] of this.sessions)
          if (entry.ref === ref) void this.evict(key).catch(() => undefined);
        for (const entry of this.connecting.values())
          if (entry.ref === ref) entry.invalidated = true;
      }) ?? (() => {});
  }

  describe() {
    return {
      id: "mcp",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { discover: true, oauth: true, secretsBrokered: true },
    };
  }

  async discoverTools(context: AdapterContext): Promise<ConnectorTool[]> {
    const tools = await this.authorizedTools(context);
    if (tools.length <= DIRECT_TOOL_LIMIT) return tools;
    // The catalog wrappers must not be named `mcp_*`: Anthropic rejects Claude Code OAuth
    // requests that carry a tool whose name starts with "mcp_" (single underscore) with a
    // misleading "You're out of extra usage" 400, on every model. Direct MCP tools are
    // `mcp__server__tool` (double underscore) and are accepted; keep the wrappers off "mcp_".
    return lazyCatalogTools(catalogToolPrefix("mcp"), "mcp", "MCP", catalogEntries(tools));
  }

  async resolveCall(
    call: ConnectorCall,
    context: AdapterContext,
  ): Promise<{ call: ConnectorCall; tool: ConnectorTool } | undefined> {
    // Wrappers have no resourceId; real tools always do.
    if (call.route?.resourceId || call.route?.toolName !== CATALOG_EXECUTE) return undefined;
    return resolveCatalogCall(call, catalogEntries(await this.authorizedTools(context)));
  }

  // Resolve the account from live owner memberships on every discovery and call.
  // Never trust a caller-supplied source id or transfer credentials to a project.
  private async accountServers(scope: AdapterContext, serverId?: string): Promise<McpServer[]> {
    const { spaceId, userId, botId } = scope;
    if (!botId || !this.prisma.spaceMember) return [];
    const memberships = await this.prisma.spaceMember.findMany({
      where: { userId, role: "owner", space: { deletingAt: null } },
      select: { spaceId: true, organizationId: true, space: { select: { isDefault: true } } },
    });
    const project = memberships.find(m => m.spaceId === spaceId);
    if (!project || project.space.isDefault) return [];
    const account = memberships.find(m => m.organizationId === project.organizationId && m.space.isDefault);
    if (!account || !await this.prisma.bot.findFirst({
      where: { id: botId, userId, spaceId, archivedAt: null }, select: { id: true },
    })) return [];
    // A local definition (including a disabled or restricted one) takes precedence.
    const local = await this.prisma.mcpServer.findMany({ where: { userId, spaceId }, select: { slug: true } });
    const source = { spaceId: account.spaceId, userId };
    return runAsTenant(source, () => this.prisma.mcpServer.findMany({
      where: {
        ...source, ...(serverId ? { id: serverId } : {}),
        accountWide: true, enabled: true, allMicos: true,
        networkId: null, memoryConnection: null, transport: { in: ["streamable_http", "sse"] },
        slug: { notIn: local.map(row => row.slug) },
      },
      orderBy: { id: "asc" },
    }));
  }

  /**
   * Enabled connectors shared with every Mico (all of their tools), shaped like an assignment.
   * A Mico's own assignment of the same connector wins, so it can still limit that Mico's tools.
   */
  private async sharedConnectors(
    scope: AdapterContext,
    only: { serverId?: string; except?: string[] } = {},
  ): Promise<
    Array<{ serverId: string; server: McpServer; inherited: boolean; allowAllTools: true; allowedTools: [] }>
  > {
    const servers = await this.prisma.mcpServer.findMany({
      where: {
        spaceId: scope.spaceId,
        userId: scope.userId,
        enabled: true,
        allMicos: true,
        // A private-network server also needs its own assignment and network grant.
        networkId: null,
        memoryConnection: null,
        ...(only.serverId
          ? { id: only.serverId }
          : only.except?.length
            ? { id: { notIn: only.except } }
            : {}),
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    const localCount = servers.length;
    if (!only.serverId || servers.length === 0) {
      const inherited = await this.accountServers(scope, only.serverId);
      servers.push(...inherited);
    }
    return servers.map((server, index) => ({
      inherited: index >= localCount,
      serverId: server.id,
      server,
      allowAllTools: true,
      allowedTools: [],
    }));
  }

  private gymRoute() {
    const main = process.env.MYCELLIOS_DIRECTION_SERVER_ID;
    if (!main) return;
    try {
      const id = gymServerId();
      return { id, dedicated: id !== main };
    } catch {
      return { id: null, dedicated: false };
    }
  }

  private validatePrivateOAuth(
    assignment: PrivateGymAssignment | { inherited: boolean },
    current: PrivateGymAssignment | undefined,
    context: AdapterContext,
    session: McpSession,
  ) {
    if (!current || "inherited" in assignment) return false;
    const { server } = assignment;
    const entry = this.sessions.get(this.sessionKey(server, context));
    const oauth = this.oauthSessions.get(session);
    const material = entry?.material;
    if (assignment.id !== current.id || !isDeepStrictEqual(assignment.updatedAt, current.updatedAt) ||
        assignment.allowAllTools !== current.allowAllTools ||
        !isDeepStrictEqual(assignment.allowedTools, current.allowedTools) ||
        server.revision !== current.server.revision || server.endpoint !== current.server.endpoint ||
        entry?.session !== session || entry.revision !== server.revision ||
        !oauth || oauth.endpoint !== server.endpoint || entry.recordId !== current.server.secretId ||
        (server.secretId !== entry.recordId && server.secretId !== oauth.previousId) ||
        material?.secret || Object.keys(material?.headers ?? {}).some(key => key.toLowerCase() === "authorization") ||
        !material?.oauth?.tokens?.access_token?.trim()) return false;
    // Advance only the request's snapshot for receipt polling and session-expiry retries.
    // A different record is valid only across this session's committed broker callback.
    server.secretId = current.server.secretId;
    return true;
  }

  private async authorizedTools(context: AdapterContext): Promise<ConnectorTool[]> {
    if (!context.botId) return [];
    const assigned = await this.prisma.botMcpServer.findMany({
      where: {
        botId: context.botId,
        spaceId: context.spaceId,
        userId: context.userId,
        server: { enabled: true },
      },
      include: { server: true },
    });
    const assignments = [
      ...assigned,
      ...(await this.sharedConnectors(context, { except: assigned.map((row) => row.serverId) })),
    ];
    const discoveryStartedAt = Date.now();
    // Per server, how long its tools took and how they came: reused list (cached), a fresh
    // tools/list (listed), a server in backoff or still installing (skipped), or a failure.
    const serverMarks: string[] = [];
    const gym = this.gymRoute();
    const authorizedAssignments = [];
    for (const assignment of assignments) {
      // Keep the override in the shared-server exclusion list above, but do
      // not open a connection, refresh credentials or list tools for this Mico.
      if (!assignment.allowAllTools &&
          (!Array.isArray(assignment.allowedTools) || assignment.allowedTools.length === 0)) continue;
      if (gym?.dedicated && gym.id && assignment.serverId === gym.id) {
        try {
          authorizedAssignments.push(await privateGymAssignment(this.prisma, context, gym.id));
        } catch { /* Never discover a shared or invalid private assignment. */ }
        continue;
      }
      if (assignment.server.networkId) {
        try {
          if (!this.options.tailnets) continue;
          await this.options.tailnets.authorize(assignment.server.networkId, context, assignment.server);
        } catch { continue; }
      }
      authorizedAssignments.push(assignment);
    }
    const authorizedAt = Date.now();
    const groups = await Promise.all(
      authorizedAssignments.map((assignment) => {
        const source = connectorSource(assignment, context);
        return withSource(source, context, async (): Promise<ConnectorTool[]> => {
          const startedAt = Date.now();
          const mark = (how: string) => {
            serverMarks.push(`${assignment.server.slug}:${Date.now() - startedAt}:${how}`);
          };
          const server = assignment.server;
          const key = this.sessionKey(server, source);
          const live = this.sessions.get(key)?.revision === server.revision;
          // A package still installing finishes in the background; this run goes on without it.
          if (!live && this.installing.has(key)) {
            mark("skipped");
            return [
              unavailableTool(
                server,
                "it is still installing its package; its tools will be available on a later turn",
              ),
            ];
          }
          // A server that just failed is not retried on every turn; a live session, a new
          // revision (the user changed it), or a later successful check recorded by any
          // process (e.g. Test connection in the API) ends the wait early.
          const backoff = this.discoveryBackoff.get(key);
          if (
            !live &&
            backoff?.revision === server.revision &&
            Date.now() < backoff.until &&
            !recoveredSince(server, backoff.since)
          ) {
            mark("skipped");
            return [unavailableTool(server, backoff.reason)];
          }
          let entry: SessionEntry | undefined;
          // Past the deadline this run stops waiting for its own tools/list request only;
          // the session and other calls on it carry on.
          const listing = new AbortController();
          try {
            // A live session keeps its tool list for a while, as the reference app does: no
            // tools/list round trip on every turn. The session is still checked first (revision,
            // credential record and digest, token expiry), so a replaced or relaunched session
            // has no list yet and asks the server again.
            const ttl = this.options.toolListTtlMs ?? 0;
            let reused = false;
            // A list this session already has goes to the run at once. The session checks
            // (credential digest, which reads the secret store) and, past the window, a new
            // tools/list run behind it, so a rotated credential or a changed list reaches the
            // next turn. Running a tool still checks the session before every call.
            const dedicated = gym?.dedicated && gym.id === server.id;
            const recheck = async (session: McpSession) => this.validatePrivateOAuth(assignment,
              await privateGymAssignment(this.prisma, context, server.id).catch(() => undefined), context, session);
            const connected = dedicated ? this.sessions.get(key) : undefined;
            // Discovery may have read its assignment before preparation finished renewing.
            if (connected && connected.recordId !== server.secretId &&
                this.oauthSessions.get(connected.session)?.previousId === server.secretId &&
                !(await recheck(connected.session))) return [];
            const ready = this.reusableListing(key, server, ttl);
            if (ready) {
              entry = ready;
              reused = true;
              this.refreshListing(server, source, key, ttl);
            }
            const listed = ready?.listed ?? await withDeadline(
              this.withSession(server, source, async (session) => {
                entry = this.sessions.get(key);
                const current = entry?.session === session ? entry : undefined;
                if (current?.listed && ttl > 0 && Date.now() - current.listed.at < ttl) {
                  reused = true;
                  return { tools: current.listed.tools };
                }
                const result = await session.listTools({
                  signal: AbortSignal.any([context.signal, listing.signal]),
                });
                if (current && ttl > 0) current.listed = { at: Date.now(), tools: result.tools };
                return result;
              }),
              this.options.discoveryTimeoutMs ?? DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
            );
            if (dedicated && (!entry || !(await recheck(entry.session)))) return [];
            this.discoveryBackoff.delete(key);
            this.unavailable.delete(key);
            mark(reused ? "cached" : "listed");
            if (!reused)
              void this.recordHealth(assignment.server.id, {
                status: "ok",
                message: null,
                toolCount: listed.tools.length,
              });
            const visibleSecrets = [
              ...oauthMaterialSecrets(entry?.material ?? {}),
              ...(entry?.launchSecrets ?? []),
            ];
            reportAllowlistDrift(assignment, listed.tools, context, visibleSecrets);
            return listed.tools
              .filter(
                (tool) =>
                  // Never rewrite schema keywords into redaction strings: that
                  // could create an invalid model tool. Omit a credential-bearing
                  // definition instead, while keeping its server assignment intact.
                  tool.name !== verifyDelivery &&
                  (gymTools.has(tool.name) ? !gym || gym.id === assignment.serverId
                    : !gym?.dedicated || gym.id !== assignment.serverId) &&
                  !containsSecret({ name: tool.name, inputSchema: tool.inputSchema }, visibleSecrets) &&
                  (assignment.allowAllTools ||
                    (assignment.allowedTools as unknown[]).includes(tool.name)),
              )
              .map((tool) => ({
                name: `mcp__${assignment.server.slug}__${tool.name}`,
                description: redactSecrets(tool.description ?? tool.name, visibleSecrets),
                inputSchema: tool.inputSchema as Record<string, unknown>,
                readOnly: tool.annotations?.readOnlyHint,
                route: {
                  connectorId: "mcp",
                  resourceId: assignment.serverId,
                  resourceRevision: assignment.server.revision,
                  toolName: tool.name,
                  catalogGroup: assignment.server.slug,
                },
              }));
          } catch (error) {
            if (error instanceof McpDiscoveryTimeoutError) listing.abort(error);
            // Capture material before eviction so the audited reason stays redacted, the
            // same reason execute() captures it before callTool.
            const material = (entry ?? this.sessions.get(key))?.material;
            const secrets = [
              ...(material ? oauthMaterialSecrets(material) : []),
              ...((entry ?? this.sessions.get(key))?.launchSecrets ?? []),
            ];
            const reason = this.installing.has(key)
              ? "it is still installing its package; its tools will be available on a later turn"
              : sanitizeConnectorError(error, secrets);
            // A single unavailable server must not hide tools from other connectors.
            const expected = expectedFailure(error);
            if (expected)
              getLogger().warn(`mcp discovery failed for server ${assignment.server.slug}`, {
                reason,
              });
            else
              getLogger().error(
                "mcp.discovery.failed",
                sanitizedError(error, (text) => sanitizeConnectorError(new Error(text), secrets)),
                {
                  "connector.id": assignment.server.id,
                },
              );
            await this.evict(key);
            this.unavailable.set(key, reason);
            // A cancelled run says nothing about the server, and an install that outlived the
            // deadline is still on its way.
            if (!context.signal.aborted && !this.installing.has(key)) {
              void this.recordHealth(assignment.server.id, { status: "error", message: reason });
              const delayMs = Math.min(
                (backoff?.revision === server.revision ? backoff.delayMs * 2 : 0) ||
                  DISCOVERY_BACKOFF_MS,
                DISCOVERY_BACKOFF_MAX_MS,
              );
              this.discoveryBackoff.set(key, {
                revision: server.revision,
                since: Date.now(),
                // Reconnecting or editing the server bumps its revision, and Test connection
                // records a recovery, so either ends this wait early.
                until: Date.now() + (expected === "reconnect" ? RECONNECT_BACKOFF_MS : delayMs),
                delayMs,
                reason,
              });
            }
            mark("failed");
            const report = () => this.recordDiscoveryFailure(
              assignment.server.slug,
              error,
              context,
              startedAt,
              secrets,
            );
            await withSource(context, source, report);
            return [unavailableTool(assignment.server, reason)];
          }
        });
      }),
    );
    if (serverMarks.length > 0)
      getLogger().info("mcp.tools_discovered", {
        "mcp.discovery_ms": Date.now() - discoveryStartedAt,
        "mcp.authorize_ms": authorizedAt - discoveryStartedAt,
        "mcp.discovery_servers": serverMarks.join(" "),
      });
    return groups.flat();
  }

  /**
   * Leave a failed discovery where every other tool outcome is already visible, as an
   * `agent.tool.completed` event with `outcome: "error"`. Losing a server's tools is
   * otherwise invisible: the run still ends `completed` and the model simply never sees
   * them. Discovery outside a run (settings, tool pickers) has no thread to attach to, so
   * there the log line stays the only trace.
   */
  private async recordDiscoveryFailure(
    slug: string,
    error: unknown,
    context: AdapterContext,
    startedAt: number,
    secrets: string[],
  ): Promise<void> {
    const events = this.options.events;
    if (!events || !context.runId || !context.botId) return;
    const run = await this.prisma.run
      .findUnique({ where: { id: context.runId }, select: { threadId: true } })
      .catch(() => null);
    if (!run) return;
    await appendToolCompletionAudit(
      { events },
      {
        spaceId: context.spaceId,
        threadId: run.threadId,
        botId: context.botId,
        runId: context.runId,
      },
      {
        name: `mcp__${slug}__discovery`,
        executionId: `mcp-discovery-${slug}-${context.runId}-${this.discoverySeq++}`,
        durationMs: Date.now() - startedAt,
        error,
      },
      secrets,
    );
  }

  private async assignment(context: AdapterContext, serverId: string) {
    if (!context.botId) return;
    return (await this.prisma.botMcpServer.findFirst({
      where: {
        botId: context.botId,
        serverId,
        spaceId: context.spaceId,
        userId: context.userId,
        server: { enabled: true },
      },
      include: { server: true },
    })) ?? (await this.sharedConnectors(context, { serverId }))[0];
  }

  // Dedicated owner turns also require a live OAuth session. A script must
  // first match a Jarvis submission on the same server used for execution.
  async prepareGym(context: AdapterContext): Promise<GymScope | undefined> {
    const run = gymRun(context);
    if (!run) return;
    const { trigger, prompt } = run;
    const gym = this.gymRoute();
    const serverId = gym?.id;
    const text = trigger === "webhook" ? scriptDeliveryText(run.original ?? prompt) : undefined;
    if (!gym || !serverId || context.botId !== gymBot || !context.runId || context.signal.aborted ||
        (!text && trigger !== "user" && trigger !== "follow_up")) return;
    try {
      const assignment = gym.dedicated ? await privateGymAssignment(this.prisma, context, serverId)
        : await this.assignment(context, serverId);
      if (!assignment || ("inherited" in assignment && assignment.inherited)) return;
      const { server, allowedTools, allowAllTools } = assignment;
      if (server.id !== serverId || !server.enabled || server.userId !== context.userId ||
          server.spaceId !== context.spaceId || server.transport !== "streamable_http") return;
      const allowed = [...gymTools].filter(name => allowAllTools || (Array.isArray(allowedTools) && allowedTools.includes(name)));
      if (!allowed.length) return;
      if (gym.dedicated && text && !allowAllTools &&
          (!Array.isArray(allowedTools) || !allowedTools.includes(verifyDelivery))) return;
      checkDirectionServer(server, context);
      const scope: GymScope = { serverId, revision: server.revision, allowed };
      if (!text) {
        if (gym.dedicated && !(await this.withSession(server, context, async session =>
          this.validatePrivateOAuth(assignment, await privateGymAssignment(this.prisma, context, serverId),
            context, session)))) return;
        if ((await gymOrigin(this.prisma, context, "owner"))[0] !== "owner") return;
      } else {
        if (!this.oauth) return;
        for (let attempt = 0; attempt < 3; attempt++) {
          const outcome = await this.withSession(server, context, async session => {
            const entry = this.sessions.get(this.sessionKey(server, context));
            if (entry?.session !== session || !entry.material?.oauth?.tokens?.access_token) return;
            const proof = await directionProof(server, context, verifyDelivery, {}, this.prisma,
              current => this.validatePrivateOAuth(assignment, current, context, session));
            if (proof?.turn?.[0] !== "script") return;
            const [, id, runId, keyDigest, requestDigest] = proof.turn;
            const result = await session.callTool(verifyDelivery, {}, {
              signal: context.signal, directionProof: proof,
            });
            const data = result.structuredContent;
            if (context.signal.aborted || result.isError || !data) return;
            if (data.verified === false && data.pending === true) return "pending" as const;
            if (data.verified !== true || data.pending === true || data.deliveryId !== id || data.runId !== runId ||
                (data.access !== "manage" && data.access !== "read" && data.access !== "propose") ||
                typeof data.canPropose !== "boolean") return;
            return { id, text, keyDigest, requestDigest, access: data.access, canPropose: data.canPropose };
          });
          if (!outcome) return;
          if (outcome !== "pending") {
            scope.allowed = allowed.filter(name => name === "jarvis_jgym_mutate" ? outcome.access === "manage"
              : name !== "jarvis_jgym_propose" || outcome.canPropose);
            if (!scope.allowed.length) return;
            scope.delivery = outcome;
            break;
          }
          if (attempt < 2) await delay(200 * (attempt + 1), undefined, { signal: context.signal });
        }
        if (!scope.delivery) return;
      }
      if (run.clarifications?.length) scope.clarifications = run.clarifications;
      bindGymScope(context, scope);
      return scope;
    } catch {
      // Failure leaves the original untrusted envelope and approval policy intact.
      return;
    }
  }

  async *execute(call: ConnectorCall, context: AdapterContext): AsyncIterable<ConnectorEvent> {
    if (call.route?.connectorId !== "mcp" || call.route.toolName === verifyDelivery) {
      yield { type: "error", message: `MCP route required for ${call.tool}` };
      return;
    }
    if (isLazyCatalogControlRoute(call.route)) {
      try {
        yield* executeLazyCatalogControl(
          call,
          catalogEntries(await this.authorizedTools(context)),
          (resolved) => this.execute(resolved, context),
        );
      } catch (error) {
        yield { type: "error", message: sanitizeConnectorError(error) };
      }
      return;
    }
    if (!call.route.resourceId) {
      yield { type: "error", message: `MCP route required for ${call.tool}` };
      return;
    }
    if (!context.botId) {
      yield { type: "error", message: "MCP tools require a bot context" };
      return;
    }
    const gym = this.gymRoute();
    const dedicated = gym?.dedicated && gym.id === call.route.resourceId;
    const isGym = gymTools.has(call.route.toolName);
    if ((isGym && gym && gym.id !== call.route.resourceId) || (dedicated && !isGym)) {
      yield { type: "error", message: "Direction identity unavailable" };
      return;
    }
    const assignment = dedicated
      ? await privateGymAssignment(this.prisma, context, call.route.resourceId).catch(() => undefined)
      : await this.assignment(context, call.route.resourceId);
    if (isGym && gym && (!assignment || assignment.server.id !== call.route.resourceId ||
        (dedicated && assignment.server.revision !== call.route.resourceRevision))) {
      yield { type: "error", message: "Direction identity unavailable" };
      return;
    }
    const source = assignment ? connectorSource(assignment, context) : context;
    if (assignment && !assignment.allowAllTools &&
        (!Array.isArray(assignment.allowedTools) || assignment.allowedTools.length === 0)) {
      yield { type: "error", message: "MCP tool is not assigned to this bot" };
      return;
    }
    if (assignment && call.route.toolName === UNAVAILABLE_TOOL) {
      const reason =
        this.unavailable.get(this.sessionKey(assignment.server, source)) ??
        "it could not be started";
      yield {
        type: "error",
        message: `MCP server "${assignment.server.name}" is unavailable: ${reason}`,
      };
      return;
    }
    if (
      !assignment ||
      (!assignment.allowAllTools &&
        !(assignment.allowedTools as unknown[]).includes(call.route.toolName))
    ) {
      yield { type: "error", message: "MCP tool is not assigned to this bot" };
      return;
    }
    // Capture material before callTool so a concurrent eviction/replace cannot
    // drop this call's OAuth secrets from model-visible redaction. Recompute via
    // oauthMaterialSecrets(material) so in-place token refresh stays covered.
    let material: OAuthMaterial | undefined;
    let launchSecrets: string[] = [];
    const advisory =
      call.route.toolName === "jarvis_qa_advisory" ? centinelaAdvisory(context) : undefined;
    if (
      advisory &&
      (!advisory.matches(call.args) ||
        "inherited" in assignment ||
        assignment.botId !== context.botId ||
        assignment.userId !== context.userId ||
        assignment.spaceId !== context.spaceId ||
        assignment.server.id !== call.route.resourceId ||
        assignment.server.networkId ||
        assignment.server.accountWide ||
        assignment.server.allMicos ||
        assignment.server.transport !== "streamable_http" ||
        typeof assignment.server.endpoint !== "string" ||
        hash("sha256", assignment.server.endpoint) !== centinelaAdvisoryEndpointSha256)
    ) {
      yield { type: "error", message: advisory.reject().error };
      return;
    }
    const sessionKey = this.sessionKey(assignment.server, source);
    try {
      const toolName = call.route.toolName;
      const invoke = () => this.withSession(assignment.server, source, async (session) => {
        material = this.sessions.get(sessionKey)?.material;
        launchSecrets = this.sessions.get(sessionKey)?.launchSecrets ?? [];
        const proof = await directionProof(assignment.server, context, toolName, call.args, this.prisma,
          current => Boolean(dedicated) && this.validatePrivateOAuth(assignment, current, context, session));
        if (proof?.turn?.[0] === "script" && !material?.oauth?.tokens?.access_token)
          throw new Error("Direction identity unavailable");
        return session.callTool(toolName, call.args, {
          signal: context.signal, ...(proof ? { directionProof: proof } : {}),
        });
      });
      const result = await withSource(source, context, invoke);
      const secrets = [...(material ? oauthMaterialSecrets(material) : []), ...launchSecrets];
      const data = redactConnectorPayload(result, secrets);
      if (advisory) {
        const projected = material?.oauth?.tokens?.access_token
          ? await advisory.accept(call.args, data)
          : advisory.reject();
        if ("error" in projected) yield { type: "error", message: projected.error };
        else yield { type: "result", data: projected };
        return;
      }
      yield { type: "result", data: await projectBrandImage(toolName, data) };
    } catch (error) {
      // A thrown call means the transport or auth broke; drop the session so the next call reconnects.
      const secrets = [...(material ? oauthMaterialSecrets(material) : []), ...launchSecrets];
      await this.evict(sessionKey);
      yield { type: "error", message: advisory ? advisory.reject().error : sanitizeConnectorError(error, secrets) };
    }
  }

  async oauthConnected(server: McpServer, context: AdapterContext): Promise<boolean> {
    return (await this.oauth?.statusFor(server, context)) === "connected";
  }

  /**
   * Call one tool on a server that is not a Mico tool assignment: a personal memory server
   * (specs/mcp-memory). The caller enforces its own grant. Transport, OAuth, private-endpoint
   * checks and credential redaction are the same as for assigned tools. Throws a sanitized
   * error when the transport or authorization fails.
   */
  async callServerTool(
    server: McpServer,
    context: AdapterContext,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    let material: OAuthMaterial | undefined;
    let launchSecrets: string[] = [];
    if (toolName === verifyDelivery) throw new Error("Internal MCP operation");
    const sessionKey = this.sessionKey(server, context);
    const secrets = () => [
      ...(material ? oauthMaterialSecrets(material) : []),
      ...launchSecrets,
    ];
    try {
      const result = await this.withSession(server, context, (session) => {
        material = this.sessions.get(sessionKey)?.material;
        launchSecrets = this.sessions.get(sessionKey)?.launchSecrets ?? [];
        return session.callTool(toolName, args, { signal: context.signal });
      });
      return redactConnectorPayload(result, secrets());
    } catch (error) {
      await this.evict(sessionKey);
      throw sanitizedMcpFailure(error, secrets());
    }
  }

  /**
   * Names and declared read-only hints of one server's tools, for a caller that enforces its own
   * grant (a hosted app's consent prompt, specs/hosted-web-platform phase 6). Same transport,
   * OAuth and private-endpoint checks as callServerTool; tools whose definition carries a
   * credential are left out.
   */
  async listServerTools(
    server: McpServer,
    context: AdapterContext,
  ): Promise<Array<{ name: string; readOnly: boolean | null }>> {
    const sessionKey = this.sessionKey(server, context);
    try {
      const listed = await this.withSession(server, context, (session) =>
        session.listTools({ signal: context.signal }),
      );
      const entry = this.sessions.get(sessionKey);
      const visible = [...oauthMaterialSecrets(entry?.material ?? {}), ...(entry?.launchSecrets ?? [])];
      return listed.tools
        .filter((tool) => tool.name !== verifyDelivery && !containsSecret({ name: tool.name }, visible))
        .map((tool) => ({
          name: tool.name,
          readOnly:
            typeof tool.annotations?.readOnlyHint === "boolean" ? tool.annotations.readOnlyHint : null,
        }));
    } catch (error) {
      await this.evict(sessionKey);
      throw sanitizedMcpFailure(error);
    }
  }

  /**
   * Launch (or reuse) a server once and list its tools, for the settings "Test connection"
   * and the check after a save. A live session in this process is reused; otherwise an
   * isolated session is started and stopped again. Concurrent probes of one server share a
   * result. The outcome is recorded as the server's health and returned.
   */
  probe(
    server: McpServer,
    context: { spaceId: string; userId: string; signal?: AbortSignal },
  ): Promise<McpServerHealthUpdate> {
    const timeoutMs =
      (this.options.installTimeoutMs ?? DEFAULT_MCP_INSTALL_TIMEOUT_MS) +
      (this.options.startupTimeoutMs ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS) +
      30_000;
    const adapterContext: AdapterContext = {
      operationId: `mcp-probe-${server.id}`,
      traceId: `mcp-probe-${server.id}`,
      spaceId: context.spaceId,
      userId: context.userId,
      signal: combineSignals(context.signal, AbortSignal.timeout(timeoutMs)),
    };
    const key = this.sessionKey(server, adapterContext);
    const probeKey = `${key} ${server.revision}`;
    const pending = this.probes.get(probeKey);
    if (pending) return pending;
    const promise = this.runProbe(server, adapterContext, key).finally(() => {
      if (this.probes.get(probeKey) === promise) this.probes.delete(probeKey);
    });
    this.probes.set(probeKey, promise);
    return promise;
  }

  private async runProbe(
    server: McpServer,
    context: AdapterContext,
    key: string,
  ): Promise<McpServerHealthUpdate> {
    let secrets: string[] = [];
    let update: McpServerHealthUpdate;
    // A process this one already runs (or is starting) answers; never launch a second.
    const shared =
      this.sessions.get(key)?.revision === server.revision ||
      this.connecting.get(key)?.revision === server.revision;
    try {
      let listed: Array<{ name: string; inputSchema?: unknown; annotations?: unknown }>;
      if (shared) {
        listed = (
          await this.withSession(server, context, (session) => {
            const material = this.sessions.get(key)?.material;
            secrets = [
              ...(material ? oauthMaterialSecrets(material) : []),
              ...(this.sessions.get(key)?.launchSecrets ?? []),
            ];
            return session.listTools({ signal: context.signal });
          })
        ).tools;
      } else {
        const connected = await this.connectSession(server, context, () => undefined);
        secrets = [...oauthMaterialSecrets(connected.material), ...(connected.launchSecrets ?? [])];
        try {
          listed = (await connected.session.listTools({ signal: context.signal })).tools;
        } finally {
          await closeEntry(connected).catch(() => undefined);
        }
      }
      this.unavailable.delete(key);
      this.discoveryBackoff.delete(key);
      update = {
        status: "ok",
        message: null,
        toolCount: listed.length,
        tools: listed.map((tool) => ({
          name: tool.name,
          inputSchema: tool.inputSchema,
          annotations:
            tool.annotations && typeof tool.annotations === "object"
              ? (tool.annotations as McpToolDescription["annotations"])
              : null,
        })),
      };
    } catch (error) {
      // Like discovery: a shared session that cannot list its tools is dropped.
      if (shared) await this.evict(key).catch(() => undefined);
      update = { status: "error", message: sanitizeConnectorError(error, secrets) };
    }
    await this.recordHealth(server.id, update, { force: true });
    return update;
  }

  /**
   * Persist a health observation without ever failing the caller. Unchanged observations
   * are rewritten at most once a minute, so discovery on every turn is not a write each.
   */
  private async recordHealth(
    serverId: string,
    update: McpServerHealthUpdate,
    options: { force?: boolean } = {},
  ): Promise<void> {
    const value = JSON.stringify([update.status, update.message ?? null, update.toolCount ?? null]);
    const last = this.healthWrites.get(serverId);
    const now = Date.now();
    if (!options.force && last?.value === value && now - last.at < HEALTH_REWRITE_MS) return;
    this.healthWrites.set(serverId, { value, at: now });
    try {
      await recordMcpServerHealth(this.prisma, serverId, update);
    } catch {
      // Health is advisory; the recorder already logs.
    }
  }

  /**
   * The live session's tool list when a run may use it without waiting: same revision and
   * credential record, a token that is not about to be replaced, and a list no older than
   * twice the reuse window (older lists, or none, wait for the server as before).
   */
  private reusableListing(key: string, server: McpServer, ttl: number): SessionEntry | undefined {
    const entry = this.sessions.get(key);
    if (!entry?.listed || ttl <= 0 || entry.revision !== server.revision) return undefined;
    if ((server.secretId ?? undefined) !== entry.recordId) return undefined;
    const now = Date.now();
    if (
      entry.accessTokenExpiresAt !== undefined &&
      now >= entry.accessTokenExpiresAt - TOKEN_REFRESH_SKEW_MS
    )
      return undefined;
    return now - entry.listed.at < ttl * 2 ? entry : undefined;
  }

  /**
   * Check a reused session after its list went to a run: the usual session checks evict a
   * rotated or deleted credential (and connect again), and a list past the reuse window, or
   * missing on a new session, is asked for again. A failure drops the list, so the next run
   * waits for the server and reports it as before.
   */
  private refreshListing(server: McpServer, context: AdapterContext, key: string, ttl: number): void {
    if (this.refreshes.has(key)) return;
    const signal = AbortSignal.timeout(
      this.options.discoveryTimeoutMs || DEFAULT_MCP_DISCOVERY_TIMEOUT_MS,
    );
    const refresh = this.withSession(server, { ...context, signal }, async (session) => {
      const current = this.sessions.get(key);
      if (current?.session !== session) return;
      if (current.listed && Date.now() - current.listed.at < ttl) return;
      const result = await session.listTools({ signal });
      current.listed = { at: Date.now(), tools: result.tools };
      void this.recordHealth(server.id, {
        status: "ok",
        message: null,
        toolCount: result.tools.length,
      });
    })
      .catch(() => {
        const current = this.sessions.get(key);
        if (current) current.listed = undefined;
      })
      .finally(() => {
        if (this.refreshes.get(key) === refresh) this.refreshes.delete(key);
      });
    this.refreshes.set(key, refresh);
  }

  async close(): Promise<void> {
    this.unsubscribe();
    if (this.reaper) clearInterval(this.reaper);
    this.reaper = undefined;
    await Promise.allSettled([...this.probes.values()]);
    await Promise.allSettled([...this.refreshes.values()]);
    await Promise.allSettled([...this.connecting.values()].map(({ promise }) => promise));
    await Promise.all([...this.sessions.values()].map((entry) => closeEntry(entry)));
    this.sessions.clear();
    this.connecting.clear();
  }

  private packagesRoot(): string {
    this.resolvedPackagesRoot ??= this.options.packagesDir ?? defaultMcpPackagesRoot();
    return this.resolvedPackagesRoot;
  }

  private sessionKey(server: McpServer, context: AdapterContext): string {
    // Identity headers are applied once, at connect time, so a session is only
    // valid for the identity it connected as. The key has to carry that identity.
    return `${server.id} ${context.spaceId} ${context.userId}${server.networkId ? ` ${context.botId ?? "probe"}` : ""}`;
  }

  /** Stop stdio processes nobody used for `idleMs`. Returns how many were stopped. */
  async reapIdle(now = Date.now()): Promise<number> {
    const idleMs = this.options.idleMs ?? DEFAULT_MCP_STDIO_IDLE_MS;
    if (idleMs <= 0) return 0;
    const idle = [...this.sessions].filter(
      ([, entry]) =>
        entry.stdio &&
        (this.inFlight.get(entry.session) ?? 0) === 0 &&
        now - entry.lastUsedAt >= idleMs,
    );
    for (const [key, entry] of idle) {
      if (
        this.sessions.get(key) === entry &&
        (this.inFlight.get(entry.session) ?? 0) === 0 &&
        now - entry.lastUsedAt >= idleMs
      )
        await this.evict(key).catch(() => undefined);
    }
    return idle.length;
  }

  private startReaper(): void {
    const idleMs = this.options.idleMs ?? DEFAULT_MCP_STDIO_IDLE_MS;
    if (this.reaper || idleMs <= 0) return;
    this.reaper = setInterval(
      () => void this.reapIdle().catch(() => undefined),
      Math.max(1_000, Math.min(idleMs / 2, 60_000)),
    );
    this.reaper.unref?.();
  }

  /**
   * Stop reusing a session. A session other calls are still using is closed by the last of
   * them (see withSession), so one failure never cuts off another bot's running call.
   */
  private async evict(sessionKey: string): Promise<void> {
    const entry = this.sessions.get(sessionKey);
    if (!entry) return;
    this.sessions.delete(sessionKey);
    if ((this.inFlight.get(entry.session) ?? 0) > 0) {
      this.expired.add(entry.session);
      return;
    }
    await closeEntry(entry);
  }

  /**
   * Streamable HTTP servers answer 404 for a session they expired or lost on restart; many
   * (including the SDK's own "Server not initialized") answer 400 naming the session instead.
   * The request never ran there, so it is sent once more on a fresh session instead of failing.
   * While `use` runs, the session counts as active so the idle reaper leaves it alone.
   */
  private async withSession<T>(
    server: McpServer,
    context: AdapterContext,
    use: (session: McpSession) => Promise<T>,
  ): Promise<T> {
    if (server.networkId) await this.options.tailnets?.authorize(server.networkId, context, server);
    if (server.networkId && !this.options.tailnets) throw new Error("Tailscale is unavailable");
    const sessionKey = this.sessionKey(server, context);
    for (let attempt = 0; ; attempt += 1) {
      const session = await this.sessionFor(server, context);
      this.inFlight.set(session, (this.inFlight.get(session) ?? 0) + 1);
      // A session in use is never reaped as idle.
      const entry = this.sessions.get(sessionKey);
      const tracked = entry?.session === session ? entry : undefined;
      try {
        return await use(session);
      } catch (error) {
        if (attempt !== 0 || !sessionGone(error)) throw error;
        // Stop reusing the expired session immediately, but let its other requests
        // receive their own responses before closing the shared SDK client.
        if (this.sessions.get(sessionKey)?.session === session) this.sessions.delete(sessionKey);
        this.expired.add(session);
      } finally {
        if (tracked) {
          tracked.lastUsedAt = Date.now();
        }
        const remaining = (this.inFlight.get(session) ?? 1) - 1;
        this.inFlight.set(session, remaining);
        if (remaining === 0 && this.expired.has(session))
          await closeEntry({ session, credentialDir: entry?.credentialDir });
      }
    }
  }

  private async sessionFor(server: McpServer, context: AdapterContext): Promise<McpSession> {
    const sessionKey = this.sessionKey(server, context);
    const existing = this.sessions.get(sessionKey);
    if (existing && existing.revision === server.revision) {
      existing.lastUsedAt = Date.now();
      // A stdio process reads its access token once at launch; relaunch it before the
      // token lapses so it starts with the renewed one.
      if (
        existing.accessTokenExpiresAt !== undefined &&
        Date.now() >= existing.accessTokenExpiresAt - TOKEN_REFRESH_SKEW_MS &&
        (this.inFlight.get(existing.session) ?? 0) === 0
      )
        await this.evict(sessionKey);
      // Every credential write stores a new record without bumping the revision, so a
      // different record means another process (an API or worker) changed the grant.
      else if ((server.secretId ?? undefined) !== existing.recordId) await this.evict(sessionKey);
      else if (existing.ref && server.secretId) {
        try {
          const plaintext = await this.secrets.load(existing.ref, {
            recordId: existing.recordId ?? server.secretId,
            signal: context.signal,
          });
          if (credentialDigest(plaintext) !== existing.digest) await this.evict(sessionKey);
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof SecretStoreUnavailableError)) {
            await this.evict(sessionKey);
            throw error;
          }
          // Keep live sessions usable during a store outage. Never log the error:
          // provider errors can contain credential values or private response data.
          getLogger().warn("MCP secret revalidation failed; retaining the live session");
        }
      }
      // A fresh read can detect rotation and synchronously evict this entry.
      if (this.sessions.get(sessionKey) === existing) return existing.session;
      return this.sessionFor(server, context);
    }
    const pending = this.connecting.get(sessionKey);
    if (pending?.revision === server.revision) return pending.promise;
    if (pending) {
      await pending.promise.catch(() => undefined);
      await this.evict(sessionKey);
      return this.sessionFor(server, context);
    }
    if (existing) await this.evict(sessionKey);

    let connected: SessionEntry | undefined;
    const promise = this.connectSession(server, context, (ref, recordId, digest) => {
      const entry = this.connecting.get(sessionKey);
      if (entry?.promise === promise) entry.ref = ref;
      const live = this.sessions.get(sessionKey);
      if (live && live === connected) {
        live.ref = ref;
        live.recordId = recordId;
        live.digest = digest;
      }
    }).then(
      async ({
        session,
        material,
        ref,
        digest,
        recordId,
        accessTokenExpiresAt,
        credentialDir,
        launchSecrets,
      }) => {
        if (this.connecting.get(sessionKey)?.invalidated) {
          await closeEntry({ session, credentialDir });
          throw new Error("Secret changed during MCP connection; retry");
        }
        connected = {
          session,
          revision: server.revision,
          material,
          ref,
          digest,
          recordId,
          accessTokenExpiresAt,
          credentialDir,
          stdio: server.transport === "stdio",
          lastUsedAt: Date.now(),
          launchSecrets,
        };
        this.sessions.set(sessionKey, connected);
        if (connected.stdio) this.startReaper();
        return session;
      },
    );
    this.connecting.set(sessionKey, { revision: server.revision, promise });
    try {
      return await promise;
    } finally {
      if (this.connecting.get(sessionKey)?.promise === promise) this.connecting.delete(sessionKey);
    }
  }

  private async connectSession(
    server: McpServer,
    context: AdapterContext,
    onRef: (ref: string, recordId: string, digest?: string) => void,
  ): Promise<{
    session: McpSession;
    material: OAuthMaterial;
    ref?: string;
    digest?: string;
    recordId?: string;
    accessTokenExpiresAt?: number;
    credentialDir?: string;
    launchSecrets?: string[];
  }> {
    const session = new McpSession({ name: `rakazo-${server.slug}` });
    if (server.networkId && !this.options.tailnets) throw new Error("Tailscale is unavailable");
    if (server.networkId) await this.options.tailnets!.authorize(server.networkId, context, server);
    let credentialDir: string | undefined;
    const launchSecrets = mcpLaunchSecrets(server.args);
    // Hoisted so a throw after the secret is decoded can still hand the material out.
    let material: OAuthMaterial | undefined;
    // What the process was handed; its stderr can echo any of it.
    try {
      const secret = server.secretId
        ? await this.prisma.secret.findFirst({
            where: {
              id: server.secretId,
              spaceId: context.spaceId,
              userId: context.userId,
            },
          })
        : null;
      let ref = secret?.ciphertext;
      let recordId = secret?.id;
      if (secret) onRef(secret.ciphertext, secret.id);
      const plaintext = secret
        ? await this.secrets.load(secret.ciphertext, {
            recordId: secret.id,
            signal: context.signal,
          })
        : undefined;
      let digest = plaintext === undefined ? undefined : credentialDigest(plaintext);
      material = plaintext === undefined ? {} : (JSON.parse(plaintext) as OAuthMaterial);
      const loaded = { material, ...(secret ? { secretId: secret.id } : {}) };
      const args = Array.isArray(server.args) ? server.args.map(String) : [];
      const env = { ...(material.env ?? {}) };
      const onPersisted = (record: { id: string; ref: string; material: OAuthMaterial }) => {
        const oauth = this.oauthSessions.get(session);
        if (oauth && recordId !== undefined && recordId !== record.id) oauth.previousId = recordId;
        ref = record.ref;
        recordId = record.id;
        digest = credentialDigest(JSON.stringify(record.material));
        onRef(ref, recordId, digest);
      };
      let accessTokenExpiresAtMs: number | undefined;
      if (server.transport === "stdio") {
        if (!this.options.stdioEnabled) throw new Error("MCP stdio is disabled");
        const command = String(server.command ?? "");
        const allowedCommands = this.options.allowedCommands ?? [];
        // The allowlist names the configured launcher (`npx`), checked before any install.
        if (!isAllowedStdioCommand(command, allowedCommands))
          throw new Error("MCP stdio command is not in the configured allowlist");
        const npx = parseNpxLaunch(command, args);
        let installedBin: InstalledMcpBin | undefined;
        if (npx) {
          // Install outside the startup timeout, once per package, into the shared volume.
          // npm sees the server's literal settings (e.g. NPM_CONFIG_*), never a grant.
          const installEnv = Object.fromEntries(
            Object.entries(env).filter(
              ([, value]) => mcpOAuthEnvReferences(value).fields.length === 0,
            ),
          );
          const installKey = this.sessionKey(server, context);
          let installHealth: { value: string; at: number } | undefined;
          try {
            installedBin = await ensureMcpPackage(npx.spec, {
              root: this.packagesRoot(),
              binName: npx.binName,
              timeoutMs: this.options.installTimeoutMs,
              signal: context.signal,
              env: installEnv,
              onSettled: async () => {
                if (installHealth && this.healthWrites.get(server.id) === installHealth)
                  await this.recordHealth(
                    server.id,
                    { status: "unknown", message: null },
                    { force: true },
                  );
              },
              onInstall: () => {
                this.installing.add(installKey);
                const installing = { status: "installing", message: null } as const;
                void this.recordHealth(server.id, installing, { force: true });
                installHealth = this.healthWrites.get(server.id);
              },
            });
          } finally {
            this.installing.delete(installKey);
          }
        }
        let launchEnv = env;
        const files = material.files ?? {};
        const references = [...Object.values(env), ...Object.values(files)].map(
          (value) => mcpOAuthEnvReferences(value).fields,
        );
        let values: Partial<Record<McpOAuthEnvField, string>> = {};
        if (references.some((fields) => fields.length > 0)) {
          // The host holds the OAuth grant; the process only sees the values it asks for.
          const provider = await this.oauth?.providerFor(server, context, loaded, onPersisted);
          const tokens = await provider?.tokens();
          const expiresAt = accessTokenExpiresAt(material.oauth);
          if (!tokens || (expiresAt !== undefined && Date.now() >= expiresAt))
            throw new McpReauthorizationRequiredError(server.id);
          values = {
            access_token: tokens.access_token,
            refresh_token: tokens.refresh_token,
            client_id: material.oauthClient?.client_id,
            client_secret: material.oauthClient?.client_secret,
            expires_at: expiresAt === undefined ? undefined : String(expiresAt),
            scope: tokens.scope ?? material.oauthClient?.scope,
            token_type: tokens.token_type,
          };
          launchEnv = resolveMcpOAuthEnv(env, values);
          if (
            tokens.refresh_token &&
            references.some(
              (fields) => fields.includes("access_token") || fields.includes("expires_at"),
            )
          )
            accessTokenExpiresAtMs = expiresAt;
        }
        const resolvedFiles = Object.entries(files).map(
          ([key, template]) => [key, resolveMcpOAuthFileTemplate(template, values, key)] as const,
        );
        for (const [key, template] of Object.entries(env)) {
          const value = launchEnv[key];
          if (mcpOAuthEnvReferences(template).fields.length > 0 && value && value.length >= 8)
            launchSecrets.push(value);
        }
        for (const [key, content] of resolvedFiles) {
          if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error("Invalid MCP credential file name");
          launchSecrets.push(...credentialContentSecrets(content));
        }
        if (resolvedFiles.length > 0) {
          // One private directory per launched process. A file path replaces an env value of
          // the same name; the API rejects such overlaps, so this is only a safe fallback.
          credentialDir = await mkdtemp(
            join(this.options.credentialTempRoot ?? tmpdir(), "rakazo-mcp-"),
          );
          const dir = credentialDir;
          const previousOnClose = session.client.onclose;
          session.client.onclose = () => {
            try {
              previousOnClose?.();
            } finally {
              void rm(dir, { recursive: true, force: true }).catch(() => undefined);
            }
          };
          launchEnv = { ...launchEnv };
          for (const [key, content] of resolvedFiles) {
            const path = join(credentialDir, key);
            await writeFile(path, content, { mode: 0o600 });
            launchEnv[key] = path;
          }
        }
        await session.connectStdio({
          command,
          args: npx ? npx.binArgs : args,
          installedBin,
          env: launchEnv,
          allowedCommands,
          signal: context.signal,
          timeoutMs: this.options.startupTimeoutMs ?? DEFAULT_MCP_STDIO_STARTUP_TIMEOUT_MS,
        });
      } else {
        if (!server.endpoint) throw new Error("MCP endpoint is required");
        const endpoint = new URL(server.endpoint);
        const localHttp = endpoint.protocol === "http:" && isLocalMcpHost(endpoint.hostname);
        const allowPrivateEndpoint = Boolean(server.networkId) ||
          (this.options.allowPrivateEndpoint === true && (server.id === process.env.MYCELLIOS_DIRECTION_SERVER_ID || this.gymRoute()?.id !== server.id));
        const network = server.networkId
          ? await this.options.tailnets!.transport(server.networkId, context, server)
          : this.options.network;
        const authProvider =
          !localHttp && this.oauth
            ? await this.oauth.providerFor(server, context, loaded, onPersisted)
            : undefined;
        if (authProvider && !allowPrivateEndpoint && server.transport === "streamable_http")
          this.oauthSessions.set(session, { endpoint: server.endpoint });
        const staticToken = material.secret
          ? material.secret.startsWith("Bearer ")
            ? material.secret
            : `Bearer ${material.secret}`
          : undefined;
        const headers = {
          ...(material.headers ?? {}),
          ...(staticToken ? { Authorization: staticToken } : {}),
        };
        await session.connectRemote({
          url: server.endpoint,
          urlPolicy: {
            allowHttpLocalhost: localHttp,
            allowLocalHttpCredentials: localHttp,
            allowPrivateEndpoint,
          },
          transport: server.transport === "sse" ? "sse" : "streamable-http",
          allowLegacySse: server.transport === "sse",
          headerPolicy: { headers },
          fallbackToSse: false,
          authProvider,
          network,
          signal: context.signal,
        });
      }
      return {
        session,
        material,
        ref,
        digest,
        recordId,
        accessTokenExpiresAt: accessTokenExpiresAtMs,
        credentialDir,
        launchSecrets,
      };
    } catch (error) {
      await closeEntry({ session, credentialDir }).catch(() => undefined);
      // Redact here, while the material is still in hand. This one rejection is handed
      // to every caller waiting on the same pending connect, and none of them can see
      // the secrets: the session never reached `sessions`. Sanitizing per caller would
      // cover only whoever looked first.
      if (!material) throw error;
      if (error instanceof McpReauthorizationRequiredError) throw error;
      throw new McpConnectFailure(
        sanitizeConnectorError(error, [...oauthMaterialSecrets(material), ...launchSecrets]),
        expectedFailure(error),
      );
    }
  }
}
