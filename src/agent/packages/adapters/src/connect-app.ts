import type { AdapterContext, ManagedConnectorProvider } from "@mycellios/adapter-kit";
import type { MessageBlock } from "@mycellios/contracts";
import {
  appConnectCard,
  COMPOSIO_CONNECT_ENDPOINT,
  composioConnectCard,
  isComposioConnectBlock,
  matchAppCatalog,
  matchesAppConnection,
} from "@mycellios/core";
import type { PrismaClient, ThreadEvents } from "@mycellios/db";
import { appendEventInTransaction, createThreadMessageInTransaction } from "@mycellios/db";

const RECENT_MESSAGES = 50;

/** Catalog data is the only source of card content; serialize dedupe with the message write. */
export async function connectApp(
  deps: { prisma: PrismaClient; events: ThreadEvents },
  providers: ManagedConnectorProvider[],
  context: AdapterContext,
  target: { id: string; spaceId: string; threadId: string; botId: string },
  app: unknown,
  effectId: string,
) {
  if (typeof app !== "string" || !app.trim() || app.length > 100) {
    return { error: "Provide an app name or slug of at most 100 characters." };
  }
  const catalog = (
    await Promise.all(
      providers.map(async (provider) => {
        try {
          const query = await provider.catalog(context, app.trim());
          // A provider's text search may not recognize a featured alias such as gcal.
          const entries = matchAppCatalog(query, app) ? query : await provider.catalog(context);
          return entries.filter((entry) => entry.connectorId === provider.describe().id);
        } catch {
          return [];
        }
      }),
    )
  ).flat();
  // An app connected through any provider counts, even if another provider lists it first.
  const entry =
    matchAppCatalog(
      catalog.filter((item) => item.connected),
      app,
    ) ?? matchAppCatalog(catalog, app);
  if (entry?.connected)
    return {
      status: "connected",
      message: "This app is already connected and its tools are available.",
    };
  const prepared = entry
    ? { block: appConnectCard(entry), same: (candidate: MessageBlock) =>
        matchesAppConnection(candidate, entry.connectorId, entry.slug) && candidate.status === "pending" }
    : await composioFallback(deps, target, context, app.trim());
  if ("result" in prepared) return prepared.result;
  const { block, same } = prepared;
  const committed = await deps.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT id FROM threads WHERE id = ${target.threadId} FOR UPDATE`;
    const nonce = `connect-app:${effectId}`;
    const replayed = await tx.message.findFirst({
      where: { threadId: target.threadId, clientNonce: nonce },
      select: { id: true },
    });
    if (replayed) return null;
    // Only recent cards count as already shown; an old one far up the chat should not block a new one.
    const recent = await tx.message.findMany({
      where: { threadId: target.threadId },
      select: { blocks: true },
      orderBy: { createdAt: "desc" },
      take: RECENT_MESSAGES,
    });
    if (recent.some((message) => (message.blocks as MessageBlock[]).some(same))) return null;
    const message = await createThreadMessageInTransaction(tx, {
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      role: "bot",
      blocks: [block],
      clientNonce: nonce,
    });
    const event = await appendEventInTransaction(tx, {
      spaceId: target.spaceId,
      threadId: target.threadId,
      botId: target.botId,
      runId: target.id,
      type: "thread.message.created",
      payload: { messageId: message.id, role: "bot", blocks: [block] },
    });
    return event;
  });
  if (committed)
    await deps.events.notify(
      target.threadId,
      committed.seq,
      committed.firstResponse ? target.id : undefined,
    );
  return {
    status: "pending",
    message: block.kind === "app_connect" && isComposioConnectBlock(block)
      ? committed
        ? "Composio is not connected yet, so a card to connect it was shown. Tell the person in one or two plain sentences that Composio is a single connection that lets you use this app and thousands of others, and that they only need to follow the two steps on the card (copy their key, paste it, press Connect). Then wait: you continue on your own once they connect it, and you then connect the app through Composio and give them its authorization link."
        : "The Composio card is already shown. Wait for the person to connect it."
      : committed
        ? "Connection card shown. Wait for the user to connect the app."
        : "Connection card already shown. Wait for the user to connect the app.",
  };
}

type Prepared =
  | { result: Record<string, unknown> }
  | { block: MessageBlock; same: (candidate: MessageBlock) => boolean };

/** An app no managed provider lists is reached through the person's own Composio account. */
async function composioFallback(
  deps: { prisma: PrismaClient },
  target: { spaceId: string; botId: string },
  context: AdapterContext,
  app: string,
): Promise<Prepared> {
  const servers = await deps.prisma.mcpServer.findMany({
    where: {
      spaceId: target.spaceId,
      userId: context.userId,
      endpoint: COMPOSIO_CONNECT_ENDPOINT,
      enabled: true,
      memoryConnection: null,
    },
    select: {
      id: true,
      name: true,
      transport: true,
      endpoint: true,
      allMicos: true,
      assignments: { where: { botId: target.botId }, select: { allowAllTools: true, allowedTools: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (servers.some(server => {
    const grant = server.assignments[0];
    return grant ? grant.allowAllTools || (Array.isArray(grant.allowedTools) && grant.allowedTools.length > 0) : server.allMicos;
  })) {
    return {
      result: {
        status: "composio_connected",
        message: `Composio is already connected and its tools are available. Use them to connect ${app} (or to do what the person asked with it) and give them the authorization link if it needs one. Do not show another card.`,
      },
    };
  }
  const idle = servers.find(server => server.assignments.length === 0);
  if (!idle && servers.length) return { result: { status: "access_disabled", message: "Access to this connector is disabled for this Mico." } };
  if (idle) {
    return {
      block: {
        kind: "mcp_approval",
        name: idle.name,
        serverId: idle.id,
        transport: idle.transport as "streamable_http",
        endpoint: idle.endpoint,
        needsOAuth: false,
        status: "pending",
      },
      same: (candidate) =>
        candidate.kind === "mcp_approval" &&
        candidate.serverId === idle.id &&
        candidate.status === "pending",
    };
  }
  return {
    block: composioConnectCard(app),
    same: (candidate) => isComposioConnectBlock(candidate) && candidate.status === "pending",
  };
}
