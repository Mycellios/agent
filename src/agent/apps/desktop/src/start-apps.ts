import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { forbiddenCloudApp } from "../../../packages/adapters/src/cloud-app-policy.js";
import type { OpenApp } from "./cloud-app-controller.js";

export type StartApp = { name: string; id: string };
const TIMEOUT_MS = 15_000;
const windowsDir = () => process.env.SystemRoot ?? "C:\\Windows";

/** The Start menu as Windows lists it, desktop and Store apps alike. The command is fixed. */
export function listStartApps(signal: AbortSignal): Promise<StartApp[]> {
  return new Promise((resolve, reject) => {
    execFile(
      path.win32.join(windowsDir(), "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; ConvertTo-Json -Compress @(Get-StartApps | Select-Object Name,AppID)",
      ],
      {
        signal,
        timeout: TIMEOUT_MS,
        maxBuffer: 2 * 1024 * 1024,
        windowsHide: true,
        encoding: "utf8",
      },
      (error, stdout) => {
        if (error) return reject(error);
        try {
          resolve(parseStartApps(stdout));
        } catch (cause) {
          reject(cause);
        }
      },
    );
  });
}

export function parseStartApps(stdout: string): StartApp[] {
  const parsed = JSON.parse(stdout.replace(/^\uFEFF/, "").trim() || "[]") as unknown;
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((item) => {
    const { Name: name, AppID: id } = (item ?? {}) as Record<string, unknown>;
    if (typeof name !== "string" || !name || typeof id !== "string" || !id) return [];
    // The same applications a Mico may never operate cannot be opened either.
    if ([name, path.win32.basename(id)].some((value) => forbiddenCloudApp(value))) return [];
    return [{ name, id }];
  });
}

/** Explorer resolves the identifier Windows itself listed. Nothing the Mico wrote is executed. */
function launchStartApp(app: StartApp) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(
      path.win32.join(windowsDir(), "explorer.exe"),
      [`shell:AppsFolder\\${app.id}`],
      { detached: true, stdio: "ignore" },
    );
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

const plain = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\.exe$/, "")
    .trim();

export function startAppOpener(list = listStartApps, launch = launchStartApp): OpenApp {
  return async (name, signal) => {
    const wanted = plain(name);
    const apps = await list(signal);
    signal.throwIfAborted();
    const exact = apps.filter((app) => plain(app.name) === wanted);
    const starts = apps.filter((app) => plain(app.name).startsWith(wanted));
    const contains = apps.filter((app) => plain(app.name).includes(wanted));
    const found = [exact, starts, contains].find((matches) => matches.length) ?? [];
    if (found.length !== 1) {
      const names = (found.length ? found : apps).slice(0, 40).map((app) => app.name);
      return {
        ok: false,
        code: found.length ? "AMBIGUOUS_APP" : "APP_NOT_FOUND",
        error:
          `${found.length ? "Several apps match" : "No app in the Start menu matches"}. Nothing was opened. Use one exact name: ${names.join(", ")}`.slice(
            0,
            4000,
          ),
        retry: "safe",
      };
    }
    await launch(found[0]!);
    return {
      ok: true,
      confirmed: false,
      data: { requested: found[0]!.name },
      note: "The app was asked to open. Call pc_windows until its window appears before using it.",
    };
  };
}
