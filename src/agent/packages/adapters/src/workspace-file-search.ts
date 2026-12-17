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
  "When looking for a file whose exact path is unknown, list the relevant authorized folder first. If you cannot find it, tell the user which device or server workspace and folder you actually searched, using the file tool's location when it gives one. If the file could be in another folder, device or cloud account, say that you could not check it there and explain how the user can share it. A missing path means only that nothing is at that path: never conclude that your workspace is empty, was reset or lost its files from one failed lookup, or from an empty folder you just created or reached by another route. List your workspace root and search it (find or rg) before you tell the user a file is gone, and name the exact path you checked.";

/** A sandbox error that means the requested file or folder does not exist. */
export function isMissingWorkspaceFile(error: unknown): boolean {
  if (isMissingPcWorkspaceError(error)) return true;
  if ((error as { code?: unknown } | null)?.code === "ENOENT") return true;
  return error instanceof Error &&
    /\bENOENT\b|no such file or directory|\b(?:file|folder|directory|path)\b[^\n]{0,40}\bnot found\b|\bnot found\b[^\n]{0,40}\b(?:file|folder|directory|path)\b/i.test(error.message);
}

/** How many top-level names a missing-file result shows. */
export const MISSING_FILE_LISTING_LIMIT = 40;

/**
 * What a Mico's workspace root holds, for a missing-file result: the first names and the total.
 * Best effort and short. A listing that fails or is slow gives nothing, and the plain miss stands.
 */
export async function readWorkspaceListing(
  list: (signal: AbortSignal) => Promise<ReadonlyArray<{ path: string }>>,
  display: (entryPath: string) => string,
  timeoutMs = 4000,
): Promise<{ entries: string[]; total: number } | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = new AbortController();
  try {
    const root = await Promise.race([
      list(controller.signal),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("listing timed out"));
        }, timeoutMs);
      }),
    ]);
    return { total: root.length, entries: root.slice(0, MISSING_FILE_LISTING_LIMIT).map((entry) => display(entry.path)) };
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * The tool result for a file or folder that does not exist where the Mico looked.
 * It carries the searched location so the reply can name it, and the hint keeps
 * the Mico from guessing the contents. When the workspace root could be read it
 * also lists what IS there: a Mico that only learns "not found" has read that as
 * "my workspace is empty" (2026-12-15). Other failures keep their own error.
 */
export function missingWorkspaceFileResult(
  filePath: string,
  location: string,
  listing?: { entries: readonly string[]; total: number },
) {
  const shown = listing?.entries.slice(0, MISSING_FILE_LISTING_LIMIT);
  const more = listing && listing.total > (shown?.length ?? 0)
    ? ` Showing the first ${shown?.length} of ${listing.total}; use list_files for the rest.`
    : "";
  const whereToSee = listing ? "workspaceHas shows what is there." : "list your workspace root to see what is there.";
  return {
    error: `File or folder not found. Searched: ${location}.`,
    location,
    hint: `Nothing is at this path. That does not mean your workspace is empty or was reset: ${whereToSee}${more} Tell the user where you looked. If the file may be in another folder, device or cloud account, say you could not check it there and ask them to attach it or connect the right folder in Mycellios Desktop. Never guess its contents.`,
    path: filePath,
    ...(listing ? { workspaceHas: shown, workspaceEntryCount: listing.total } : {}),
  };
}
