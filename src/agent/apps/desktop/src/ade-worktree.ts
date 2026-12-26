import { spawn } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, lstat, open, opendir, realpath, rename, unlink } from "node:fs/promises";
import path from "node:path";
import type { AdeAction, AdeResult } from "@mycellios/contracts";
import { git, runGit, gitInvocation, checkProjectTree } from "./project-workspaces.js";

const hash = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const limit = 512 * 1024;
function safe(part: string) {
  return (
    !!part &&
    !/[\\/:\x00-\x1f]|[. ]$/.test(part) &&
    !/^(\.git|git~\d+|con|prn|aux|nul|com\d|lpt\d)$/i.test(part)
  );
}
class LinkedPath extends Error {}
async function resolve(root: string, relative: string) {
  if (typeof relative !== "string" || relative.length > 4096) throw Error("Invalid file");
  let target = root;
  for (const part of relative ? relative.split("/") : []) {
    if (!safe(part)) throw Error("Invalid file");
    target = path.join(target, part);
    if ((await lstat(target)).isSymbolicLink()) throw new LinkedPath("Linked paths are unavailable");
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

async function checkDirectories(root: string) {
  const pending = [root];
  let visited = 0;
  while (pending.length) {
    const dir = pending.pop()!;
    if ((await realpath(dir)) !== dir) throw Error("Workspace changed.");
    for await (const entry of await opendir(dir)) {
      if (++visited > 200000) throw Error("Workspace too large for ADE Git.");
      if (entry.name.toLowerCase() === ".git") {
        if (dir !== root) throw Error("ADE does not support nested repositories.");
      } else if (entry.isDirectory()) pending.push(path.join(dir, entry.name));
    }
  }
}

async function preview(root: string, index?: string) {
  const call = gitInvocation(
    root,
    [
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--no-renames",
      "--ignore-submodules=all",
      "--binary",
      ...(index ? ["--cached"] : []),
      "HEAD",
      "--",
    ],
    index,
  );
  const child = spawn("git", call.args, {
    ...call.options,
    stdio: ["ignore", "pipe", "ignore"],
  });
  const digest = createHash("sha256");
  const bytes = Buffer.alloc(1024 * 1024);
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    digest.update(chunk);
    if (size < bytes.length) chunk.copy(bytes, size);
    size += chunk.length;
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw Error("Could not read the Git diff.");
  return {
    text: bytes.subarray(0, size).toString(),
    truncated: size > bytes.length,
    digest: digest.digest("hex"),
  };
}
async function newFile(root: string, name: string) {
  const target = await resolve(root, name);
  const meta = await lstat(target);
  if (!meta.isFile() || meta.nlink !== 1) throw Error("Choose regular new files only.");
  return {
    name,
    mode: meta.mode,
    oid: await git(root, "hash-object", "--", name),
  };
}

export async function snapshot(root: string) {
  const index = await git(root, "rev-parse", "--path-format=absolute", "--git-path", "index");
  await checkProjectTree(root, "HEAD", index);
  await checkDirectories(root);
  const [branch, raw, diff, log, head] = await Promise.all([
    git(root, "branch", "--show-current"),
    git(
      root,
      "status",
      "--porcelain=v1",
      "--no-renames",
      "--ignore-submodules=all",
      "--untracked-files=all",
      "-z",
    ),
    preview(root),
    git(root, "log", "-12", "--format=%h %s"),
    git(root, "rev-parse", "HEAD"),
  ]);
  const rows = raw.split("\0").filter(Boolean);
  const tracked = rows.filter((row) => !row.startsWith("?? "));
  const staged = tracked.some((row) => row[0] !== " ");
  const changes = tracked.map((row) => row.slice(0, 3) + JSON.stringify(row.slice(3))).join("\n");
  const untracked = rows.filter((row) => row.startsWith("?? ")).map((row) => row.slice(3));
  if (untracked.length > 1000) throw Error("Too many new files to review in ADE.");
  const content = [];
  const unavailableFiles: string[] = [];
  for (const name of untracked) {
    try {
      content.push(await newFile(root, name));
    } catch (error) {
      if (!(error instanceof LinkedPath)) throw error;
      unavailableFiles.push(name);
    }
  }
  const newFiles = content.map(({ name }) => name);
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
    head,
    changes,
    text: diff.text,
    truncated: diff.truncated,
    diffDigest: diff.digest,
    newFiles,
    unavailableFiles,
    content,
    staged,
    log,
    published,
    publishCommand,
    version: hash(JSON.stringify([branch, head, changes, diff.digest, content, unavailableFiles])),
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
  validate: () => Promise<void> = async () => {},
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
  if (state.staged) throw Error("Review staged changes in your repository first.");
  const selected = action.newFiles === undefined ? [] : action.newFiles;
  if (
    !Array.isArray(selected) ||
    selected.length > state.newFiles.length ||
    new Set(selected).size !== selected.length ||
    selected.some((name) => !state.newFiles.includes(name)) ||
    (!state.changes && !selected.length)
  )
    throw Error("Choose new files from the current review.");
  const detail = [
    "Commit to " + state.branch + "?",
    JSON.stringify(action.message),
    state.changes,
    ...selected.map((name) => "A  " + JSON.stringify(name)),
  ]
    .filter(Boolean)
    .join("\n");
  if (detail.length > 3000 || detail.split("\n").length > 40)
    throw Error("Too many changes for a complete confirmation. Commit in your repository.");
  await confirm(detail);
  const index = await git(root, "rev-parse", "--path-format=absolute", "--git-path", "index");
  const lock = index + ".lock";
  // Hold the real index lock and prepare a private copy. Cancellation and
  // failed commits must leave the user's staged files untouched.
  await copyFile(index, lock, constants.COPYFILE_EXCL);
  try {
    const latest = await snapshot(root);
    if (latest.version !== state.version || latest.staged)
      throw Error("Changes have moved. Refresh first.");
    await runGit(root, ["add", "-u", "--"], lock);
    if ((await preview(root, lock)).digest !== state.diffDigest)
      throw Error("Changes have moved. Refresh first.");
    for (const name of selected) {
      const { mode, oid } = state.content[state.newFiles.indexOf(name)]!;
      const target = await resolve(root, name);
      const meta = await lstat(target);
      if (
        !meta.isFile() ||
        meta.nlink !== 1 ||
        meta.mode !== mode ||
        (await git(root, "hash-object", "-w", "--", name)) !== oid
      )
        throw Error("Changes have moved. Refresh first.");
      // Stage one reviewed blob, never expand a directory or a path pattern.
      await runGit(
        root,
        ["update-index", "--add", "--cacheinfo", mode & 0o100 ? "100755" : "100644", oid, name],
        lock,
      );
    }
    if (
      (await git(root, "branch", "--show-current")) !== branch ||
      (await git(root, "rev-parse", "HEAD")) !== state.head
    )
      throw Error("Changes have moved. Refresh first.");
    await validate();
    await runGit(root, ["commit", "--no-status", "-m", action.message], lock);
    await rename(lock, index);
  } finally {
    await unlink(lock).catch(() => {});
  }
}
