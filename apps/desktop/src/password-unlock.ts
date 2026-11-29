import type { BitwardenUnlockRequest } from "@mycellios/adapters/password-manager-host";

/** Wrong master passwords accepted in one prompt before it closes. */
export const UNLOCK_ATTEMPTS = 3;

/** The small native window that holds the master password field; Desktop main owns it. */
export interface UnlockWindow {
  /** The webContents id that may answer through the unlock channels. */
  readonly senderId: number;
  close(): void;
  isDestroyed(): boolean;
  onClosed(listener: () => void): void;
}

export type UnlockAnswer = { ok: true } | { ok: false; error: string; done?: boolean };

interface Pending {
  window: UnlockWindow;
  request: BitwardenUnlockRequest;
  attempts: number;
  busy: boolean;
  finish(value: boolean): void;
}

/**
 * The native Bitwarden unlock prompt (specs/agent-command-sandbox/spec.md). The master
 * password exists only inside one `submit` call: it goes to `request.attempt`, which hands it to
 * the CLI through one environment variable, and is never stored, logged or sent. Only the prompt
 * window's own webContents can answer, and one prompt is open at a time.
 */
export class BitwardenUnlockPrompt {
  #pending?: Pending;
  constructor(private readonly open: (details: { mico?: string }) => UnlockWindow) {}

  ask(request: BitwardenUnlockRequest): Promise<boolean> {
    if (this.#pending || request.signal?.aborted) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const window = this.open({ ...(request.mico ? { mico: request.mico } : {}) });
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        if (this.#pending?.window === window) this.#pending = undefined;
        request.signal?.removeEventListener("abort", abort);
        if (!window.isDestroyed()) window.close();
        resolve(value);
      };
      const abort = () => finish(false);
      this.#pending = { window, request, attempts: 0, busy: false, finish };
      window.onClosed(() => finish(false));
      request.signal?.addEventListener("abort", abort, { once: true });
    });
  }

  #current(senderId: number) {
    const pending = this.#pending;
    return pending && pending.window.senderId === senderId && !pending.window.isDestroyed() ? pending : undefined;
  }

  /** What the page shows: who asked, never anything from the vault. */
  details(senderId: number) {
    const pending = this.#current(senderId);
    if (!pending) return undefined;
    return { mico: pending.request.mico ?? null, attempts: UNLOCK_ATTEMPTS - pending.attempts };
  }

  async submit(senderId: number, masterPassword: unknown): Promise<UnlockAnswer> {
    const pending = this.#current(senderId);
    if (!pending) return { ok: false, error: "This prompt is no longer open.", done: true };
    if (pending.busy) return { ok: false, error: "Still checking the previous password." };
    if (typeof masterPassword !== "string" || !masterPassword || masterPassword.length > 1024)
      return { ok: false, error: "Enter your Bitwarden master password." };
    pending.busy = true;
    pending.attempts++;
    let opened = false;
    try {
      opened = await pending.request.attempt(masterPassword);
    } catch {
      pending.busy = false;
      pending.finish(false);
      return { ok: false, error: "Bitwarden could not be reached on this PC.", done: true };
    }
    pending.busy = false;
    if (opened) {
      pending.finish(true);
      return { ok: true };
    }
    if (pending.attempts >= UNLOCK_ATTEMPTS) {
      pending.finish(false);
      return { ok: false, error: "Bitwarden stayed locked.", done: true };
    }
    return { ok: false, error: "That master password did not unlock Bitwarden. Try again." };
  }

  cancel(senderId: number) {
    this.#current(senderId)?.finish(false);
  }
}
