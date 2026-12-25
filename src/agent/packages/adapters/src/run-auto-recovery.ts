import { pendingManagedCharge } from "@mycellios/contracts";
import { isInterruptedRunError, MODEL_OUTPUT_LIMIT_ERROR, normalizeRunError, parseModelFallbackFailure } from "@mycellios/core";
import { managedRefusalText } from "./managed-refusal.js";
import { isTransientModelError, TransientModelError } from "@mycellios/adapter-kit";

/**
 * A turn that failed before doing anything, for a reason that clears by itself, goes back to the
 * queue and starts again later instead of failing. The person never sees a failure, a
 * notification or a "Needs you" row for it unless every try fails. The waits grow, so an outage
 * that lasts a few hours is covered, and the number of tries is bounded by this list.
 */
export const AUTO_RECOVERY_DELAYS_MS = [2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;

/**
 * Triggers that never recover this way: a routine has its own retry and its next scheduled run,
 * and a channel message is answered through the channel's own delivery.
 */
const EXCLUDED_TRIGGERS: ReadonlySet<string> = new Set(["routine", "messaging"]);

/** Only for a fresh, owned Pi webhook. Every attempted route must have a known safe failure.
 * A refused balance can recover through another route, never by retrying a lone empty wallet. */
export function recoverableWebhookFailure(message: string): boolean {
  if (pendingManagedCharge(message) || isInterruptedRunError(message)) return false;
  const chain = parseModelFallbackFailure(message);
  const failures = chain
    ? [chain.primaryError, ...chain.backups.filter(item => item.status === "failed").map(item => item.reason)]
    : [message];
  // Skipped routes and permanent refusals cannot supply a reason to retry.
  let retryable = false;
  for (const reason of failures) {
    if (pendingManagedCharge(reason)) return false;
    if (reason === managedRefusalText("insufficient_contribution_credits") ||
        reason === "Not enough model credits. Add credits in Billing or connect your own API key." ||
        normalizeRunError(reason).kind === "quota" ||
        /(?:OpenCode Go |monthly )(?:monthly )?(?:usage )?limit is used up/i.test(reason))
      continue;
    if (reason !== MODEL_OUTPUT_LIMIT_ERROR && reason !== managedRefusalText("managed_free_tier_exhausted") &&
        !isTransientModelError(reason)) return false;
    retryable = true;
  }
  return retryable;
}

/** Cheap checks first, so the caller counts the tries only for a run that could recover. */
export function mayAutoRecover(trigger: string, error: unknown, message: string): boolean {
  return !EXCLUDED_TRIGGERS.has(trigger) && isSelfClearingRunFailure(error, message);
}

/**
 * Failures with no action for the person: the model provider had an outage, the native agent
 * process crashed on start, or the sandbox host failed with a server error. A sign-in, a plan
 * limit, a missing PC or a choice of model need the person, so they are never retried silently.
 */
export function isSelfClearingRunFailure(error: unknown, message: string): boolean {
  if (pendingManagedCharge(message)) return false;
  if (error instanceof TransientModelError) return true;
  return /^Native agent exited before completion\b/.test(message) ||
    /^sandbox provision failed: 5\d\d\b/.test(message) ||
    /^Internal server error\.?$/i.test(message.trim());
}

/**
 * How long to wait before trying the run again, or undefined when it must fail now: the failure
 * needs the person, the trigger recovers elsewhere, or the tries are used up. `attempts` counts
 * the tries made so far, including the one that just failed.
 */
export function autoRecoveryDelayMs(input: {
  error: unknown;
  message: string;
  trigger: string;
  attempts: number;
}): number | undefined {
  if (!mayAutoRecover(input.trigger, input.error, input.message)) return undefined;
  return delayForAttempt(input.attempts);
}

export function delayForAttempt(attempts: number): number | undefined {
  if (!Number.isInteger(attempts) || attempts < 1) return undefined;
  return AUTO_RECOVERY_DELAYS_MS[attempts - 1];
}
