import { it, expect, beforeEach, afterEach } from "vitest";
import { mkdtemp, writeFile, symlink, readFile, rm, mkdir, realpath, link } from "node:fs/promises";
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
  const save = { kind: "save", path: "file", version: version!, text: "new" } as const;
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
  const work = await manager.prepare("owner", "project", "thread", async () => root, validate, "base-choice");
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
  const action = { kind: "commit", message: "reviewed changes", version: after.version } as const;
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
