import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  access,
  lstat,
  mkdir,
  open,
  readdir,
  readFile as readTextFile,
  realpath,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import type { AdapterContext, AgentHomeStore, PortableFile } from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { fileHandlePath } from "./file-handle-path.js";

export class LocalAgentHomeStore implements AgentHomeStore {
  private readonly botWrites = new Map<string, Promise<void>>();

  constructor(protected readonly root: string) {}

  describe() {
    return {
      id: "local-fs",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { revisions: false },
    };
  }

  private botDir(botId: string) {
    if (!botId || botId === "." || botId === ".." || path.basename(botId) !== botId) {
      throw new Error("Invalid bot id");
    }
    return path.join(this.root, "homes", botId);
  }

  pathFor(botId: string) {
    return path.resolve(this.botDir(botId));
  }

  async checkout(botId: string, dest: string, _context: AdapterContext): Promise<string> {
    await this.waitForBotWrite(botId);
    await this.recoverInterruptedCommit(botId);
    await mkdir(dest, { recursive: true });
    const src = this.botDir(botId);
    await mkdir(src, { recursive: true });
    await copyDir(src, dest);
    return "working";
  }

  async commit(botId: string, src: string, _context: AdapterContext): Promise<string> {
    // Swapping a filtered copy over its own source would delete non-portable entries.
    if (path.resolve(src) === this.pathFor(botId)) return this.revise(botId);
    return this.withBotWrite(botId, async () => {
      await this.replaceHome(botId, async (staging) => {
        const source = await resolveHomePath(src);
        const dest = await resolveExportPath(this.botDir(botId));
        if (dest && isContained(dest, source))
          throw new Error("Cannot replace a home from within itself");
        await copyDir(src, staging, source);
      });
      return this.writeRevision(botId);
    });
  }

  /**
   * Fills a staging directory beside the home, then swaps it in. An interruption leaves the
   * previous copy, which the next access restores. Callers hold the bot's write lock.
   */
  protected async replaceHome(botId: string, fill: (staging: string) => Promise<void>) {
    await this.recoverInterruptedCommit(botId);
    const dest = this.botDir(botId);
    const parent = path.dirname(dest);
    const staging = path.join(parent, `.${botId}.staging-${randomUUID()}`);
    const previous = `${dest}.previous`;
    await mkdir(parent, { recursive: true });
    await mkdir(staging, { recursive: true });
    try {
      await fill(staging);
      await rm(previous, { recursive: true, force: true });
      if (await pathExists(dest)) await rename(dest, previous);
      try {
        await rename(staging, dest);
      } catch (error) {
        if (!(await pathExists(dest)) && (await pathExists(previous))) {
          await rename(previous, dest).catch(() => undefined);
        }
        throw error;
      }
      await rm(previous, { recursive: true, force: true });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
  }

  async revise(botId: string): Promise<string> {
    return this.withBotWrite(botId, async () => this.writeRevision(botId));
  }

  async restore(
    botId: string,
    _revision: string,
    dest: string,
    context: AdapterContext,
  ): Promise<void> {
    await this.checkout(botId, dest, context);
  }

  async *exportHome(
    botId: string,
    context: AdapterContext,
    {
      directory = "",
      skipHidden = false,
      include,
    }: { directory?: string; skipHidden?: boolean; include?: (path: string) => boolean } = {},
  ): AsyncIterable<PortableFile> {
    context.signal.throwIfAborted();
    await this.waitForBotWrite(botId);
    context.signal.throwIfAborted();
    await this.recoverInterruptedCommit(botId);
    const dir = this.botDir(botId);
    // Resolve the configured store first so a linked home cannot redefine containment.
    const storeRoot = await resolveExportPath(this.root);
    if (!storeRoot) return;
    const home = await resolveExportPath(dir);
    if (home !== safeJoin(storeRoot, `homes/${botId}`)) return;
    const expected = safeJoin(home, directory);
    const root = await resolveExportPath(expected);
    if (root !== expected) return;
    yield* walkFiles(root, root, skipHidden, context.signal, "", new Set(), include);
  }

  async readFile(
    botId: string,
    filePath: string,
    _context: AdapterContext,
    options?: { maxBytes?: number },
  ): Promise<string> {
    await this.waitForBotWrite(botId);
    await this.recoverInterruptedCommit(botId);
    const full = await containedExistingPath(this.botDir(botId), filePath);
    const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if (options?.maxBytes !== undefined) {
        const info = await handle.stat();
        if (info.size > options.maxBytes) {
          throw new Error(`agent home file exceeds ${options.maxBytes} bytes`);
        }
      }
      return await handle.readFile("utf8");
    } finally {
      await handle.close();
    }
  }

  async writeFile(
    botId: string,
    filePath: string,
    content: string,
    _context: AdapterContext,
  ): Promise<void> {
    await this.withBotWrite(botId, async () => {
      await this.recoverInterruptedCommit(botId);
      const full = await containedWritePath(this.botDir(botId), filePath);
      const handle = await open(
        full,
        constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW,
        0o666,
      );
      try {
        await handle.writeFile(content, "utf8");
      } finally {
        await handle.close();
      }
    });
  }

  async list(botId: string, dirPath: string, _context: AdapterContext) {
    await this.waitForBotWrite(botId);
    await this.recoverInterruptedCommit(botId);
    const root = this.botDir(botId);
    const candidate = safeJoin(root, dirPath);
    const full = await ensureContainedDirectory(root, candidate);
    const resolvedRoot = await resolveHomePath(root);
    const names = new HomeEntryNames("list");
    const entries = await readdir(full, { encoding: "buffer" });
    const listed = await Promise.all(
      entries.map(async (entry) => {
        const name = names.decode(entry);
        if (name === undefined) return null;
        const child = await exportTarget(resolvedRoot, path.join(full, name), names).catch(
          () => null,
        );
        if (!child) return null;
        const info = await stat(child);
        return {
          path: path.posix.join(dirPath.replace(/\\/g, "/"), name),
          kind: info.isDirectory() ? ("dir" as const) : ("file" as const),
          size: info.size,
        };
      }),
    );
    return listed.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
  }

  /**
   * Deletes folders directly under `parent` (a Team Computer's bot folders or browser profiles)
   * and returns whether any were there. Only for a home no running computer mounts: a symlinked
   * parent is refused and a final symlink is unlinked.
   */
  async removeFolders(botId: string, parent: string, names: readonly string[]): Promise<boolean> {
    return this.withBotWrite(botId, async () => {
      await this.recoverInterruptedCommit(botId);
      let removed = false;
      for (const name of names) {
        if (await removeContainedDirectory(this.botDir(botId), parent, name)) removed = true;
      }
      return removed;
    });
  }

  /** Deletes this host's copy of a home, an interrupted save's previous copy and its revision. */
  async remove(botId: string): Promise<void> {
    await this.withBotWrite(botId, async () => {
      const dir = this.botDir(botId);
      // The previous copy first, or a read in between would restore it as the home.
      await rm(`${dir}.previous`, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
      await rm(this.revisionFile(botId), { force: true });
    });
  }

  /** Records the revision the local copy holds. */
  protected async writeRevision(botId: string, revision = newRevision()) {
    const directory = path.join(this.root, "home-revisions");
    await mkdir(directory, { recursive: true });
    await writeFile(this.revisionFile(botId), revision, "utf8");
    return revision;
  }

  /** The revision last recorded for the local copy, if any. */
  protected async localRevision(botId: string): Promise<string | undefined> {
    return readTextFile(this.revisionFile(botId), "utf8").catch((error: unknown) => {
      if (isMissing(error)) return undefined;
      throw error;
    });
  }

  private revisionFile(botId: string) {
    return path.join(this.root, "home-revisions", `${path.basename(this.botDir(botId))}.txt`);
  }

  protected async recoverInterruptedCommit(botId: string) {
    const dest = this.botDir(botId);
    const previous = `${dest}.previous`;
    if (!(await pathExists(dest)) && (await pathExists(previous))) await rename(previous, dest);
  }

  protected async withBotWrite<T>(botId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.botWrites.get(botId) ?? Promise.resolve();
    let release: () => void = () => undefined;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Keep the chain alive even when a prior write rejects, so later writers are not stuck
    // behind a permanently rejected predecessor.
    const queued = previous.catch(() => undefined).then(() => current);
    this.botWrites.set(botId, queued);
    await previous.catch(() => undefined);
    try {
      return await work();
    } finally {
      release();
      if (this.botWrites.get(botId) === queued) this.botWrites.delete(botId);
    }
  }

  private async waitForBotWrite(botId: string) {
    await (this.botWrites.get(botId) ?? Promise.resolve());
  }
}

export function resolveAgentHomePath(home: AgentHomeStore, homeKey: string, dataDir = "./data") {
  if (home instanceof LocalAgentHomeStore) return home.pathFor(homeKey);
  return path.resolve(dataDir, "homes", homeKey);
}

/** Deletes the home of a deleted computer from this host. */
export async function removeAgentHome(home: AgentHomeStore, homeKey: string, dataDir = "./data") {
  if (home instanceof LocalAgentHomeStore) return home.remove(homeKey);
  await rm(resolveAgentHomePath(home, homeKey, dataDir), { recursive: true, force: true });
}

/**
 * Deletes folders under `parent` in a stored home and saves the result, so a computer that boots
 * from it later, on any host, no longer has them.
 */
export async function removeAgentHomeFolders(
  home: AgentHomeStore,
  homeKey: string,
  parent: string,
  names: readonly string[],
  dataDir = "./data",
): Promise<void> {
  if (home instanceof LocalAgentHomeStore) {
    await home.removeFolders(homeKey, parent, names);
    return;
  }
  for (const name of names)
    await removeContainedDirectory(resolveAgentHomePath(home, homeKey, dataDir), parent, name);
}

export function newRevision() {
  return `rev-${Date.now()}-${randomUUID().slice(0, 8)}`;
}

function safeJoin(root: string, rel: string) {
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, `.${path.sep}${rel.replace(/^\/+/, "")}`);
  assertContained(resolvedRoot, resolved);
  return resolved;
}

async function containedExistingPath(root: string, rel: string) {
  await mkdir(root, { recursive: true });
  const candidate = safeJoin(root, rel);
  return containedTarget(root, candidate);
}

async function containedWritePath(root: string, rel: string) {
  await mkdir(root, { recursive: true });
  const candidate = safeJoin(root, rel);
  const resolvedParent = await ensureContainedDirectory(root, path.dirname(candidate));
  try {
    return await containedTarget(root, path.join(resolvedParent, path.basename(candidate)));
  } catch (error) {
    if (isMissing(error)) return path.join(resolvedParent, path.basename(candidate));
    throw error;
  }
}

async function ensureContainedDirectory(root: string, candidate: string) {
  await mkdir(root, { recursive: true });
  const lexicalRoot = path.resolve(root);
  const lexicalCandidate = path.resolve(candidate);
  assertContained(lexicalRoot, lexicalCandidate);
  const resolvedRoot = await resolveHomePath(root);
  const relative = path.relative(lexicalRoot, lexicalCandidate);
  let current = resolvedRoot;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    const next = path.join(current, segment);
    try {
      current = await resolveHomePath(next);
    } catch (error) {
      if (!isMissing(error)) throw error;
      await mkdir(next);
      current = await resolveHomePath(next);
    }
    assertContained(resolvedRoot, current);
    if (!(await stat(current)).isDirectory()) throw new Error("Path component is not a directory");
  }
  return current;
}

async function containedTarget(root: string, candidate: string) {
  const [resolvedRoot, resolvedTarget] = await Promise.all([
    resolveHomePath(root),
    resolveHomePath(candidate),
  ]);
  assertContained(resolvedRoot, resolvedTarget);
  return resolvedTarget;
}

export function isContained(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!path.isAbsolute(relative) && !relative.startsWith(`..${path.sep}`) && relative !== "..")
  );
}

function assertContained(root: string, candidate: string) {
  if (!isContained(root, candidate)) throw new Error("Path escapes the bot home");
}

function isHiddenTopEntry(root: string, candidate: string) {
  return path.relative(root, candidate).split(path.sep)[0]!.startsWith(".");
}

/** Delete one folder in a home. A symlinked parent is refused; a final symlink is unlinked. */
async function removeContainedDirectory(root: string, parent: string, name: string) {
  const target = path.join(root, parent, name);
  const info = await lstat(target).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!info) return false;
  const parentInfo = await lstat(path.dirname(target)).catch((error: unknown) => {
    if (isMissing(error)) return null;
    throw error;
  });
  if (!parentInfo || parentInfo.isSymbolicLink() || !parentInfo.isDirectory()) {
    throw new Error("folder escapes the team home");
  }
  if (info.isSymbolicLink()) {
    await unlink(target);
    return true;
  }
  const resolvedRoot = await resolveHomePath(root);
  const resolvedTarget = await resolveHomePath(target);
  const relative = path.relative(resolvedRoot, resolvedTarget);
  if (
    path.dirname(resolvedTarget) !== path.join(resolvedRoot, parent) ||
    path.basename(resolvedTarget) !== name ||
    relative === "" ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    throw new Error("folder escapes the team home");
  }
  await rm(resolvedTarget, { recursive: true, force: true });
  return true;
}

function isMissing(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

async function pathExists(target: string) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function resolveExportPath(candidate: string, names?: HomeEntryNames) {
  const resolved = names ? names.resolve(candidate) : resolveHomePath(candidate);
  return resolved.catch((error: unknown) => {
    if (isMissing(error) || (error as NodeJS.ErrnoException).code === "ELOOP") return null;
    throw error;
  });
}

async function exportTarget(
  root: string,
  candidate: string,
  names: HomeEntryNames,
  skipHidden = false,
) {
  const resolved = await resolveExportPath(candidate, names);
  if (!resolved || !isContained(root, resolved)) return null;
  if (skipHidden && isHiddenTopEntry(root, resolved)) return null;
  return resolved;
}

async function readTraversalFile(
  root: string,
  full: string,
  skipHidden = false,
  signal?: AbortSignal,
) {
  const handle = await open(
    full,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Home entry is not a regular file");
    // O_NOFOLLOW only protects the final component. A parent can be swapped
    // during open and restored before any pathname recheck. Check the actual
    // opened object against the root captured once for the entire traversal.
    const opened = await fileHandlePath(handle.fd);
    assertContained(root, opened);
    if (skipHidden && isHiddenTopEntry(root, opened)) throw new Error("Home entry is hidden");
    return { content: await handle.readFile({ signal }), mode: info.mode };
  } finally {
    await handle.close();
  }
}

/** File names have no byte order mark. Preserve U+FEFF and never substitute U+FFFD. */
export function decodeHomePath(bytes: Buffer): string | undefined {
  return isUtf8(bytes) ? bytes.toString("utf8") : undefined;
}

/** A required path cannot be skipped or resolved to a different file. */
export async function resolveHomePath(candidate: string) {
  const resolved = decodeHomePath(await realpath(candidate, { encoding: "buffer" }));
  if (resolved === undefined) throw new Error("Invalid UTF-8 in workspace path");
  return resolved;
}

/** Share one warning across the entire directory walk, without exposing any path bytes. */
export class HomeEntryNames {
  private warned = false;

  constructor(private readonly phase: "copy" | "list" | "export" | "archive" | "boat") {}

  decode(bytes: Buffer) {
    const name = decodeHomePath(bytes);
    if (name === undefined && !this.warned) {
      this.warned = true;
      getLogger().warn("workspace.invalid_utf8_skipped", { phase: this.phase });
    }
    return name;
  }

  async resolve(candidate: string) {
    // Even a valid symlink name can point to a non-UTF-8 target.
    return this.decode(await realpath(candidate, { encoding: "buffer" }));
  }
}

async function copyDir(
  src: string,
  dest: string,
  sourceRoot?: string,
  visited = new Set<string>(),
  names = new HomeEntryNames("copy"),
) {
  const root = sourceRoot ?? (await resolveHomePath(src));
  const current = await exportTarget(root, src, names).catch(() => null);
  if (!current || visited.has(current)) return;
  await mkdir(dest, { recursive: true });
  visited.add(current);
  const entries = await readdir(current, { encoding: "buffer" }).catch(() => []);
  for (const entry of entries) {
    const name = names.decode(entry);
    if (name === undefined) continue;
    const from = await exportTarget(root, path.join(current, name), names).catch(() => null);
    if (!from) continue;
    const to = path.join(dest, name);
    const info = await stat(from);
    if (info.isDirectory()) await copyDir(from, to, root, visited, names);
    else if (info.isFile()) {
      const file = await readTraversalFile(root, from);
      await writeFile(to, file.content, { mode: file.mode & 0o777 });
    }
  }
}

async function* walkFiles(
  root: string,
  current: string,
  skipHidden: boolean,
  signal: AbortSignal,
  outputPath = "",
  visited = new Set<string>(),
  include?: (path: string) => boolean,
  names = new HomeEntryNames("export"),
): AsyncGenerator<PortableFile> {
  const resolvedCurrent = await exportTarget(root, current, names, skipHidden);
  if (!resolvedCurrent || visited.has(resolvedCurrent)) return;
  visited.add(resolvedCurrent);
  const entries = await readdir(resolvedCurrent, { encoding: "buffer" });
  for (const entry of entries) {
    signal.throwIfAborted();
    const name = names.decode(entry);
    if (name === undefined) continue;
    const portablePath = path.posix.join(outputPath, name);
    if (skipHidden && portablePath.startsWith(".")) continue;
    const full = await exportTarget(root, path.join(resolvedCurrent, name), names, skipHidden);
    if (!full) continue;
    const info = await stat(full);
    if (info.isDirectory()) {
      yield* walkFiles(root, full, skipHidden, signal, portablePath, visited, include, names);
    } else if (info.isFile()) {
      if (include && !include(portablePath)) continue;
      const { content, mode } = await readTraversalFile(root, full, skipHidden, signal);
      yield {
        path: portablePath,
        content: new Uint8Array(content),
        executable: Boolean(mode & 0o100),
      };
    }
  }
}
