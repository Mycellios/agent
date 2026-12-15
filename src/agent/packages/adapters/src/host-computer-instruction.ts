import { hostShellFamily } from "./native-shell.js";

/** What the host reported about itself that the Mico is told about its computer. */
export interface HostInstructionEnvironment {
  platform: string;
  /** The OS account's home. On a shared server it holds every Mico's folder. */
  home: string;
  shell: string;
  /** This Mico's own folder on the host, when it has one (NOD-11731). */
  workspace?: string;
}

/**
 * The shell and folder rules for a Mico whose computer is the host machine itself.
 *
 * A Mico has one place to work: its workspace. The account's home is named only as something
 * that is NOT that workspace, because on the headless server it is shared by every Mico and a
 * Mico told "Home: <it>" saved its work there and later reported its own folder as empty
 * (2026-12-15). Without a reported folder (an older Desktop) the home is named as before.
 */
export function hostComputerInstruction(environment: HostInstructionEnvironment): string {
  const family = hostShellFamily(environment.platform, environment.shell);
  const where = environment.workspace
    ? `Your workspace folder is ${JSON.stringify(environment.workspace)}: shell commands start there, the file tools use it as their root, and everything you create belongs in it. The account's home, ${JSON.stringify(environment.home)}, is not your workspace: it may hold other agents' folders and personal files, so read from it only when a task needs it and never save your own work there.`
    : `Home: ${JSON.stringify(environment.home)}.`;
  const syntax =
    family === "git-bash"
      ? "The shell tool runs bash (Git Bash). Use POSIX syntax, pipes and paths; Windows drives appear as /c/, so C:\\Users is /c/Users. Do not assume PowerShell or cmd; call powershell.exe explicitly for a Windows-only command."
      : family === "posix"
        ? `The shell tool runs a POSIX shell on ${environment.platform === "darwin" ? "macOS" : "Linux"}. Use POSIX syntax, pipes and paths. Do not use PowerShell cmdlets such as Get-ChildItem or Select-Object.`
        : "The shell tool runs PowerShell. Use PowerShell syntax: 2>$null instead of 2>/dev/null, Select-Object -Last N instead of tail, Select-String instead of grep, and ; instead of && on Windows PowerShell 5.1. A pipe after an ssh command runs locally; put remote pipes inside the quoted ssh command.";
  return `Commands run on the user's ${environment.platform} computer with their account permissions. ${where} Shell: ${JSON.stringify(environment.shell)}. ${syntax} The shell tool executes commands with that shell. Use its native syntax, paths and installed tools. The file tools are limited to their mounted workspace. For an interactive request on this PC, use shell to inspect the relevant path that the OS account can read. When a user names a project outside the workspace, locate it with a bounded search in relevant folders and use its native path as the shell cwd. An ordinary local project does not need a folder selection. Ask for its location only if the search leaves it missing or ambiguous. Shared, isolated and scheduled work follows its own workspace instructions. App launching is available through OS commands; graphical screen control is unavailable.`;
}
