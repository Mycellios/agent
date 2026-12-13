import type { ArtifactStore } from "@mycellios/adapter-kit";
import { createArtifactStore } from "@mycellios/adapters";
import type { PrismaClient } from "@mycellios/db";

export const HOSTED_WEB_ASSET_OBJECT_PREFIX = "asset-object:";

/** A dedicated bucket can be used without changing Agent homes or ordinary file storage. */
export function createHostedWebAssetStore(
  dataDir: string,
  prisma: PrismaClient,
  env: NodeJS.ProcessEnv,
): ArtifactStore | undefined {
  if (!env.HOSTED_WEB_ASSET_OBJECT_STORAGE_BUCKET?.trim()) return undefined;

  const store = createArtifactStore(dataDir, prisma, {
    OBJECT_STORAGE_BUCKET: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_BUCKET,
    OBJECT_STORAGE_ACCESS_KEY_ID: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_ACCESS_KEY_ID,
    OBJECT_STORAGE_SECRET_ACCESS_KEY: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_SECRET_ACCESS_KEY,
    OBJECT_STORAGE_SESSION_TOKEN: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN,
    OBJECT_STORAGE_SESSION_TOKEN_FILE: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_SESSION_TOKEN_FILE,
    OBJECT_STORAGE_ENDPOINT: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_ENDPOINT,
    OBJECT_STORAGE_REGION: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_REGION,
    OBJECT_STORAGE_PATH_STYLE: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_PATH_STYLE,
    OBJECT_STORAGE_PREFIX: env.HOSTED_WEB_ASSET_OBJECT_STORAGE_PREFIX,
  });
  const objectId = (id: string) => {
    if (!id.startsWith(HOSTED_WEB_ASSET_OBJECT_PREFIX)) throw new Error("Invalid hosted media key");
    return "object:" + id.slice(HOSTED_WEB_ASSET_OBJECT_PREFIX.length);
  };

  return {
    describe: () => store.describe(),
    async put(artifact, context) {
      const stored = await store.put(artifact, context);
      return { ...stored, id: HOSTED_WEB_ASSET_OBJECT_PREFIX + stored.id.slice("object:".length) };
    },
    async get(id, context) {
      return store.get(objectId(id), context);
    },
    async remove(id, context) {
      await store.remove(objectId(id), context);
    },
  };
}
