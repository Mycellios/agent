import { createHash } from "node:crypto";
import { link, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prepareAnimationEncoder } from "./animation-encoder.js";
import pins from "./animation-encoders.json" with { type: "json" };

// Keep the real download, streaming validators and cache. Only the release
// checksums and HTTP response are replaced with a tiny, inert fixture.
vi.mock("./animation-encoders.json", async () => {
  const { createHash } = await import("node:crypto");
  const { gzipSync } = await import("node:zlib");
  const data = Buffer.from("encoding fixture");
  const compressed = gzipSync(data);
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  return { default: { [process.platform + "-" + process.arch]: {
    bytes: data.length, sha256: digest(data),
    compressedBytes: compressed.length, compressedSha256: digest(compressed),
  } } };
});

const data = Buffer.from("encoding fixture");
const compressed = gzipSync(data);
const pin = Object.values(pins)[0]!;
const download = vi.fn(async () => new Response(Uint8Array.from(compressed)));
let root: string;
const prepare = (signal = new AbortController().signal) => prepareAnimationEncoder(root, signal);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "video-encoder-"));
  vi.stubGlobal("fetch", download.mockClear());
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(root, { recursive: true, force: true });
});

describe("the first-use Desktop encoder", () => {
  it("verifies the compressed and decoded data, reuses the file and repairs a same-size corruption", async () => {
    const file = await prepare();
    expect(await readFile(file)).toEqual(data);
    expect(download).toHaveBeenCalledWith(
      "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-" + process.platform + "-" + process.arch + ".gz",
      expect.objectContaining({ credentials: "omit" }),
    );
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o700);
    expect(await prepare()).toBe(file);
    expect(download).toHaveBeenCalledTimes(1);
    await writeFile(file, Buffer.alloc(data.length));
    expect(await readFile(await prepare())).toEqual(data);
    expect(download).toHaveBeenCalledTimes(2);
  });

  it("leaves no temporary or executable file after a truncated, substituted or oversized download", async () => {
    for (const bad of [compressed.subarray(1), Buffer.alloc(compressed.length), Buffer.concat([compressed, data])]) {
      download.mockResolvedValueOnce(new Response(Uint8Array.from(bad)));
      await expect(prepare()).rejects.toThrow();
      expect(await readdir(join(root, "animation-tools"))).toEqual([]);
    }
  });

  it("rejects an incorrect decoded hash even when the compressed bytes are authentic", async () => {
    const saved = pin.sha256;
    try {
      pin.sha256 = createHash("sha256").update("other").digest("hex");
      await expect(prepare()).rejects.toThrow("integrity");
      expect(await readdir(join(root, "animation-tools"))).toEqual([]);
    } finally {
      pin.sha256 = saved;
    }
  });

  it("does no work after cancellation or when an existing path points at a shared file", async () => {
    await expect(prepare(AbortSignal.abort())).rejects.toThrow();
    expect(await readdir(root)).toEqual([]);
    const dir = join(root, "animation-tools");
    await mkdir(dir);
    const outside = join(root, "unrelated");
    await writeFile(outside, data);
    await link(outside, join(dir, "ffmpeg-" + pin.sha256 + (process.platform === "win32" ? ".exe" : "")));
    await expect(prepare()).rejects.toThrow("Invalid video encoder");
    expect(download).not.toHaveBeenCalled();
    expect(await readFile(outside)).toEqual(data);
  });
});
