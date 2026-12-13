import { describe, expect, it } from "vitest";
import {
  bubblewrapArgv,
  claudeCodeSandboxArgs,
  commandSandboxFeatureEnabled,
  effectiveSandboxNetwork,
  isMsysExecutable,
  isUnsafeWritableRoot,
  overlaySandboxEnvironment,
  parseCommandSandboxSettings,
  planCommandSandbox,
  safeWritableRoots,
  SANDBOX_UNAVAILABLE_NOTICE,
  seatbeltProfile,
  seatbeltString,
  WINDOWS_MSYS_REFUSAL,
  WINDOWS_NETWORK_REFUSAL,
  commandSandboxNetworkControl,
} from "./command-sandbox.js";

describe("command sandbox settings", () => {
  it("stays off unless the flag and the owner both turn it on", () => {
    expect(commandSandboxFeatureEnabled({})).toBe(false);
    expect(commandSandboxFeatureEnabled({ MYCELLIOS_COMMAND_SANDBOX: "0" })).toBe(false);
    expect(commandSandboxFeatureEnabled({ MYCELLIOS_COMMAND_SANDBOX: "1" })).toBe(true);
    expect(commandSandboxFeatureEnabled({ MYCELLIOS_COMMAND_SANDBOX: " TRUE " })).toBe(true);
    expect(parseCommandSandboxSettings(undefined)).toEqual({ enabled: false, network: "allow" });
    expect(parseCommandSandboxSettings({ enabled: "yes", network: "off" })).toEqual({ enabled: false, network: "allow" });
    expect(parseCommandSandboxSettings({ enabled: true, network: "deny" })).toEqual({ enabled: true, network: "deny" });
  });

  it("lets a deny from either the owner or the turn win", () => {
    expect(effectiveSandboxNetwork({ enabled: true, network: "allow" })).toBe("allow");
    expect(effectiveSandboxNetwork({ enabled: true, network: "allow" }, "deny")).toBe("deny");
    expect(effectiveSandboxNetwork({ enabled: true, network: "deny" }, "allow")).toBe("deny");
  });
});

describe("writable roots", () => {
  it("never makes the file system root, the OS home or its parents writable", () => {
    expect(isUnsafeWritableRoot("/", "/home/ana", "linux")).toBe(true);
    expect(isUnsafeWritableRoot("/home/ana", "/home/ana", "linux")).toBe(true);
    expect(isUnsafeWritableRoot("/home", "/home/ana", "linux")).toBe(true);
    expect(isUnsafeWritableRoot("/home/ana/project", "/home/ana", "linux")).toBe(false);
    expect(isUnsafeWritableRoot("/home/anabel", "/home/ana", "linux")).toBe(false);
    expect(isUnsafeWritableRoot("C:\\", "C:\\Users\\Ana", "win32")).toBe(true);
    expect(isUnsafeWritableRoot("c:\\users\\ana", "C:\\Users\\Ana", "win32")).toBe(true);
    expect(isUnsafeWritableRoot("D:\\work", "C:\\Users\\Ana", "win32")).toBe(false);
    expect(isUnsafeWritableRoot("/Users/Ana", "/Users/ana", "darwin")).toBe(true);
  });

  it("drops relative, duplicate and unsafe roots in a stable order", () => {
    expect(
      safeWritableRoots(["/home/ana/a", "relative", "/home/ana/a/", "/home/ana", "/srv/share", "/", "/x\0y"], "/home/ana", "linux"),
    ).toEqual(["/home/ana/a", "/srv/share"]);
    expect(safeWritableRoots(["C:\\Work\\A", "c:\\work\\a"], "C:\\Users\\Ana", "win32")).toEqual(["C:\\Work\\A"]);
  });
});

describe("macOS profile", () => {
  it("denies writes except the workspace, granted folders and terminal devices", () => {
    const profile = seatbeltProfile({ writableRoots: ["/Users/ana/Mycellios/Mico", "/Users/ana/code/app"], network: "allow" });
    const lines = profile.split("\n");
    expect(lines[0]).toBe("(version 1)");
    // Later rules win: the write allowlist must come after the blanket write denial.
    expect(lines.indexOf("(deny file-write*)")).toBeGreaterThan(lines.indexOf("(allow default)"));
    expect(lines.indexOf("(allow file-write*")).toBeGreaterThan(lines.indexOf("(deny file-write*)"));
    expect(profile).toContain('(subpath "/Users/ana/Mycellios/Mico")');
    expect(profile).toContain('(subpath "/Users/ana/code/app")');
    expect(profile).toContain('(literal "/dev/null")');
    expect(profile).toContain("(deny appleevent-send)");
    expect(profile).not.toContain("network");
  });

  it("denies IP networking when the turn policy says so", () => {
    const profile = seatbeltProfile({ writableRoots: ["/w"], network: "deny" });
    expect(profile).toContain("(deny network-outbound (remote ip))");
    expect(profile).toContain("(deny network-inbound (local ip))");
  });

  it("escapes path literals and refuses paths that could break the profile", () => {
    expect(seatbeltString('/a "b"\\c')).toBe('"/a \\"b\\"\\\\c"');
    expect(() => seatbeltString("/a\n(allow file-write*)")).toThrow("Unsupported sandbox path");
    expect(() => seatbeltProfile({ writableRoots: ["/a\0"], network: "allow" })).toThrow();
  });

  it("wraps the command with sandbox-exec and a private temporary folder", () => {
    const plan = planCommandSandbox({
      platform: "darwin",
      argv: ["/bin/zsh", "-lc", "make"],
      cwd: "/Users/ana/Mycellios/Mico",
      writableRoots: ["/Users/ana/Mycellios/Mico", "/Users/ana"],
      osHome: "/Users/ana",
      tempDir: "/Users/ana/Library/Application Support/Mycellios/computers/command-sandbox/tmp/k",
      network: "allow",
      tools: { sandboxExec: "/usr/bin/sandbox-exec" },
    });
    if (plan.mode !== "seatbelt") throw new Error(plan.mode);
    expect(plan.argv.slice(0, 2)).toEqual(["/usr/bin/sandbox-exec", "-p"]);
    expect(plan.argv.slice(3)).toEqual(["--", "/bin/zsh", "-lc", "make"]);
    expect(plan.writableRoots).not.toContain("/Users/ana");
    expect(plan.writableRoots).toEqual(
      expect.arrayContaining(["/Users/ana/Mycellios/Mico", "/private/tmp", "/Users/ana/Library/Caches", "/Users/ana/.npm"]),
    );
    expect(plan.env.TMPDIR).toBe("/Users/ana/Library/Application Support/Mycellios/computers/command-sandbox/tmp/k");
  });
});

describe("Linux namespaces", () => {
  it("binds the file system read-only before the writable roots and keeps the command intact", () => {
    const argv = bubblewrapArgv({
      bubblewrap: "/usr/bin/bwrap",
      argv: ["/bin/sh", "-lc", "echo --bind / /"],
      cwd: "/home/ana/w",
      writableRoots: ["/home/ana/w", "/tmp"],
      network: "allow",
    });
    expect(argv[0]).toBe("/usr/bin/bwrap");
    expect(argv).toContain("--die-with-parent");
    expect(argv.indexOf("--ro-bind")).toBeLessThan(argv.indexOf("--bind"));
    expect(argv.join(" ")).toContain("--bind /home/ana/w /home/ana/w --bind /tmp /tmp");
    expect(argv).not.toContain("--unshare-net");
    expect(argv.slice(argv.indexOf("--"))).toEqual(["--", "/bin/sh", "-lc", "echo --bind / /"]);
    expect(bubblewrapArgv({ bubblewrap: "/usr/bin/bwrap", argv: ["true"], cwd: "/w", writableRoots: [], network: "deny" })).toContain(
      "--unshare-net",
    );
  });

  it("falls back with a visible warning when bubblewrap is unavailable", () => {
    const plan = planCommandSandbox({
      platform: "linux",
      argv: ["/bin/sh", "-lc", "ls"],
      cwd: "/home/ana/w",
      writableRoots: ["/home/ana/w"],
      osHome: "/home/ana",
      tempDir: "/home/ana/.config/Mycellios/tmp",
      network: "allow",
      tools: {},
    });
    expect(plan).toEqual({ mode: "unavailable", argv: ["/bin/sh", "-lc", "ls"], env: {}, notice: SANDBOX_UNAVAILABLE_NOTICE.linux });
    const other = planCommandSandbox({ ...baseInput(), platform: "freebsd" });
    expect(other.mode).toBe("unavailable");
  });
});

describe("Windows low integrity", () => {
  const input = () => ({
    ...baseInput(),
    platform: "win32" as const,
    argv: ["powershell.exe", "-NoProfile", "-Command", "dir"],
    cwd: "C:\\Users\\Ana\\Mycellios\\Mico",
    writableRoots: ["C:\\Users\\Ana\\Mycellios\\Mico", "C:\\Users\\Ana", "D:\\code\\app"],
    osHome: "C:\\Users\\Ana",
    tempDir: "C:\\Users\\Ana\\AppData\\Roaming\\Mycellios\\computers\\command-sandbox\\tmp\\k",
    cacheDir: "C:\\Users\\Ana\\AppData\\Roaming\\Mycellios\\computers\\command-sandbox\\cache\\k",
  });

  it("labels only the workspace, granted folders and private temporary/cache folders", () => {
    const plan = planCommandSandbox(input());
    if (plan.mode !== "windows-low-integrity") throw new Error(plan.mode);
    expect(plan.argv).toEqual(["powershell.exe", "-NoProfile", "-Command", "dir"]);
    expect(plan.labelRoots).toEqual([
      "C:\\Users\\Ana\\Mycellios\\Mico",
      "D:\\code\\app",
      "C:\\Users\\Ana\\AppData\\Roaming\\Mycellios\\computers\\command-sandbox\\tmp\\k",
      "C:\\Users\\Ana\\AppData\\Roaming\\Mycellios\\computers\\command-sandbox\\cache\\k",
    ]);
    expect(plan.env.TEMP).toBe(input().tempDir);
    expect(plan.env.npm_config_cache).toBe(`${input().cacheDir}\\npm`);
    expect(plan.notice).toBeUndefined();
  });

  it("refuses a command that must run without network, which Windows cannot enforce, instead of running it", () => {
    expect(planCommandSandbox({ ...input(), network: "deny" })).toEqual({ mode: "refused", message: WINDOWS_NETWORK_REFUSAL });
    expect(commandSandboxNetworkControl("win32")).toBe(false);
    expect(commandSandboxNetworkControl("darwin")).toBe(true);
    expect(commandSandboxNetworkControl("linux")).toBe(true);
  });

  it("refuses MSYS programs, which cannot start at low integrity, instead of running them unrestricted", () => {
    for (const shell of [
      "C:\\Program Files\\Git\\bin\\bash.exe",
      "C:\\Program Files\\Git\\usr\\bin\\ls.exe",
      "sh",
      "C:\\msys64\\usr\\bin\\env.exe",
    ]) {
      expect(isMsysExecutable(shell)).toBe(true);
      expect(planCommandSandbox({ ...input(), argv: [shell, "-lc", "ls"] })).toEqual({ mode: "refused", message: WINDOWS_MSYS_REFUSAL });
    }
    expect(isMsysExecutable("C:\\Program Files\\Git\\cmd\\git.exe")).toBe(false);
    expect(isMsysExecutable("C:\\Program Files\\nodejs\\node.exe")).toBe(false);
  });
});

describe("sandbox environment", () => {
  it("always points temporary folders at the sandbox but keeps caches the command chose", () => {
    const env = overlaySandboxEnvironment(
      { TEMP: "C:\\Users\\Ana\\AppData\\Local\\Temp", NPM_CONFIG_CACHE: "D:\\cache", PATH: "C:\\bin" },
      { TEMP: "S:\\tmp", TMP: "S:\\tmp", npm_config_cache: "S:\\cache\\npm", PIP_CACHE_DIR: "S:\\cache\\pip" },
      "win32",
    );
    expect(env).toEqual({ TEMP: "S:\\tmp", TMP: "S:\\tmp", NPM_CONFIG_CACHE: "D:\\cache", PATH: "C:\\bin", PIP_CACHE_DIR: "S:\\cache\\pip" });
  });

  it("adds Claude Code's own sandbox without enabling any tool", () => {
    const [flag, json] = claudeCodeSandboxArgs();
    expect(flag).toBe("--settings");
    expect(JSON.parse(json!)).toEqual({
      sandbox: { enabled: true, allowUnsandboxedCommands: false },
      permissions: { disableBypassPermissionsMode: "disable" },
    });
  });
});

function baseInput() {
  return {
    platform: "linux" as NodeJS.Platform,
    argv: ["/bin/sh", "-lc", "ls"],
    cwd: "/w",
    writableRoots: ["/w"],
    osHome: "/home/ana",
    tempDir: "/t",
    network: "allow" as const,
    tools: {},
  };
}
