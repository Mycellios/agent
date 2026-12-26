import { vi, it, expect, beforeEach, afterEach } from "vitest";
import { chmod, mkdtemp, writeFile, symlink, readFile, rm, mkdir, realpath, link } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { commitTracked, compareUrl, files, snapshot } from "./ade-worktree.js";
import { git, projectBranches, ProjectWorkspaces } from "./project-workspaces.js";

let root: string;
const validate = async () => {};
beforeEach(async () => {
  root = await realpath(await mkdtemp(path.join(tmpdir(), "ade-")));
  await writeFile(path.join(root, "file"), "hello");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
it("preserves concurrent edits and does not write after revoked access", async () => {
  const { version } = await files(root, { kind: "read", path: "file" }, validate);
  const save = {
    kind: "save",
    path: "file",
    version: version!,
    text: "new",
  } as const;
  await expect(
    files(root, save, async () => {
      throw Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  const updated = await files(root, save, validate);
  expect(updated.version).not.toBe(version);
  await writeFile(path.join(root, "file"), "external");
  await expect(files(root, { ...save, version: updated.version! }, validate)).rejects.toThrow("changed");
  expect(await readFile(path.join(root, "file"), "utf8")).toBe("external");
  expect((await files(root, { kind: "list", path: "" }, validate)).entries).toEqual([
    { name: "file", directory: false },
  ]);
});
it("rejects traversal, git metadata, aliases and large or binary files", async () => {
  await mkdir(path.join(root, ".git"));
  await writeFile(path.join(root, ".git/config"), "secret");
  await symlink(path.join(root, ".git"), path.join(root, "other"), "junction");
  await link(path.join(root, "file"), path.join(root, "alias"));
  await writeFile(path.join(root, "large"), Buffer.alloc(512 * 1024 + 1));
  await writeFile(path.join(root, "binary"), Buffer.from([1, 0]));
  for (const name of [
    "../file",
    ".git/config",
    "other/config",
    "file",
    "alias",
    "large",
    "binary",
    "C:/file",
    "file:stream",
  ])
    await expect(files(root, { kind: "read", path: name }, validate)).rejects.toThrow();
});
it("starts from the chosen local branch, inspects real Git changes and rejects stale refs", async () => {
  const run = (...args: string[]) => git(root, ...args);
  await run("init");
  await run("config", "user.name", "Fixture");
  await run("config", "user.email", "fixture@example.invalid");
  await run("add", "file");
  await run("commit", "-m", "base");
  await run("branch", "base-choice");
  await writeFile(path.join(root, "file"), "second");
  await run("commit", "-am", "second");
  expect(await projectBranches(root)).toContain("base-choice");
  const manager = new ProjectWorkspaces(path.join(root, ".native"));
  const work = await manager.prepare(
    "owner",
    "project",
    "thread",
    async () => root,
    validate,
    "base-choice",
  );
  const before = await snapshot(work!);
  expect(before.published).toBe(false);
  expect(before.publishCommand).toBe("git push -u origin refs/heads/" + before.branch);
  await run("update-ref", "refs/remotes/origin/" + before.branch, "base-choice");
  expect((await snapshot(work!)).published).toBe(true);
  expect(before.log).toContain("base");
  expect(before.log).not.toContain("second");
  await writeFile(path.join(work!, "file"), "owner edit");
  const after = await snapshot(work!);
  expect(after.version).not.toBe(before.version);
  expect(after.text).toContain("+owner edit");
  const action = {
    kind: "commit",
    message: "reviewed changes",
    version: after.version,
  } as const;
  await expect(commitTracked(work!, "another", action, after, validate)).rejects.toThrow("Refresh");
  await expect(
    commitTracked(work!, after.branch, action, after, async () => {
      await writeFile(path.join(work!, "file"), "during confirmation");
    }),
  ).rejects.toThrow("moved");
  const reviewed = await snapshot(work!);
  await commitTracked(work!, reviewed.branch, { ...action, version: reviewed.version }, reviewed, validate);
  expect((await snapshot(work!)).published).toBe(false);
  expect((await snapshot(work!)).log).toContain("reviewed changes");
  expect(await run("log", "-1", "--format=%s")).toBe("second");
  await expect(
    manager.prepare("owner", "project", "other", async () => root, validate, "missing"),
  ).rejects.toThrow("branch");
});
it("opens only a GitHub compare page", () => {
  expect(compareUrl("git@github.com:owner/product.git", "task/a")).toBe(
    "https://github.com/owner/product/compare/task%2Fa?expand=1",
  );
  expect(() => compareUrl("https://github.com.example.invalid/owner/repo", "test")).toThrow();
});

async function repository() {
  const run = (...args: string[]) => git(root, ...args);
  await run("init");
  await run("config", "user.name", "Fixture");
  await run("config", "user.email", "fixture@example.invalid");
  await run("add", "file");
  await run("commit", "-m", "base");
  return run;
}

it("limits the preview but versions edits beyond its end", async () => {
  await repository();
  const prefix = "fixture line\n".repeat(90000);
  await writeFile(path.join(root, "file"), prefix + "first");
  const before = await snapshot(root);
  expect(before.truncated).toBe(true);
  expect(before.text.length).toBeLessThanOrEqual(1024 * 1024);
  await writeFile(path.join(root, "file"), prefix + "second");
  expect((await snapshot(root)).version).not.toEqual(before.version);
});

it("commits only explicitly reviewed additions and retains the index on revocation", async () => {
  const run = await repository();
  await writeFile(path.join(root, "chosen file"), "first");
  await writeFile(path.join(root, "other"), "other");
  const review = await snapshot(root);
  expect(review.newFiles).toEqual(["chosen file", "other"]);
  const action = {
    kind: "commit" as const,
    version: review.version,
    message: "add",
    newFiles: ["chosen file"],
  };
  await expect(
    commitTracked(root, review.branch, { ...action, newFiles: ["missing"] }, review, validate),
  ).rejects.toThrow("Choose");
  await expect(
    commitTracked(root, review.branch, action, review, validate, async () => {
      throw Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(await run("diff", "--cached", "--name-only")).toBe("");
  await expect(
    commitTracked(root, review.branch, action, review, async () => {
      await writeFile(path.join(root, "chosen file"), "updated");
    }),
  ).rejects.toThrow("moved");
  const next = await snapshot(root);
  await commitTracked(root, next.branch, { ...action, version: next.version }, next, async (detail) => {
    expect(detail).toContain("chosen file");
    expect(detail).not.toContain("other");
  });
  expect(await run("show", "HEAD:chosen file")).toBe("updated");
  expect((await snapshot(root)).newFiles).toEqual(["other"]);
  await writeFile(path.join(root, "file"), "staged");
  await run("add", "file");
  await writeFile(path.join(root, "file"), "later");
  const partial = await snapshot(root);
  await expect(
    commitTracked(root, partial.branch, { ...action, version: partial.version }, partial, validate),
  ).rejects.toThrow("staged");
  expect(await run("show", ":file")).toBe("staged");
});

it("declines nested repositories and gitlinks", async () => {
  const run = await repository();
  const nested = path.join(root, "nested");
  await run("init", nested);
  await expect(snapshot(root)).rejects.toThrow("nested");
  await rm(nested, { recursive: true });
  await run("update-index", "--add", "--cacheinfo", "160000", await run("rev-parse", "HEAD"), "module");
  await expect(snapshot(root)).rejects.toThrow("submodules");
  await run("commit", "-m", "fixture module");
  await expect(snapshot(root)).rejects.toThrow("submodules");
});

it("admits unused global LFS but checks the selected base, index and working files separately", async () => {
  const run = await repository();
  const attributes = path.join(root, ".gitattributes");
  await writeFile(attributes, "file filter=fixture\n");
  await run("add", ".gitattributes");
  await run("commit", "-m", "attributes");
  await run("branch", "filtered");
  await writeFile(attributes, "*.unused filter=lfs\n");
  await run("commit", "-am", "unused");
  const home = await mkdtemp(path.join(tmpdir(), "ade-home-"));
  try {
    await writeFile(path.join(home, ".gitconfig"), '[filter "lfs"]\n  process = git-lfs filter-process\n');
    vi.stubEnv("HOME", home);
    expect(await run("config", "--global", "--get", "filter.lfs.process")).toBe("git-lfs filter-process");
    const manager = new ProjectWorkspaces(path.join(home, "tasks"));
    const prepare = (id: string, base?: string) =>
      manager.prepare("owner", "project", id, async () => root, validate, base);
    expect((await snapshot((await prepare("normal"))!)).changes).toBe("");
    await expect(prepare("other", "filtered")).rejects.toThrow("filters");
    await writeFile(path.join(root, "asset.unused"), "local asset");
    await expect(snapshot(root)).rejects.toThrow("filters");
    await rm(path.join(root, "asset.unused"));
    await run("restore", "--source=filtered", "--staged", ".gitattributes");
    await expect(snapshot(root)).rejects.toThrow("filters");
    await run("restore", "--staged", ".gitattributes");
    await writeFile(attributes, "file filter=fixture\n");
    await expect(snapshot(root)).rejects.toThrow("filters");
    await writeFile(attributes, "*.txt filter=fixture\n");
    await writeFile(path.join(root, "new file.txt"), "text");
    await expect(snapshot(root)).rejects.toThrow("filters");
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  }
});

it.skipIf(process.platform === "win32")("lists untracked links separately and commits regular files with their mode", async () => {
  const run = await repository();
  await symlink("missing", path.join(root, "shortcut"));
  await writeFile(path.join(root, "script"), "echo hello");
  await chmod(path.join(root, "script"), 0o755);
  const review = await snapshot(root);
  expect(review.unavailableFiles).toEqual(["shortcut"]);
  expect(review.newFiles).toEqual(["script"]);
  const action = { kind: "commit" as const, message: "script", version: review.version };
  await expect(commitTracked(root, review.branch, { ...action, newFiles: ["shortcut"] }, review, validate))
    .rejects.toThrow("Choose");
  await commitTracked(root, review.branch, { ...action, newFiles: ["script"] }, review, validate);
  expect(await run("ls-tree", "HEAD", "script")).toMatch(/^100755 /);
  expect(await run("ls-tree", "HEAD", "shortcut")).toBe("");
});

it("shows every selected name or refuses an oversized confirmation", async () => {
  await repository();
  const names = Array.from({ length: 39 }, (_, i) => "file-" + i + "-" + "a".repeat(47));
  await Promise.all(names.map((name) => writeFile(path.join(root, name), "text")));
  const state = await snapshot(root);
  const action = {
    kind: "commit" as const,
    version: state.version,
    message: "review",
    newFiles: names,
  };
  await expect(commitTracked(root, state.branch, action, state, validate)).rejects.toThrow(
    "complete confirmation",
  );
  await expect(
    commitTracked(
      root,
      state.branch,
      { ...action, newFiles: names.slice(0, 32) },
      state,
      async (detail) => {
        expect(detail).toContain(names[31]);
        throw Error("cancelled");
      },
    ),
  ).rejects.toThrow("cancelled");
});
