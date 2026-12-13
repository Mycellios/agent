import type { ConnectorTool } from "@mycellios/adapter-kit";
import { deriveMcpSlug } from "@mycellios/core";
import { redactConnectorPayload, sanitizeConnectorError } from "./connector-safety.js";
import { mcpLaunchSecrets } from "./mcp-launch-secrets.js";
import { McpSession } from "./mcp-transport.js";

/**
 * Local stdio MCP servers for Private Micos (specs/private-mico/spec.md). The owner configured
 * each command on this PC; it starts here with the Mico's folder as its working folder, through
 * the same stdio client the cloud uses. Nothing reaches a Mycellios server: the process talks
 * only to Desktop over its own pipes. Launch credentials (sensitive arguments and environment
 * values) are redacted from every error and tool result, as in the cloud connector.
 */

export interface PrivateMcpServerLaunch {
  id: string;
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export const PRIVATE_MCP_STARTUP_TIMEOUT_MS = 30_000;
export const PRIVATE_MCP_MAX_TOOLS = 128;
const RESULT_CHARS = 200_000;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

type Session = Pick<McpSession, "connectStdio" | "listTools" | "callTool" | "close">;

/** Values that must never appear in what the page or the model sees. */
export function privateMcpSecrets(server: Pick<PrivateMcpServerLaunch, "args" | "env">): string[] {
  const values = new Set(mcpLaunchSecrets(server.args));
  for (const [name, value] of Object.entries(server.env)) {
    for (const secret of mcpLaunchSecrets([`${name}=${value}`])) values.add(secret);
    // Every longer environment value counts: it stays in native main and the encrypted store.
    if (value.length >= 8) values.add(value);
  }
  return [...values].filter(Boolean);
}

/** Arguments as the page may show them: credentials replaced, everything else as configured. */
export function visiblePrivateMcpArgs(server: Pick<PrivateMcpServerLaunch, "args" | "env">): string[] {
  const secrets = privateMcpSecrets(server).sort((a, b) => b.length - a.length);
  return server.args.map((arg) => secrets.reduce((value, secret) => value.split(secret).join("[hidden]"), arg));
}

export interface PrivateMcpTools {
  definitions: ConnectorTool[];
  has(name: string): boolean;
  execute(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>;
  /** Names of servers that did not start; their tools are simply absent. */
  failed: string[];
  close(): Promise<void>;
}

/**
 * Starts the enabled servers and lists their tools. A server that does not start is left out
 * (its name is reported, never its output); the others still serve the turn.
 */
export async function connectPrivateMcpServers(
  servers: readonly PrivateMcpServerLaunch[],
  options: { cwd: string; signal?: AbortSignal; startupTimeoutMs?: number; createSession?: (name: string) => Session },
): Promise<PrivateMcpTools> {
  const createSession = options.createSession ?? ((name: string) => new McpSession({ name: `mycellios-private-${name}` }));
  const routes = new Map<string, { session: Session; toolName: string; secrets: string[] }>();
  const sessions: Session[] = [];
  const definitions: ConnectorTool[] = [];
  const failed: string[] = [];
  const slugs = new Set<string>();
  const started = await Promise.all(servers.map(async (server) => {
    const secrets = privateMcpSecrets(server);
    let slug = deriveMcpSlug(server.name).slice(0, 40);
    for (let index = 2; slugs.has(slug); index += 1) slug = `${deriveMcpSlug(server.name).slice(0, 36)}-${index}`;
    slugs.add(slug);
    const session = createSession(slug);
    sessions.push(session);
    try {
      // The owner named this exact command on this PC; it is the only one this session allows.
      await session.connectStdio({
        command: server.command,
        args: server.args,
        env: server.env,
        cwd: options.cwd,
        allowedCommands: [server.command.trim()],
        signal: options.signal,
        timeoutMs: options.startupTimeoutMs ?? PRIVATE_MCP_STARTUP_TIMEOUT_MS,
      });
      const { tools } = await session.listTools({ signal: options.signal });
      return { server, slug, session, secrets, tools };
    } catch {
      await session.close().catch(() => undefined);
      failed.push(server.name);
      return undefined;
    }
  }));
  for (const entry of started) {
    if (!entry) continue;
    for (const tool of entry.tools) {
      const name = `mcp__${entry.slug}__${tool.name}`;
      if (!TOOL_NAME.test(name) || routes.has(name) || definitions.length >= PRIVATE_MCP_MAX_TOOLS) continue;
      routes.set(name, { session: entry.session, toolName: tool.name, secrets: entry.secrets });
      definitions.push({
        name,
        description: sanitizeConnectorError(new Error(`${entry.server.name}: ${tool.description ?? tool.name}`), entry.secrets),
        inputSchema: (tool.inputSchema as Record<string, unknown> | undefined) ?? { type: "object" },
        // Local servers may change things on this PC; nothing marks them read-only.
        readOnly: false,
      });
    }
  }
  return {
    definitions,
    failed,
    has: (name) => routes.has(name),
    async execute(name, args, signal) {
      const route = routes.get(name);
      if (!route) return { error: `${name} is not available to a Private Mico.` };
      try {
        const result = redactConnectorPayload(await route.session.callTool(route.toolName, args, { signal }), route.secrets);
        const text = JSON.stringify(result);
        return text.length > RESULT_CHARS ? { content: `${text.slice(0, RESULT_CHARS)}\n[output truncated]` } : result;
      } catch (error) {
        if (signal.aborted) throw error;
        return { error: sanitizeConnectorError(error, route.secrets) };
      }
    },
    async close() {
      await Promise.all(sessions.map((session) => session.close().catch(() => undefined)));
    },
  };
}
