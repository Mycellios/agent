import { randomUUID } from "node:crypto";
import { ORPCError } from "@orpc/server";
import type { Actor } from "@mycellios/contracts";
import { automaticThreadTitle, MODEL_REQUIRED_SEND_ERROR } from "@mycellios/core";
import { IsolationError, reopenSideThreadForSend } from "@mycellios/db";
import { admitMicoTaskComputer } from "./mico-task-computer.js";
import { releaseComputerControl } from "./routes/computer.js";
import { modelSetup } from "./routes/shared.js";
import type { RouterDeps } from "./router.js";
import { assertTeachingSendAllowed } from "./taught-skills.js";
import { resolveThreadTarget, sendThreadMessage } from "./thread-target.js";

/** One row of `task_inbox`: a conversation a person (or the browser extension) started with a Mico. */
export type TaskConversationRow = {
  id: string;
  botId: string;
  threadId: string;
  title: string;
  readSeq: number;
  pinned?: boolean;
  remindAt?: Date | null;
  /** The thread's archive mark; the inbox column is only a mirror kept for older code. */
  archivedAt: Date | null;
  outcome?: string | null;
  lastError?: string | null;
  startedBy?: string | null;
  createdAt: Date;
  clientNonce: string;
};

export async function taskConversationTarget(deps: RouterDeps, actor: Actor, row: Pick<TaskConversationRow, "botId" | "threadId">) {
  const target = await resolveThreadTarget(deps.prisma, actor, { botId: row.botId, taskThreadId: row.threadId });
  if (target.kind !== "bot") throw new IsolationError();
  return target;
}

/** Sends one message into a task conversation. A repeated `clientNonce` is answered, never sent twice. */
export async function sendTaskConversationMessage(
  deps: RouterDeps,
  actor: Actor,
  row: TaskConversationRow,
  input: { text: string; clientNonce: string; artifactIds?: string[] },
  locale?: string,
) {
  const target = await taskConversationTarget(deps, actor, row);
  await admitMicoTaskComputer(deps.sandbox, actor, target);
  await assertTeachingSendAllowed(deps.prisma, actor.spaceId, row.botId);
  if (
    (!target.bot.agentEngine || target.bot.agentEngine === "pi") &&
    (await modelSetup(deps, actor)).needsModel
  )
    throw new ORPCError("BAD_REQUEST", { message: MODEL_REQUIRED_SEND_ERROR });
  return sendThreadMessage(deps, actor, target, { ...input, responseLocale: locale },
    runId => releaseComputerControl(deps, actor, row.botId, "done", runId),
    async tx => {
      // Under the archive action's exact lock: writing in an archived conversation brings it
      // back, in this same transaction, with its history and read state.
      await reopenSideThreadForSend(tx, actor, row.threadId);
      const current = await tx.inboxTask.findFirst({ where: { id: row.id, threadId: row.threadId, userId: actor.userId, spaceId: actor.spaceId } });
      if (!current) throw new IsolationError();
    },
  );
}

/**
 * Starts a conversation (an isolated thread) with a Mico, once per `clientNonce`: a second start with the
 * same nonce finds the first one's row and only repeats its idempotent send. The caller has already checked
 * that the Mico belongs to the actor.
 */
export async function startTaskConversation(
  deps: RouterDeps,
  actor: Actor,
  input: { botId: string; text: string; clientNonce: string; artifactIds?: string[] },
  locale?: string,
  startedBy: "user" | "agent" | "routine" | "branch" | "delegation" = "user",
): Promise<TaskConversationRow> {
  const find = async (client: Pick<typeof deps.prisma, "$queryRaw">) =>
    (
      await client.$queryRaw<
        TaskConversationRow[]
      >`SELECT * FROM task_inbox WHERE "spaceId"=${actor.spaceId} AND "userId"=${actor.userId} AND "clientNonce"=${input.clientNonce}`
    )[0];
  let row = await find(deps.prisma);
  if (row && row.botId !== input.botId)
    throw new ORPCError("CONFLICT", {
      message: "This request already belongs to another Mico.",
    });
  if (!row)
    row = await deps.prisma.$transaction(async (tx) => {
      // Serialize identical starts before creating an isolated thread.
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`${actor.spaceId}:${actor.userId}:${input.clientNonce}`},0))::text AS "lock"`;
      const prior = await find(tx);
      if (prior) {
        if (prior.botId !== input.botId) throw new ORPCError("CONFLICT");
        return prior;
      }
      const thread = await tx.thread.create({
        data: {
          spaceId: actor.spaceId,
          userId: actor.userId,
          taskBotId: input.botId,
          projectKey: `mico:${input.botId}`,
          taskKey: `mico-task:${input.botId}:inbox:${input.clientNonce}`,
          title: automaticThreadTitle([{ kind: "text", text: input.text }]) ?? input.text.replace(/\s+/g, " ").slice(0, 120),
          titleSource: "auto",
          startedBy,
        },
      });
      return (
        await tx.$queryRaw<
          TaskConversationRow[]
        >`INSERT INTO task_inbox (id,"spaceId","userId","botId","threadId","clientNonce",title) VALUES (${randomUUID()},${actor.spaceId},${actor.userId},${input.botId},${thread.id},${input.clientNonce},${input.text.replace(/\s+/g, " ").slice(0, 160)}) RETURNING *`
      )[0]!;
    });
  await sendTaskConversationMessage(deps, actor, row, input, locale);
  return row;
}
