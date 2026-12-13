import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { probePairedAntseedCatalog } from "./paired-antseed-catalog.js";
import { createPairedAntseedSecrets } from "./paired-antseed-secrets.js";

vi.mock("./paired-antseed-catalog.js", () => ({
  probePairedAntseedCatalog: vi.fn(),
}));

const owner = { userId: "owner", spaceId: "space", deviceId: "device" };
const reference = "f4f1cb95-99dd-4355-af66-66e9b868c4b2";
const keyring = {
  isEncryptionAvailable: () => true,
  encryptString: (value: string) => Buffer.from(value).reverse(),
  decryptString: (value: Buffer) => Buffer.from(value).reverse().toString(),
};

describe("paired Desktop AntSeed credential storage", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "paired-antseed-"));
    vi.mocked(probePairedAntseedCatalog).mockReset();
  });
  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("opens a saved key only under the original account, Space and device", async () => {
    vi.mocked(probePairedAntseedCatalog).mockResolvedValue([{ id: "catalog-model" }]);
    const secrets = createPairedAntseedSecrets(directory, "win32", keyring);
    await secrets.connect(owner, reference, "fixture-key", new AbortController().signal);
    await expect(secrets.resolve(owner, reference)).resolves.toBe("fixture-key");
    for (const field of ["userId", "spaceId", "deviceId"] as const)
      await expect(secrets.resolve({ ...owner, [field]: "other" }, reference)).rejects.toThrow("missing");
    await secrets.remove(owner, reference);
    await expect(secrets.resolve(owner, reference)).rejects.toThrow("missing");
  });

  it("does not transmit or save a key when an OS keyring is unavailable", async () => {
    const secrets = createPairedAntseedSecrets(directory, "linux", {
      ...keyring,
      getSelectedStorageBackend: () => "basic_text",
    });
    await expect(secrets.connect(owner, reference, "fixture-key", new AbortController().signal))
      .rejects.toThrow("keyring is unavailable");
    expect(probePairedAntseedCatalog).not.toHaveBeenCalled();
    expect(await readdir(directory)).toEqual([]);
  });
});
