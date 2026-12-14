import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const git = (cwd, ...args) => execFileSync("git", args, { cwd, maxBuffer: 16 * 1024 * 1024 });
const text = (cwd, ...args) => git(cwd, ...args).toString().trim();
const stat = file => lstatSync(file, { throwIfNoEntry: false });
const regular = file => stat(file)?.isFile();
const hash = bytes => createHash("sha1").update("blob " + bytes.length + "\0").update(bytes).digest("hex");

function checkPath(file) {
  if (!/^[A-Za-z0-9@._/-]+$/.test(file) || file.split("/").some(p => !p || [".", "..", ".git"].includes(p.toLowerCase())))
    throw Error("Invalid Engine input path: " + file);
}

// Do not follow user-created links or let the manifest address Agent source,
// active workflows, credentials or tracked files.
function destination(agent, file) {
  checkPath(file);
  if (!/^(src\/(contracts|mobile|benchlab|core|performance)\/|deploy\/|scripts\/(animation-video\/|engine-inputs\/|[a-z-]+\.(mjs|d\.mts)$))/.test(file))
    throw Error("Invalid Engine destination: " + file);
  let parent = agent;
  for (const segment of file.split("/").slice(0, -1)) {
    parent = join(parent, segment);
    const current = stat(parent);
    if (current && !current.isDirectory()) throw Error("Unsafe Engine parent: " + file);
  }
  return join(agent, file);
}

function inputFiles(engine, agent, pin) {
  const inputs = new Map();
  const ownedDirectories = new Set();
  for (const source of pin.paths) {
    if (["LICENSE", "THIRD_PARTY.md"].includes(source)) continue;
    checkPath(source);
    const target = pin.renamed[source] ?? source;
    checkPath(target);
    if (text(agent, "ls-files", "--", target)) throw Error("Engine files must stay untracked: " + target);
    const rows = git(engine, "ls-tree", "-rz", "HEAD", "--", source).toString().split("\0").filter(Boolean);
    if (!rows.length) throw Error("Missing pinned Engine input: " + source);
    for (const row of rows) {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t(.+)$/.exec(row);
      if (!match) throw Error("Engine input must be a regular file: " + source);
      const [, mode, sha, path] = match;
      const file = target + path.slice(source.length);
      if (inputs.has(file)) throw Error("Duplicate Engine input: " + file);
      const output = destination(agent, file);
      if (path !== source) ownedDirectories.add(target);
      inputs.set(file, { output, mode, sha });
    }
  }
  const files = [...inputs.keys()];
  const ignored = execFileSync("git", ["check-ignore", "--stdin", "-z"], {
    cwd: agent, input: files.join("\0") + "\0", encoding: "utf8",
  }).split("\0").filter(Boolean);
  if (ignored.length !== files.length) throw Error("Every generated Engine input must be ignored by Agent");
  function inspect(directory) {
    const dir = join(agent, directory);
    if (!stat(dir)) return;
    for (const child of readdirSync(dir, { withFileTypes: true })) {
      const name = directory + "/" + child.name;
      if (child.isDirectory()) inspect(name);
      else if (!inputs.has(name)) throw Error("Unrecognized file in a prepared Engine directory: " + name);
    }
  }
  for (const directory of ownedDirectories) inspect(directory);
  return inputs;
}

// The per-worktree receipt lets a clean checkout follow a new release while
// protecting local edits. Plan every write before changing any input.
export function prepareInputs(engine, agent, pin) {
  const inputs = inputFiles(engine, agent, pin);
  const receipt = text(agent, "rev-parse", "--path-format=absolute", "--git-path", "mycellios-engine-files.json");
  const previous = regular(receipt) ? JSON.parse(readFileSync(receipt)) : {};
  const next = {};
  const writes = [];
  for (const [file, { output, mode, sha }] of inputs) {
    next[file] = { mode, sha };
    const info = stat(output);
    if (info) {
      if (!info.isFile()) throw Error("Unsafe Engine file: " + file);
      const current = hash(readFileSync(output));
      const same = expected => current === expected?.sha &&
        (process.platform === "win32" || Boolean(info.mode & 0o111) === (expected.mode === "100755"));
      if (same(next[file])) continue;
      if (!same(previous[file])) throw Error("Preserve local changes to Engine input: " + file);
    }
    const data = git(engine, "cat-file", "blob", sha);
    if (hash(data) !== sha) throw Error("Corrupt Engine input: " + file);
    writes.push({ output, mode, data, replace: Boolean(info) });
  }
  for (const file of Object.keys(previous)) {
    if (!inputs.has(file) && stat(destination(agent, file))) throw Error("Use a clean checkout to retire Engine input: " + file);
  }
  for (const { output, mode, data, replace } of writes) {
    mkdirSync(dirname(output), { recursive: true });
    writeFileSync(output, data, { flag: replace ? "w" : "wx" });
    chmodSync(output, mode === "100755" ? 0o755 : 0o644);
  }
  writeFileSync(receipt, JSON.stringify(next));
  return inputs.size;
}
