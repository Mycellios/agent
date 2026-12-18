import { expect, it } from "vitest";
import {
  FILE_SEARCH_INSTRUCTION,
  fileSearchLocation,
  isMissingWorkspaceFile,
  missingWorkspaceFileResult,
  readWorkspaceListing,
  type FileSearchScope,
} from "./workspace-file-search.js";

const pc: FileSearchScope = {
  computerKind: "desktop",
  cloudWorkspace: false,
  projectPath: false,
  projectRoot: false,
  groupFolders: false,
};

it("names the machine and folder a file tool searched, never a native path", () => {
  expect(fileSearchLocation({ ...pc, computerKind: "docker" }, "notes.txt")).toBe("Mico workspace on the server");
  expect(fileSearchLocation({ ...pc, cloudWorkspace: true }, "notes.txt")).toBe("Mico workspace on the server");
  expect(fileSearchLocation(pc, "notes.txt")).toBe("Mico workspace on the connected PC");
  // /project means the selected folder only when one is selected.
  expect(fileSearchLocation(pc, "/project/a.xlsx")).toBe("Mico workspace on the connected PC");
  expect(fileSearchLocation({ ...pc, projectPath: true }, "/project/a.xlsx")).toBe("Selected project folder on the connected PC");
  expect(fileSearchLocation({ ...pc, projectPath: true }, "project\\a.xlsx")).toBe("Selected project folder on the connected PC");
  expect(fileSearchLocation({ ...pc, projectPath: true }, "notes.txt")).toBe("Mico workspace on the connected PC");
  expect(fileSearchLocation({ ...pc, projectPath: true, projectRoot: true }, "src/a.ts")).toBe("Selected project folder on the connected PC");
  expect(fileSearchLocation({ ...pc, groupFolders: true }, "group/Design/a.png")).toBe("Shared group folder on the connected PC");
  expect(fileSearchLocation(pc, "group/Design/a.png")).toBe("Mico workspace on the connected PC");
});

it("separates a missing file from other failures", () => {
  expect(isMissingWorkspaceFile(Object.assign(new Error("open failed"), { code: "ENOENT" }))).toBe(true);
  expect(isMissingWorkspaceFile(new Error("computer file not found"))).toBe(true);
  expect(isMissingWorkspaceFile(new Error("computer workspace not found"))).toBe(true);
  expect(isMissingWorkspaceFile(new Error("File or directory not found: /home/user/a.txt"))).toBe(true);
  expect(isMissingWorkspaceFile(new Error("cat: a.txt: No such file or directory"))).toBe(true);
  // An offline PC or a refused path is not a missing file.
  expect(isMissingWorkspaceFile(new Error("The paired PC is disconnected. Start Mycellios Desktop on that computer."))).toBe(false);
  expect(isMissingWorkspaceFile(new Error("Path escapes the computer workspace"))).toBe(false);
  expect(isMissingWorkspaceFile(new Error("Unavailable agent"))).toBe(false);
  expect(isMissingWorkspaceFile(undefined)).toBe(false);
});

it("reports where a missing file was looked for and forbids guessing", () => {
  const result = missingWorkspaceFileResult("/project/budget.xlsx", "Selected project folder on the connected PC");
  expect(result).toMatchObject({
    error: "File or folder not found. Searched: Selected project folder on the connected PC.",
    location: "Selected project folder on the connected PC",
    path: "/project/budget.xlsx",
  });
  expect(result.hint).toContain("Never guess its contents");
});

it("shows what the workspace does hold so one missed path never reads as an empty workspace", () => {
  const result = missingWorkspaceFileResult("anuncio.png", "Mico workspace on the connected PC", {
    entries: ["attachments", "shared", "PROJECT.md"],
    total: 3,
  });
  expect(result.workspaceHas).toEqual(["attachments", "shared", "PROJECT.md"]);
  expect(result.workspaceEntryCount).toBe(3);
  expect(result.hint).toContain("does not mean your workspace is empty");
});

it("says so when the workspace listing is longer than what is shown", () => {
  const entries = Array.from({ length: 40 }, (_, i) => `f${i}`);
  const result = missingWorkspaceFileResult("a", "Mico workspace on the server", { entries, total: 120 });
  expect(result.workspaceEntryCount).toBe(120);
  expect(result.hint).toContain("first 40 of 120");
});

it("teaches the Mico to list before it reports anything lost", () => {
  expect(FILE_SEARCH_INSTRUCTION).toContain("only that nothing is at that path");
  expect(FILE_SEARCH_INSTRUCTION).toContain("empty folder you just created");
});

it("keeps the old result when no listing could be read", () => {
  const result = missingWorkspaceFileResult("a", "Mico workspace on the server");
  expect(result.workspaceHas).toBeUndefined();
  expect(result.hint).toContain("Never guess its contents");
});

it("reads the workspace root for a missing-file result, bounded and best effort", async () => {
  const names = Array.from({ length: 60 }, (_, i) => ({ path: `f${i}` }));
  const listing = await readWorkspaceListing(async () => names, (p) => `/${p}`);
  expect(listing?.total).toBe(60);
  expect(listing?.entries).toHaveLength(40);
  expect(listing?.entries[0]).toBe("/f0");
});

it("gives no listing when the read fails or is too slow, so the plain miss stands", async () => {
  expect(await readWorkspaceListing(async () => { throw new Error("offline"); }, (p) => p)).toBeUndefined();
  expect(await readWorkspaceListing(() => new Promise(() => undefined), (p) => p, 20)).toBeUndefined();
  let signal: AbortSignal | undefined;
  expect(await readWorkspaceListing((s) => { signal = s; return new Promise(() => undefined); }, (p) => p, 20)).toBeUndefined();
  expect(signal?.aborted).toBe(true);
});
