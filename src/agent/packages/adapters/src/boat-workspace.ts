import { createHash } from "node:crypto";
import path from "node:path";
import type { PortableFile } from "@mycellios/adapter-kit";
import { normalizeWorkspacePath, shellQuote } from "./computer-support.js";
import { PORTABLE_TRANSFER_BATCH_BYTES } from "./computer-workspace.js";

const MAX_BATCH_FILES = 256;

/** The first line is a JSON list of [relative path, size, executable], followed by raw bytes.
 * Count the encoded names against the budget. Only a single oversized file can exceed it. */
export async function* boatRestoreBatches(files: AsyncIterable<PortableFile>, signal: AbortSignal) {
  let entries: string[] = [];
  let contents: Uint8Array[] = [];
  let size = 3; // [] and newline
  let bytes = 0;
  function flush() {
    const data = Buffer.concat([Buffer.from(`[${entries.join(",")}]\n`), ...contents]);
    const batch = { data, files: entries.length, bytes };
    entries = [];
    contents = [];
    bytes = 0;
    size = 3;
    return batch;
  }
  for await (const file of files) {
    signal.throwIfAborted();
    const name = file.path;
    if (
      !name ||
      name.includes("\0") ||
      Buffer.byteLength(name) > 4096 ||
      Buffer.from(name).toString("utf8") !== name ||
      path.win32.isAbsolute(name) ||
      normalizeWorkspacePath(name) !== name
    ) {
      throw new Error("Path escapes the computer workspace");
    }
    const entry = JSON.stringify([name, file.content.byteLength, Boolean(file.executable)]);
    const length = Buffer.byteLength(entry) + file.content.byteLength;
    if (entries.length && size + 1 + length > PORTABLE_TRANSFER_BATCH_BYTES) yield flush();
    signal.throwIfAborted();
    size += length + (entries.length ? 1 : 0);
    entries.push(entry);
    contents.push(file.content);
    bytes += file.content.byteLength;
    if (entries.length === MAX_BATCH_FILES || size >= PORTABLE_TRANSFER_BATCH_BYTES) yield flush();
  }
  signal.throwIfAborted();
  if (entries.length) yield flush();
}

// Python 3 is part of the prepared desktop. Keep untrusted names and bytes out of command
// text. Open each directory relative to its parent without following links. Replacing a
// directory entry, instead of truncating its target, also avoids writes through hard links.
const RESTORE = `
import hashlib, json, os, sys, uuid
root, packet, expected = sys.argv[1:]
directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
chunk = 1024 * 1024
with os.fdopen(os.open(packet, os.O_RDONLY | os.O_NOFOLLOW), "rb") as src:
    os.unlink(packet)
    digest = hashlib.sha256()
    for block in iter(lambda: src.read(chunk), b""):
        digest.update(block)
    if digest.hexdigest() != expected:
        raise ValueError("invalid restore batch")
    src.seek(0)
    entries = json.loads(src.readline())
    total = 0
    for name, size, executable in entries:
        parts = name.split("/")
        if any(p in ("", ".", "..") for p in parts):
            raise ValueError("invalid path")
        parent = os.open(root, directory)
        try:
            for part in parts[:-1]:
                try:
                    os.mkdir(part, 0o700, dir_fd=parent)
                except FileExistsError:
                    pass
                child = os.open(part, directory, dir_fd=parent)
                os.close(parent)
                parent = child
            tmp = ".restore-" + uuid.uuid4().hex
            fd = os.open(tmp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=parent)
            try:
                with os.fdopen(fd, "wb") as dst:
                    left = size
                    while left:
                        block = src.read(min(chunk, left))
                        if not block:
                            raise ValueError("truncated restore batch")
                        dst.write(block)
                        left -= len(block)
                    os.fchmod(fd, 0o700 if executable else 0o600)
                os.replace(tmp, parts[-1], src_dir_fd=parent, dst_dir_fd=parent)
            except BaseException:
                os.unlink(tmp, dir_fd=parent)
                raise
        finally:
            os.close(parent)
        total += size
    if src.read(1):
        raise ValueError("trailing restore data")
    print(len(entries), total)
`;

export function boatRestoreCommand(root: string, packet: string, data: Buffer) {
  const digest = createHash("sha256").update(data).digest("hex");
  return ["python3", "-I", "-c", RESTORE, root, packet, digest].map(shellQuote).join(" ");
}
