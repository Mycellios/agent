import { HOSTED_WEB_ASSET_OBJECT_PREFIX } from "./asset-store.js";
import { createHash } from "node:crypto";
import { normalizeHostedWebImage } from "@mycellios/adapters";
import type { AdapterContext, ArtifactStore } from "@mycellios/adapter-kit";
import type { HostedWebFilesConfig } from "./files.js";

export type HostedWebAssetObject = {
  storageKey: string;
  bytes: number;
  sha256: string;
};

export function hostedWebAssetObjects(
  artifacts: ArtifactStore,
  config: Pick<HostedWebFilesConfig, "fileBytes">,
  env: Record<string, string | undefined>,
) {
  const available =
    env.MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED === "true" &&
    artifacts.describe().id === "object-artifacts";

  return {
    available,
    async put(input: Buffer, context: AdapterContext): Promise<HostedWebAssetObject | null> {
      if (!available) return null;
      context.signal.throwIfAborted();
      const image = await normalizeHostedWebImage(input, config.fileBytes);
      if (!image) return null;
      const stored = await artifacts.put({ name: "asset.webp", ...image }, context);
      return {
        storageKey: stored.id,
        bytes: image.bytes.length,
        sha256: createHash("sha256").update(image.bytes).digest("hex"),
      };
    },
    async read(object: HostedWebAssetObject, context: AdapterContext) {
      if (!available) return null;
      if (!object.storageKey.startsWith("object:") &&
          !object.storageKey.startsWith(HOSTED_WEB_ASSET_OBJECT_PREFIX)) return null;
      const bytes = await artifacts.get(object.storageKey, context);
      if (bytes.length !== object.bytes ||
          createHash("sha256").update(bytes).digest("hex") !== object.sha256) {
        return null;
      }
      return { bytes, mimeType: "image/webp" as const };
    },
  };
}
