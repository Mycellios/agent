import type { ModelCallObserver } from "@mycellios/adapter-kit";
import { isMycelliosBaseUrl, OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { HOSTED_MODEL_CREDITS_REQUIRED_ERROR } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import {
  assertSharedMicoAllowanceLeft,
  creditAccount,
  organizationForMember,
  recordModelCreditReceipt,
  reserveModelCredits,
  RunLeaseLostError,
  SharedMicoUnavailableError,
  sharedMicoAllowance,
  sharedChannelMembership,
  sharedMicoAccess,
} from "@mycellios/db";

export class HostedModelCreditsRequiredError extends Error {}

/**
 * The Space member whose turn on a shared Mico this is (specs/space-members). The Mico's owner
 * pays; each call must still be shared with them and fit their allowance for the UTC day.
 */
export interface ModelCallRequester {
  userId: string;
  botId: string;
  runId: string;
  channelThreadId?: string;
}

type Scope = { userId: string; spaceId: string };

async function assertChannelParticipant(
  prisma: PrismaClient,
  scope: Scope,
  requester: ModelCallRequester,
  threadId: string,
) {
  const participant = await sharedChannelMembership(prisma, {
    spaceId: scope.spaceId,
    userId: requester.userId,
    threadId,
  });
  if (!participant || participant.ownerUserId !== scope.userId)
    throw new SharedMicoUnavailableError();
}

/**
 * The coordinator resolves this stable route exclusively to exact-zero AntSeed offers.
 * Keep the authorization guard on every call while the coordinator owns all accounting.
 */
export function mycelliosFreeChannelObserver(
  prisma: PrismaClient,
  scope: Scope,
  route: { provider: string; modelId: string; baseUrl?: string },
  requester?: ModelCallRequester,
): ModelCallObserver | undefined {
  const threadId = requester?.channelThreadId;
  const freeModelId = "mycellios/managed/free";
  if (!requester || !threadId || route.provider !== OPENAI_COMPATIBLE_PROVIDER_ID ||
      route.modelId !== freeModelId || !isMycelliosBaseUrl(route.baseUrl)) return undefined;

  return {
    beforeCall: async (call) => {
      if (call.modelId !== freeModelId) throw new SharedMicoUnavailableError();
      await assertChannelParticipant(prisma, scope, requester, threadId);
      if (requester.userId !== scope.userId) {
        const access = await sharedMicoAccess(prisma, {
          spaceId: scope.spaceId,
          memberUserId: requester.userId,
          botId: requester.botId,
        });
        if (!access) throw new SharedMicoUnavailableError();
        await assertSharedMicoAllowanceLeft(prisma, access);
      }
      return "coordinator-free";
    },
    afterCall: () => {},
  };
}

/** Only deployment credentials are metered; a personal connection never reaches this boundary. */
export async function hostedModelCreditObserver(
  prisma: PrismaClient,
  scope: Scope,
  requester?: ModelCallRequester,
  desktopTool?: { botId: string; leaseOwner: string; leaseFence: number },
  /** Hold every reservation to this worker's lease on its run (the evening check of open loops). */
  runLease?: { runId: string; leaseOwner: string; leaseFence: number },
): Promise<ModelCallObserver> {
  const membership = await organizationForMember(prisma, scope);
  if (!membership || (desktopTool && !membership.isOwner)) throw new Error("Model credit account is unavailable");
  const account = await creditAccount(prisma, membership.organizationId);
  if (account.mode !== "credits")
    throw new HostedModelCreditsRequiredError(HOSTED_MODEL_CREDITS_REQUIRED_ERROR);
  return {
    beforeCall: async (call) => {
      // A leased run's calls are its own: a call of another run never borrows its lease.
      if (runLease && (call.runId ?? runLease.runId) !== runLease.runId) throw new RunLeaseLostError();
      const attribution = {
        callId: call.callId,
        userId: scope.userId,
        spaceId: scope.spaceId,
        runId: runLease ? runLease.runId : call.runId,
        provider: call.provider,
        model: call.modelId,
        ...(desktopTool ? { desktopTool } : {}),
        ...(runLease ? { runLease } : {}),
      };
      const maxCostUsd = call.maxCostUsd ?? Number.NaN;
      if (requester?.channelThreadId)
        await assertChannelParticipant(prisma, scope, requester, requester.channelThreadId);
      if (!requester || (requester.channelThreadId && requester.userId === scope.userId))
        return reserveModelCredits(prisma, membership.organizationId, maxCostUsd, attribution);
      // Read again before every paid call: unsharing or removal stops a turn already running.
      const allowance = await sharedMicoAllowance(prisma, {
        spaceId: scope.spaceId,
        memberUserId: requester.userId,
        botId: requester.botId,
      });
      if (!allowance) throw new SharedMicoUnavailableError();
      return reserveModelCredits(
        prisma,
        membership.organizationId,
        maxCostUsd,
        {
          ...attribution,
          // A member's holds count against their allowance through their run.
          runId: call.runId ?? requester.runId,
          requestedByUserId: requester.userId,
        },
        undefined,
        allowance,
      );
    },
    afterCall: (reservationId, usage) => recordModelCreditReceipt(prisma, reservationId, usage),
    onRequestId: async (id, providerRequestId) => {
      await prisma.modelCreditEntry.updateMany({
        where: { id, providerRequestId: null },
        data: { providerRequestId },
      });
    },
  };
}
