import { McpSession, supportsDailySummary } from "@mycellios/adapters";
import { Prisma } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import type { RouterContext } from "./routes/context.js";

type Owner = { userId: string; spaceId: string };
type Session = { actor: Owner; sessionId?: string };

function owner(context: Session) {
  if (!context.sessionId) throw new ORPCError("UNAUTHORIZED");
  const { userId, spaceId } = context.actor;
  return { userId, spaceId };
}

async function privateRoutine(db: Prisma.TransactionClient, scope: Owner, id: string) {
  const key = `routine:${id}`;
  const routine = await db.routine.findFirst({
    where: {
      ...scope,
      id,
      space: {
        isDefault: true,
        deletingAt: null,
        memberships: { some: { userId: scope.userId, role: "owner" } },
      },
      bot: { ...scope, archivedAt: null },
      createdByTokenId: null,
      createdByTokenName: null,
      webhookEnabled: false,
      githubEnabled: false,
      messageProvider: null,
      watch: { equals: Prisma.DbNull },
      OR: [
        { threadId: null },
        {
          thread: {
            ...scope,
            taskKey: key,
            projectKey: key,
            memberUserId: null,
            botId: null,
            groupId: null,
            externalConversationId: null,
            channelMembers: { none: {} },
            archivedAt: null,
            deleteAfter: null,
          },
        },
      ],
    },
    select: { botId: true, thread: { select: { taskBotId: true } } },
  });
  if (!routine || (routine.thread && routine.thread.taskBotId !== routine.botId))
    throw new ORPCError("NOT_FOUND");
  return { ...scope, routineId: id, botId: routine.botId };
}

function remoteServers(scope: Owner): Prisma.McpServerWhereInput {
  return {
    ...scope,
    enabled: true,
    memoryConnection: null,
    networkId: null,
    transport: { in: ["streamable_http", "sse"] },
    endpoint: { startsWith: "https://" },
    secret: { ...scope, kind: "mcp" },
  };
}

const metadata = {
  id: true,
  name: true,
  transport: true,
  endpoint: true,
  revision: true,
  secretId: true,
} as const;

export function routinePrivateSourceRoutes({ deps, authed, mcpOAuth }: RouterContext) {
  const db = deps.prisma;
  // One unreadable connection must not hide the owner's option to revoke access.
  const connected = async (
    server: { id: string; endpoint: string | null; secretId: string | null },
    scope: Owner,
  ) =>
    Boolean(server.endpoint && server.secretId) &&
    (await mcpOAuth.statusFor(server, scope).catch(() => null)) === "connected";
  return {
    privateSources: authed.routines.privateSources.handler(async ({ context, input }) => {
      const scope = owner(context);
      const binding = await privateRoutine(db, scope, input.routineId);
      const saved = await db.routinePrivateSource.findFirst({
        where: binding,
        select: { serverId: true, serverRevision: true },
      });
      const servers = await db.mcpServer.findMany({
        where: remoteServers(scope),
        select: metadata,
        orderBy: [{ name: "asc" }, { id: "asc" }],
      });
      const sources: { id: string; name: string; revision: number }[] = [];
      let serverId = saved?.serverId ?? null;
      for (const server of servers) {
        if (!(await connected(server, scope))) continue;
        sources.push({ id: server.id, name: server.name, revision: server.revision });
        // An unavailable selection can still be removed. A new login needs fresh consent.
        if (saved?.serverId === server.id && saved.serverRevision !== server.revision)
          serverId = null;
      }
      return { sources, serverId };
    }),
    setPrivateSource: authed.routines.setPrivateSource.handler(async ({ context, input }) => {
      const scope = owner(context);
      const { routineId, serverId } = input;
      await privateRoutine(db, scope, routineId);
      // The broker alone resolves credentials. Never hold database locks during that lookup.
      const server =
        serverId === null
          ? null
          : await db.mcpServer.findFirst({
              where: { ...remoteServers(scope), id: serverId },
              select: metadata,
            });
      if (serverId !== null && (!server || !(await connected(server, scope))))
        throw new ORPCError("NOT_FOUND");

      if (server) {
        if (input.revision !== server.revision || !server.endpoint) throw new ORPCError("CONFLICT");
        const session = new McpSession({ name: "routine-source-check" });
        try {
          const authProvider = await mcpOAuth.providerFor(server, scope);
          if (!authProvider || !(await authProvider.tokens())) throw new ORPCError("FORBIDDEN");
          const signal = AbortSignal.timeout(15000);
          await session.connectRemote({
            url: server.endpoint,
            authProvider,
            signal,
            fallbackToSse: false,
            transport: server.transport === "sse" ? "sse" : "streamable-http",
            allowLegacySse: server.transport === "sse",
          });
          if (!(await supportsDailySummary(session, signal))) throw new ORPCError("BAD_REQUEST");
        } catch {
          throw new ORPCError("BAD_REQUEST", { message: "Daily summary unavailable" });
        } finally {
          await session.close();
        }
      }

      await db.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM routines WHERE id = ${routineId}
          AND "userId" = ${scope.userId} AND "spaceId" = ${scope.spaceId} FOR UPDATE`;
        const binding = await privateRoutine(tx, scope, routineId);
        if (!server) {
          await tx.routinePrivateSource.deleteMany({ where: binding });
          return;
        }
        await tx.$queryRaw`SELECT id FROM mcp_servers WHERE id = ${server.id}
          AND "userId" = ${scope.userId} AND "spaceId" = ${scope.spaceId} FOR SHARE`;
        const current = await tx.mcpServer.findFirst({
          where: {
            ...remoteServers(scope),
            id: server.id,
            revision: server.revision,
            endpoint: server.endpoint,
            // OAuth refresh replaces the secret row without changing the grant revision.
            secretId: { not: null },
          },
          select: { id: true },
        });
        if (!current) throw new ORPCError("CONFLICT");
        const consent = { serverId: server.id, serverRevision: server.revision };
        await tx.routinePrivateSource.upsert({
          where: binding,
          create: { ...binding, ...consent },
          update: { ...consent, createdAt: new Date() },
        });
      });
      return { ok: true as const };
    }),
  };
}
