/**
 * Keeps the computer image available for the whole life of the supervisor.
 *
 * The image can disappear while the supervisor runs: a deploy prunes or retags images, an
 * operator frees disk space, or a rollback swaps tags. Remembering "the image was there once"
 * then fails every later provision with Docker's `No such image` until someone restarts the
 * supervisor. So every call looks the image up again (a cheap local inspect), concurrent
 * callers share one rebuild, and a failed rebuild is forgotten so the next call tries again.
 */
export interface ComputerImageEnsurerDeps {
  /** Resolves when the image exists locally; rejects when Docker cannot find it. */
  inspect(): Promise<unknown>;
  /** Recreates the image (build from the bundled context) or rejects with a clear reason. */
  rebuild(): Promise<void>;
}

export function createComputerImageEnsurer(deps: ComputerImageEnsurerDeps): () => Promise<void> {
  let rebuilding: Promise<void> | undefined;
  return async function ensureComputerImage() {
    if (!rebuilding) {
      try {
        await deps.inspect();
        return;
      } catch {
        // Missing: rebuild below.
      }
    }
    rebuilding ??= (async () => {
      await deps.rebuild();
      await deps.inspect();
    })().finally(() => {
      rebuilding = undefined;
    });
    await rebuilding;
  };
}

/** Docker's answer when a container is created from an image that no longer exists. */
export function isMissingImageError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { statusCode, message, json } = error as {
    statusCode?: unknown;
    message?: unknown;
    json?: { message?: unknown } | null;
  };
  if (statusCode !== 404) return false;
  const text = `${typeof message === "string" ? message : ""} ${
    typeof json?.message === "string" ? json.message : ""
  }`;
  return /no such image/i.test(text);
}
