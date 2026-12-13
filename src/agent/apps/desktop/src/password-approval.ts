import type { BrowserWindow, MessageBoxOptions } from "electron";
import type { PasswordUseApproval } from "@mycellios/adapters/password-manager-host";

const MANAGER_NAMES = { "1password": "1Password", bitwarden: "Bitwarden" } as const;

/** Untrusted text on one line, without control or direction characters, and bounded. */
function plain(value: string | undefined, max: number) {
  const text = (value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * The owner's native prompt for one password use (specs/agent-command-sandbox/spec.md). The
 * item title and vault come from the password manager; the Mico's name and purpose are shown
 * as quoted text the owner judges. Deny is the default and the answer to Escape or closing.
 */
export function passwordApprovalPrompt(request: PasswordUseApproval): MessageBoxOptions & { buttons: string[] } {
  const manager = MANAGER_NAMES[request.manager];
  const mico = plain(request.mico, 80) || "A Mico";
  const title = plain(request.title, 120) || "an item";
  const vault = plain(request.vault, 120);
  const detail = [
    `Item: ${title}${vault ? ` (vault ${vault})` : ""}`,
    `Field: ${plain(request.field, 64)}`,
    `${mico} says it needs it to: “${plain(request.purpose, 500)}”`,
    "",
    `If you allow it, ${mico}'s next commands on this PC in this turn get the value as the variable ${plain(request.env, 64)}, and their output hides it. The Mico never sees it and Mycellios does not send it to the server, but the command itself can use it as it likes. Allow it only when you trust what the Mico is about to do.`,
  ].join("\n");
  return {
    type: "warning",
    title: "Use a password?",
    message: `${mico} wants to use a password from ${manager}`,
    detail,
    buttons: ["Deny", "Allow once"],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

/** Shows the prompt over the app window; without a window to own it, the answer is no. */
export async function approvePasswordUse(
  window: BrowserWindow | null | undefined,
  request: PasswordUseApproval,
  show: (window: BrowserWindow, options: MessageBoxOptions) => Promise<{ response: number }>,
) {
  if (!window || window.isDestroyed() || request.signal?.aborted) return false;
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  const options = passwordApprovalPrompt(request);
  const result = await show(window, { ...options, ...(request.signal ? { signal: request.signal } : {}) });
  return !request.signal?.aborted && result.response === 1;
}
