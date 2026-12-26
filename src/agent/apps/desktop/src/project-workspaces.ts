import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";

const exec = promisify(execFile);
export function gitInvocation(cwd: string, args: string[], index?: string) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  return {
    args: ["--no-pager", "--literal-pathspecs", "-c", `core.hooksPath=${process.execPath}`,
      "-c", "core.fsmonitor=false", "-c", "submodule.recurse=false", "-c", "status.submoduleSummary=false",
      "-c", "log.showSignature=false", "-c", "commit.gpgSign=false", "-c", "gc.auto=0",
      "-c", "maintenance.auto=false", "-c", "credential.helper=",
      ...(process.platform === "win32" ? ["-c", "core.longpaths=true"] : []), "-C", cwd, ...args],
    options: { windowsHide: true, timeout: 30000, env: { ...env, GIT_OPTIONAL_LOCKS: "0",
      GIT_ALLOW_PROTOCOL: "", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0",
      ...(index ? { GIT_INDEX_FILE: index } : {}) } },
  };
}
export async function runGit(cwd: string, args: string[], index?: string) {
  const call = gitInvocation(cwd, args, index);
  const { stdout } = await exec("git", call.args, { ...call.options, maxBuffer: 16 * 1024 * 1024 });
  return args.includes("-z") ? stdout : stdout.trim();
}
export function git(cwd: string, ...args: string[]) {
  return runGit(cwd, args);
}

// Use Git's attribute resolution (including nested files and global rules).
// NUL-delimited stdin keeps unusual names literal and avoids command-line limits.
async function checkFilters(root: string, names: string[], options: string[], index?: string) {
  if (!names.length) return;
  const call = gitInvocation(root, ["check-attr", ...options, "--stdin", "-z", "filter"], index);
  const result = exec("git", call.args, { ...call.options, maxBuffer: 32 * 1024 * 1024 });
  const input = result.child.stdin!;
  const written = new Promise<void>((resolve, reject) => {
    input.once("error", reject);
    input.end(names.join("\0") + "\0", resolve);
  });
  const [{ stdout }] = await Promise.all([result, written]);
  const fields = stdout.split("\0");
  if (fields.length !== names.length * 3 + 1) throw Error("Incomplete Git attribute check.");
  for (let i = 0; i < names.length; i++) {
    const value = fields[i * 3 + 2];
    if (fields[i * 3] !== names[i] || fields[i * 3 + 1] !== "filter" ||
        (value !== "unspecified" && value !== "unset"))
      throw Error("ADE does not support external Git filters.");
  }
}

// Inspect metadata only, before checkout or reading worktree contents.
export async function checkProjectTree(root: string, revision: string, index?: string) {
  const tree = await git(root, "ls-tree", "-rz", revision);
  const staged = index ? await runGit(root, ["ls-files", "--stage", "-z"], index) : "";
  const paths = (list: string) => list.split("\0").filter(Boolean).map(row => {
    if (row.startsWith("160000 ")) throw Error("ADE does not support submodules.");
    return row.slice(row.indexOf("\t") + 1);
  });
  const base = paths(tree);
  const tracked = paths(staged);
  await checkFilters(root, base, ["--source=" + revision]);
  if (index) {
    const others = await runGit(root, ["ls-files", "--others", "--exclude-standard", "-z"], index);
    const names = [...new Set([...base, ...tracked, ...others.split("\0").filter(Boolean)])];
    await checkFilters(root, names, ["--cached"], index);
    await checkFilters(root, names, [], index);
  }
}
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function taskBranch(scope: string, projectId: string, threadId: string) {
  return "mycellios/task-" + digest([scope, projectId, threadId]).slice(0, 32);
}

export async function projectBranches(root: string) {
  return (await git(root, "for-each-ref", "--format=%(refname:strip=2)", "refs/heads")).split("\n").filter(Boolean);
}

export async function isGitProjectRoot(directory: string) {
  try {
    return await git(directory, "rev-parse", "--show-toplevel").then(realpath) === directory &&
      Boolean(await git(directory, "rev-parse", "--verify", "HEAD"));
  } catch {
    return false;
  }
}

/** Native-only, owner-scoped repository choices. No path is accepted from IPC. */
export class ProjectWorkspaces {
  private pending = new Map<string, Promise<string | null>>();
  private projects = new Map<string, Promise<unknown>>();
  constructor(private storage: string) {}
  prepare(scope: string, projectId: string, threadId: string, choose: () => Promise<string | null>, validate: () => Promise<void>, baseBranch?: string) {
    const key = digest([scope, projectId, threadId]);
    let pending = this.pending.get(key);
    if (!pending) {
      const project = digest([scope, projectId]);
      const prior = this.projects.get(project) ?? Promise.resolve();
      pending = prior.catch(() => undefined).then(() => this.open(scope, projectId, threadId, choose, validate, baseBranch)).finally(() => {
        this.pending.delete(key);
        if (this.projects.get(project) === pending) this.projects.delete(project);
      });
      this.projects.set(project, pending);
      this.pending.set(key, pending);
    }
    return pending;
  }
  private async open(scope: string, projectId: string, threadId: string, choose: () => Promise<string | null>, validate: () => Promise<void>, baseBranch?: string) {
    await validate();
    const directory = path.join(this.storage, digest([scope, projectId]));
    await mkdir(directory, { recursive: true });
    const grant = path.join(directory, "repository.json");
    let source: string | undefined;
    const saved = await readPrivateFile(grant, 16384);
    if (saved) {
      const row = JSON.parse(saved) as { root: string };
      source = await realpath(row.root);
    } else {
      const picked = await choose();
      if (!picked) return null;
      await validate();
      source = await realpath(picked);
      if (source === path.parse(source).root || source === await realpath(homedir()))
        throw new Error("Choose a project folder, rather than your entire computer.");
      if (await git(source, "rev-parse", "--show-toplevel").then(realpath) !== source)
        throw new Error("Choose the root folder of a Git project.");
      await git(source, "rev-parse", "--verify", "HEAD");
      await validate();
      await writePrivateFile(grant, JSON.stringify({ root: source }));
    }
    // Git verifies ownership and repository validity; a stale native choice is not adopted.
    const common = await realpath(await git(source, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    // Git for Windows also bounds its internal .git/worktrees/<basename> path.
    // Retain existing full-hash worktrees, but keep new basenames at 128 bits.
    const legacy = path.join(directory, digest(threadId));
    const home = await readPrivateFile(legacy + ".json", 16384) ? legacy : path.join(directory, digest(threadId).slice(0, 32));
    const receipt = home + ".json";
    const branch = taskBranch(scope, projectId, threadId);
    const existing = await readPrivateFile(receipt, 16384);
    if (!existing) {
      if (await stat(home).then(() => true, e => { if (e.code === "ENOENT") return false; throw e; }))
        throw new Error("An unverified conversation folder already exists. Choose a new conversation.");
      await validate();
      if (baseBranch !== undefined && !(await projectBranches(source)).includes(baseBranch))
        throw new Error("The selected branch is no longer available.");
      const start = baseBranch ? await git(source, "rev-parse", "--verify", "refs/heads/" + baseBranch) : await git(source, "rev-parse", "--verify", "HEAD");
      await checkProjectTree(source, start);
      await validate();
      await git(source, "worktree", "add", "--no-track", "-b", branch, home, start);
      await writePrivateFile(receipt, JSON.stringify({ common, threadId, branch }));
    } else {
      const row = JSON.parse(existing) as { common: string; threadId: string; branch?: string };
      const actual = await realpath(await git(home, "rev-parse", "--path-format=absolute", "--git-common-dir"));
      if (row.threadId !== threadId || row.common !== common || actual !== common)
        throw new Error("The conversation worktree no longer matches this project.");
      // Older receipts were created detached. Give that HEAD a name without
      // replacing its commits, index or files, and leave later checkouts alone.
      if (row.branch === undefined) {
        await validate();
        const current = await git(home, "branch", "--show-current");
        if (!current) {
          await checkProjectTree(home, "HEAD", await git(home, "rev-parse", "--path-format=absolute", "--git-path", "index"));
          await git(home, "switch", "--no-track", "-c", branch);
        }
        await writePrivateFile(receipt, JSON.stringify({ ...row, branch: current || branch }));
      }
    }
    await validate();
    return realpath(home);
  }
}
