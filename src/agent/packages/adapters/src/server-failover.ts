import { normalizeRunError } from "@mycellios/core";
import type { ModelRoleChoice, RouteCostClass } from "@mycellios/contracts";
import type { RouteHoldCause } from "@mycellios/db";
import * as z from "zod";
import { managedRefusalText } from "./managed-refusal.js";

/**
 * What a run remembers about moving to another model before it produced anything
 * (specs/model-failover/spec.md): the routes already tried, where it started and why it moved.
 */
export const FailoverRecordSchema = z.object({
  tried: z.array(z.string()).max(40),
  from: z.string().max(200),
  reason: z.enum(["limit", "unavailable"]),
  costClass: z.enum(["included", "metered", "credits"]),
  pendingCharge: z.literal(true).optional(),
  /** When the subscription the run left resets; a routine waits for it if nothing else answers. */
  resetAt: z.number().int().positive().optional(),
  /** The initial Desktop receipt is spent. Never send this run on its initial segment again. */
  desktopBackup: z.literal(true).optional(),
  /** Only a confirmed subscription refusal followed by a PC quota refusal earns the final segment. */
  desktopQuota: z.enum(["subscription", "pc"]).optional(),
  /**
   * Set while the person is asked to pay for this route (sha256 of its key). The run waits for
   * their answer and starts on this route only once the approval is recorded on it.
   */
  approval: z.string().regex(/^[a-f0-9]{64}$/).optional(),
});
export type FailoverRecord = z.infer<typeof FailoverRecordSchema>;

export function failoverRouteKey(provider: string, modelId: string, credentialId?: string | null): string {
  return JSON.stringify([provider, modelId, credentialId ?? null]);
}

/**
 * Why a failed turn may move to another model: the provider could not serve it (no balance or
 * limit, rate limit, outage, rejected key or model). Anything else keeps its own error.
 * `cause` says how long the route should rest; `reason` is what the reply tells the person.
 */
export function serverFailoverCause(
  message: string,
  now = Date.now(),
): { cause: RouteHoldCause; reason: "limit" | "unavailable"; resetAt?: number; pendingCharge?: true } | null {
  // The managed gateway replaces the HTTP 402 with this exact pre-submission refusal.
  if (message.trim() === managedRefusalText("insufficient_contribution_credits")) {
    return { cause: "billing", reason: "limit" };
  }
  // A spent or busy free allowance rests only that model: paid models on the same connection stay.
  if (message.trim() === managedRefusalText("managed_free_daily_limit_reached") ||
      message.trim() === managedRefusalText("managed_free_tier_exhausted")) {
    return { cause: "rate", reason: "limit" };
  }
  const failure = normalizeRunError(message, undefined, "en-US", now);
  if (failure.kind === "pending-charge") {
    return { cause: "unavailable", reason: "unavailable", pendingCharge: true };
  }
  if (!failure.providerFailure) return null;
  const cause: RouteHoldCause = failure.kind === "credit" || failure.kind === "spending" || failure.kind === "key"
    ? "billing"
    : failure.kind === "quota" ? "usage"
    : failure.kind === "rate" ? "rate"
    : failure.kind === "auth" ? "auth"
    : "unavailable";
  return {
    cause,
    reason: cause === "unavailable" || cause === "auth" ? "unavailable" : "limit",
    ...(failure.resetAt !== undefined ? { resetAt: failure.resetAt } : {}),
  };
}

export function serverFailoverReason(message: string): "limit" | "unavailable" | null {
  const failure = serverFailoverCause(message);
  return failure?.pendingCharge ? null : failure?.reason ?? null;
}

/** A saved route alone cannot authorize a new charge. Only an independently capped Credit route qualifies. */
export function permitsPendingChargeBackup(cost: RouteCostClass, pendingCharge?: boolean, capped = false): boolean {
  return !pendingCharge || cost === "included" || (cost === "credits" && capped);
}

/** Backups to try, in the person's order, each route once. */
export function failoverCandidates(
  chain: readonly ModelRoleChoice[],
  tried: ReadonlySet<string>,
): ModelRoleChoice[] {
  return chain.filter((choice) => !tried.has(failoverRouteKey(choice.provider, choice.modelId, choice.credentialId)));
}

/**
 * May the run move here? A route the person put in their own list may bill per use (the reply
 * tells them); one added automatically is only used when it is already paid for (included).
 */
export function movesWithoutChoice(
  choice: ModelRoleChoice,
  saved: readonly ModelRoleChoice[],
  costClass: RouteCostClass,
  /** The person turned on "Allow paid backups": any route may be used without asking. */
  allowPaid = false,
): boolean {
  if (allowPaid) return true;
  const key = failoverRouteKey(choice.provider, choice.modelId, choice.credentialId);
  const chosen = saved.some((item) => failoverRouteKey(item.provider, item.modelId, item.credentialId) === key);
  return chosen || costClass === "included";
}

/** The card that asks before moving to a route that bills the person (`allow-backup`). */
export function isBackupApprovalMessage(blocks: unknown): boolean {
  return Array.isArray(blocks) && blocks.length > 0 && blocks.every((block) => {
    if (!block || typeof block !== "object") return false;
    const ask = block as { kind?: unknown; actions?: unknown };
    return ask.kind === "ask" && Array.isArray(ask.actions) && ask.actions.length === 1 &&
      (ask.actions[0] as { id?: unknown } | undefined)?.id === "allow-backup";
  });
}
