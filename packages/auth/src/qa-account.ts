import { randomUUID } from "node:crypto";
import type { PrismaClient, SignupPolicyEnv } from "@mycellios/db";
import { bootstrapUserSpace, recordSecurityEvent } from "@mycellios/db";

export const QA_ACCOUNT_NAME = "Release QA";

function isUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "P2002");
}

/**
 * The dedicated release QA account, created on the first sign-in that proved the QA password.
 * It has no password, SSO link or passkey, so it can only sign in through the release QA path; it
 * gets an ordinary personal Space and never deployment administration, Credits, payments or
 * nodes. An existing account with any login method, or an unverified one, is someone's real
 * account and is never adopted: the answer is null.
 */
export async function dedicatedQaUser(
  prisma: PrismaClient,
  email: string,
  policy: SignupPolicyEnv,
): Promise<string | null> {
  let user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    try {
      user = await prisma.user.create({
        data: { id: randomUUID(), name: QA_ACCOUNT_NAME, email, emailVerified: true },
      });
      await recordSecurityEvent({
        type: "auth.sign_up",
        userId: user.id,
        metadata: { via: "/sign-in/qa-password" },
      });
    } catch (error) {
      // A concurrent first sign-in created it; check that row like any existing one.
      if (!isUniqueViolation(error)) throw error;
      user = await prisma.user.findUnique({ where: { email } });
      if (!user) return null;
    }
  }
  const [accounts, passkeys] = await Promise.all([
    prisma.account.count({ where: { userId: user.id } }),
    prisma.passkey.count({ where: { userId: user.id } }),
  ]);
  if (!user.emailVerified || accounts > 0 || passkeys > 0) return null;
  if (!(await prisma.spaceMember.findFirst({ where: { userId: user.id } })))
    await bootstrapUserSpace(prisma, user, policy);
  return user.id;
}
