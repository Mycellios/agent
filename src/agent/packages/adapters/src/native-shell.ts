import { existsSync } from "node:fs";
import path from "node:path";
import { shellQuote } from "@mycellios/core/node/desktop-runtime";

export const NATIVE_NODE_STDIN_COMMAND = "node --input-type=module -";
export const NATIVE_GIT_PATCH_COMMAND = "git apply --recount -";
export const NATIVE_NODE_STDIN_MAX_BYTES = 16_384;

/** Preserve multiline JavaScript as data through Git Bash's command parser. */
export function nativeNodeStdinCommand(source: string): string {
  return nativeShellStdinCommand(NATIVE_NODE_STDIN_COMMAND, source);
}

export function nativeShellStdinCommand(
  executable: typeof NATIVE_NODE_STDIN_COMMAND | typeof NATIVE_GIT_PATCH_COMMAND,
  source: string,
): string {
  // Git requires the last hunk line to end in LF, even when the model omits it.
  if (executable === NATIVE_GIT_PATCH_COMMAND && !source.endsWith("\n")) source += "\n";
  if (source.includes("\0") || Buffer.byteLength(source, "utf8") > NATIVE_NODE_STDIN_MAX_BYTES) {
    throw new Error("Shell input must be UTF-8 text of at most 16 KiB with no NUL bytes.");
  }
  const command = `printf %s ${shellQuote(source)} | ${executable}`;
  if (command.length > 24_000) throw new Error("Shell input is too large after shell quoting.");
  return command;
}

/** A POSIX shell on Windows must be Git Bash, never the WSL launcher. */
export function isBashShell(shell: string): boolean {
  return /(^|[\\/])bash(?:\.exe)?$/i.test(shell);
}

/**
 * Which syntax the shell tool speaks, for the instruction a Mico reads. Anything on Linux or
 * macOS is POSIX unless the account's shell is PowerShell itself: a headless service runs with
 * `/bin/sh`, which is not bash and was once mistaken for Windows PowerShell (NOD-11731).
 */
export function hostShellFamily(platform: string, shell: string): "git-bash" | "posix" | "powershell" {
  if (platform === "win32") return isBashShell(shell) ? "git-bash" : "powershell";
  return /(^|[\\/])(?:pwsh|powershell)(?:\.exe)?$/i.test(shell) ? "powershell" : "posix";
}

export function nativeShellWorkingDirectory(cwd: string | undefined, platform: string, executable: string): string | undefined {
  if (platform !== "win32" || !isBashShell(executable)) return cwd;
  return cwd?.replace(/^\/([a-z])(?:\/|$)/i, "$1:/");
}

/**
 * Resolve Git for Windows' bash. The `bash.exe` under System32 starts WSL, which
 * has a different filesystem and no Windows tools, so it is deliberately excluded.
 * An operator can point at another Git installation explicitly.
 */
export function gitBashPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  exists: (file: string) => boolean = existsSync,
): string | null {
  if (platform !== "win32") return null;
  const win = path.win32;
  const candidates = [
    env.MYCELLIOS_GIT_BASH_PATH,
    env.RAKAZO_GIT_BASH_PATH,
    env.ProgramFiles && win.join(env.ProgramFiles, "Git", "bin", "bash.exe"),
    env.ProgramW6432 && win.join(env.ProgramW6432, "Git", "bin", "bash.exe"),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    env.LOCALAPPDATA && win.join(env.LOCALAPPDATA, "Programs", "Git", "bin", "bash.exe"),
  ].filter((value): value is string => Boolean(value));
  for (const candidate of candidates) {
    if (win.basename(candidate).toLowerCase() !== "bash.exe") continue;
    if (/[\\/]windows[\\/]system32[\\/]/i.test(candidate)) continue;
    if (exists(candidate)) return candidate;
  }
  return null;
}

/** Interpreter arguments for commands on a native host, independent of the backend's OS. */
export function nativeShellCommandArgv(
  command: string,
  environment: { platform: string; shell: string },
): string[] {
  // A bash shell keeps the POSIX syntax, pipes and quoting the agent already uses.
  if (isBashShell(environment.shell)) return [environment.shell, "-lc", command];
  if (environment.platform === "win32") {
    // Windows PowerShell 5.1 otherwise writes the OEM code page and mangles accents.
    const utf8 =
      "[Console]::OutputEncoding=[Text.UTF8Encoding]::new();$OutputEncoding=[Text.UTF8Encoding]::new();";
    return [environment.shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-Command", utf8 + command];
  }
  return [environment.shell, "-lc", command];
}
