import type { BrowserWindow, MessageBoxOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import { approvePasswordUse, passwordApprovalPrompt } from "./password-approval.js";

const request = {
  manager: "bitwarden" as const,
  itemId: "0f8fad5b-d9cb-469f-a165-70867728950e",
  title: "Example site\n(Allow)",
  vault: "Personal",
  field: "password",
  purpose: "Sign in‮ and deploy",
  mico: "Research Mico",
  env: "SITE_PASSWORD",
};

function fakeWindow(destroyed = false) {
  return {
    isDestroyed: () => destroyed,
    isMinimized: () => true,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
  } as unknown as BrowserWindow;
}

describe("native password prompt", () => {
  it("names the Mico, the item, the vault and the field, with Deny as the default", () => {
    const prompt = passwordApprovalPrompt(request);
    expect(prompt.message).toBe("Research Mico wants to use a password from Bitwarden");
    expect(prompt.detail).toContain("Item: Example site (Allow) (vault Personal)");
    expect(prompt.detail).toContain("Field: password");
    expect(prompt.detail).toContain("SITE_PASSWORD");
    // Untrusted text cannot add lines or reorder what the owner reads.
    expect(prompt.detail).toContain("“Sign in and deploy”");
    expect(prompt.detail).not.toContain("‮");
    expect(prompt.buttons).toEqual(["Deny", "Allow once"]);
    expect(prompt).toMatchObject({ defaultId: 0, cancelId: 0, noLink: true });
  });

  it("allows only on the explicit Allow answer, over the app window", async () => {
    const window = fakeWindow();
    const show = vi.fn(async (_window: BrowserWindow, _options: MessageBoxOptions) => ({ response: 1 }));
    expect(await approvePasswordUse(window, request, show)).toBe(true);
    expect(show).toHaveBeenCalledWith(window, expect.objectContaining({ title: "Use a password?" }));
    expect(window.show).toHaveBeenCalled();
    expect(await approvePasswordUse(window, request, async () => ({ response: 0 }))).toBe(false);
  });

  it("answers no without a window or after the request ended", async () => {
    const show = vi.fn(async () => ({ response: 1 }));
    expect(await approvePasswordUse(null, request, show)).toBe(false);
    expect(await approvePasswordUse(fakeWindow(true), request, show)).toBe(false);
    const controller = new AbortController();
    controller.abort();
    expect(await approvePasswordUse(fakeWindow(), { ...request, signal: controller.signal }, show)).toBe(false);
    expect(show).not.toHaveBeenCalled();
    const late = new AbortController();
    const answer = await approvePasswordUse(fakeWindow(), { ...request, signal: late.signal }, async (_window, options) => {
      expect(options.signal).toBe(late.signal);
      late.abort();
      return { response: 1 };
    });
    expect(answer).toBe(false);
  });
});
