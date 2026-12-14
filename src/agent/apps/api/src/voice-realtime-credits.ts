import {
  addRealtimeUsage,
  EMPTY_REALTIME_USAGE,
  hangUpRealtimeCall,
  openRealtimeSideband,
  type RealtimePrices,
  type RealtimeSideband,
  type RealtimeUsageTotals,
} from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import {
  creditAccount,
  InsufficientModelCreditsError,
  organizationForMember,
  type PrismaClient,
  recordUsage,
  reserveModelCredits,
  runAsSystem,
  settleModelCredits,
} from "@mycellios/db";
import { getLogger } from "@mycellios/logging";
import { randomUUID } from "node:crypto";

/**
 * Realtime calls paid with the person's Credits (specs/realtime-mico-calls/spec.md, "Paid
 * with Credits"): the operator's OpenAI key opens the call, a hold covers the call's limit
 * before it starts, and the server's control socket on the call adds up OpenAI's usage
 * reports at list price, with no margin. The call hangs up at its time limit or when its
 * cost reaches the hold; when it ends, the hold settles to what was used.
 */

export const REALTIME_CREDITS_PROVIDER = "openai-realtime";
/** Every Credits call id starts here, so recovery can find holds whose socket was lost. */
export const REALTIME_CREDITS_CALL_PREFIX = "realtime-call:";

export type RealtimeCreditsConfig = {
  apiKey: string;
  model: string;
  maxMinutes: number;
  holdUsd: number;
  prices: RealtimePrices;
};

export type RealtimeCreditsDeps = {
  prisma: PrismaClient;
  fetch?: typeof fetch;
  now?: () => number;
  openSideband?: typeof openRealtimeSideband;
};

export type RealtimeCreditsHold = {
  reservationId: string;
  callId: string;
  organizationId: string;
};

/** Whether this person can pay a call with Credits: a Credits account in this Space. */
export async function realtimeCreditsPayer(
  prisma: PrismaClient,
  actor: Actor,
): Promise<{ organizationId: string; balanceMicros: bigint } | null> {
  return runAsSystem("realtime call: read the Credits account", async () => {
    const membership = await organizationForMember(prisma, actor);
    if (!membership) return null;
    const account = await creditAccount(prisma, membership.organizationId);
    return account.mode === "credits" ? { organizationId: membership.organizationId, balanceMicros: account.balanceMicros } : null;
  });
}

/** Reserves the call's limit before OpenAI is asked; refusal leaves nothing behind. */
export async function reserveRealtimeCall(
  deps: RealtimeCreditsDeps,
  actor: Actor,
  config: Pick<RealtimeCreditsConfig, "holdUsd" | "model"> & { provider?: "openrouter-realtime" },
  payer: { organizationId: string },
): Promise<RealtimeCreditsHold> {
  const callId = REALTIME_CREDITS_CALL_PREFIX + randomUUID();
  const reservationId = await runAsSystem("realtime call: hold Credits", () =>
    reserveModelCredits(deps.prisma, payer.organizationId, config.holdUsd, {
      callId,
      userId: actor.userId,
      spaceId: actor.spaceId,
      provider: config.provider ?? REALTIME_CREDITS_PROVIDER,
      model: config.model,
    }),
  );
  return { reservationId, callId, organizationId: payer.organizationId };
}

/** OpenAI refused the call: nothing was used, so the whole hold returns at once. */
export async function releaseRealtimeHold(deps: RealtimeCreditsDeps, hold: RealtimeCreditsHold) {
  await runAsSystem("realtime call: release an unused hold", () =>
    settleModelCredits(deps.prisma, hold.reservationId, 0),
  ).catch((error: unknown) => {
    getLogger().warn("Realtime call hold could not be released", {
      callId: hold.callId,
      reason: error instanceof Error ? error.message : String(error),
    });
  });
}

const live = new Map<string, RealtimeSideband>();

/**
 * Follows a started call until it ends: adds each usage report, hangs up at the time limit
 * or once the cost reaches the hold, then settles the hold to the measured cost. A control
 * socket that never opens hangs the call up, so no call runs unmetered.
 */
export function meterRealtimeCall(
  deps: RealtimeCreditsDeps,
  actor: Actor,
  config: RealtimeCreditsConfig,
  hold: RealtimeCreditsHold,
  providerCallId: string,
) {
  const open = deps.openSideband ?? openRealtimeSideband;
  let totals: RealtimeUsageTotals = EMPTY_REALTIME_USAGE;
  let ending = false;
  const hangUp = (reason: string) => {
    if (ending) return;
    ending = true;
    getLogger().info("Realtime call hung up by the server", { callId: hold.callId, reason });
    void hangUpRealtimeCall(config.apiKey, providerCallId, deps.fetch);
  };
  const timer = setTimeout(() => hangUp("time"), config.maxMinutes * 60_000);
  timer.unref?.();
  // Record which provider call holds these Credits, so recovery can end it.
  void runAsSystem("realtime call: bind the hold to its call", () =>
    deps.prisma.modelCreditEntry.updateMany({
      where: { id: hold.reservationId, providerRequestId: null },
      data: { providerRequestId: providerCallId },
    }),
  ).catch(() => undefined);
  const sideband = open({
    apiKey: config.apiKey,
    callId: providerCallId,
    onEvent: (event) => {
      totals = addRealtimeUsage(totals, event, config.prices);
      if (totals.costUsd >= config.holdUsd) hangUp("cost");
    },
    onClose: ({ opened, failed }) => {
      clearTimeout(timer);
      live.delete(hold.callId);
      // Without its control socket the call would run unmetered: end it in every case.
      hangUp(failed || !opened ? "control socket lost" : "call ended");
      // No usage was ever read: the hold stays for the reconciler and review, never free.
      if (!opened) return;
      void settleRealtimeCall(deps, actor, config, hold, providerCallId, totals, !failed);
    },
  });
  live.set(hold.callId, sideband);
}

async function settleRealtimeCall(
  deps: RealtimeCreditsDeps,
  actor: Actor,
  config: RealtimeCreditsConfig,
  hold: RealtimeCreditsHold,
  providerCallId: string,
  totals: RealtimeUsageTotals,
  /** The socket closed normally after the call: every usage report was read. */
  complete: boolean,
) {
  // Never charge past the hold: the call hangs up there, and late reports are the operator's.
  const costUsd = Math.min(totals.costUsd, config.holdUsd);
  try {
    await runAsSystem("realtime call: settle its Credits", async () => {
      await recordUsage(
        deps.prisma,
        {
          type: "usage",
          provider: REALTIME_CREDITS_PROVIDER,
          model: config.model,
          callId: hold.callId,
          providerRequestId: providerCallId,
          inputTokens: totals.inputTokens,
          outputTokens: totals.outputTokens,
          cacheReadTokens: totals.cachedTokens,
          totalTokens: totals.inputTokens + totals.outputTokens,
          costUsd,
          costSource: "provider-usage-list-price",
          pricingVersion: "realtime-list-v1",
          pricingSnapshot: { ...config.prices, reports: totals.reports },
          usageSource: complete ? "provider-usage-events" : "provider-usage-events-partial",
        },
        {
          userId: actor.userId,
          spaceId: actor.spaceId,
          operationId: hold.callId,
          operationKind: "answer",
        },
      );
      // Every report of a call that ended under watch was read: the receipt is final.
      // A socket that broke mid-call stays pending for the reconciler and review.
      if (complete) {
        await deps.prisma.modelCreditEntry.updateMany({
          where: { id: hold.reservationId, pending: false },
          data: { reconciliationState: "complete", nextReconcileAt: null },
        });
      }
    });
  } catch (error) {
    getLogger().error("Realtime call Credits could not be settled", {
      callId: hold.callId,
      reason: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * A call whose control socket died with this server is still open at OpenAI. Any Credits
 * call older than its limit that is still pending gets hung up; its hold stays for the
 * reconciler, which settles the usage it recorded and flags the rest for review.
 */
export async function hangUpAbandonedRealtimeCalls(
  deps: RealtimeCreditsDeps,
  config: RealtimeCreditsConfig,
) {
  const now = deps.now?.() ?? Date.now();
  const before = new Date(now - (config.maxMinutes + 1) * 60_000);
  const calls = await runAsSystem("realtime call: find abandoned calls", () =>
    deps.prisma.modelCreditEntry.findMany({
      where: {
        pending: true,
        provider: REALTIME_CREDITS_PROVIDER,
        callId: { startsWith: REALTIME_CREDITS_CALL_PREFIX },
        providerRequestId: { not: null },
        createdAt: { lt: before },
      },
      select: { callId: true, providerRequestId: true },
      take: 20,
    }),
  );
  for (const call of calls) {
    if (!call.providerRequestId || (call.callId && live.has(call.callId))) continue;
    await hangUpRealtimeCall(config.apiKey, call.providerRequestId, deps.fetch);
  }
}

export function insufficientCredits(error: unknown): boolean {
  return error instanceof InsufficientModelCreditsError;
}
