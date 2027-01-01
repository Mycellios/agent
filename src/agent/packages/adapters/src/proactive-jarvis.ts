import { createHash } from "node:crypto";
import { type JarvisSource, MicoOverrides, type ProactiveSetting } from "@mycellios/contracts";
import { type ActionApprovalRule, watchToolRefusal } from "@mycellios/core";
import { listApprovalRules, type Prisma } from "@mycellios/db";
import { z } from "zod";
import type { ReaderDeps } from "./assistance-sources.js";
import type { McpConnector } from "./mcp-connector.js";
import {
  JARVIS_EVENT_LOOKBACK_MS,
  PROACTIVE_EVENT_INTERVAL_MS,
  type ProactiveEventSnapshot,
} from "./proactive-event-state.js";
import { withAbort } from "./web-ssrf.js";

type Owner = { spaceId: string; userId: string; botId: string };
type Db = Prisma.TransactionClient;
export type JarvisDirectory = Partial<Pick<McpConnector, "oauthConnected" | "listServerTools">>;
const tools = {
  jmail: ["jmail_sender_search_threads", "jmail_sender_read_thread"],
  jchat: ["jarvis_chat_incoming"],
} as const;
const digest = (...values: unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");
const path = "/api/v1/mcp/mico";

function personalEndpoint(endpoint: string | null) {
  if (!endpoint || !URL.canParse(endpoint)) return false;
  const url = new URL(endpoint);
  return url.protocol === "https:" && endpoint === url.origin + path;
}

export async function jarvisAccess(db: Db, scope: Owner) {
  const { userId, spaceId, botId } = scope;
  const owner = { userId, spaceId };
  const candidates = await db.mcpServer.findMany({
    where: {
      ...owner,
      enabled: true,
      transport: "streamable_http",
      networkId: null,
      memoryConnection: null,
      endpoint: { endsWith: path },
      secret: { is: { ...owner, kind: "mcp" } },
      space: {
        isDefault: true,
        deletingAt: null,
        memberships: { some: { userId, role: "owner" } },
      },
    },
    include: { assignments: { where: { botId } } },
  });
  const servers = candidates.filter(
    (s) => personalEndpoint(s.endpoint) && s.secretId && (s.assignments.length || s.allMicos),
  );
  const server = servers[0];
  if (servers.length !== 1 || !server) return null;
  const assignment = server.assignments[0];
  if (
    assignment &&
    (assignment.userId !== userId || assignment.spaceId !== spaceId || assignment.botId !== botId)
  )
    return null;
  const rules = (await listApprovalRules(db, owner)) as ActionApprovalRule[];
  const available = (["jmail", "jchat"] as const).filter((source) =>
    tools[source].every((tool) => {
      if (
        assignment &&
        !assignment.allowAllTools &&
        !(Array.isArray(assignment.allowedTools) && assignment.allowedTools.includes(tool))
      )
        return false;
      const full = `mcp__${server.slug}__${tool}`;
      return [full, tool].every((toolName) =>
        ["mcp", server.slug, source, tool.split("_")[0]!].every(
          (connectorKind) =>
            !watchToolRefusal({
              toolName,
              connectorKind,
              readOnly: true,
              rules,
            }),
        ),
      );
    }),
  );
  // A token refresh replaces the secret row. The server revision changes on a
  // new sign-in, disconnect or settings edit and stays stable during refresh.
  const hash = digest(
    userId,
    spaceId,
    botId,
    server.id,
    server.endpoint,
    server.revision,
    server.allMicos,
    assignment?.id,
    assignment?.updatedAt,
    assignment?.allowAllTools,
    assignment?.allowedTools,
  );
  return {
    server,
    available,
    hash,
    pin: { serverId: server.id, revision: server.revision, hash },
  };
}

type Access = NonNullable<Awaited<ReturnType<typeof jarvisAccess>>>;

async function readableSources(
  mcp: JarvisDirectory,
  access: Access,
  scope: Owner,
  signal: AbortSignal,
) {
  if (!mcp.listServerTools || !mcp.oauthConnected) return [];
  const { spaceId, userId, botId } = scope;
  const operationId = `proactive-sources:${botId}`;
  const context = { spaceId, userId, botId, signal, operationId, traceId: operationId };
  if (!(await withAbort(mcp.oauthConnected(access.server, context), signal))) return [];
  const directory = await withAbort(mcp.listServerTools(access.server, context), signal);
  return access.available.filter((source) =>
    tools[source].every((name) => {
      const declarations = directory.filter((tool) => tool.name === name);
      return declarations.length === 1 && declarations[0]?.readOnly === true;
    }),
  );
}

// Never hold the bot row lock across an MCP request. Recheck the connection pin
// under that lock before saving any new selection.
export async function discoverJarvis(
  db: Db,
  scope: Owner,
  mcp?: JarvisDirectory,
  pin?: ProactiveSetting["jarvisGrant"],
) {
  if (!mcp) return null;
  const access = await jarvisAccess(db, scope);
  if (!access || (pin && !matchesPin(access, pin))) return null;
  const available = await readableSources(mcp, access, scope, AbortSignal.timeout(8_000));
  return { ...access, available };
}

export function matchesPin(access: Access, pin: ProactiveSetting["jarvisGrant"]) {
  return (
    pin?.serverId === access.server.id &&
    pin.revision === access.server.revision &&
    pin.hash === access.hash
  );
}

export async function jarvisAccount(
  db: Db,
  scope: Owner & { threadId?: string | null },
  source: JarvisSource,
) {
  const { botId, spaceId, userId } = scope;
  const bot = await db.bot.findFirst({
    where: {
      id: botId,
      spaceId,
      userId,
      archivedAt: null,
      thread: {
        ...(scope.threadId ? { id: scope.threadId } : {}),
        spaceId,
        userId,
        groupId: null,
        memberUserId: null,
        externalConversationId: null,
        archivedAt: null,
        deleteAfter: null,
        channelMembers: { none: {} },
      },
    },
    select: { micoPreferences: true },
  });
  const setting = MicoOverrides.parse(bot?.micoPreferences).proactive;
  if (
    !setting?.enabled ||
    setting.pausedReason ||
    setting.creatingAt ||
    !setting.jarvisSources?.includes(source)
  )
    return null;
  const access = await jarvisAccess(db, scope);
  return access && matchesPin(access, setting.jarvisGrant) && access.available.includes(source)
    ? access
    : null;
}

const id = z.string().trim().min(1).max(500);
const timestamp = z.string().datetime({ offset: true });
const chat = z.object({
  items: z
    .array(
      z.object({
        eventId: id,
        conversationId: id,
        at: timestamp,
        title: z.string(),
        network: id,
        preview: z.string(),
        sender: z.string().optional(),
      }),
    )
    .max(40),
});
const threads = z.object({
  threads: z
    .array(
      z.object({
        threadId: id,
        mailbox: id,
        lastAt: timestamp,
        unread: z.union([z.boolean(), z.number().int().nonnegative()]),
      }),
    )
    .max(40),
});
const detail = z.object({
  threadId: id,
  messages: z
    .array(
      z.object({
        messageId: id,
        mailbox: id,
        sentAt: timestamp,
        seen: z.boolean(),
        sent: z.boolean(),
        text: z.string().nullish(),
        subject: z.string().nullish(),
        from: z.array(z.object({ name: z.string().nullish(), address: id })),
      }),
    )
    .max(500),
});
const envelope = z.object({
  isError: z.literal(false).optional(),
  structuredContent: z.unknown().optional(),
  content: z.unknown().optional(),
});
function payload(raw: unknown) {
  const result = envelope.parse(raw);
  if (result.structuredContent != null) return result.structuredContent;
  const [block] = z
    .tuple([z.object({ type: z.literal("text"), text: z.string().max(2_000_000) })])
    .parse(result.content);
  return JSON.parse(block.text) as unknown;
}

/** Mail may reach the inbox seconds after its sender timestamp. Revisit one
 * polling interval, never reaching behind the initial observation. */
export function jarvisSince(previous: ProactiveEventSnapshot) {
  return new Date(
    Math.max(
      Date.parse(previous.baselineAt ?? previous.checkedAt),
      Date.parse(previous.checkedAt) - PROACTIVE_EVENT_INTERVAL_MS,
    ),
  ).toISOString();
}

export type JarvisItem = {
  key: string;
  updatedAt: number;
  fields?: Record<string, string>;
};
export async function readJarvis(
  deps: ReaderDeps & { prisma: Db },
  scope: Owner & { id: string },
  source: JarvisSource,
  now: Date,
  previous?: ProactiveEventSnapshot,
  review?: { keys: string[]; since?: string },
  consent?: () => Promise<void>,
) {
  const { mcp } = deps;
  if (!mcp?.oauthConnected) throw Error("Missing OAuth connector");
  const signal = AbortSignal.timeout(20_000);
  const { userId, spaceId, botId } = scope;
  const operationId = `look-watch:${scope.id}:${source}:${now.toISOString()}`;
  const context = {
    userId,
    spaceId,
    botId,
    signal,
    operationId,
    traceId: operationId,
  };
  const access = await jarvisAccount(deps.prisma, scope, source);
  if (!access || (review && (previous?.grant !== access.hash || previous.account !== access.hash)))
    throw Error("Inactive grant");
  if (!(await readableSources(mcp, access, scope, signal)).includes(source))
    throw Error("Jarvis read permission missing");
  const { hash } = access;
  const oauthConnected = mcp.oauthConnected.bind(mcp);
  const guard = async () => {
    signal.throwIfAborted();
    await consent?.();
    const current = await jarvisAccount(deps.prisma, scope, source);
    if (current?.hash !== hash || !(await oauthConnected(current.server, context)))
      throw Error("Grant changed");
    signal.throwIfAborted();
    return current.server;
  };
  const call = async (
    name: (typeof tools)[JarvisSource][number],
    args: Record<string, unknown>,
  ) => {
    const server = await guard();
    return payload(await withAbort(mcp.callServerTool(server, context, name, args), signal));
  };
  const start = review ? review.since : previous && jarvisSince(previous);
  const boundary = Math.max(
    now.getTime() - JARVIS_EVENT_LOOKBACK_MS,
    start ? Date.parse(start) : now.getTime() - PROACTIVE_EVENT_INTERVAL_MS,
  );
  const items = new Map<string, JarvisItem>();
  const accepts = (key: string, time: number) =>
    time > boundary &&
    time <= now.getTime() &&
    !items.has(key) &&
    (!review || review.keys.includes(key));
  if (source === "jchat") {
    const { items: events } = chat.parse(
      await call(tools.jchat[0], {
        since: new Date(boundary).toISOString(),
        limit: 40,
      }),
    );
    for (const e of events) {
      const key = digest(source, e.conversationId, e.eventId),
        updatedAt = Date.parse(e.at);
      if (!accepts(key, updatedAt) || !e.preview.trim()) continue;
      items.set(key, {
        key,
        updatedAt,
        fields: {
          source,
          title: e.title.slice(0, 200),
          network: e.network,
          sender: e.sender?.slice(0, 200) ?? "",
          at: e.at,
          preview: e.preview.slice(0, 1000),
        },
      });
    }
  } else {
    const feed = threads.parse(
      await call(tools.jmail[0], {
        view: "inbox",
        q: "is:unread",
        limit: 40,
        offset: 0,
      }),
    );
    let reads = 0;
    for (const row of feed.threads) {
      const updatedAt = Date.parse(row.lastAt),
        key = digest(source, row.mailbox, row.threadId, updatedAt);
      if (!row.unread || !accepts(key, updatedAt)) continue;
      if (!review) {
        items.set(key, { key, updatedAt });
        continue;
      }
      if (++reads > 10) break;
      const thread = detail.parse(await call(tools.jmail[1], { threadId: row.threadId }));
      if (thread.threadId !== row.threadId) continue;
      const latest = thread.messages
        .filter((m) => m.mailbox === row.mailbox)
        .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
      const message = latest[0];
      if (
        !message ||
        message.sent ||
        message.seen ||
        Date.parse(message.sentAt) !== updatedAt ||
        (latest[1] && Date.parse(latest[1].sentAt) === updatedAt) ||
        !message.text?.trim() ||
        !message.from.length
      )
        continue;
      items.set(key, {
        key,
        updatedAt,
        fields: {
          source,
          at: message.sentAt,
          subject: message.subject?.slice(0, 350) ?? "",
          from: message.from
            .map((f) => [f.name, f.address].filter(Boolean).join(" "))
            .join(", ")
            .slice(0, 350),
          text: message.text.trim().slice(0, 2500),
        },
      });
    }
  }
  await guard();
  return { hash: access.hash, items: [...items.values()] };
}
