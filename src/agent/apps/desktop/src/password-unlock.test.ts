import { describe, expect, it, vi } from "vitest";
import { BitwardenUnlockPrompt, UNLOCK_ATTEMPTS, type UnlockWindow } from "./password-unlock.js";

function fakeWindow(senderId: number) {
  let closed: (() => void) | undefined;
  let destroyed = false;
  const window: UnlockWindow & { closedByUser(): void } = {
    senderId,
    close: vi.fn(() => {
      destroyed = true;
      closed?.();
    }),
    isDestroyed: () => destroyed,
    onClosed: (listener) => {
      closed = listener;
    },
    closedByUser: () => {
      destroyed = true;
      closed?.();
    },
  };
  return window;
}

describe("native Bitwarden unlock prompt", () => {
  it("passes each password to one attempt, answers only its own window and closes on success", async () => {
    const window = fakeWindow(7);
    const prompt = new BitwardenUnlockPrompt(() => window);
    const attempt = vi.fn(async (password: string) => password === "right");
    const answer = prompt.ask({ mico: "Research Mico", attempt });
    expect(prompt.details(7)).toEqual({ mico: "Research Mico", attempts: UNLOCK_ATTEMPTS });
    expect(prompt.details(8)).toBeUndefined();
    expect(await prompt.submit(8, "right")).toMatchObject({ ok: false, done: true });
    expect(attempt).not.toHaveBeenCalled();
    expect(await prompt.submit(7, "wrong")).toEqual({ ok: false, error: "That master password did not unlock Bitwarden. Try again." });
    expect(await prompt.submit(7, "right")).toEqual({ ok: true });
    expect(await answer).toBe(true);
    expect(window.close).toHaveBeenCalled();
  });

  it("gives up after the last wrong attempt and when the owner closes it", async () => {
    const prompt = new BitwardenUnlockPrompt(() => fakeWindow(1));
    const tries = prompt.ask({ attempt: async () => false });
    for (let index = 1; index < UNLOCK_ATTEMPTS; index++) expect(await prompt.submit(1, "x")).toMatchObject({ ok: false });
    expect(await prompt.submit(1, "x")).toMatchObject({ ok: false, done: true });
    expect(await tries).toBe(false);
    const window = fakeWindow(2);
    const closing = new BitwardenUnlockPrompt(() => window).ask({ attempt: async () => true });
    window.closedByUser();
    expect(await closing).toBe(false);
  });

  it("closes when the request ends, refuses a second prompt and never sees a stored password", async () => {
    const controller = new AbortController();
    const window = fakeWindow(3);
    const prompt = new BitwardenUnlockPrompt(() => window);
    const pending = prompt.ask({ signal: controller.signal, attempt: async () => true });
    expect(await prompt.ask({ attempt: async () => true })).toBe(false);
    controller.abort();
    expect(await pending).toBe(false);
    expect(window.close).toHaveBeenCalled();
    // Malformed answers never reach the CLI.
    const attempt = vi.fn(async () => true);
    const next = new BitwardenUnlockPrompt(() => fakeWindow(4));
    void next.ask({ attempt });
    expect(await next.submit(4, 42)).toMatchObject({ ok: false });
    expect(await next.submit(4, "")).toMatchObject({ ok: false });
    expect(attempt).not.toHaveBeenCalled();
    next.cancel(4);
  });
});
