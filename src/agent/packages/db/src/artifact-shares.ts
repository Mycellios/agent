import type { PrismaClient } from "./generated/prisma/client.js";
import { runAsSystem } from "./row-security.js";

/** A share token: 32 random bytes in base64url. */
export const ARTIFACT_SHARE_TOKEN = /^[A-Za-z0-9_-]{43}$/;

/**
 * The exact version a live share link shows, read in system context: the visitor has no
 * session. A revoked link has no row, so it resolves to nothing like an unknown token.
 */
export async function sharedArtifactByToken(db: PrismaClient, token: string) {
  if (!ARTIFACT_SHARE_TOKEN.test(token)) return null;
  return runAsSystem("artifact shares: resolve a public link to the version its owner shared", () =>
    db.artifactShare.findUnique({
      where: { token },
      select: {
        spaceId: true,
        userId: true,
        artifact: {
          select: {
            id: true,
            name: true,
            mimeType: true,
            storageKey: true,
            botId: true,
            groupId: true,
            spaceId: true,
          },
        },
      },
    }),
  );
}

export function protectedLink(db: PrismaClient, token: string) {
  if (!ARTIFACT_SHARE_TOKEN.test(token)) return null;
  return runAsSystem("identify a protected link without reading the file", () =>
    db.artifactProtectedShare.findUnique({ where: { token }, select: { id: true } }),
  );
}

export function reserveLinkAttempt(db: PrismaClient, token: string) {
  return runAsSystem("reserve one of eight password attempts per minute", async () => {
    const [row] = await db.$queryRaw<
      { id: string; salt: string; digest: string; artifactId: string }[]
    >`
      UPDATE artifact_protected_shares SET
        attempts=CASE WHEN "windowAt" <= now() - interval '1 minute' THEN 1 ELSE attempts+1 END,
        "windowAt"=CASE WHEN "windowAt" <= now() - interval '1 minute' THEN now() ELSE "windowAt" END
      WHERE token=${token} AND (attempts<8 OR "windowAt" <= now() - interval '1 minute')
      RETURNING id,salt,digest,"artifactId"`;
    return row;
  });
}

export function verifiedSnapshot(
  db: PrismaClient,
  token: string,
  proof: { id: string; digest: string; artifactId: string },
) {
  return runAsSystem("recheck pin and password generation after verification", () =>
    db.artifactProtectedShare.findUnique({
      where: { token, id: proof.id, digest: proof.digest, artifactId: proof.artifactId },
      select: {
        spaceId: true,
        userId: true,
        artifact: {
          select: {
            id: true,
            name: true,
            mimeType: true,
            storageKey: true,
            botId: true,
            groupId: true,
            spaceId: true,
          },
        },
      },
    }),
  );
}
