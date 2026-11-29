import { randomUUID } from "node:crypto";
import { createAuth } from "@mycellios/auth";
import type { PrismaClient } from "@mycellios/db";
import { bootstrapUserSpace } from "@mycellios/db";

export const OWNER_PASSWORD_MIN_LENGTH = 16;

/**
 * Creates (or verifies) the private deployment's owner account, gives it its Space and closes
 * signups. Callers run it under a system database context. Shared by the `bootstrap-owner`
 * command and the light self-hosted server.
 */
export async function bootstrapOwnerAccount(
  prisma: PrismaClient,
  input: { email: string; password: string | undefined; baseURL: string; secret: string },
): Promise<{ created: boolean; verified: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (!email) throw new Error("OWNER_EMAIL is required");
  const existing = await prisma.user.findUnique({ where: { email } });
  let created = false;
  let verified = false;
  if (!existing?.emailVerified) {
    const password = input.password;
    if (!password) throw new Error("OWNER_PASSWORD is required");
    if (password.length < OWNER_PASSWORD_MIN_LENGTH)
      throw new Error(
        `OWNER_PASSWORD must contain at least ${OWNER_PASSWORD_MIN_LENGTH} characters`,
      );
    if (!input.baseURL) throw new Error("BETTER_AUTH_URL is required");
    if (!input.secret) throw new Error("BETTER_AUTH_SECRET is required");
    const auth = createAuth(prisma, {
      secret: input.secret,
      baseURL: input.baseURL,
      webOrigin: input.baseURL,
      signupsEnabled: "false",
      signupAllowlist: "",
    });
    const context = await auth.$context;
    if (existing) {
      // Never verify a public signup just because its email matches the operator's input.
      const account = await prisma.account.findFirst({
        where: { userId: existing.id, providerId: "credential" },
      });
      if (
        !account?.password ||
        !(await context.password.verify({ hash: account.password, password }))
      ) {
        throw new Error("Existing account password does not match; account was not verified");
      }
      await prisma.user.update({ where: { id: existing.id }, data: { emailVerified: true } });
    } else {
      const hash = await context.password.hash(password);
      const userId = randomUUID();
      await prisma.user.create({
        data: {
          id: userId,
          name: "Account",
          email,
          emailVerified: true,
          accounts: {
            create: {
              id: randomUUID(),
              accountId: userId,
              providerId: "credential",
              password: hash,
            },
          },
        },
      });
      created = true;
    }
    verified = true;
  }
  const user = await prisma.user.findUniqueOrThrow({ where: { email } });
  await bootstrapUserSpace(prisma, user, { signupsEnabled: "false", signupAllowlist: "" });
  await prisma.deploymentSettings.update({
    where: { id: "default" },
    data: { signupsEnabled: false, signupPolicyInitialized: true },
  });
  return { created, verified };
}
