import { normalizeRunError, runErrorNotice } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { appendEventInTransaction, createThreadMessageInTransaction, withTransactionRetry } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";

/**
 * When a Mico ends a turn failed and nothing recovers it, the person's principal Mico, the one at
 * the top of their roster, says so in its own chat with what happened and what to do, so one
 * place tells them what needs attention instead of a row of errors. It is a plain notice: it
 * starts no model turn, spends nothing and cannot loop, and it never repeats for the same Mico
 * inside the quiet period.
 */

/** Triggers whose failure belongs to the person; helpers' failures reach the Mico that asked. */
const ESCALATING_TRIGGERS: ReadonlySet<string> = new Set(["user", "webhook", "routine"]);
/** One notice per failing Mico in this period, however many of its turns fail. */
export const PRINCIPAL_HELP_QUIET_MS = 6 * 60 * 60_000;
const MAX_NOTICE_CHARS = 500;

/** What the person can do about a failure, from what the error says; the general advice when it says nothing more. */
export function failureProposal(details: string): string {
  const failure = normalizeRunError(details);
  if (runErrorNotice(details) === "sign_in") {
    return "Sign in again to its account, in Settings or on the computer that runs it.";
  }
  if (failure.providerFailure) {
    return failure.recovery === "connection"
      ? "Reconnect its model provider in Settings → Models, and add backup models so it keeps going when a provider fails."
      : "Add backup models in Settings → Models so it keeps going when a provider fails.";
  }
  if (failure.recovery === "computer" || failure.kind === "home") {
    return "Turn on its PC and open Mycellios Desktop, or move it to a PC that is online in its computer settings.";
  }
  if (failure.recovery === "model") return "Choose another model for it in Settings → Models.";
  if (failure.kind === "context") return "Choose a model with a larger context window for it.";
  if (failure.kind === "interrupted" || failure.kind === "stalled" || failure.kind === "incomplete") {
    return "Open its chat and write \"continue\"; it picks up from where it stopped.";
  }
  return "Open its chat to read the error and ask it to try again.";
}

export function principalFailureNotice(botName: string, details: string): string {
  const name = botName.trim() || "A Mico";
  const summary = normalizeRunError(details).summary.trim().replace(/\s+/g, " ");
  const text = `${name} stopped and needs you. ${summary} ${failureProposal(details)}`;
  return text.length > MAX_NOTICE_CHARS ? `${text.slice(0, MAX_NOTICE_CHARS - 1)}…` : text;
}

/** The first Mico of the person's roster in this Space, in the order the sidebar lists them. */
export async function principalBot(
  prisma: Pick<PrismaClient, "bot">,
  owner: { spaceId: string; userId: string },
): Promise<{ id: string; threadId: string } | null> {
  const bot = await prisma.bot.findFirst({
    where: { spaceId: owner.spaceId, userId: owner.userId, archivedAt: null, thread: { isNot: null } },
    orderBy: [{ pinned: "desc" }, { position: "asc" }, { createdAt: "asc" }],
    select: { id: true, thread: { select: { id: true } } },
  });
  return bot?.thread ? { id: bot.id, threadId: bot.thread.id } : null;
}

/** Best effort: telling the person must never change how the failed turn ends. Returns whether a notice was posted. */
export async function escalateFailureToPrincipal(
  deps: { prisma: PrismaClient },
  run: { id: string; spaceId: string; userId: string; trigger: string },
  bot: { id: string; name: string },
  details: string,
  now = Date.now(),
): Promise<boolean> {
  if (!ESCALATING_TRIGGERS.has(run.trigger)) return false;
  try {
    const principal = await principalBot(deps.prisma, run);
    if (!principal || principal.id === bot.id) return false;
    const blocks = [{ kind: "meta" as const, text: principalFailureNotice(bot.name, details) }];
    return await withTransactionRetry(() => deps.prisma.$transaction(async (tx) => {
      const message = await createThreadMessageInTransaction(tx, {
        threadId: principal.threadId, botId: principal.id, role: "system", blocks, markUnread: true,
        clientNonce: `failure-help:${bot.id}:${Math.floor(now / PRINCIPAL_HELP_QUIET_MS)}`,
      });
      await appendEventInTransaction(tx, {
        spaceId: run.spaceId, threadId: principal.threadId, botId: principal.id, type: "thread.message.created",
        payload: { messageId: message.id, role: "system", blocks },
      });
      return true;
    }));
  } catch (error) {
    // A second failure of the same Mico in the quiet period hits the unique nonce: already told.
    const code = typeof error === "object" && error && "code" in error ? (error as { code?: unknown }).code : undefined;
    if (code !== "P2002") getLogger().warn("principal.failure_notice_failed", { "run.id": run.id, error: error instanceof Error ? error.name : "unknown" });
    return false;
  }
}
