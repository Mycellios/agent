import { forbiddenApp } from "./app-control.js";

/** Whether a Mico may not touch this window. The title is the current one, as Windows reports it. */
export type AppControlPolicy = (app: unknown, title?: unknown) => boolean;

/**
 * Programs that run orders or change the system. The owner lets a cloud Mico use their
 * applications, never run commands, so these stay closed on top of the shared list.
 */
const COMMAND_APPS =
  /^(cmd|command prompt|powershell(_ise)?|windows powershell.*|pwsh|powershell \d.*|wt|terminal|windowsterminal(preview)?|microsoft\.windowsterminal.*|openconsole|conhost|bash|git-bash|git bash|mintty|wsl|wslhost|ubuntu.*|debian|kali.*|alacritty|wezterm(-gui)?|windows terminal.*|conemu(64|c|c64)?|cmder|tabby|hyper|warp|rio|kitty|putty|plink|mobaxterm.*|securecrt|xshell|termius|regedit|taskmgr|mmc|microsoft\.windows\.shell\.rundialog|simbolo del sistema|administrador de tareas|task manager|editor del registro|registry editor)$/;
/** robotaskbaricon is the RoboForm program that stays in the notification area. */
const SECURITY_APPS =
  /(^|[.\\])sechealthui|^(proton ?pass|nordpass|enpass|roboform|robotaskbaricon)$/;
const SECURITY_TITLE = /^(windows security|seguridad de windows)$/;
const BROWSERS =
  /^(chrome|msedge|firefox|brave|opera|opera_gx|vivaldi|arc|chromium|zen|librewolf|waterfox|duckduckgo|iexplore|browser|whale|comet|dia|sidekick|thorium|floorp|maxthon|palemoon|seamonkey|sogouexplorer|360chrome|360se|ulaa|orion|helium|atlas)$/;
/** The account web itself, whose cards approve actions, and password vaults open in a tab. */
const BROWSER_TITLE =
  /\bmycellios\b|^(passwords|contrasenas)( [-–—]|$)|\b(proton pass|nordpass|enpass|roboform|1password|bitwarden|lastpass|dashlane|keepass(xc)?|keeper|password manager|(gestor|administrador) de contrasenas)\b|about:logins/;

const plain = (value: string) =>
  value
    .normalize("NFKD")
    .replace(/[\p{M}\p{Cf}]/gu, "")
    .toLowerCase()
    .replace(/\.exe$/, "")
    .trim();

export const forbiddenCloudApp: AppControlPolicy = (app, title) => {
  if (forbiddenApp(app)) return true;
  const name = plain(app as string);
  if (COMMAND_APPS.test(name) || SECURITY_APPS.test(name)) return true;
  if (typeof title !== "string") return false;
  const shown = plain(title);
  return SECURITY_TITLE.test(shown) || (BROWSERS.test(name) && BROWSER_TITLE.test(shown));
};

/** The Windows key and Ctrl+Esc open Start, where text becomes an order. */
export function forbiddenCloudKeys(keys: string) {
  const parts = keys
    .toLowerCase()
    .split(/\s*\+\s*/)
    .map((key) => key.trim());
  return (
    parts.some((key) => /^(win|windows|cmd|command|meta|super|lwin|rwin)$/.test(key)) ||
    (parts.some((key) => /^(ctrl|control)$/.test(key)) &&
      parts.some((key) => /^esc(ape)?$/.test(key)))
  );
}
