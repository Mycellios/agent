import { describe, expect, it } from "vitest";
import { hostComputerInstruction } from "./host-computer-instruction.js";
import { hostShellFamily } from "./native-shell.js";

// The headless Linux server runs as one service account for every Mico on it: the account's
// home is shared and each Mico's own folder is a subfolder (NOD-11731).
const server = {
  platform: "linux",
  home: "/var/lib/mycellios-server",
  shell: "/bin/sh",
  workspace: "/var/lib/mycellios-server/micos/Mico 1d1feb",
};

describe("host shell family", () => {
  it("treats /bin/sh and other Unix shells on Linux and macOS as POSIX, never PowerShell", () => {
    for (const shell of ["/bin/sh", "/bin/bash", "/usr/bin/zsh", "/usr/bin/fish", "/bin/dash"])
      for (const platform of ["linux", "darwin"]) expect(hostShellFamily(platform, shell)).toBe("posix");
  });

  it("keeps Git Bash and PowerShell apart on Windows", () => {
    expect(hostShellFamily("win32", "C:\\Program Files\\Git\\bin\\bash.exe")).toBe("git-bash");
    expect(hostShellFamily("win32", "powershell.exe")).toBe("powershell");
    expect(hostShellFamily("win32", "")).toBe("powershell");
  });

  it("honours an explicit PowerShell on a Unix host", () => {
    expect(hostShellFamily("linux", "/usr/bin/pwsh")).toBe("powershell");
  });
});

describe("host computer instruction", () => {
  it("names the Mico's own folder and says the shared account home is not its workspace", () => {
    const text = hostComputerInstruction(server);
    expect(text).toContain('Your workspace folder is "/var/lib/mycellios-server/micos/Mico 1d1feb"');
    expect(text).toContain("shell commands start there");
    expect(text).toContain("never save your own work there");
    // The shared home is named only as something that is not the workspace.
    expect(text).not.toMatch(/(^|\. )Home: /);
  });

  it("tells a Linux /bin/sh server POSIX syntax and no PowerShell", () => {
    const text = hostComputerInstruction(server);
    expect(text).toContain("POSIX");
    expect(text).not.toContain("2>$null");
    expect(text).not.toContain("The shell tool runs PowerShell");
  });

  it("keeps PowerShell guidance for a Windows PC and its home when no folder is reported", () => {
    const text = hostComputerInstruction({ platform: "win32", home: "C:\\Users\\a", shell: "powershell.exe" });
    expect(text).toContain("The shell tool runs PowerShell");
    expect(text).toContain('Home: "C:\\\\Users\\\\a"');
    expect(text).not.toContain("Your workspace folder");
  });

  it("keeps Git Bash guidance on Windows", () => {
    const text = hostComputerInstruction({ platform: "win32", home: "C:\\Users\\a", shell: "C:\\Git\\bin\\bash.exe" });
    expect(text).toContain("Git Bash");
    expect(text).toContain("Windows drives appear as /c/");
  });

  it("keeps the rest of the host rules", () => {
    const text = hostComputerInstruction(server);
    expect(text).toContain("The file tools are limited to their mounted workspace");
    expect(text).toContain("graphical screen control is unavailable");
  });
});
