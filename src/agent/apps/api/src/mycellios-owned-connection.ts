import { devFreeKey } from "./mycellios-model-catalog.js";
import type { SecretStore } from "@mycellios/adapter-kit";
import { parseModelSecret } from "@mycellios/adapters";
import { isMycelliosBaseUrl, OPENAI_COMPATIBLE_PROVIDER_ID } from "@mycellios/contracts";
import { newestModelCredentialOrder, type PrismaClient } from "@mycellios/db";

export async function ownedMycelliosConnection(
  { prisma, secrets }: { prisma: PrismaClient; secrets: SecretStore },
  userId: string,
) {
  const credentials = await prisma.userModelCredential.findMany({
    where: { userId, provider: OPENAI_COMPATIBLE_PROVIDER_ID },
    include: { userPreferences: { where: { userId } } },
    orderBy: newestModelCredentialOrder,
  });
  for (const credential of credentials) {
    const secret = await prisma.secret.findFirst({
      where: { id: credential.secretId, userId, spaceId: null },
      select: { ciphertext: true },
    });
    if (!secret) continue;
    const saved = parseModelSecret(await secrets.load(secret.ciphertext, credential.secretId));
    if (saved.kind === "openai_compatible" && isMycelliosBaseUrl(saved.baseUrl)) {
      if (process.env.MYCELLIOS_LOCAL_ACCOUNT_ENABLED === "1" && !devFreeKey(saved.apiKey)) {
        delete saved.headers;
        delete saved.apiKey;
      }
      return { credential, saved };
    }
  }
  return null;
}
