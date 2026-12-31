import { createHash } from "node:crypto";
import { runContinueJob } from "@mycellios/adapter-kit";
import {
  persistPreparedSecret,
  prepareApiInstall,
  prepareGraphqlInstall,
  recordMcpServerHealth,
  sanitizeComposioError,
  verifyMcpInstall,
} from "@mycellios/adapters";
import { productAppUrl, signupSurveyAsksTeamSize } from "@mycellios/contracts";
import { containsSecret } from "@mycellios/core";
import type { Prisma } from "@mycellios/db";
import { IsolationError } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { ORPCError } from "@orpc/server";
import { searchIntegrationCatalog } from "../integration-catalog.js";
import {
  queueMcpConnectedRun,
  resolveMcpApprovalCards,
  revertConnectedMcpApprovals,
} from "../mcp-approval.js";
import { buildMcpUpdateMaterial } from "../mcp-material.js";
import {
  assertMcpOAuthTemplates,
  assertMcpRemoteEndpoint,
  MCP_OAUTH_PENDING_MESSAGE,
  mayUsePrivateEndpoint,
  mcpAssignmentDto,
  mcpServerDto,
} from "../mcp-servers.js";
import {
  chooseFocus,
  dismissFocus,
  markAppConnected,
  promptFocus,
  startOnboarding,
} from "../onboarding.js";
import { saveTaskFeedback } from "../task-feedback.js";
import type { RouterContext } from "./context.js";
import { computerContext } from "./shared.js";

export function mcpRoutes(ctx: RouterContext) {
  const {
    deps,
    onboardingDeps,
    mcpOAuth,
    mcpAwaitsOAuth,
    probeMcpServer,
    beginMcpProbe,
    removeMcpServerInTransaction,
    prepareMcpServer,
    insertMcpServer,
    announceMcpServer,
    authed,
  } = ctx;
  return {
    capabilities: {
      list: authed.capabilities.list.handler(async ({ context }) => {
        const rows = await deps.prisma.capabilityInstall.findMany({
          where: { spaceId: context.actor.spaceId, userId: context.actor.userId },
        });
        return rows.map((row) => ({
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "api" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          secretConfigured: Boolean(row.secretId),
          config: row.config as Record<string, unknown>,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      catalogSearch: authed.capabilities.catalogSearch.handler(async ({ context, input }) => {
        const baseUrl =
          deps.env.integrationsCatalogUrl ??
          (input.usePublicCatalog ? "https://integrations.sh" : undefined);
        if (!baseUrl) return { enabled: false, results: [] };
        try {
          const results = await searchIntegrationCatalog({
            baseUrl,
            query: input.query,
            signal: context.signal ?? new AbortController().signal,
            fetch: deps.remoteConnectors?.fetch,
          });
          return { enabled: true, results };
        } catch (error) {
          throw new ORPCError("BAD_GATEWAY", {
            message: error instanceof Error ? error.message : "Integration catalog search failed",
          });
        }
      }),
      install: authed.capabilities.install.handler(async ({ context, input }) => {
        let source = input.source.trim();
        let config = input.config;
        const credential = input.credential?.trim() || undefined;
        if (
          credential &&
          credential.length >= 8 &&
          (source.includes(credential) || containsSecret(config, [credential]))
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Put credentials only in the encrypted credential field",
          });
        }
        if (JSON.stringify(config).length > 2_000_000) {
          throw new ORPCError("BAD_REQUEST", { message: "Capability configuration is too large" });
        }
        if (
          credential &&
          input.kind !== "mcp" &&
          input.kind !== "api" &&
          input.kind !== "graphql"
        ) {
          throw new ORPCError("BAD_REQUEST", {
            message: "Credentials are only accepted for MCP, API, and GraphQL tool sources",
          });
        }
        try {
          if (input.kind === "mcp") {
            if (config.preset === "treg") {
              source = "https://treg.to/mcp/";
              config = { ...config, preset: "treg", auth: { type: "bearer" } };
            }
            const verified = await verifyMcpInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            config = verified.config;
          }
          if (input.kind === "api") {
            const prepared = await prepareApiInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            source = prepared.source;
            config = prepared.config;
          }
          if (input.kind === "graphql") {
            const prepared = await prepareGraphqlInstall({
              source,
              config,
              credential,
              signal: context.signal,
              remote: deps.remoteConnectors,
              allowPrivateEndpoint: mayUsePrivateEndpoint(deps),
            });
            source = prepared.source;
            config = prepared.config;
          }
        } catch (error) {
          const message = sanitizeComposioError(error);
          throw new ORPCError("BAD_REQUEST", {
            message: credential ? message.split(credential).join("[redacted]") : message,
          });
        }
        const stored = credential
          ? await deps.secrets.put(credential, {
              operationId: "capabilities.install",
              traceId: "capabilities.install",
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              signal: context.signal ?? new AbortController().signal,
            })
          : undefined;
        const digest = `sha256:${createHash("sha256")
          .update(JSON.stringify({ kind: input.kind, source, config }))
          .digest("hex")}`;
        const row = await deps.prisma.$transaction(async (tx) => {
          if (stored) {
            await tx.secret.create({
              data: {
                id: stored.id,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
                kind: "connector",
                ciphertext: stored.ciphertext,
              },
            });
          }
          return tx.capabilityInstall.create({
            data: {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              kind: input.kind,
              name: input.name.trim(),
              source,
              secretId: stored?.id,
              config: config as Prisma.InputJsonValue,
              digest,
              version: "1.0.0",
            },
          });
        });
        return {
          id: row.id,
          kind: row.kind as "skill" | "plugin" | "mcp" | "api" | "connection",
          name: row.name,
          source: row.source,
          version: row.version,
          digest: row.digest,
          secretConfigured: Boolean(row.secretId),
          config: row.config as Record<string, unknown>,
          createdAt: row.createdAt.toISOString(),
        };
      }),
      remove: authed.capabilities.remove.handler(async ({ context, input }) => {
        await deps.prisma.$transaction(async (tx) => {
          const existing = await tx.capabilityInstall.findFirst({
            where: {
              id: input.id,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
          });
          if (!existing) return;
          await tx.capabilityInstall.delete({ where: { id: existing.id } });
          if (existing.secretId) {
            const shared = await tx.capabilityInstall.count({
              where: { secretId: existing.secretId },
            });
            if (shared === 0) {
              await tx.secret.deleteMany({
                where: {
                  id: existing.secretId,
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                },
              });
            }
          }
        });
        return { ok: true as const };
      }),
    },
    mcp: {
      servers: {
        list: authed.mcp.servers.list.handler(async ({ context }) => {
          const rows = await deps.prisma.mcpServer.findMany({
            // Memory servers are managed under memory.connections, never as Mico tools.
            where: {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              memoryConnection: null,
            },
            orderBy: [{ name: "asc" }, { createdAt: "asc" }],
          });
          const secretIds = rows.flatMap((row) => (row.secretId ? [row.secretId] : []));
          const secrets = secretIds.length
            ? await deps.prisma.secret.findMany({
                where: {
                  id: { in: secretIds },
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                },
                select: { id: true, ciphertext: true },
              })
            : [];
          const ciphertextById = new Map(secrets.map((secret) => [secret.id, secret.ciphertext]));
          return Promise.all(
            rows.map(async (row) =>
              mcpServerDto(
                row,
                await mcpOAuth.summaryForCiphertext(
                  row.secretId ? ciphertextById.get(row.secretId) : undefined,
                  row.secretId ?? undefined,
                ),
              ),
            ),
          );
        }),
        create: authed.mcp.servers.create.handler(async ({ context, input }) => {
          const stored = await prepareMcpServer(context.actor, input);
          const row = await deps.prisma.$transaction((tx) =>
            insertMcpServer(tx, context.actor, input, stored),
          );
          return announceMcpServer(row, context.actor);
        }),
        update: authed.mcp.servers.update.handler(async ({ context, input }) => {
          for (let attempt = 0; attempt < 5; attempt++) {
            const { existing, existingSecret } = await deps.prisma.$transaction(async (tx) => {
              const existing = await tx.mcpServer.findFirst({
                where: {
                  id: input.id,
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                },
              });
              if (!existing) throw new IsolationError();
              const existingSecret = existing.secretId
                ? await tx.secret.findFirst({
                    where: {
                      id: existing.secretId,
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                    },
                  })
                : null;
              return { existing, existingSecret };
            });
            let existingMaterial: Record<string, unknown> = {};
            if (existingSecret) {
              try {
                const value = JSON.parse(
                  await deps.secrets.load(existingSecret.ciphertext, existingSecret.id),
                );
                if (value && typeof value === "object" && !Array.isArray(value))
                  existingMaterial = value as Record<string, unknown>;
              } catch {
                /* Existing malformed secrets are replaced only when new credentials are supplied. */
              }
            }
            const config =
              "config" in input
                ? input.config
                : {
                    slug: existing.slug,
                    name: existing.name,
                    description: existing.description,
                    enabled: existing.enabled,
                    transport: existing.transport as "streamable_http" | "sse",
                    networkId: existing.networkId,
                    networkOAuthOrigins: Array.isArray(existing.networkOAuthOrigins) ? existing.networkOAuthOrigins.map(String) : [],
                    endpoint: existing.endpoint!,
                    headers: (existingMaterial.headers ?? {}) as Record<string, string>,
                    secret: input.secret,
                  };
            if (!("config" in input) && existing.transport === "stdio") {
              throw new ORPCError("BAD_REQUEST", { message: "A remote MCP server is required" });
            }
            const nextEndpoint = "endpoint" in config ? config.endpoint : null;
            const networkId = config.networkId === undefined ? existing.networkId : config.networkId;
            if (networkId) {
              if (config.transport === "stdio" || !nextEndpoint) throw new Error("Tailscale requires a remote MCP URL");
              if (!deps.tailnets) throw new Error("Tailscale is unavailable");
              await deps.tailnets.validateBinding(networkId, context.actor, nextEndpoint);
              for (const origin of config.networkOAuthOrigins ?? []) await deps.tailnets.validateBinding(networkId, context.actor, origin);
            }
            if (!networkId && (existing.endpoint !== nextEndpoint || existing.networkId)) {
              await assertMcpRemoteEndpoint(nextEndpoint, deps);
            }
            if (config.transport === "stdio") {
              await assertMcpRemoteEndpoint(config.oauthClient?.authorizationServer, deps);
            }
            const endpointChanged = existing.endpoint !== nextEndpoint || existing.networkId !== networkId;
            const update = buildMcpUpdateMaterial(existingMaterial, config, {
              clearOAuth: endpointChanged,
              endpointChanged,
            });
            if (update.action === "store" && config.transport === "stdio") {
              await assertMcpRemoteEndpoint(
                update.material.oauthClient?.authorization_server,
                deps,
              );
              assertMcpOAuthTemplates(
                update.material.env ?? {},
                update.material.files ?? {},
                Boolean(update.material.oauthClient),
              );
            }
            const stored =
              update.action === "store" && Object.keys(update.material).length > 0
                ? await deps.secrets.put(
                    JSON.stringify(update.material),
                    computerContext(context.actor, "mcp", "mcp.update"),
                  )
                : null;
            const clearing = update.action === "store" && Object.keys(update.material).length === 0;
            const row = await persistPreparedSecret(
              deps.prisma,
              deps.secrets,
              stored ?? undefined,
              () =>
                deps.prisma.$transaction(async (tx) => {
                  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('mcp-oauth-material'), hashtext(${input.id}))`;
                  const current = await tx.mcpServer.findFirst({
                    where: {
                      id: input.id,
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                    },
                  });
                  if (!current) throw new IsolationError();
                  if (
                    current.revision !== existing.revision ||
                    current.secretId !== existing.secretId ||
                    current.endpoint !== existing.endpoint
                  )
                    return null;
                  if (current.secretId)
                    await tx.$queryRaw`SELECT id FROM secrets WHERE id = ${current.secretId} FOR UPDATE`;
                  const secret = current.secretId
                    ? await tx.secret.findFirst({
                        where: {
                          id: current.secretId,
                          spaceId: context.actor.spaceId,
                          userId: context.actor.userId,
                        },
                      })
                    : null;
                  if (secret?.ciphertext !== existingSecret?.ciphertext) return null;
                  if (stored) {
                    await tx.secret.create({
                      data: {
                        id: stored.id,
                        userId: context.actor.userId,
                        spaceId: context.actor.spaceId,
                        kind: "mcp",
                        ciphertext: stored.ciphertext,
                      },
                    });
                  }
                  const updated = await tx.mcpServer.update({
                    where: { id: existing.id },
                    data: {
                      networkId,
                      networkOAuthOrigins: config.networkOAuthOrigins ?? existing.networkOAuthOrigins ?? [],
                      slug: config.slug,
                      name: config.name,
                      description: config.description,
                      transport: config.transport,
                      endpoint: nextEndpoint,
                      command: "command" in config ? config.command : null,
                      args: ("args" in config ? config.args : []) as Prisma.InputJsonValue,
                      env: ("env" in config
                        ? Object.fromEntries(Object.keys(config.env).map((key) => [key, true]))
                        : {}) as Prisma.InputJsonValue,
                      // Omitted files are kept in the material, so the keys follow it.
                      ...(update.action === "store"
                        ? {
                            files: Object.fromEntries(
                              Object.keys(update.material.files ?? {}).map((key) => [key, true]),
                            ) as Prisma.InputJsonValue,
                          }
                        : {}),
                      headers: ("headers" in config
                        ? Object.fromEntries(Object.keys(config.headers).map((key) => [key, true]))
                        : {}) as Prisma.InputJsonValue,
                      enabled: config.enabled,
                      // A changed destination needs fresh consent for account sharing.
                      ...(networkId || nextEndpoint !== existing.endpoint || config.transport !== existing.transport ||
                        config.slug !== existing.slug ? { accountWide: false } : {}),
                      revision: { increment: 1 },
                      // The old verdict is about the old config.
                      healthStatus: "unknown",
                      healthMessage: null,
                      healthToolCount: null,
                      healthCheckedAt: null,
                      ...(stored ? { secretId: stored.id } : clearing ? { secretId: null } : {}),
                    },
                  });
                  if ((stored || clearing) && existing.secretId)
                    await tx.secret.deleteMany({
                      where: {
                        id: existing.secretId,
                        spaceId: context.actor.spaceId,
                        userId: context.actor.userId,
                      },
                    });
                  return updated;
                }),
            );
            if (row) {
              const oauth = await mcpOAuth.summaryFor(row, context.actor);
              return mcpServerDto(await beginMcpProbe(row, context.actor, oauth), oauth);
            }
          }
          throw new ORPCError("CONFLICT", { message: "MCP credentials changed; retry" });
        }),
        test: authed.mcp.servers.test.handler(async ({ context, input }) => {
          const scope = {
            id: input.id,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          };
          const server = await deps.prisma.mcpServer.findFirst({ where: scope });
          if (!server) throw new IsolationError();
          const oauth = await mcpOAuth.summaryFor(server, context.actor);
          if (!deps.mcp) {
            await recordMcpServerHealth(deps.prisma, server.id, {
              status: "error",
              message: "This server cannot be checked from here.",
            });
          } else if (await mcpAwaitsOAuth(server, context.actor, oauth)) {
            await recordMcpServerHealth(deps.prisma, server.id, {
              status: "unknown",
              message: MCP_OAUTH_PENDING_MESSAGE,
            });
          } else {
            await probeMcpServer(server, context.actor);
          }
          const fresh = await deps.prisma.mcpServer.findFirst({ where: scope });
          if (!fresh) throw new IsolationError();
          return mcpServerDto(fresh, oauth);
        }),
        share: authed.mcp.servers.share.handler(async ({ context, input }) => {
          // A flag only: the revision stays, so live sessions and the last health check survive.
          const updated = await deps.prisma.mcpServer.updateMany({
            where: {
              id: input.id,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              networkId: null,
              memoryConnection: null,
              ...(input.accountWide ? {
                revision: input.revision,
                allMicos: true,
                transport: { in: ["streamable_http", "sse"] },
                space: {
                  isDefault: true, deletingAt: null,
                  memberships: { some: { userId: context.actor.userId, role: "owner" } },
                },
              } : {}),
            },
            data: {
              allMicos: input.allMicos,
              ...(!input.allMicos ? { accountWide: false } :
                input.accountWide === undefined ? {} : { accountWide: input.accountWide }),
            },
          });
          if (updated.count !== 1) throw new IsolationError();
          const row = await deps.prisma.mcpServer.findFirst({
            where: {
              id: input.id,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
          });
          if (!row) throw new IsolationError();
          return mcpServerDto(row, await mcpOAuth.summaryFor(row, context.actor));
        }),
        remove: authed.mcp.servers.remove.handler(async ({ context, input }) => {
          const server = await deps.prisma.mcpServer.findFirst({
            where: {
              id: input.id,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
            select: { id: true, secretId: true },
          });
          if (!server) throw new IsolationError();
          // Assignments cascade; the encrypted credential must go with the server.
          // Cards are closed first, including ones that were never assigned.
          const seqs = await deps.prisma.$transaction((tx) =>
            removeMcpServerInTransaction(tx, context.actor, {
              ...server,
              expectedRevision: input.revision,
            }),
          );
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          return { ok: true as const };
        }),
      },
      assignments: {
        all: authed.mcp.assignments.all.handler(async ({ context }) => {
          const rows = await deps.prisma.botMcpServer.findMany({
            where: {
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
              bot: { archivedAt: null },
            },
            orderBy: { createdAt: "asc" },
          });
          return rows.map(mcpAssignmentDto);
        }),
        list: authed.mcp.assignments.list.handler(async ({ context, input }) => {
          const bot = await deps.prisma.bot.findFirst({
            where: {
              id: input.botId,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
            select: { id: true },
          });
          if (!bot) throw new IsolationError();
          const rows = await deps.prisma.botMcpServer.findMany({
            where: {
              botId: bot.id,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            },
            orderBy: { createdAt: "asc" },
          });
          return rows.map(mcpAssignmentDto);
        }),
        approve: authed.mcp.assignments.approve.handler(async ({ context, input }) => {
          const row = await resolveMcpApprovalCards(
            onboardingDeps,
            context.actor,
            {
              botId: input.botId,
              serverId: input.serverId,
              status: "connected",
              threadId: input.threadId,
            },
            async (tx, decision) => {
              if (!decision.assign) throw new IsolationError();
              const [bot, server] = await Promise.all([
                tx.bot.findFirst({
                  where: {
                    id: input.botId,
                    spaceId: context.actor.spaceId,
                    userId: context.actor.userId,
                  },
                  select: { id: true },
                }),
                tx.mcpServer.findFirst({
                  where: {
                    id: input.serverId,
                    spaceId: context.actor.spaceId,
                    userId: context.actor.userId,
                    enabled: true,
                    memoryConnection: null,
                    revision: input.revision,
                  },
                  select: { id: true },
                }),
              ]);
              if (!bot || !server) throw new IsolationError();
              const assignment = await tx.botMcpServer.upsert({
                where: { botId_serverId: { botId: bot.id, serverId: server.id } },
                create: {
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  botId: bot.id,
                  serverId: server.id,
                  allowAllTools: true,
                  allowedTools: [],
                },
                update: {},
              });
              // A stale approval card must not mark an excluded server connected.
              if (!assignment.allowAllTools && !mcpAssignmentDto(assignment).allowedTools.length)
                throw new IsolationError();
              const runId =
                input.threadId && decision.resolved
                  ? await queueMcpConnectedRun(tx, context.actor, {
                      botId: bot.id,
                      serverId: server.id,
                      threadId: input.threadId,
                    })
                  : null;
              return { assignment, runId };
            },
          );
          if (!row) throw new IsolationError();
          if (row.runId) {
            // The queued run is durable; a missed wake is repaired by the reconciler.
            await deps.jobs.enqueue(runContinueJob(row.runId)).catch((error) => {
              getLogger().error("mcp connected enqueue", error);
            });
          }
          return mcpAssignmentDto(row.assignment);
        }),
        dismiss: authed.mcp.assignments.dismiss.handler(async ({ context, input }) => {
          // Not now resolves the card only. Assignments are never touched
          // here: a stale card must not delete a live connection, and server
          // removal belongs to the MCP settings surface.
          await resolveMcpApprovalCards(onboardingDeps, context.actor, {
            botId: input.botId,
            serverId: input.serverId,
            status: "dismissed",
            threadId: input.threadId,
          });
          return { ok: true as const };
        }),
        setAccess: authed.mcp.assignments.setAccess.handler(async ({ context, input }) => {
          const { spaceId, userId } = context.actor;
          const { botId, serverId, allow, shared, expected } = input;
          const scope = { spaceId, userId };
          const where = { ...scope, botId, serverId };
          const { rows, seqs } = await deps.prisma.$transaction(async tx => {
            const bot = await tx.bot.findFirst({ where: { ...scope, id: botId }, select: { id: true } });
            const server = await tx.mcpServer.findFirst({
              where: { ...scope, id: serverId, memoryConnection: null, allMicos: shared,
                ...(allow ? { enabled: true } : {}), ...(shared ? { networkId: null } : {}) },
              select: { id: true },
            });
            if (!bot || !server) throw new IsolationError();
            const current = await tx.botMcpServer.findFirst({ where });
            if (current ? current.id !== expected?.id || current.updatedAt.toISOString() !== expected.updatedAt : expected !== null)
              throw new IsolationError();
            // A binary switch can revoke a limited grant, never widen it in place.
            if (allow && current && (current.allowAllTools || mcpAssignmentDto(current).allowedTools.length))
              throw new IsolationError();
            if (current) await tx.botMcpServer.deleteMany({ where: { ...where, id: current.id } });
            if (allow !== shared) {
              await tx.botMcpServer.create({ data: { ...where, allowAllTools: allow, allowedTools: [] } });
            }
            const seqs = !allow ? await revertConnectedMcpApprovals(
              onboardingDeps, context.actor, { botId, serverId, status: "pending" }, tx,
            ) : [];
            const rows = await tx.botMcpServer.findMany({ where: { ...scope, botId }, orderBy: { createdAt: "asc" } });
            return { rows, seqs };
          }, { isolationLevel: "Serializable" });
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          return rows.map(mcpAssignmentDto);
        }),
        replace: authed.mcp.assignments.replace.handler(async ({ context, input }) => {
          const { rows, seqs } = await deps.prisma.$transaction(async (tx) => {
            const bot = await tx.bot.findFirst({
              where: {
                id: input.botId,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
              },
              select: { id: true },
            });
            if (!bot) throw new IsolationError();
            const servers = await tx.mcpServer.findMany({
              where: {
                id: { in: input.assignments.map((assignment) => assignment.serverId) },
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
                memoryConnection: null,
              },
              select: { id: true },
            });
            if (servers.length !== input.assignments.length) throw new IsolationError();
            const previous = await tx.botMcpServer.findMany({
              where: {
                botId: bot.id,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
              },
              select: { serverId: true, allowAllTools: true, allowedTools: true },
            });
            // Older clients submit whole lists, possibly from before an exclusion.
            // Only the versioned, single-connector operation may clear a denial.
            for (const grant of previous) {
              if (grant.allowAllTools || (Array.isArray(grant.allowedTools) && grant.allowedTools.length)) continue;
              const next = input.assignments.find(item => item.serverId === grant.serverId);
              if (!next || next.allowAllTools || next.allowedTools.length) throw new IsolationError();
            }
            const nextIds = new Set(input.assignments.map((assignment) => assignment.serverId));
            const removed = previous
              .map((row) => row.serverId)
              .filter((serverId) => !nextIds.has(serverId));
            await tx.botMcpServer.deleteMany({
              where: {
                botId: bot.id,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
              },
            });
            if (input.assignments.length)
              await tx.botMcpServer.createMany({
                data: input.assignments.map((assignment) => ({
                  spaceId: context.actor.spaceId,
                  userId: context.actor.userId,
                  botId: bot.id,
                  serverId: assignment.serverId,
                  allowAllTools: assignment.allowAllTools,
                  allowedTools: assignment.allowedTools as Prisma.InputJsonValue,
                })),
              });
            const seqs = (
              await Promise.all(
                removed.map((serverId) =>
                  revertConnectedMcpApprovals(
                    onboardingDeps,
                    context.actor,
                    { botId: bot.id, serverId, status: "pending" },
                    tx,
                  ),
                ),
              )
            ).flat();
            const rows = await tx.botMcpServer.findMany({
              where: {
                botId: bot.id,
                spaceId: context.actor.spaceId,
                userId: context.actor.userId,
              },
              orderBy: { createdAt: "asc" },
            });
            return { rows, seqs };
          }, { isolationLevel: "Serializable" });
          for (const event of seqs) await deps.events.notify(event.threadId, event.seq);
          return rows.map(mcpAssignmentDto);
        }),
      },
      oauth: {
        begin: authed.mcp.oauth.begin.handler(async ({ context, input }) => {
          try {
            const expectedRedirect = productAppUrl(deps.env.webOrigin, "/mcp/oauth/callback");
            if (new URL(input.redirectUri).toString() !== expectedRedirect) {
              throw new Error("MCP OAuth redirect URI is not allowed");
            }
            return await mcpOAuth.begin({
              ...input,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            });
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Could not start MCP OAuth",
            });
          }
        }),
        complete: authed.mcp.oauth.complete.handler(async ({ context, input }) => {
          try {
            // complete() consumes the session, so which server it belongs to is read first.
            const session = deps.mcp
              ? await deps.prisma.mcpOAuthSession
                  .findFirst({
                    where: {
                      id: input.sessionId,
                      spaceId: context.actor.spaceId,
                      userId: context.actor.userId,
                    },
                    select: { serverId: true },
                  })
                  .catch(() => null)
              : null;
            await mcpOAuth.complete({
              ...input,
              spaceId: context.actor.spaceId,
              userId: context.actor.userId,
            });
            if (session) {
              // The account is connected now: check the server so it shows ok/error.
              void (async () => {
                const server = await deps.prisma.mcpServer.findFirst({
                  where: {
                    id: session.serverId,
                    spaceId: context.actor.spaceId,
                    userId: context.actor.userId,
                  },
                });
                if (server)
                  await beginMcpProbe(
                    server,
                    context.actor,
                    await mcpOAuth.summaryFor(server, context.actor),
                  );
              })().catch((error) =>
                getLogger().error("mcp server probe after oauth failed", error),
              );
            }
            return { ok: true as const };
          } catch (error) {
            throw new ORPCError("BAD_REQUEST", {
              message: error instanceof Error ? error.message : "Could not complete MCP OAuth",
            });
          }
        }),
        disconnect: authed.mcp.oauth.disconnect.handler(async ({ context, input }) => {
          await mcpOAuth.disconnect({
            ...input,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          });
          return { ok: true as const };
        }),
      },
    },
    onboarding: {
      signupSurvey: authed.onboarding.signupSurvey.handler(async ({ context, input }) => {
        const answers = {
          reason: input.reason || null,
          use: input.use ?? null,
          teamSize: signupSurveyAsksTeamSize(input.use) ? (input.teamSize ?? null) : null,
          source: input.source || null,
        };
        const saved = await deps.prisma.signupSurvey.upsert({
          where: { userId: context.actor.userId },
          create: { userId: context.actor.userId, ...answers },
          update: answers,
        });
        deps.analytics?.capture(
          context.actor.userId,
          {
            name: "signup_survey_answered",
            skipped: Object.values(answers).every((answer) => answer === null),
            ...(answers.use ? { use: answers.use } : {}),
            ...(answers.teamSize ? { teamSize: answers.teamSize } : {}),
          },
          // The first save's time keeps a resubmission a duplicate of the same event.
          { id: context.actor.userId, at: saved.createdAt },
        );
        return { ok: true as const };
      }),
      taskFeedback: authed.onboarding.taskFeedback.handler(async ({ context, input }) => {
        if (!deps.billing) throw new ORPCError("NOT_FOUND");
        await saveTaskFeedback(deps.prisma, context.actor.userId, input.runId, input.useful);
        return { ok: true as const };
      }),
      start: authed.onboarding.start.handler(async ({ context, input }) => {
        await startOnboarding(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      promptFocus: authed.onboarding.promptFocus.handler(async ({ context, input }) => {
        await promptFocus(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      choose: authed.onboarding.choose.handler(async ({ context, input }) => {
        await chooseFocus(onboardingDeps, context.actor, input.botId, input.optionId);
        return { ok: true as const };
      }),
      dismissFocus: authed.onboarding.dismissFocus.handler(async ({ context, input }) => {
        await dismissFocus(onboardingDeps, context.actor, input.botId);
        return { ok: true as const };
      }),
      appConnected: authed.onboarding.appConnected.handler(async ({ context, input }) => {
        const runId = await markAppConnected(
          onboardingDeps,
          context.actor,
          input.botId,
          input.provider,
          input.connectorId,
          input.threadId,
          input.messageId,
        );
        if (runId) {
          // The queued run is durable; a missed wake is repaired by the reconciler.
          await deps.jobs.enqueue(runContinueJob(runId)).catch((error) => {
            getLogger().error("composio connected enqueue", error);
          });
        }
        return { ok: true as const };
      }),
    },
    integrationSetup: {
      get: authed.integrationSetup.get.handler(() => ({
        canConfigure: false,
        needsSetup: false,
        webUrl: productAppUrl(deps.env.webOrigin, "/integrations/setup"),
        providers: [],
      })),
      save: authed.integrationSetup.save.handler(() => {
        throw new ORPCError("FORBIDDEN");
      }),
    },
  };
}
