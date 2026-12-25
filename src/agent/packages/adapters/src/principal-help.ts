import { buildFailureHelpWakePrompt, normalizeRunError, parseModelFallbackFailure, runErrorNotice } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { appendEventInTransaction, createThreadMessageInTransaction, withTransactionRetry } from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { messageBot } from "./bot-messages.js";
import type { ExecutorDeps } from "./executor.js";

/**
 * When a Mico ends a turn failed and nothing recovers it, the person's principal Mico, the one at
 * the top of their roster, is woken with the failure: it looks into the cause, fixes what it
 * safely can and tells the person what happened and what to do, so one place handles what needs
 * attention instead of a row of errors. The alert is a message that expects no reply, so it
 * cannot loop, and it never repeats for the same Mico inside the quiet period. When the message
 * cannot be delivered, the same facts are posted as a plain notice that starts no turn.
 */

/** Triggers whose failure belongs to the person; helpers' failures reach the Mico that asked. */
const ESCALATING_TRIGGERS: ReadonlySet<string> = new Set(["user", "webhook", "routine", "delegated_task"]);
/** One notice per failing Mico in this period, however many of its turns fail. */
export const PRINCIPAL_HELP_QUIET_MS = 6 * 60 * 60_000;
const MAX_NOTICE_CHARS = 500;

/** What the person can do about a failure, from what the error says; the general advice when it says nothing more. */
export function failureProposal(details: string): string {
  const failure = normalizeRunError(details);
  const signIn = runErrorNotice(details) === "sign_in"
    ? "Sign in again to its account, in Settings or on the computer that runs it." : null;
  const exhausted = parseModelFallbackFailure(details);
  if (exhausted && (failure.providerFailure || failure.kind === "output")) {
    const failed = exhausted.backups.filter(item => item.status === "failed").length;
    const action = signIn ?? "Check availability in Settings → Models.";
    return `Backups checked (${failed} failed, ${exhausted.backups.length - failed} skipped). ${action}`;
  }
  if (signIn) return signIn;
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

/** Posts the facts in the principal's chat without starting a turn. */
async function postPrincipalNotice(
  deps: { prisma: PrismaClient },
  run: { id: string; spaceId: string },
  principal: { id: string; threadId: string },
  bot: { id: string; name: string },
  details: string,
  now: number,
): Promise<boolean> {
  const blocks = [{ kind: "meta" as const, text: principalFailureNotice(bot.name, details) }];
  try {
    return await withTransactionRetry(() => deps.prisma.$transaction(async (tx) => {
      const message = await createThreadMessageInTransaction(tx, {
        threadId: principal.threadId, botId: principal.id, role: "system", blocks, markUnread: true,
        clientNonce: `failure-help-notice:${bot.id}:${Math.floor(now / PRINCIPAL_HELP_QUIET_MS)}`,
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

/** Best effort: telling must never change how the failed turn ends. Returns whether the principal was told. */
export async function escalateFailureToPrincipal(
  deps: Pick<ExecutorDeps, "prisma" | "events" | "jobs">,
  run: { id: string; spaceId: string; threadId: string; userId: string; trigger: string; sourceMessageId?: string | null },
  bot: { id: string; name: string },
  details: string,
  now = Date.now(),
): Promise<boolean> {
  if (!ESCALATING_TRIGGERS.has(run.trigger)) return false;
  try {
    const principal = await principalBot(deps.prisma, run);
    if (!principal || principal.id === bot.id) return false;
    const report = principalFailureNotice(bot.name, details);
    const delivered = await messageBot(
      deps,
      { ...run, botId: bot.id },
      bot,
      {
        bot_id: principal.id,
        message: report,
        intent: "fyi",
        deliveryKey: `failure-help:${bot.id}:${Math.floor(now / PRINCIPAL_HELP_QUIET_MS)}`,
      },
      {
        allowTerminalSource: true,
        forceUnread: true,
        wakePrompt: buildFailureHelpWakePrompt({ from: { id: bot.id, name: bot.name }, report, proposal: failureProposal(details) }),
      },
    );
    if (delivered.ok) return !("replayed" in delivered);
    return await postPrincipalNotice(deps, run, principal, bot, details, now);
  } catch (error) {
    getLogger().warn("principal.failure_help_failed", { "run.id": run.id, error: error instanceof Error ? error.name : "unknown" });
    return false;
  }
}
