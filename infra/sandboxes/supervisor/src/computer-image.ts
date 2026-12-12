/**
 * Keeps the computer image available for the whole life of the supervisor.
 *
 * The image can disappear while the supervisor runs: a deploy prunes or retags images, an
 * operator frees disk space, or a rollback swaps tags. Remembering "the image was there once"
 * then fails every later provision with Docker's `No such image` until someone restarts the
 * supervisor. So every call looks the image up again (a cheap local inspect), concurrent
 * callers share one rebuild, and a failed rebuild is forgotten so the next call tries again.
 *
 * A deployment pins the supervisor to the image published beside it (`sha-<commit>`) but only
 * delivers the supervisor itself, so the first provision after a release finds the computer image
 * missing. When the image names a registry it is pulled first; building from the bundled context
 * stays as the fallback for local and self-built images.
 */
export interface ComputerImageEnsurerDeps {
  /** Resolves when the image exists locally; rejects when Docker cannot find it. */
  inspect(): Promise<unknown>;
  /** Downloads the image from its registry. Omit it for images that only exist locally. */
  pull?(): Promise<void>;
  /** Recreates the image (build from the bundled context) or rejects with a clear reason. */
  rebuild(): Promise<void>;
}

/**
 * Whether an image reference names a registry (`ghcr.io/org/name:tag`, `localhost:5000/x`)
 * rather than a locally built name such as `example/computer:local`.
 */
export function isRegistryImage(image: string): boolean {
  const slash = image.indexOf("/");
  if (slash <= 0) return false;
  const host = image.slice(0, slash);
  return host.includes(".") || host.includes(":") || host === "localhost";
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
      let pullFailure: unknown;
      if (deps.pull) {
        try {
          await deps.pull();
          await deps.inspect();
          return;
        } catch (error) {
          pullFailure = error;
        }
      }
      try {
        await deps.rebuild();
      } catch (error) {
        if (pullFailure === undefined) throw error;
        const reason = (value: unknown) => (value instanceof Error ? value.message : String(value));
        throw new Error(`${reason(error)} (pulling the image failed: ${reason(pullFailure)})`);
      }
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
