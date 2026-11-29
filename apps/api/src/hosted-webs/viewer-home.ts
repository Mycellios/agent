import { spaceRoleOf, type Actor } from "@mycellios/contracts";
import { type PrismaClient, runAsSystem } from "@mycellios/db";

/**
 * Where a hosted app's viewer keeps their own connections and Credits (phase 6): the Space they
 * are in when they own it, else their Personal Space. A Space someone else shared with them
 * belongs to that person's organization, whose wallet and connections are never the viewer's.
 * Null when the viewer has no Space of their own.
 */
export async function hostedWebViewerHome(
  db: PrismaClient,
  actor: Actor,
): Promise<{ userId: string; spaceId: string; organizationId: string } | null> {
  return runAsSystem("hosted web capabilities: find the viewer's own Space and wallet", async () => {
    const current = await db.spaceMember.findUnique({
      where: { spaceId_userId: { spaceId: actor.spaceId, userId: actor.userId } },
      select: { spaceId: true, organizationId: true, role: true },
    });
    if (current && spaceRoleOf(current.role) === "owner")
      return { userId: actor.userId, spaceId: current.spaceId, organizationId: current.organizationId };
    const personal = await db.spaceMember.findFirst({
      where: { userId: actor.userId, space: { isDefault: true, deletingAt: null } },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: { spaceId: true, organizationId: true, role: true },
    });
    if (!personal || spaceRoleOf(personal.role) !== "owner") return null;
    return { userId: actor.userId, spaceId: personal.spaceId, organizationId: personal.organizationId };
  });
}

/** A small per-process sliding window: at most `limit` hits per key per minute. */
export function minuteRateLimit(limit: number, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const at = now();
    const recent = (hits.get(key) ?? []).filter((time) => at - time < 60_000);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(at);
    hits.set(key, recent);
    if (hits.size > 10_000)
      for (const [entry, times] of hits)
        if (times.every((time) => at - time >= 60_000)) hits.delete(entry);
    return true;
  };
}
