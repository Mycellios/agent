import type { PrismaClient } from "./client.js";

/**
 * Memory of exhausted model routes (specs/model-failover/spec.md): a route whose provider failed
 * lately is skipped until it has had time to recover, so turns start on a healthy backup instead
 * of failing first. The table is additive; where it does not exist yet every call is a no-op.
 */
export type RouteHoldCause = "billing" | "usage" | "rate" | "auth" | "unavailable";

export type RouteHold = {
  provider: string;
  /** Empty: every connection of the provider. */
  credentialId: string;
  /** Empty: every model of the connection. */
  modelId: string;
  cause: RouteHoldCause;
  until: Date;
  failures: number;
  updatedAt: Date;
};

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A failure this long after the previous one starts the backoff again. */
const FORGET_AFTER = 48 * HOUR;

/** How long a route rests after its `failures`-th failure in a row. */
export function holdDurationMs(cause: RouteHoldCause, failures: number, now: number, resetAt?: number): number {
  const repeats = Math.min(Math.max(failures, 1) - 1, 10);
  switch (cause) {
    case "billing":
      return Math.min(5 * HOUR * 2 ** repeats, 24 * HOUR);
    case "usage":
      // Until the reset when the provider said when; otherwise an hour.
      return resetAt !== undefined && resetAt > now && resetAt - now <= 7 * 24 * HOUR ? resetAt - now : HOUR;
    case "rate":
      return 5 * MINUTE;
    case "auth":
      return 24 * HOUR;
    case "unavailable":
      return Math.min(2 * MINUTE * 2 ** repeats, 30 * MINUTE);
  }
}

/** A sign-in or balance covers the whole connection; an outage or rate limit only the model. */
export function holdCoversConnection(cause: RouteHoldCause): boolean {
  return cause === "billing" || cause === "usage" || cause === "auth";
}

type HoldClient = Pick<PrismaClient, "modelRouteHold">;

export async function listRouteHolds(prisma: HoldClient, userId: string): Promise<RouteHold[]> {
  try {
    const rows = await prisma.modelRouteHold.findMany({ where: { userId } });
    return rows.map((row) => ({
      provider: row.provider,
      credentialId: row.credentialId,
      modelId: row.modelId,
      cause: row.cause as RouteHoldCause,
      until: row.until,
      failures: row.failures,
      updatedAt: row.updatedAt,
    }));
  } catch {
    return [];
  }
}

/** The active hold on a route, if any. A connection saved again since the hold is trusted again. */
export function activeRouteHold(
  holds: readonly RouteHold[],
  route: { provider: string; modelId: string; credentialId?: string | null; credentialUpdatedAt?: Date | null },
  now: number,
): RouteHold | undefined {
  return holds.find((hold) =>
    hold.provider === route.provider &&
    hold.until.getTime() > now &&
    (hold.credentialId === "" || !route.credentialId || hold.credentialId === route.credentialId) &&
    (hold.modelId === "" || hold.modelId === route.modelId) &&
    !(route.credentialUpdatedAt && route.credentialUpdatedAt.getTime() > hold.updatedAt.getTime()));
}

export async function recordRouteHold(
  prisma: HoldClient,
  input: {
    userId: string;
    provider: string;
    credentialId?: string | null;
    modelId: string;
    cause: RouteHoldCause;
    resetAt?: number;
    now?: number;
  },
): Promise<void> {
  const now = input.now ?? Date.now();
  const credentialId = input.credentialId ?? "";
  const modelId = holdCoversConnection(input.cause) && credentialId ? "" : input.modelId;
  try {
    const key = { userId: input.userId, provider: input.provider, credentialId, modelId };
    const previous = await prisma.modelRouteHold.findUnique({
      where: { userId_provider_credentialId_modelId: key },
    });
    const failures = previous && now - previous.updatedAt.getTime() < FORGET_AFTER
      ? Math.min(previous.failures + 1, 1000)
      : 1;
    const until = new Date(now + holdDurationMs(input.cause, failures, now, input.resetAt));
    await prisma.modelRouteHold.upsert({
      where: { userId_provider_credentialId_modelId: key },
      create: { ...key, cause: input.cause, until, failures },
      update: { cause: input.cause, until, failures },
    });
  } catch {
    // The table is added by a migration; without it the memory is simply off.
  }
}

/** A route that answered is healthy again: its holds, active or expired, are cleared. */
export async function clearRouteHolds(
  prisma: HoldClient,
  input: { userId: string; provider: string; credentialId?: string | null; modelId: string },
): Promise<void> {
  try {
    await prisma.modelRouteHold.deleteMany({
      where: {
        userId: input.userId,
        provider: input.provider,
        credentialId: { in: input.credentialId ? ["", input.credentialId] : [""] },
        modelId: { in: ["", input.modelId] },
      },
    });
  } catch {
    // See recordRouteHold.
  }
}

/** "Try again now": the user's resting routes, all of them or one exact route, are cleared. */
export async function releaseRouteHolds(
  prisma: HoldClient,
  input: { userId: string; provider?: string; credentialId?: string; modelId?: string },
): Promise<void> {
  try {
    await prisma.modelRouteHold.deleteMany({
      where: {
        userId: input.userId,
        ...(input.provider === undefined
          ? {}
          : {
              provider: input.provider,
              credentialId: input.credentialId ?? "",
              modelId: input.modelId ?? "",
            }),
      },
    });
  } catch {
    // See recordRouteHold.
  }
}
