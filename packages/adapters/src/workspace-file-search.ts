import { isGroupFolderPath } from "./group-folders.js";
import { isMissingPcWorkspaceError } from "./workspace-transfer.js";

/** What the file tools know about where a path resolves, without any native path. */
export type FileSearchScope = {
  computerKind: string;
  cloudWorkspace: boolean;
  /** The run has a selected local project folder (`/project` in the file tools). */
  projectPath: boolean;
  /** The project copy is the file tools' root (an isolated task conversation). */
  projectRoot: boolean;
  groupFolders: boolean;
};

/**
 * The workspace a file tool searched, named so the Mico can tell the person
 * where it looked. Never a native path: only the kind of folder and machine.
 */
export function fileSearchLocation(scope: FileSearchScope, filePath: string): string {
  if (scope.computerKind !== "desktop" || scope.cloudWorkspace) return "Mico workspace on the server";
  const path = filePath.replaceAll("\\", "/");
  if (scope.projectPath && (scope.projectRoot || /^\/?project(?:\/|$)/.test(path)))
    return "Selected project folder on the connected PC";
  if (scope.groupFolders && isGroupFolderPath(path)) return "Shared group folder on the connected PC";
  return "Mico workspace on the connected PC";
}

/** Delivered with the computer tools: a search that finds nothing names where it looked. */
export const FILE_SEARCH_INSTRUCTION =
  "When looking for a file whose exact path is unknown, list the relevant authorized folder first. If you cannot find it, tell the user which device or server workspace and folder you actually searched, using the file tool's location when it gives one. If the file could be in another folder, device or cloud account, say that you could not check it there and explain how the user can share it.";

/** A sandbox error that means the requested file or folder does not exist. */
export function isMissingWorkspaceFile(error: unknown): boolean {
  if (isMissingPcWorkspaceError(error)) return true;
  if ((error as { code?: unknown } | null)?.code === "ENOENT") return true;
  return error instanceof Error &&
    /\bENOENT\b|no such file or directory|\b(?:file|folder|directory|path)\b[^\n]{0,40}\bnot found\b|\bnot found\b[^\n]{0,40}\b(?:file|folder|directory|path)\b/i.test(error.message);
}

/**
 * The tool result for a file or folder that does not exist where the Mico looked.
 * It carries the searched location so the reply can name it, and the hint keeps
 * the Mico from guessing the contents. Other failures keep their own error.
 */
export function missingWorkspaceFileResult(filePath: string, location: string) {
  return {
    error: `File or folder not found. Searched: ${location}.`,
    location,
    hint: "Tell the user where you looked. If the file may be in another folder, device or cloud account, say you could not check it there and ask them to attach it or connect the right folder in Mycellios Desktop. Never guess its contents.",
    path: filePath,
  };
}
