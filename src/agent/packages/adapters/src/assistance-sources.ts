import { randomUUID } from "node:crypto";
import type { ConnectorProvider } from "@mycellios/adapter-kit";
import {
  type ActionApprovalRule,
  COMPOSIO_CONNECT_ENDPOINT,
  connectorKindFromToolName,
  watchToolRefusal,
} from "@mycellios/core";
import { listApprovalRules, type McpServer } from "@mycellios/db";
import { z } from "zod";
import { type Db, fingerprint, type Owner } from "./assistance-store.js";
import { connectedContext } from "./connection-context.js";
import type { McpConnector } from "./mcp-connector.js";
import { sharedComposioEnabled } from "./shared-composio.js";
import { withAbort } from "./web-ssrf.js";

export type ReaderDeps = {
  connector?: Pick<ConnectorProvider, "execute">;
  mcp?: Pick<McpConnector, "callServerTool"> & Partial<Pick<McpConnector, "oauthConnected" | "listServerTools">>;
};
export type Account = {
  id: string;
  provider: string;
  connectorId: string;
  providerRef: string | null;
  displayName: string;
  server?: McpServer;
};
const search = "COMPOSIO_SEARCH_TOOLS",
  execute = "COMPOSIO_MULTI_EXECUTE_TOOL";
export async function accounts(db: Db, owner: Owner, botId: string) {
  const direct = sharedComposioEnabled(process.env)
    ? await db.connection.findMany({
        where: {
          ...owner,
          status: "connected",
          connectorId: "composio",
          provider: { in: ["gmail", "github"], mode: "insensitive" },
        },
        select: {
          id: true,
          provider: true,
          connectorId: true,
          providerRef: true,
          displayName: true,
          updatedAt: true,
        },
      })
    : [];
  const personal = await personalAccounts(db, owner, botId, ["gmail", "github"]);
  const candidates = [
    ...direct.filter((d) => /^ca_[\w-]{1,120}$/.test(d.providerRef ?? "")),
    ...personal,
  ];
  if (!candidates.length) return candidates;
  const rules = (await listApprovalRules(db, owner)) as ActionApprovalRule[];
  return candidates.filter((row) => {
    const provider = row.provider.toLowerCase();
    const tools: string[] = operations.filter((tool) =>
      tool.startsWith(provider.toUpperCase() + "_"),
    );
    if (!row.providerRef) tools.push(search, execute);
    return tools.every(
      (toolName) =>
        !watchToolRefusal({
          toolName,
          connectorKind: connectorKindFromToolName(toolName, [provider]),
          readOnly: true,
          rules,
        }),
    );
  });
}
export async function personalAccounts(
  db: Db,
  owner: Owner,
  botId: string,
  providers: readonly string[],
) {
  const servers = await db.mcpServer.findMany({
    where: {
      ...owner,
      endpoint: COMPOSIO_CONNECT_ENDPOINT,
      transport: "streamable_http",
      enabled: true,
      secret: { is: owner },
      memoryConnection: null,
      networkId: null,
    },
    include: { assignments: { where: { botId, ...owner } } },
  });
  return servers.flatMap((server) => {
    const grant = server.assignments[0];
    if (
      grant
        ? !grant.allowAllTools &&
          ![search, execute].every(
            (t) => Array.isArray(grant.allowedTools) && grant.allowedTools.includes(t),
          )
        : !server.allMicos
    )
      return [];
    return providers.map((provider) => ({
      id: `personal:${provider}:${server.id}`,
      displayName: server.name,
      provider,
      connectorId: "composio-connect",
      server,
      providerRef: null,
      updatedAt: fingerprint([server.revision, server.secretId, grant?.updatedAt, server.allMicos]),
    }));
  });
}
export type Connected = Awaited<ReturnType<typeof accounts>>[number];
export const versionOf = (a: Account & { updatedAt: Date | string }) =>
  fingerprint([a.id, a.providerRef, a.updatedAt]);
const operations = [
  "GMAIL_FETCH_EMAILS",
  "GOOGLECALENDAR_EVENTS_LIST",
  "OUTLOOK_LIST_MESSAGES",
  "OUTLOOK_LIST_EVENTS",
  "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
  "GITHUB_GET_A_PULL_REQUEST",
  "GITHUB_LIST_CHECK_SUITES_FOR_A_GIT_REFERENCE",
] as const;
type Tool = (typeof operations)[number];
export type Read = (tool: Tool, args: Record<string, unknown>) => Promise<unknown>;

// Only inspect the selected app's connection metadata. The content reader
// returned by discovery must never run as part of the owner's setup action.
export async function activeAccountId(
  mcp: NonNullable<ReaderDeps["mcp"]>,
  row: Account,
  owner: Owner & { botId: string },
) {
  if (!row.server || row.providerRef || !["gmail", "github"].includes(row.provider))
    throw Error("Personal source required");
  const signal = AbortSignal.timeout(15_000);
  const operationId = randomUUID();
  const { accountId } = await withAbort(
    discoverPersonalAccount(
      mcp,
      row.server,
      { ...owner, ...connectedContext([row]), signal, operationId, traceId: operationId },
      row.provider === "gmail" ? "GMAIL_FETCH_EMAILS" : "GITHUB_GET_A_PULL_REQUEST",
      row.provider,
    ),
    signal,
  );
  return z
    .string()
    .regex(/^ca_[\w-]{1,120}$/)
    .parse(accountId);
}
function payload(raw: unknown) {
  const response = z
    .object({
      isError: z.literal(false).optional(),
      structuredContent: z.unknown().optional(),
      content: z
        .array(z.object({ type: z.literal("text"), text: z.string().max(1500000) }))
        .length(1)
        .optional(),
    })
    .parse(raw);
  return z
    .object({
      successful: z.literal(true).optional(),
      error: z.null().optional(),
      data: z.unknown(),
    })
    .parse(response.structuredContent ?? JSON.parse(response.content![0]!.text)).data;
}
export function reader(
  deps: ReaderDeps,
  box: Account,
  owner: Owner & { botId: string },
  guard?: () => Promise<void>,
  deadline = Date.now() + 90_000,
): Read {
  return async (tool, args) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw Error("Source deadline reached");
    const signal = AbortSignal.timeout(Math.min(30_000, remaining));
    await guard?.();
    signal.throwIfAborted();
    const operationId = randomUUID(),
      context = { ...owner, ...connectedContext([box]), signal, operationId, traceId: operationId };
    const app = box.provider.toLowerCase();
    if (!operations.includes(tool) || !box.providerRef || !tool.startsWith(`${app.toUpperCase()}_`))
      throw Error("Wrong source");
    if (box.server && deps.mcp && box.connectorId === "composio-connect") {
      const { read, accountId } = await discoverPersonalAccount(
        deps.mcp,
        box.server,
        context,
        tool,
        app,
      );
      if (accountId !== box.providerRef) throw Error("Account changed");
      await guard?.();
      signal.throwIfAborted();
      return read(args);
    }
    if (box.connectorId === "composio" && deps.connector)
      for await (const event of deps.connector.execute(
        {
          tool,
          args,
          executionId: operationId,
          connectionId: box.id,
          route: { connectorId: "composio", toolName: tool },
        },
        context,
      )) {
        if (event.type === "error") break;
        if (event.type === "result") return event.data;
      }
    throw Error("Read unavailable");
  };
}

export async function discoverPersonalAccounts(
  mcp: NonNullable<ReaderDeps["mcp"]>,
  server: McpServer,
  context: import("@mycellios/adapter-kit").AdapterContext,
  tool: Tool,
  app: string,
) {
  if (!operations.includes(tool) || !tool.startsWith(`${app.toUpperCase()}_`))
    throw Error("Wrong source");
  const discover = payload(
    await mcp.callServerTool(server, context, search, {
      queries: [{ use_case: tool }],
      session: { generate_id: true },
    }),
  );
  const { session, toolkit_connection_statuses: statuses } = z
    .object({
      session: z.object({ id: z.string().min(1).max(200) }),
      toolkit_connection_statuses: z.array(
        z.object({
          toolkit: z.string(),
          has_active_connection: z.boolean(),
          connected_account: z
            .object({
              id: z.string().optional(),
              connected_account_id: z.string().optional(),
              status: z.string().optional(),
              email: z.string().max(250).optional(),
              name: z.string().max(250).optional(),
            })
            .nullish(),
        }),
      ),
    })
    .parse(discover);
  const matches = statuses.filter(
    (s) => s.toolkit.toLowerCase() === app && s.has_active_connection &&
      (s.connected_account?.status === undefined || s.connected_account.status === "ACTIVE"),
  );
  return matches.map(match => {
    const account = match.connected_account;
    const accountId = account?.connected_account_id ?? account?.id;
    if (!accountId || !/^ca_[\w-]{1,120}$/.test(accountId) || (account?.id && account.id !== accountId)) throw Error("Ambiguous or missing account");
    async function read(args: Record<string, unknown>) {
      context.signal.throwIfAborted();
      const data = payload(
        await mcp.callServerTool(server, context, execute, {
          session_id: session.id,
          sync_response_to_workbench: false,
          tools: [{ tool_slug: tool, arguments: args, account: accountId }],
        }),
      );
      const result = z
        .object({
          results: z
            .array(
              z.object({
                tool_slug: z.literal(tool),
                error: z.null().optional(),
                response: z.object({
                  successful: z.literal(true).optional(),
                  error: z.null().optional(),
                  data: z.unknown(),
                }),
              }),
            )
            .length(1),
        })
        .parse(data);
      return result.results[0]!.response;
    }
    return { accountId, read, label: account?.email ?? account?.name };
  });
}

export async function discoverPersonalAccount(...args: Parameters<typeof discoverPersonalAccounts>) {
  const accounts = await discoverPersonalAccounts(...args);
  if (accounts.length !== 1) throw Error("Ambiguous or missing account");
  return accounts[0]!;
}
