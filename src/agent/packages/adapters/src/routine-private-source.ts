import type { SecretStore } from "@mycellios/adapter-kit";
import type { PrismaClient } from "@mycellios/db";
import { z } from "zod";
import { McpOAuthBroker } from "./mcp-oauth.js";
import { McpSession } from "./mcp-transport.js";

const tool = "daily_summary_read";

export async function supportsDailySummary(session: McpSession, signal: AbortSignal) {
  const { tools } = await session.listTools({ signal });
  const matches = tools.filter((item) => item.name === tool);
  return (
    matches.length === 1 &&
    matches[0]?.annotations?.readOnlyHint === true &&
    matches[0].annotations.destructiveHint !== true &&
    !matches[0].inputSchema.required?.length
  );
}
const count = z.int().nonnegative();
const summary = z.strictObject({
  at: z.iso.datetime(),
  gaps: z.array(z.enum(["wazuh", "secobserve"])).max(2),
  critical: count,
  high: count.nullable(),
});
const unavailable =
  "The private daily summary is unavailable. Tell the owner and do not reuse older figures.";

export function dailySummaryText(raw: unknown, now = new Date()): string {
  const result = summary.safeParse(raw);
  if (!result.success) return unavailable;
  const { at, gaps, critical, high } = result.data;
  const instant = Date.parse(at);
  if (
    !Number.isFinite(instant) ||
    instant > now.getTime() ||
    !at.startsWith(now.toISOString().slice(0, 10)) ||
    new Set(gaps).size !== gaps.length
  )
    return unavailable;
  return [
    "Use only this UTC day's aggregate. Gaps mean partial coverage. Null means not checked.",
    "Counts are groups, not individual incidents. These figures do not prove remediation.",
    JSON.stringify({ at: new Date(instant).toISOString(), gaps, critical, high }),
  ].join("\n");
}

type Scope = {
  routineId: string;
  spaceId: string;
  botId: string;
  userId: string;
  threadId: string;
  createdAt: Date;
};

async function currentSource(prisma: PrismaClient, scope: Scope) {
  const { routineId, spaceId, botId, userId, threadId } = scope;
  const key = `routine:${routineId}`;
  return prisma.routinePrivateSource.findFirst({
    where: {
      routineId,
      spaceId,
      userId,
      botId,
      space: {
        isDefault: true,
        deletingAt: null,
        memberships: { some: { userId, role: "owner" } },
      },
      bot: { userId, spaceId, archivedAt: null },
      routine: {
        userId,
        spaceId,
        botId,
        threadId,
        createdByTokenId: null,
        createdByTokenName: null,
        thread: {
          botId: null,
          channelMembers: { none: {} },
          taskKey: key,
          projectKey: key,
          taskBotId: botId,
          userId,
          spaceId,
          archivedAt: null,
          deleteAfter: null,
          memberUserId: null,
          groupId: null,
          externalConversationId: null,
        },
      },
    },
    include: {
      routine: {
        select: {
          watch: true,
          active: true,
          webhookEnabled: true,
          githubEnabled: true,
          messageProvider: true,
        },
      },
      server: {
        select: {
          id: true,
          endpoint: true,
          secretId: true,
          revision: true,
          enabled: true,
          transport: true,
          userId: true,
          spaceId: true,
          networkId: true,
          memoryConnection: { select: { id: true } },
        },
      },
    },
  });
}

function scheduledOnly(source: NonNullable<Awaited<ReturnType<typeof currentSource>>>) {
  const r = source.routine;
  return (
    r.active &&
    r.watch === null &&
    !r.webhookEnabled &&
    !r.githubEnabled &&
    r.messageProvider === null
  );
}

// A short-lived session for this one read. No assignment, tool list or raw response enters the agent.
export async function privateRoutineSummary(
  prisma: PrismaClient,
  secrets: SecretStore,
  scope: Scope,
  signal: AbortSignal,
): Promise<string | undefined> {
  const wrap = (text: string) => `<routine_daily_summary>\n${text}\n</routine_daily_summary>`;
  const source = await currentSource(prisma, scope);
  if (!source || source.createdAt > scope.createdAt) return;
  if (!scheduledOnly(source)) return wrap(unavailable);
  const server = source.server;
  if (
    !server.enabled ||
    server.networkId ||
    server.memoryConnection ||
    server.userId !== scope.userId ||
    server.spaceId !== scope.spaceId ||
    server.revision !== source.serverRevision ||
    !server.secretId ||
    !server.endpoint?.startsWith("https://") ||
    !["sse", "streamable_http"].includes(server.transport)
  )
    return wrap(unavailable);

  const stillGranted = async () => {
    const latest = await currentSource(prisma, scope);
    return (
      latest &&
      latest.serverId === source.serverId &&
      latest.createdAt.getTime() === source.createdAt.getTime() &&
      latest.serverRevision === source.serverRevision &&
      latest.server.revision === source.serverRevision &&
      latest.server.enabled &&
      latest.server.endpoint === server.endpoint &&
      // The broker rotates storage IDs on refresh. Reauthorization changes the revision.
      !!latest.server.secretId &&
      latest.server.userId === scope.userId &&
      latest.server.spaceId === scope.spaceId &&
      !latest.server.networkId &&
      !latest.server.memoryConnection &&
      scheduledOnly(latest)
    );
  };
  const session = new McpSession({ name: "routine-daily-summary" });
  try {
    const broker = new McpOAuthBroker(prisma, secrets);
    const actor = { userId: scope.userId, spaceId: scope.spaceId };
    const authProvider = await broker.providerFor(server, actor);
    if (!authProvider || !(await authProvider.tokens()) || !(await stillGranted()))
      return wrap(unavailable);
    const options = { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) };
    await session.connectRemote({
      ...options,
      url: server.endpoint,
      authProvider,
      fallbackToSse: false,
      transport: server.transport === "sse" ? "sse" : "streamable-http",
      allowLegacySse: server.transport === "sse",
    });
    if (!(await supportsDailySummary(session, options.signal)) || !(await stillGranted()))
      return wrap(unavailable);
    const result = await session.callTool(tool, {}, options);
    if (result.isError || !(await stillGranted())) return wrap(unavailable);
    return wrap(dailySummaryText(result.structuredContent));
  } catch {
    signal.throwIfAborted();
    return wrap(unavailable);
  } finally {
    await session.close();
  }
}
