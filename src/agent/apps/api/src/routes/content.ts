import { syncDashboard, hasDashboard, listDashboard } from "../dashboard.js";
import { sporeRewards, usageDashboard } from "../usage-dashboard.js";
import { getAppCover, setAppCover } from "../app-covers.js";
import { agentUsage } from "../agent-usage.js";
import { agentCost } from "../agent-cost.js";
import { threadContext } from "../thread-context.js";
import { taskCosts } from "../task-cost.js";
import { ORPCError } from "@orpc/server";
import type { UsageOperationKind } from "@mycellios/adapter-kit";
import { dashboardRoutines, linkDashboardRoutine, dashboardReadings,dashboardSources,scheduleDashboard,resolveBotWorkspacePath } from "@mycellios/adapters";
import type { ExportManifest } from "@mycellios/contracts";
import { attachmentMaxBytes } from "@mycellios/contracts";
import { AttachmentValidationError } from "@mycellios/core";
import { IsolationError, parseComputerMode } from "@mycellios/db";
import {
  ArtifactListCursorError,
  createOwnedArtifact,
  deleteArtifactFamily,
  getOwnedArtifact,
  getSpaceArtifact,
  getSpaceArtifactById,
  listArtifactVersions,
  listSpaceArtifacts,
} from "../artifacts.js";
import { getArtifactShare, shareArtifact, unshareArtifact } from "../artifact-shares.js";
import { listSpaceRuns } from "../runs.js";
import { listRunLogs } from "../run-logs.js";
import { querySpaceSearchPage } from "../search.js";
import { loadAllMessages } from "../thread-message-pages.js";
import type { RouterContext } from "./context.js";

const EXPORT_MESSAGE_PAGE_SIZE = 500;

export function contentRoutes(ctx: RouterContext) {
  const { deps, repos, favicons, groupRepos, authed } = ctx;
  return {
    appCovers: {
      get: authed.appCovers.get.handler(({ context, input }) => getAppCover(deps, context.actor, input.appId)),
      set: authed.appCovers.set.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        return setAppCover({ ...deps, maxUploadSizeBytes: attachmentMaxBytes(deps.env) }, context.actor, input);
      }),
    },
    artifacts: {
      dashboard: authed.artifacts.dashboard.handler(({ context }) => listDashboard(deps.prisma, context.actor)),
      syncDashboard: authed.artifacts.syncDashboard.handler(({context,input})=>syncDashboard(deps.prisma,context.actor,input)),
      dashboardRoutines: authed.artifacts.dashboardRoutines.handler(({ context, input }) =>
        dashboardRoutines(deps.prisma, context.actor, input.familyId)),
      linkDashboardRoutine: authed.artifacts.linkDashboardRoutine.handler(({ context, input }) =>
        linkDashboardRoutine(deps.prisma, context.actor, input)),
      dashboardSources:authed.artifacts.dashboardSources.handler(({context})=>dashboardSources(deps.prisma,context.actor)),
      dashboardReadings:authed.artifacts.dashboardReadings.handler(({context})=>dashboardReadings(deps.prisma,context.actor)),
      scheduleDashboard:authed.artifacts.scheduleDashboard.handler(({context,input})=>scheduleDashboard(deps.prisma,context.actor,input)),
      dashboardCard: authed.artifacts.dashboardCard.handler(async ({ context,input }) => (await listDashboard(deps.prisma,context.actor,input.familyId))[0] ?? null),
      hasDashboard: authed.artifacts.hasDashboard.handler(({ context }) => hasDashboard(deps.prisma, context.actor)),
      list: authed.artifacts.list.handler(async ({ context, input }) => {
        await repos.getBot(context.actor, input.botId);
        const rows = await deps.prisma.artifact.findMany({
          where: {
            botId: input.botId,
            groupId: null,
            spaceId: context.actor.spaceId,
            userId: context.actor.userId,
          },
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          groupId: row.groupId,
          runId: row.runId,
          name: row.name,
          description: row.description,
          mimeType: row.mimeType,
          size: row.size,
          version: row.version,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      listSpace: authed.artifacts.listSpace.handler(async ({ context, input }) => {
        if (input.botId) await repos.getBot(context.actor, input.botId);
        try {
          return await listSpaceArtifacts(deps, context.actor, input);
        } catch (error) {
          if (error instanceof ArtifactListCursorError) {
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          }
          throw error;
        }
      }),
      listVersions: authed.artifacts.listVersions.handler(async ({ context, input }) => {
        return listArtifactVersions(deps, context.actor, input);
      }),
      create: authed.artifacts.create.handler(async ({ context, input }) => {
        const botId = input.botId
          ? (await repos.getBot(context.actor, input.botId)).id
          : (await groupRepos.getGroupTarget(context.actor, input.groupId!)).members[0]?.bot.id;
        if (!botId) throw new IsolationError();
        try {
          return await createOwnedArtifact(
            { ...deps, maxUploadSizeBytes: attachmentMaxBytes(deps.env) },
            context.actor,
            { ...input, botId },
          );
        } catch (error) {
          if (error instanceof AttachmentValidationError) {
            throw new ORPCError("BAD_REQUEST", { message: error.message });
          }
          throw error;
        }
      }),
      get: authed.artifacts.get.handler(async ({ context, input }) => {
        if (input.groupId) {
          const group = await groupRepos.getGroupTarget(context.actor, input.groupId);
          const contextBotId = group.members[0]?.bot.id;
          if (!contextBotId) throw new IsolationError();
          return getSpaceArtifact(deps, context.actor, {
            artifactId: input.artifactId,
            groupId: input.groupId,
            contextBotId,
          });
        }
        await repos.getBot(context.actor, input.botId!);
        try {
          return await getOwnedArtifact(deps, context.actor, {
            botId: input.botId!,
            artifactId: input.artifactId,
          });
        } catch (error) {
          if (error instanceof IsolationError) throw error;
          throw error;
        }
      }),
      getById: authed.artifacts.getById.handler(async ({ context, input }) => {
        return getSpaceArtifactById(deps, context.actor, input);
      }),
      remove: authed.artifacts.remove.handler(async ({ context, input }) => {
        return deleteArtifactFamily(deps, context.actor, { familyId: input.artifactId });
      }),
      getShare: authed.artifacts.getShare.handler(({ context, input }) =>
        getArtifactShare(deps, context.actor, input.artifactId),
      ),
      share: authed.artifacts.share.handler(({ context, input }) => shareArtifact(deps, context.actor, input.artifactId, input.password)),
      unshare: authed.artifacts.unshare.handler(({ context, input }) =>
        unshareArtifact(deps, context.actor, input.artifactId),
      ),
    },
    usage: {
      sporeRewards: authed.usage.sporeRewards.handler(({ context }) => sporeRewards(deps.prisma, context.actor)),
      dashboard: authed.usage.dashboard.handler(({ context, input }) => usageDashboard(deps.prisma, context.actor, input)),
      agents: authed.usage.agents.handler(({ context }) => agentUsage(deps, context.actor)),
      agent: authed.usage.agent.handler(({ context, input }) =>
        agentCost(deps, context.actor, input.botId),
      ),
      threadContext: authed.usage.threadContext.handler(({ context, input }) =>
        threadContext(deps, context.actor, input),
      ),
      tasks: authed.usage.tasks.handler(({ context, input }) =>
        taskCosts(deps, context.actor, input.runIds),
      ),
      list: authed.usage.list.handler(async ({ context }) => {
        const rows = await deps.prisma.usageRecord.findMany({
          where: { spaceId: context.actor.spaceId, userId: context.actor.userId },
          orderBy: { createdAt: "desc" },
          take: 100,
        });
        return rows.map((row) => ({
          id: row.id,
          botId: row.botId,
          runId: row.runId,
          provider: row.provider,
          model: row.model,
          inputTokens: row.inputTokens,
          outputTokens: row.outputTokens,
          cacheReadTokens: row.cacheReadTokens,
          cacheWriteTokens: row.cacheWriteTokens,
          cacheWrite1hTokens: row.cacheWrite1hTokens,
          reasoningTokens: row.reasoningTokens,
          totalTokens: row.totalTokens,
          costUsd: row.costUsd,
          costSource: row.costSource,
          pricingVersion: row.pricingVersion,
          usageSource: row.usageSource,
          callId: row.callId,
          operationId: row.operationId,
          operationKind: row.operationKind as UsageOperationKind,
          parentRunId: row.parentRunId,
          agentId: row.agentId,
          createdAt: row.createdAt.toISOString(),
        }));
      }),
      summary: authed.usage.summary.handler(async ({ context }) => {
        const where = { spaceId: context.actor.spaceId, userId: context.actor.userId };
        const sums = {
          inputTokens: true,
          outputTokens: true,
          totalTokens: true,
          costUsd: true,
        } as const;
        const counts = { _all: true, ...sums } as const;
        const [result, modelGroups, runGroups] = await Promise.all([
          deps.prisma.usageRecord.aggregate({ where, _sum: sums, _count: counts }),
          deps.prisma.usageRecord.groupBy({
            by: ["provider", "model"],
            where,
            _sum: sums,
            _count: counts,
          }),
          deps.prisma.usageRecord.groupBy({ by: ["runId", "parentRunId"], where }),
        ]);
        const runs = new Set(runGroups.map((row) => row.parentRunId ?? row.runId).filter(Boolean))
          .size;
        // A total that skips rows without a count would understate spend, so it reads as unknown.
        const completeSums = (group: {
          _sum: Record<keyof typeof sums, number | null>;
          _count: Record<keyof typeof counts, number>;
        }) => {
          const complete = (field: keyof typeof sums) =>
            group._count[field] === group._count._all ? (group._sum[field] ?? 0) : null;
          return {
            inputTokens: complete("inputTokens"),
            outputTokens: complete("outputTokens"),
            totalTokens: complete("totalTokens"),
            costUsd: complete("costUsd"),
            modelCalls: group._count._all,
          };
        };
        return {
          ...completeSums(result),
          runs,
          models: modelGroups
            .map((group) => ({
              provider: group.provider,
              model: group.model,
              ...completeSums(group),
            }))
            .sort(
              (a, b) => (b.totalTokens ?? 0) - (a.totalTokens ?? 0) || b.modelCalls - a.modelCalls,
            ),
        };
      }),
    },
    export: {
      bot: authed.export.bot.handler(async ({ context, input }) => {
        const bot = await repos.getBot(context.actor, input.botId);
        if (!bot.thread || !bot.computer) throw new IsolationError();
        const homeKey = bot.computer.homeKey;
        const computerMode = parseComputerMode(bot.computer.scope);
        const exportContext = {
          operationId: "export",
          traceId: "export",
          spaceId: context.actor.spaceId,
          userId: context.actor.userId,
          signal: new AbortController().signal,
        };
        const [memory, routines, files, history] = await Promise.all([
          deps.prisma.memoryDocument.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          deps.prisma.routine.findMany({
            where: { botId: input.botId, spaceId: context.actor.spaceId },
          }),
          (async () => {
            const exported: ExportManifest["files"] = [];
            const directory = resolveBotWorkspacePath(computerMode, bot.id, "");
            // Root dotfiles contain computer state rather than portable bot files.
            for await (const file of deps.home.exportHome(homeKey, exportContext, {
              directory,
              skipHidden: true,
            })) {
              exported.push(exportFile(file.path, file.content));
            }
            return exported;
          })(),
          loadAllMessages(deps.prisma, bot.thread.id, EXPORT_MESSAGE_PAGE_SIZE),
        ]);
        return {
          version: 1 as const,
          exportedAt: new Date().toISOString(),
          bot: {
            name: bot.name,
            title: bot.title,
            description: bot.description,
            instructions: bot.instructions,
          },
          memory: memory.map((m) => ({ path: m.path, content: m.content })),
          routines: routines.map((r) => ({
            name: r.name,
            prompt: r.prompt,
            crons: r.crons,
            timezone: r.timezone,
          })),
          files,
          history,
        };
      }),
    },
    search: {
      query: authed.search.query.handler(async ({ context, input }) =>
        querySpaceSearchPage(deps.prisma, context.actor, input.q, input.filter, input.offset),
      ),
    },
    links: {
      favicon: authed.links.favicon.handler(async ({ input }) => favicons.favicon(input.origin)),
    },
    runs: {
      logs: authed.runs.logs.handler(async ({ context, input }) =>
        listRunLogs(deps.prisma, context.actor, input),
      ),
      list: authed.runs.list.handler(async ({ context, input }) => ({
        runs: await listSpaceRuns(deps.prisma, context.actor, input.filter),
      })),
    },
  };
}

/** Valid UTF-8 stays readable text; anything else is base64 so the bytes survive the JSON. */
function exportFile(path: string, content: Uint8Array): ExportManifest["files"][number] {
  try {
    return {
      path,
      content: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(content),
    };
  } catch {
    return { path, content: Buffer.from(content).toString("base64"), encoding: "base64" };
  }
}
