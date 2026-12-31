// Shared proposal contract. No keys, sessions, routes or signing capability.
import { hash } from "node:crypto";
import { type PrismaClient, runAsTenant } from "@mycellios/db";
import { z } from "zod";
import { claim, publicKey } from "./centinela-pre-identity.js";

export const enrollment = claim.omit({ challenge: true, issuedAt: true }).extend({
  botCreatedAt: claim.shape.issuedAt,
  notBefore: claim.shape.issuedAt,
  issuerKey: claim.shape.reviewerKey,
  generation: z.uuidv4(),
});
export type Enrollment = Readonly<z.infer<typeof enrollment>>;

export function grantDigestOf(grant: Enrollment) {
  return hash("sha256", JSON.stringify(grant));
}

export function currentEnrollment(proposal: unknown): Enrollment {
  const g = enrollment.parse(proposal);
  publicKey(g.issuerKey);
  publicKey(g.reviewerKey);
  const now = Date.now();
  if (
    g.issuerKey === g.reviewerKey ||
    Date.parse(g.botCreatedAt) > Date.parse(g.notBefore) ||
    Date.parse(g.notBefore) > now ||
    now >= Date.parse(g.expiresAt)
  ) {
    throw new Error("Proposal is not current");
  }
  return g;
}

// Read-only check. The caller supplies the authenticated identity registry.
export async function checkPreOwner(prisma: Pick<PrismaClient, "bot">, proposal: unknown) {
  const g = enrollment.parse(proposal);
  const bot = await runAsTenant(g, () =>
    prisma.bot.findFirst({
      where: {
        id: g.reviewer,
        userId: g.userId,
        spaceId: g.spaceId,
        archivedAt: null,
        createdAt: new Date(g.botCreatedAt),
        agentEngine: "pi",
        space: { deletingAt: null, memberships: { some: { userId: g.userId, role: "owner" } } },
      },
      select: { id: true, userId: true, spaceId: true, createdAt: true },
    }),
  );
  if (
    bot?.id !== g.reviewer ||
    bot.spaceId !== g.spaceId ||
    bot.userId !== g.userId ||
    bot.createdAt.toISOString() !== g.botCreatedAt
  ) {
    throw new Error("PRE issuer denied");
  }
  return g;
}
