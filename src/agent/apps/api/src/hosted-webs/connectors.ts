import { randomUUID } from "node:crypto";
import type { AdapterContext, ManagedConnectorProvider } from "@mycellios/adapter-kit";
import type { McpConnector } from "@mycellios/adapters";
import {
  type Actor,
  HOSTED_WEB_CONNECTOR_LIMITS,
  type HostedWebCallError,
  type HostedWebCallResult,
  type HostedWebConnectorDescription,
  type HostedWebConnectorGrant,
} from "@mycellios/contracts";
import { type PrismaClient, runAsTenant } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import { bundleConnectorAllowlist } from "./bundle.js";
import { type AppTarget, requireAppCapability } from "./data.js";
import { hostedWebViewerHome, minuteRateLimit } from "./viewer-home.js";

/**
 * `connectors` (specs/hosted-web-platform/spec.md, phase 6). Off unless the operator sets
 * MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED=true. A page may call only tools on its revision's
 * frozen allowlist, only for a viewer the app knows with at least `interact`, and always with
 * that viewer's own connection, never the owner's. Results return to the page as data.
 */
export function hostedWebConnectorsEnabled(env: Record<string, string | undefined>): boolean {
  return env.MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED === "true";
}

export type HostedWebConnectorDeps = {
  available: boolean;
  mcp?: Pick<McpConnector, "callServerTool" | "listServerTools">;
  managed?: (connectorId: string) => ManagedConnectorProvider | undefined;
  /** Test seam for the per-viewer rate limit. */
  now?: () => number;
};

type Refusal = { ok: false; error: HostedWebCallError; message: string };
const refuse = (error: HostedWebCallError, message: string): Refusal => ({
  ok: false,
  error,
  message,
});
/** A clear message per code; the page never sees upstream errors, ids or tokens. */
const MESSAGES: Record<HostedWebCallError, string> = {
  unavailable: "Connectors are not available here.",
  not_allowed: "This app may not call that tool.",
  not_connected: "Connect this service in Mycellios to use it in this app.",
  rate_limited: "Too many calls. Try again in a minute.",
  too_large: "The request or its result is too large.",
  timeout: "The service did not answer in time.",
  failed: "The service could not complete the call.",
  allowance_exhausted: "",
  insufficient_credits: "",
  invalid: "The request is not valid.",
  not_found: "Not found.",
};

/** Bounded JSON size; anything that cannot be serialized counts as too large. */
function jsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? "null", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}
/** Connector payloads become plain JSON: no prototypes, functions or undefined slots. */
function asData(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value ?? null));
}

export function hostedWebConnectorsService(db: PrismaClient, deps: HostedWebConnectorDeps) {
  const limited = minuteRateLimit(HOSTED_WEB_CONNECTOR_LIMITS.callsPerMinute, deps.now);
  const active = new Map<string, number>();

  /**
   * The frozen allowlist when the viewer may use connectors on this exact revision: declared,
   * deployment-enabled, a known viewer with `interact` or more, and in a draft preview only the
   * owner (editors preview without the owner's grants reaching their own connections).
   */
  async function admit(actor: Actor, target: AppTarget): Promise<HostedWebConnectorGrant[] | null> {
    if (!deps.available) return null;
    try {
      return await runAsTenant(actor, async () => {
        const { access, bundle } = await requireAppCapability(
          db,
          actor,
          target,
          "connectors",
          "interact",
        );
        if (!access.identified) return null;
        if (target.preview && access.role !== "owner") return null;
        const allowlist = bundleConnectorAllowlist(bundle);
        return allowlist.length ? allowlist : null;
      });
    } catch (error) {
      if (error instanceof ORPCError && ["FORBIDDEN", "NOT_FOUND"].includes(error.code)) return null;
      throw error;
    }
  }

  const context = (home: { userId: string; spaceId: string }, signal: AbortSignal): AdapterContext => {
    const id = `hosted-web-connector:${randomUUID()}`;
    return { operationId: id, traceId: id, userId: home.userId, spaceId: home.spaceId, signal };
  };

  /** The viewer's own enabled MCP server with this slug, or their connected managed account. */
  async function viewerConnection(actor: Actor, server: string) {
    const home = await hostedWebViewerHome(db, actor);
    if (!home) return null;
    const [kind, slug] = server.split(":") as ["mcp" | "composio", string];
    return runAsTenant(home, async () => {
      if (kind === "mcp") {
        const row = await db.mcpServer.findFirst({
          where: { spaceId: home.spaceId, userId: home.userId, slug, enabled: true },
        });
        return row ? { kind, home, server: row, name: row.name } : null;
      }
      const row = await db.connection.findFirst({
        where: {
          spaceId: home.spaceId,
          userId: home.userId,
          connectorId: kind,
          provider: slug,
          status: "connected",
        },
      });
      return row ? { kind, home, connection: row, name: row.displayName || slug } : null;
    });
  }

  return {
    status: async (actor: Actor, target: AppTarget) => ({
      available: (await admit(actor, target)) !== null,
    }),

    /** What the host's consent prompt lists for one allowlisted server. */
    async describe(
      actor: Actor,
      target: AppTarget & { server: string },
    ): Promise<HostedWebConnectorDescription> {
      const allowlist = await admit(actor, target);
      const grant = allowlist?.find((entry) => entry.server === target.server);
      if (!grant) throw new ORPCError("FORBIDDEN", { message: MESSAGES.not_allowed });
      const found = await viewerConnection(actor, grant.server);
      const hints = new Map<string, boolean | null>();
      if (found?.kind === "mcp" && deps.mcp) {
        try {
          const signal = AbortSignal.timeout(HOSTED_WEB_CONNECTOR_LIMITS.timeoutMs);
          for (const tool of await runAsTenant(found.home, () =>
            deps.mcp!.listServerTools(found.server, context(found.home, signal)),
          ))
            hints.set(tool.name, tool.readOnly);
        } catch {
          // Unknown hints show as "may change data" in the prompt.
        }
      }
      return {
        server: grant.server,
        name: found?.name ?? grant.server.slice(grant.server.indexOf(":") + 1),
        connected: found !== null,
        tools: grant.tools.map((name) => ({ name, readOnly: hints.get(name) ?? null })),
      };
    },

    /**
     * One tool call with the viewer's own connection. Every refusal is a code the page can show;
     * a call that may have run is never retried here.
     */
    async call(
      actor: Actor,
      target: AppTarget & { server: string; tool: string; input: Record<string, unknown> },
    ): Promise<HostedWebCallResult> {
      const allowlist = await admit(actor, target);
      if (!allowlist) return refuse("unavailable", MESSAGES.unavailable);
      const grant = allowlist.find((entry) => entry.server === target.server);
      if (!grant || !grant.tools.includes(target.tool))
        return refuse("not_allowed", MESSAGES.not_allowed);
      if (jsonBytes(target.input) > HOSTED_WEB_CONNECTOR_LIMITS.inputBytes)
        return refuse("too_large", MESSAGES.too_large);
      const key = `${target.id}:${actor.userId}`;
      if ((active.get(key) ?? 0) >= HOSTED_WEB_CONNECTOR_LIMITS.concurrent || !limited(key))
        return refuse("rate_limited", MESSAGES.rate_limited);
      active.set(key, (active.get(key) ?? 0) + 1);
      try {
        const found = await viewerConnection(actor, grant.server);
        if (!found) return refuse("not_connected", MESSAGES.not_connected);
        const signal = AbortSignal.timeout(HOSTED_WEB_CONNECTOR_LIMITS.timeoutMs);
        let result: unknown;
        try {
          result = await runAsTenant(found.home, async () => {
            if (found.kind === "mcp") {
              if (!deps.mcp) throw new Unavailable();
              return deps.mcp.callServerTool(
                found.server,
                context(found.home, signal),
                target.tool,
                target.input,
              );
            }
            const provider = deps.managed?.(found.kind);
            if (!provider) throw new Unavailable();
            const events = provider.execute(
              {
                tool: target.tool,
                args: target.input,
                connectionId: found.connection.id,
                executionId: `hosted-web:${randomUUID()}`,
                route: { connectorId: found.kind, toolName: target.tool },
              },
              {
                ...context(found.home, signal),
                connectedConnections: [
                  {
                    id: found.connection.id,
                    connectorId: found.kind,
                    externalId: found.connection.provider,
                    displayName: found.connection.displayName,
                    providerRef: found.connection.providerRef ?? undefined,
                  },
                ],
                connectedProviders: [found.connection.provider],
              },
            );
            for await (const event of events) {
              if (event.type === "error") throw new Failed();
              if (event.type === "result") return event.data;
            }
            throw new Failed();
          });
        } catch (error) {
          if (error instanceof Unavailable) return refuse("unavailable", MESSAGES.unavailable);
          if (signal.aborted) return refuse("timeout", MESSAGES.timeout);
          return refuse("failed", MESSAGES.failed);
        }
        if ((result as { isError?: unknown } | null)?.isError === true)
          return refuse("failed", MESSAGES.failed);
        if (jsonBytes(result) > HOSTED_WEB_CONNECTOR_LIMITS.outputBytes)
          return refuse("too_large", MESSAGES.too_large);
        return { ok: true, result: asData(result) as never };
      } finally {
        const left = (active.get(key) ?? 1) - 1;
        if (left > 0) active.set(key, left);
        else active.delete(key);
      }
    },
  };
}
class Unavailable extends Error {}
class Failed extends Error {}
