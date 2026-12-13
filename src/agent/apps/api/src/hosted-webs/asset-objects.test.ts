import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import type { AdapterContext, ArtifactStore } from "@mycellios/adapter-kit";
import { hostedWebAssetObjects } from "./asset-objects.js";

const context: AdapterContext = {
  operationId: "asset-test",
  traceId: "asset-test",
  spaceId: "test-space",
  userId: "test-user",
  signal: new AbortController().signal,
};

function store(backend: string) {
  let stored = new Uint8Array();
  return {
    describe: () => ({
      id: backend,
      contractVersion: "1",
      adapterVersion: "1",
      capabilities: { stream: false },
    }),
    put: vi.fn<ArtifactStore["put"]>(async (artifact) => {
      stored = new Uint8Array(artifact.bytes);
      return { id: "object:test", hash: String(stored.length) };
    }),
    get: vi.fn<ArtifactStore["get"]>(async () => stored),
    remove: vi.fn<ArtifactStore["remove"]>(async () => {}),
  } satisfies ArtifactStore;
}

describe("hosted web asset objects", () => {
  it("writes validated WebP and refuses mismatched object metadata", async () => {
    const backend = store("object-artifacts");
    const assets = hostedWebAssetObjects(backend, { fileBytes: 1024 }, {
      MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED: "true",
    });
    const png = await sharp({
      create: { width: 2, height: 2, channels: 3, background: "#448844" },
    }).png().toBuffer();

    const object = await assets.put(png, context);
    expect(object).not.toBeNull();
    expect(backend.put.mock.calls[0]?.[1]).toBe(context);
    expect(await assets.read(object!, context)).toMatchObject({ mimeType: "image/webp" });
    expect(await assets.read({ ...object!, sha256: "0".repeat(64) }, context)).toBeNull();
    expect(await assets.put(Buffer.from("not an image"), context)).toBeNull();
    expect(backend.put).toHaveBeenCalledTimes(1);
  });

  it("keeps assets off when only local storage is available", async () => {
    const backend = store("local-artifacts");
    const assets = hostedWebAssetObjects(backend, { fileBytes: 1024 }, {
      MYCELLIOS_HOSTED_WEB_ASSETS_ENABLED: "true",
    });
    expect(assets.available).toBe(false);
    expect(await assets.put(Buffer.from("ignored"), context)).toBeNull();
    expect(backend.put).not.toHaveBeenCalled();
  });
});
