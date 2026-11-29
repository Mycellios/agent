import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { AntseedModelCapabilities } from "../../../packages/adapters/src/pi-openai-compatible-provider.js";
import { osSecretStoreUsable, type OsSecretStore } from "./local-data-key.js";
import { probePairedAntseedCatalog } from "./paired-antseed-catalog.js";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";

/** The caller supplies the current authenticated relay identity, never web form data. */
export type PairedAntseedOwner = {
  userId: string;
  spaceId: string;
  deviceId: string;
};

export interface PairedAntseedSecrets {
  connect(owner: PairedAntseedOwner, reference: string, apiKey: string, signal: AbortSignal): Promise<AntseedModelCapabilities[]>;
  resolve(owner: PairedAntseedOwner, reference: string): Promise<string>;
  remove(owner: PairedAntseedOwner, reference: string): Promise<void>;
}

export function createPairedAntseedSecrets(
  userDataDir: string,
  platform: NodeJS.Platform,
  store: OsSecretStore,
): PairedAntseedSecrets {
  const fileFor = (owner: PairedAntseedOwner, reference: string) => {
    if (!/^[a-f0-9-]{36}$/i.test(reference) || !owner.userId || !owner.spaceId || !owner.deviceId)
      throw new Error("Invalid paired AntSeed connection.");
    const digest = createHash("sha256")
      .update(JSON.stringify([owner.userId, owner.spaceId, owner.deviceId, reference]))
      .digest("hex");
    return path.join(userDataDir, `paired-antseed-${digest}.secret`);
  };

  const requireStore = () => {
    if (!osSecretStoreUsable(platform, store))
      throw new Error("The Desktop system keyring is unavailable.");
  };

  return {
    async connect(owner: PairedAntseedOwner, reference: string, apiKey: string, signal: AbortSignal) {
      const file = fileFor(owner, reference);
      requireStore();
      const catalog = await probePairedAntseedCatalog(apiKey, signal);
      signal.throwIfAborted();
      if (!catalog.length) throw new Error("AntSeed returned no supported text models.");
      const ciphertext = store.encryptString(apiKey);
      if (store.decryptString(ciphertext) !== apiKey)
        throw new Error("The Desktop system keyring could not verify the saved key.");
      await writePrivateFile(file, ciphertext.toString("base64"));
      return catalog;
    },
    async resolve(owner: PairedAntseedOwner, reference: string) {
      requireStore();
      const encoded = await readPrivateFile(fileFor(owner, reference), 64 * 1024);
      if (!encoded) throw new Error("The AntSeed key is missing on this Desktop.");
      try {
        return store.decryptString(Buffer.from(encoded, "base64"));
      } catch {
        throw new Error("The AntSeed key could not be opened on this Desktop.");
      }
    },
    async remove(owner: PairedAntseedOwner, reference: string) {
      await rm(fileFor(owner, reference), { force: true });
    },
  };
}
