import type { BoatApi } from "@boatdev/sdk";
import { SandboxRateLimitError } from "@mycellios/adapter-kit";
import { z } from "zod";
import { readBodyCapped, withAbort } from "./web-ssrf.js";

export interface BoatBudgetApi {
  limitsRaw?(...args: Parameters<BoatApi["limitsRaw"]>): Promise<{ raw: Response }>;
}

// This deployment uses a personal Box 20 account with an external stop guard.
// A positive decision is a point-in-time check, never a reservation or a PRE lease.
const limitsSchema = z.object({
  ok: z.literal(true),
  teamId: z.null().optional(),
  activeSandboxPlanKey: z.literal("box_20"),
  subscriptionStatus: z.enum(["trialing", "active"]),
  subscriptionCurrentPeriodEnd: z.iso.datetime({ offset: true }),
  subscriptionQuotaSeconds: z.int().positive().max(2_000_000),
  subscriptionRemainingSeconds: z.int().positive(),
  trialComputeCapSeconds: z.int().nonnegative().nullish(),
  trialComputeUsedSeconds: z.int().nonnegative().nullish(),
  canStart: z.literal(true),
  keepGoing: z.object({ mode: z.literal("fail") }),
  nextStartDollars: z.literal(0),
});

function aboveReserve(body: unknown): boolean {
  const limits = limitsSchema.parse(body);
  if (
    limits.subscriptionRemainingSeconds > limits.subscriptionQuotaSeconds ||
    Date.parse(limits.subscriptionCurrentPeriodEnd) <= Date.now()
  )
    return false;
  if (limits.subscriptionStatus === "active") return limits.subscriptionRemainingSeconds > 72_000;
  const { trialComputeCapSeconds: cap, trialComputeUsedSeconds: used } = limits;
  return (
    cap != null &&
    used != null &&
    Math.min(limits.subscriptionRemainingSeconds, cap - used) > 18_000
  );
}

export class BoatBudgetHold extends SandboxRateLimitError {
  constructor(readonly reason: "reserve" | "unverified") {
    super();
  }
}

/** The SDK model omits the trial counters. Read the bounded raw response on the same client. */
export async function checkBoatBudget(api: BoatBudgetApi, policy: string, caller?: AbortSignal) {
  caller?.throwIfAborted();
  const timeout = AbortSignal.timeout(8_000);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  let allowed: boolean;
  try {
    if (policy !== "box_20" || !api.limitsRaw) throw new Error();
    const { raw } = await withAbort(
      api.limitsRaw({}, { signal, redirect: "error", cache: "no-store" }),
      signal,
    );
    if (raw.status !== 200 || raw.redirected) throw new Error();
    const bytes = await readBodyCapped(raw, 64 * 1024, signal);
    allowed = aboveReserve(JSON.parse(new TextDecoder().decode(bytes)));
    signal.throwIfAborted();
  } catch {
    caller?.throwIfAborted();
    // Never forward a wallet response, SDK error, credentials or validation input.
    throw new BoatBudgetHold("unverified");
  }
  if (!allowed) throw new BoatBudgetHold("reserve");
}
