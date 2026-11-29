import path from "node:path";
import {
  type DirectKeyPair,
  exportDirectPrivateKey,
  generateDirectKeyPair,
  importDirectPrivateKey,
} from "../../../packages/contracts/src/direct-channel/crypto.js";
import { type OsSecretStore, osSecretStoreUsable } from "./local-data-key.js";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";

export const DIRECT_CHANNEL_KEY_FILE = "direct-channel-key.json";

/**
 * This PC's direct-channel device key (Ed25519). It is sealed by the OS secret store; without
 * a usable store the key lives only in memory for this launch (clients then see a new PC key
 * after a restart), never in a plain file.
 */
export function directChannelKey(options: {
  profile: string;
  store: OsSecretStore;
  platform?: NodeJS.Platform;
}): () => Promise<DirectKeyPair> {
  let loading: Promise<DirectKeyPair> | undefined;
  const file = path.join(options.profile, DIRECT_CHANNEL_KEY_FILE);
  const load = async (): Promise<DirectKeyPair> => {
    const sealed = osSecretStoreUsable(options.platform ?? process.platform, options.store);
    if (sealed) {
      const raw = await readPrivateFile(file, 8_192);
      if (raw) {
        try {
          const stored = JSON.parse(raw) as { version?: unknown; value?: unknown };
          if (stored.version === 1 && typeof stored.value === "string") {
            const pkcs8 = Buffer.from(
              options.store.decryptString(Buffer.from(stored.value, "base64")),
              "base64",
            );
            return await importDirectPrivateKey(new Uint8Array(pkcs8));
          }
        } catch {
          // An unreadable key is replaced; clients pin the new key on their next ticket.
        }
      }
    }
    const generated = await generateDirectKeyPair(true);
    const pkcs8 = await exportDirectPrivateKey(generated.privateKey);
    if (sealed) {
      const value = options.store
        .encryptString(Buffer.from(pkcs8).toString("base64"))
        .toString("base64");
      await writePrivateFile(file, JSON.stringify({ version: 1, value }));
    }
    // Keep a non-extractable copy in memory.
    return importDirectPrivateKey(pkcs8);
  };
  return () => {
    loading ??= load().catch((error) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
}
