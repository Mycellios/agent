import { expect, it } from "vitest";
import {
  fileSearchLocation,
  isMissingWorkspaceFile,
  missingWorkspaceFileResult,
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
