import { normalizeRunError } from "@mycellios/core";
import type { ModelRoleChoice, RouteCostClass } from "@mycellios/contracts";
import * as z from "zod";

/**
 * What a run remembers about moving to another model before it produced anything
 * (specs/model-failover/spec.md): the routes already tried, where it started and why it moved.
 */
export const FailoverRecordSchema = z.object({
  tried: z.array(z.string()).max(40),
  from: z.string().max(200),
  reason: z.enum(["limit", "unavailable"]),
  costClass: z.enum(["included", "metered", "credits"]),
});
export type FailoverRecord = z.infer<typeof FailoverRecordSchema>;

export function failoverRouteKey(provider: string, modelId: string, credentialId?: string | null): string {
  return JSON.stringify([provider, modelId, credentialId ?? null]);
}

/**
 * Why a failed turn may move to another model: the provider could not serve it (no balance or
 * limit, rate limit, outage, rejected key or model). Anything else keeps its own error.
 */
export function serverFailoverReason(message: string): "limit" | "unavailable" | null {
  const failure = normalizeRunError(message);
  if (!failure.providerFailure) return null;
  return failure.kind === "credit" || failure.kind === "quota" || failure.kind === "spending" ||
    failure.kind === "key" || failure.kind === "rate"
    ? "limit"
    : "unavailable";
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
): boolean {
  const key = failoverRouteKey(choice.provider, choice.modelId, choice.credentialId);
  const chosen = saved.some((item) => failoverRouteKey(item.provider, item.modelId, item.credentialId) === key);
  return chosen || costClass === "included";
}
