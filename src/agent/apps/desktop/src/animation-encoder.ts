import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, lstat, mkdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGunzip } from "node:zlib";
import pins from "./animation-encoders.json" with { type: "json" };

// Standalone FFmpeg, downloaded from the publisher only on an approved first use.
// Release, sources and license: https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1
const target = `${process.platform}-${process.arch}`;
export const animationEncoderSupported = Object.hasOwn(pins, target);

function verify(bytes: number, sha256: string) {
  let received = 0;
  const digest = createHash("sha256");
  return new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      if (received > bytes) return done(new Error("Video encoder exceeds pinned size."));
      digest.update(chunk);
      done(null, chunk);
    },
    flush(done) {
      done(received === bytes && digest.digest("hex") === sha256 ? undefined : new Error("Video encoder integrity check failed."));
    },
  });
}

export async function prepareAnimationEncoder(userDataDir: string, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!animationEncoderSupported) throw new Error("Video encoding is unavailable on this platform.");
  const pin = pins[target as keyof typeof pins];
  const dir = join(userDataDir, "animation-tools");
  await mkdir(dir, { mode: 0o700, recursive: true });
  const folder = await lstat(dir);
  if (!folder.isDirectory() || folder.isSymbolicLink()) throw new Error("Invalid video tools directory.");
  const file = join(dir, "ffmpeg-" + pin.sha256 + (process.platform === "win32" ? ".exe" : ""));
  const info = await lstat(file).catch((error) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  if (info) {
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error("Invalid video encoder file.");
    if (info.size === pin.bytes) {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file, { signal })) hash.update(chunk);
      if (hash.digest("hex") === pin.sha256) {
        if (process.platform !== "win32" && !(info.mode & 0o100)) await chmod(file, 0o700);
        return file;
      }
    }
  }

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(300_000)]);
  const url = `https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-${target}.gz`;
  const response = await fetch(url, { signal: deadline, credentials: "omit" });
  if (!response.ok || !response.body) throw new Error("Video encoder download failed.");
  const temporary = join(dir, randomUUID() + ".partial");
  try {
    await pipeline(
      Readable.fromWeb(response.body as never),
      verify(pin.compressedBytes, pin.compressedSha256),
      createGunzip(),
      verify(pin.bytes, pin.sha256),
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }),
      { signal: deadline },
    );
    deadline.throwIfAborted();
    if (process.platform !== "win32") await chmod(temporary, 0o700);
    await rename(temporary, file);
    return file;
  } finally {
    await rm(temporary, { force: true });
  }
}
