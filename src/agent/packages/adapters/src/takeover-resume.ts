import type { PrismaClient } from "@mycellios/db";
import { animationReceiptNonce, latestStudioCard } from "./animation-launch.js";
export type TakeoverResumeCheckpoint = "takeover" | "takeover-skipped";

export const TAKEOVER_RESUME_CHECKPOINTS: readonly TakeoverResumeCheckpoint[] = [
  "takeover",
  "takeover-skipped",
];

/** Shown when desktop tools are gated because the user still holds the screen. */
export const DESKTOP_HELD_FOR_TAKEOVER_MESSAGE =
  "The user has the screen. File and shell tools still work.";

export function takeoverCheckpointOf(
  checkpoint: string | null | undefined,
): TakeoverResumeCheckpoint | null {
  return checkpoint === "takeover" || checkpoint === "takeover-skipped" ? checkpoint : null;
}

export function takeoverResumeFromRelease(reason: unknown): {
  checkpoint: TakeoverResumeCheckpoint;
  promptNote: string;
} {
  if (reason === "skipped" || reason === "expired") {
    return {
      checkpoint: "takeover-skipped",
      promptNote:
        "The takeover ended without the user completing it. Continue without assuming that step was done. Do not request takeover again unless you still cannot proceed.",
    };
  }
  return {
    checkpoint: "takeover",
    promptNote:
      "The user handed the computer back. Continue using the current screen state. Do not request takeover again.",
  };
}

export type TakeoverContinuePlan = {
  resumeCheckpoint: TakeoverResumeCheckpoint | null;
  heldForTakeover: boolean;
  resumeHeldLease: boolean;
  takeoverResume: ReturnType<typeof takeoverResumeFromRelease> | null;
};

export function takeoverContinuePlan(run: {
  status: string;
  checkpoint: string | null;
}): TakeoverContinuePlan {
  const resumeCheckpoint = takeoverCheckpointOf(run.checkpoint);
  const heldForTakeover = run.status === "waiting_takeover" && !resumeCheckpoint;
  return {
    resumeCheckpoint,
    heldForTakeover,
    resumeHeldLease: heldForTakeover || Boolean(resumeCheckpoint),
    takeoverResume: resumeCheckpoint
      ? takeoverResumeFromRelease(resumeCheckpoint === "takeover-skipped" ? "skipped" : "done")
      : null,
  };
}

/** Observed status and checkpoint so a concurrent release cannot be claimed away. */
export function continueRunClaimFence(run: { status: string; checkpoint: string | null }) {
  return {
    status: run.status,
    checkpoint: run.checkpoint,
  };
}

/** If release stamped a checkpoint while this continue was held, rebuild the plan from it. */
export function refreshTakeoverContinuePlan(
  plan: TakeoverContinuePlan,
  current: { status: string; checkpoint: string | null },
): TakeoverContinuePlan {
  if (!plan.heldForTakeover) return plan;
  if (!takeoverCheckpointOf(current.checkpoint)) return plan;
  return takeoverContinuePlan(current);
}

/**
 * Conversations without a side lane of their own: the Mico's main chat, a group chat and an
 * external conversation. Each may run beside a takeover held for another conversation.
 */
export function isUnlanedConversation(
  thread:
    | { botId?: string | null; groupId?: string | null; externalConversationId?: string | null }
    | null
    | undefined,
  botId: string,
): boolean {
  return Boolean(
    thread && (thread.botId === botId || thread.groupId || thread.externalConversationId),
  );
}

/**
 * Turns of those conversations that may start without the computer while another conversation of the same
 * Mico holds it for a person's takeover: they reserve it before their first computer tool.
 * The dispatch scan and the executor share this rule, so a dispatched turn is never requeued
 * over that lease. A turn with an approved action or local video still to run keeps waiting:
 * it may need the computer, and refusing it there would lose the approval.
 */
export async function turnsBesideTakeover(
  prisma: PrismaClient,
  turns: {
    runId: string;
    spaceId: string;
    userId: string;
    botId: string;
    threadId: string;
    holderRunId: string;
  }[],
): Promise<Set<string>> {
  if (!turns.length) return new Set();
  const holders = await prisma.run.findMany({
    where: { id: { in: turns.map((turn) => turn.holderRunId) }, status: "waiting_takeover" },
    select: { id: true, botId: true, threadId: true },
  });
  const beside = turns.filter((turn) =>
    holders.some(
      (holder) =>
        holder.id === turn.holderRunId &&
        holder.botId === turn.botId &&
        holder.threadId !== turn.threadId,
    ),
  );
  if (!beside.length) return new Set();
  const approved = await prisma.externalEffect.findMany({
    where: { runId: { in: beside.map((turn) => turn.runId) }, status: "approved" },
    select: { runId: true },
  });
  const replaying = new Set(approved.map((effect) => effect.runId));
  const admitted = new Set<string>();
  for (const turn of beside) {
    if (!replaying.has(turn.runId) && !(await localVideoPending(prisma, turn)))
      admitted.add(turn.runId);
  }
  return admitted;
}

/**
 * Whether this run holds an approved video card that renders on this computer and has not
 * attached its video. A quote request, a closed card and ordinary turns do not. An unreadable
 * card keeps its own turn waiting without stopping the others.
 */
async function localVideoPending(
  prisma: PrismaClient,
  turn: { runId: string; spaceId: string; userId: string; threadId: string },
): Promise<boolean> {
  const latest = await latestStudioCard(prisma, turn).catch(() => "unreadable" as const);
  if (latest === "unreadable") return true;
  if (
    latest?.card.engine !== "local-animation" ||
    !latest.choice ||
    latest.choice.requestVideoQuote
  )
    return false;
  const { spaceId, userId, runId } = turn;
  return !(await prisma.artifact.findUnique({
    where: {
      spaceId_userId_clientNonce: { spaceId, userId, clientNonce: animationReceiptNonce(runId) },
    },
    select: { id: true },
  }));
}
