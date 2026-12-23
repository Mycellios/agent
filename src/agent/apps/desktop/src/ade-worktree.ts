import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { AdeAction, AdeResult } from "@mycellios/contracts";
import { git } from "./project-workspaces.js";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const limit = 512 * 1024;
function safe(part: string) {
  return (
    !!part &&
    !/[\\/:\x00-\x1f]|[. ]$/.test(part) &&
    !/^(\.git|git~\d+|con|prn|aux|nul|com\d|lpt\d)$/i.test(part)
  );
}
async function resolve(root: string, relative: string) {
  if (typeof relative !== "string" || relative.length > 4096) throw Error("Invalid file");
  let target = root;
  for (const part of relative ? relative.split("/") : []) {
    if (!safe(part)) throw Error("Invalid file");
    target = path.join(target, part);
    if ((await lstat(target)).isSymbolicLink()) throw Error("Linked paths are unavailable");
  }
  if ((await realpath(target)) !== target) throw Error("Invalid workspace path");
  return target;
}
async function read(target: string) {
  const meta = await lstat(target);
  if (!meta.isFile() || meta.nlink !== 1 || meta.size > limit)
    throw Error("Choose a regular UTF-8 file up to 512 KiB.");
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const stat = await handle.stat();
    if (stat.dev !== meta.dev || stat.ino !== meta.ino || stat.nlink !== 1) throw Error("File changed");
    const bytes = Buffer.alloc(limit + 1);
    let size = 0;
    while (size <= limit) {
      const { bytesRead } = await handle.read(bytes, size, bytes.length - size, null);
      if (!bytesRead) break;
      size += bytesRead;
    }
    const data = bytes.subarray(0, size);
    if (size > limit || data.includes(0)) throw Error("Choose a small text file.");
    return {
      text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data),
      version: hash(data),
    };
  } finally {
    await handle.close();
  }
}
const saving = new Set<string>();
export async function files(
  root: string,
  a: Extract<AdeAction, { path: string }>,
  validate: () => Promise<void>,
): Promise<AdeResult> {
  const target = await resolve(root, a.path);
  if (a.kind === "list") {
    const entries = [];
    for await (const row of await opendir(target)) {
      if (safe(row.name) && (row.isDirectory() || row.isFile()))
        entries.push({ name: row.name, directory: row.isDirectory() });
      if (entries.length > 3000) throw Error("Directory exceeds 3000 entries.");
    }
    return {
      entries: entries.sort(
        (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
      ),
    };
  }
  if (a.kind === "read") return read(target);
  if (
    a.kind !== "save" ||
    typeof a.text !== "string" ||
    Buffer.byteLength(a.text) > limit ||
    a.text.includes("\0") ||
    saving.has(target)
  )
    throw Error("Invalid or busy file");
  saving.add(target);
  const tmp = path.join(path.dirname(target), ".ade-" + randomUUID());
  try {
    const mode = (await lstat(target)).mode & 0o777;
    const out = await open(tmp, "wx", 0o600);
    try {
      await out.writeFile(a.text);
      await out.chmod(mode);
      await out.sync();
    } finally {
      await out.close();
    }
    await validate();
    if ((await read(await resolve(root, a.path))).version !== a.version)
      throw Error("File changed on disk. Reopen before saving.");
    await rename(tmp, target);
    return { text: a.text, version: hash(a.text) };
  } finally {
    saving.delete(target);
    await unlink(tmp).catch(() => {});
  }
}

export async function snapshot(root: string) {
  const [branch, changes, text, log, head] = await Promise.all([
    git(root, "branch", "--show-current"),
    git(root, "status", "--short"),
    git(root, "diff", "--no-ext-diff", "--no-textconv", "--binary", "HEAD", "--"),
    git(root, "log", "-12", "--format=%h %s"),
    git(root, "rev-parse", "HEAD"),
  ]);
  const remote =
    branch &&
    (await git(root, "show-ref", "--verify", "--hash", "refs/remotes/origin/" + branch).catch(() => ""));
  const published = remote === head;
  // Only interpolate generated branch names. This runs from the original repository too.
  const publishCommand =
    !published && /^mycellios\/task-[a-f0-9]{32}$/.test(branch)
      ? "git push -u origin refs/heads/" + branch
      : undefined;
  return {
    branch,
    changes,
    text,
    log,
    published,
    publishCommand,
    version: hash(JSON.stringify([branch, head, changes, text])),
  };
}
export function compareUrl(remote: string, branch: string) {
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+)\/([\w.-]+?)(?:\.git)?$/.exec(remote);
  if (!repo || !branch || repo.slice(1).some((s) => /^\.+$/.test(s)))
    throw Error("A GitHub origin and a published branch are required.");
  return (
    "https://github.com/" + repo[1] + "/" + repo[2] + "/compare/" + encodeURIComponent(branch) + "?expand=1"
  );
}

export async function commitTracked(
  root: string,
  branch: string | undefined,
  action: Extract<AdeAction, { kind: "commit" }>,
  state: Awaited<ReturnType<typeof snapshot>>,
  confirm: (detail: string) => Promise<void>,
) {
  if (
    typeof action.message !== "string" ||
    !action.message.trim() ||
    action.message.length > 500 ||
    state.version !== action.version ||
    !branch ||
    branch !== state.branch
  )
    throw Error("Refresh changes on the task branch first.");
  await confirm(
    "Commit all tracked changes on " +
      state.branch +
      "?\n" +
      action.message +
      "\n" +
      state.changes.slice(0, 1500),
  );
  if ((await snapshot(root)).version !== action.version) throw Error("Changes have moved. Refresh first.");
  await git(root, "commit", "-am", action.message);
}
