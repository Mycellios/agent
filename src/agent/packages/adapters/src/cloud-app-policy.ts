import { forbiddenApp } from "./app-control.js";

/** Whether a Mico may not touch this window. The title is the current one, as Windows reports it. */
export type AppControlPolicy = (app: unknown, title?: unknown) => boolean;

/**
 * Programs that run orders or change the system. The owner lets a cloud Mico use their
 * applications, never run commands, so these stay closed on top of the shared list.
 */
const COMMAND_APPS =
  /^(cmd|command prompt|powershell(_ise)?|windows powershell.*|pwsh|powershell \d.*|wt|terminal|windowsterminal(preview)?|microsoft\.windowsterminal.*|openconsole|conhost|bash|git-bash|git bash|mintty|wsl|wslhost|alacritty|wezterm(-gui)?|regedit|taskmgr|mmc|microsoft\.windows\.shell\.rundialog|simbolo del sistema|administrador de tareas|task manager|editor del registro|registry editor)$/;
const SECURITY_APPS = /(^|[.\\])sechealthui/;
const SECURITY_TITLE = /^(windows security|seguridad de windows)$/;
const BROWSERS =
  /^(chrome|msedge|firefox|brave|opera|opera_gx|vivaldi|arc|chromium|zen|librewolf|waterfox|duckduckgo|iexplore)$/;
/** The account web itself, whose cards approve actions, and password vaults open in a tab. */
const BROWSER_TITLE =
  /^(\(\d+\) )?mycellios(?!\/)\b|\b(1password|bitwarden|lastpass|dashlane|keepass(xc)?|keeper|password manager|(gestor|administrador) de contrasenas)\b|about:logins/;

const plain = (value: string) =>
  value
    .normalize("NFD")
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

/** The Windows key opens system surfaces, such as Start, where text becomes an order. */
export const forbiddenCloudKeys = (keys: string) =>
  /(^|\+)(win|cmd|meta|super|lwin|rwin)(\+|$)/.test(keys);
