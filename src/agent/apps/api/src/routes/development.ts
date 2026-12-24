import { parseThreadTitle, runFailureError } from "@mycellios/core";
import { ORPCError } from "@orpc/server";
import { createRepos, listSideThreadRequests, listSideThreads } from "@mycellios/db";
import { branchConversation, branchErrorToRpc } from "../conversation-branch.js";
import { archiveSideThread, deleteSideThread, restoreSideThread, sideThreadRow } from "../side-threads.js";
import { resolveThreadTarget } from "../thread-target.js";
import type { RouterContext } from "./context.js";
import { directChatRoutes } from "./direct-chat.js";
import { projectRoutes } from "./projects.js";
/** Task conversations reuse the real Mico; primary chat, models and secrets stay untouched. */
export function developmentRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  return {
    development: {
      ...projectRoutes(ctx),
      ...directChatRoutes(ctx),
      status: authed.development.status.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        const run = await deps.prisma.run.findFirst({
          where: {
            id: input.runId,
            botId: input.botId,
            threadId: target.threadId,
            userId: context.actor.userId,
            spaceId: context.actor.spaceId,
          },
          select: { status: true, error: true },
        });
        if (!run) throw new ORPCError("NOT_FOUND");
        const rows = await deps.prisma.message.findMany({
          where: { threadId: target.threadId, runId: input.runId, role: "bot" },
          orderBy: { seq: "asc" },
          take: 100,
        });
        const detail = rows
          .flatMap((row) =>
            (Array.isArray(row.blocks) ? row.blocks : []).flatMap((block) =>
              typeof block === "object" &&
              block !== null &&
              "kind" in block &&
              block.kind === "text" &&
              "text" in block &&
              typeof block.text === "string"
                ? [block.text]
                : [],
            ),
          )
          .join("\n\n")
          .slice(-128000);
        return {
          status: run.status,
          error: run.error
            ? runFailureError({ type: "run.failed", payload: { error: run.error } })
            : null,
          detail,
        };
      }),
      open: authed.development.open.handler(async ({ context, input }) => {
        const actor = context.actor;
        if (["routine:", "workflow:"].some(prefix => input.taskKey.startsWith(prefix) || input.projectKey.startsWith(prefix)))
          throw new ORPCError("BAD_REQUEST", { message: "Routine conversation identities are managed by the server." });
        await createRepos(deps.prisma).getBot(actor, input.botId);
        const scope = { userId: actor.userId, spaceId: actor.spaceId };
        const openThread = async (db: Pick<typeof deps.prisma, "thread">) => {
          // A retried open can race the original insert, including inside the project transaction.
          await db.thread.createMany({
            data: [{
              ...scope,
              taskBotId: input.botId,
              projectKey: input.projectKey,
              taskKey: input.taskKey,
              title: input.title ?? null,
              titleSource: input.title ? "user" : null,
              startedBy: "user",
            }],
            skipDuplicates: true,
          });
          const row = await db.thread.findUniqueOrThrow({
            where: { spaceId_userId_taskKey: { ...scope, taskKey: input.taskKey } },
            select: { id: true, taskBotId: true, projectKey: true },
          });
          if (row.taskBotId !== input.botId || row.projectKey !== input.projectKey)
            throw new ORPCError("CONFLICT", {
              message: "This task already belongs to a different Mico or project.",
            });
          return { threadId: row.id };
        };
        if (!input.projectKey.startsWith("project:")) return openThread(deps.prisma);
        return deps.prisma.$transaction(async tx => {
          // Keep creation and an archive of the same project ordered.
          const [project] = await tx.$queryRaw<{ archivedAt: Date | null }[]>`
            SELECT "archivedAt" FROM "development_projects"
            WHERE "id" = ${input.projectKey.slice(8)} AND "userId" = ${scope.userId} AND "spaceId" = ${scope.spaceId}
            FOR SHARE
          `;
          if (!project) throw new ORPCError("NOT_FOUND");
          if (!project.archivedAt) return openThread(tx);
          // A committed creation can be retried after the project was removed.
          const existing = await tx.thread.findFirst({
            where: { ...scope, taskKey: input.taskKey, projectKey: input.projectKey, taskBotId: input.botId },
            select: { id: true },
          });
          if (!existing) throw new ORPCError("NOT_FOUND");
          return { threadId: existing.id };
        });
      }),
      rename: authed.development.rename.handler(async ({ context, input }) => {
        const actor = context.actor;
        const parsed = parseThreadTitle(input.title);
        if (!parsed.ok) throw new ORPCError("BAD_REQUEST", { message: parsed.error });
        await createRepos(deps.prisma).getBot(actor, input.botId);
        // A title the person sets is theirs: automatic titles never replace it. Their own
        // conversations and the ones their Mico started for them take a title; routine,
        // workflow and delegated threads keep the name the server gives them.
        const result = await deps.prisma.thread.updateMany({
          where: {
            id: input.taskThreadId, userId: actor.userId, spaceId: actor.spaceId,
            taskBotId: input.botId, deleteAfter: null,
            OR: [
              { projectKey: `mico:${input.botId}`, taskKey: { startsWith: `mico-task:${input.botId}:` } },
              { startedBy: "agent" },
            ],
          },
          data: { title: parsed.title, titleSource: "user" },
        });
        if (!result.count) throw new ORPCError("NOT_FOUND");
        return { threadId: input.taskThreadId, title: parsed.title };
      }),
      list: authed.development.list.handler(async ({ context, input }) => {
        const actor = context.actor;
        await createRepos(deps.prisma).getBot(actor, input.botId);
        // Archive, outcome and title source live on the thread; state comes from its runs.
        const rows = await listSideThreads(deps.prisma, actor, { botId: input.botId, projectKey: input.projectKey });
        return rows.map(sideThreadRow);
      }),
      requests: authed.development.requests.handler(async ({ context, input }) => {
        const actor = context.actor;
        await createRepos(deps.prisma).getBot(actor, input.botId);
        // Read only: answers go through each conversation's own threads.answer.
        return listSideThreadRequests(deps.prisma, actor, { botId: input.botId });
      }),
      archive: authed.development.archive.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        const { archivedAt } = await archiveSideThread(deps, context.actor, target);
        return { ok: true as const, archivedAt: archivedAt.toISOString() };
      }),
      restore: authed.development.restore.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        const { restored } = await restoreSideThread(deps, context.actor, target);
        return { ok: true as const, restored };
      }),
      remove: authed.development.remove.handler(async ({ context, input }) => {
        const target = await resolveThreadTarget(deps.prisma, context.actor, input);
        if (target.kind !== "bot") throw new ORPCError("BAD_REQUEST");
        const { deleteAfter } = await deleteSideThread(deps, context.actor, target);
        return { ok: true as const, deleteAfter: deleteAfter.toISOString() };
      }),
      branch: authed.development.branch.handler(async ({ context, input }) => {
        // Owner, Space and Mico are checked again inside, under the source's lock.
        await createRepos(deps.prisma).getBot(context.actor, input.botId);
        try {
          return await branchConversation(deps, context.actor, input);
        } catch (error) {
          throw branchErrorToRpc(error);
        }
      }),
    },
  };
}
