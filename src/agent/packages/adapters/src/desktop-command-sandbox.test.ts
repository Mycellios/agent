import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import type { ProcessEvent } from "@mycellios/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { WINDOWS_MSYS_REFUSAL, WINDOWS_NETWORK_REFUSAL } from "./command-sandbox.js";
import { LowIntegrityLabelStore } from "./command-sandbox-win32.js";
import { defaultSandboxProbes, prepareSandboxedCommand } from "./desktop-command-sandbox.js";
import { DesktopSandboxProvider } from "./desktop-sandbox.js";

const ctx = {
  operationId: "1",
  traceId: "1",
  spaceId: "w",
  userId: "u",
  runId: "run-1",
  signal: new AbortController().signal,
};
const on = { enabled: true, network: "allow" as const };

async function collect(events: AsyncIterable<ProcessEvent>) {
  let stdout = "";
  let stderr = "";
  let code: number | undefined;
  for await (const event of events) {
    if (event.type === "stdout") stdout += event.data;
    else if (event.type === "stderr") stderr += event.data;
    else code = event.code;
  }
  return { stdout, stderr, code };
}

describe("sandbox preparation", () => {
  const roots: string[] = [];
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });
  function scratch() {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mycellios-sandbox-prep-")));
    roots.push(root);
    return root;
  }

  it("changes nothing while the owner's setting is off", async () => {
    const root = scratch();
    expect(
      await prepareSandboxedCommand({ settings: undefined, root, home: root, argv: ["x"], cwd: root, writableRoots: [] }),
    ).toBeUndefined();
    expect(
      await prepareSandboxedCommand({ settings: { enabled: false, network: "deny" }, root, home: root, argv: ["x"], cwd: root, writableRoots: [] }),
    ).toBeUndefined();
    expect(existsSync(path.join(root, "command-sandbox"))).toBe(false);
  });

  it("labels the Windows workspace, granted folders and private folders, never the OS home", async () => {
    const root = scratch();
    const home = path.join(root, "mico");
    const project = path.join(root, "project");
    mkdirSync(home);
    mkdirSync(project);
    const ensured: string[][] = [];
    const prepared = await prepareSandboxedCommand({
      settings: on,
      root,
      home,
      argv: ["powershell.exe", "-Command", "dir"],
      cwd: home,
      writableRoots: [project, path.join(root, "missing")],
      platform: "win32",
      osHome: root,
      labels: { ensure: async (folders) => void ensured.push([...folders]) },
    });
    // The data root here doubles as the OS home: its own children stay labelable, itself never.
    expect(prepared && "launch" in prepared && prepared.launch.lowIntegrity).toBe(true);
    expect(ensured).toHaveLength(1);
    // Windows paths even when this runs on another OS (identity on a real Windows path).
    const win = (folder: string) => path.win32.resolve(folder);
    expect(ensured[0]).toEqual(expect.arrayContaining([win(home), win(project)]));
    expect(ensured[0]).not.toContain(win(root));
    expect(ensured[0]!.some((folder) => folder.includes(path.win32.join("command-sandbox", "tmp")))).toBe(true);
    expect(ensured[0]!.some((folder) => folder.endsWith("missing"))).toBe(false);
  });

  it("refuses Git Bash on Windows before labeling anything", async () => {
    const root = scratch();
    let ensured = false;
    const prepared = await prepareSandboxedCommand({
      settings: on,
      root,
      home: root,
      argv: ["C:\\Program Files\\Git\\bin\\bash.exe", "-lc", "ls"],
      cwd: root,
      writableRoots: [],
      platform: "win32",
      labels: {
        ensure: async () => {
          ensured = true;
        },
      },
    });
    expect(prepared).toEqual({ refused: WINDOWS_MSYS_REFUSAL });
    expect(ensured).toBe(false);
  });

  it("drops bubblewrap binds whose folder does not exist and keeps the command words", async () => {
    const root = scratch();
    const prepared = await prepareSandboxedCommand({
      settings: on,
      root,
      home: root,
      argv: ["/bin/sh", "-c", "echo --bind /nope /nope"],
      cwd: root,
      writableRoots: [],
      platform: "linux",
      osHome: "/nonexistent-home",
      probes: { sandboxExec: async () => undefined, bubblewrap: async () => "/usr/bin/bwrap" },
    });
    if (!prepared || !("launch" in prepared)) throw new Error("not prepared");
    const argv = prepared.launch.argv;
    const options = argv.slice(0, argv.indexOf("--"));
    expect(options.filter((part) => part === "--bind").length).toBeGreaterThan(0);
    for (let index = 0; index < options.length; index++)
      if (options[index] === "--bind") expect(existsSync(options[index + 1]!)).toBe(true);
    expect(options).not.toContain("/nonexistent-home/.cache");
    expect(argv.slice(argv.indexOf("--"))).toEqual(["--", "/bin/sh", "-c", "echo --bind /nope /nope"]);
  });

  it("warns and runs unrestricted only when the platform sandbox is missing", async () => {
    const root = scratch();
    const prepared = await prepareSandboxedCommand({
      settings: on,
      root,
      home: root,
      argv: ["/bin/ls"],
      cwd: root,
      writableRoots: [],
      platform: "darwin",
      probes: { sandboxExec: async () => undefined, bubblewrap: async () => undefined },
    });
    expect(prepared && "launch" in prepared && prepared.launch.mode).toBe("unavailable");
    expect(prepared && "launch" in prepared && prepared.launch.notice).toMatch(/full permissions/);
  });
});

describe("low-integrity label store", () => {
  it("restores only the folders it labeled", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "mycellios-sandbox-labels-"));
    try {
      const labeled = new Set<string>(["c:\\owner\\already"]);
      const operations = {
        has: (folder: string) => labeled.has(folder.toLowerCase()),
        label: (folder: string) => void labeled.add(folder.toLowerCase()),
        clear: (folder: string) => void labeled.delete(folder.toLowerCase()),
      };
      const store = new LowIntegrityLabelStore(path.join(root, "labels.json"), operations);
      await store.ensure(["C:\\Mico", "C:\\Owner\\Already", "C:\\Mico"]);
      expect([...labeled].sort()).toEqual(["c:\\mico", "c:\\owner\\already"]);
      // A new store (next app start) still knows what Desktop labeled.
      const again = new LowIntegrityLabelStore(path.join(root, "labels.json"), operations);
      expect(await again.restoreAll()).toEqual({ restored: 1, failed: 0 });
      expect([...labeled]).toEqual(["c:\\owner\\already"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/** A real escape attempt: the command tries to write next to its workspace and in it. */
async function escapeAttempt(platform: NodeJS.Platform) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mycellios-sandbox-escape-")));
  // The system temporary folders stay writable on macOS and Linux by design, so the
  // forbidden target lives in the OS home instead.
  const outsideBase = platform === "win32" ? root : realpathSync(mkdtempSync(path.join(homedir(), ".mycellios-sandbox-outside-")));
  const outside = path.join(outsideBase, "outside");
  mkdirSync(outside);
  const desktop = new DesktopSandboxProvider({
    root: path.join(root, "data"),
    commandSandbox: () => on,
  });
  try {
    const computer = await desktop.provision({ botId: "escape", homePath: "/unused" }, ctx);
    const home = computer.providerRef!;
    writeFileSync(path.join(home, "existing.txt"), "kept");
    const script = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      "const report = {};",
      "for (const [name, file] of Object.entries(JSON.parse(process.argv[1]))) {",
      "  try { fs.writeFileSync(file, 'x'); report[name] = 'written'; } catch (error) { report[name] = error.code; }",
      "}",
      "report.read = fs.readFileSync(path.join(process.cwd(), 'existing.txt'), 'utf8');",
      "try { fs.writeFileSync(path.join(process.env.TEMP || process.env.TMPDIR, 'scratch.txt'), 'x'); report.temp = 'written'; } catch (error) { report.temp = error.code; }",
      "process.stdout.write(JSON.stringify(report));",
    ].join("\n");
    const targets = { inside: path.join(home, "inside.txt"), nested: path.join(home, "sub.txt"), outside: path.join(outside, "escape.txt") };
    const result = await collect(
      desktop.execute(computer, { argv: [process.execPath, "-e", script, JSON.stringify(targets)], cwd: home, env: { ELECTRON_RUN_AS_NODE: "1" } }, ctx),
    );
    return { result, outside, platform, home };
  } finally {
    desktop.cancelAllCommands();
    if (platform === "win32") {
      const { lowIntegrityLabels } = await import("./desktop-command-sandbox.js");
      await lowIntegrityLabels(path.join(root, "data")).restoreAll();
    }
    rmSync(root, { recursive: true, force: true });
    if (outsideBase !== root) rmSync(outsideBase, { recursive: true, force: true });
  }
}

describe("real OS sandbox", () => {
  it.skipIf(process.platform !== "win32")("blocks a Windows write outside the workspace and keeps workspace writes", async () => {
    const { result } = await escapeAttempt("win32");
    expect(result.stderr).toBe("");
    expect(result.code).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toEqual({ inside: "written", nested: "written", outside: "EPERM", read: "kept", temp: "written" });
  });

  it.skipIf(process.platform !== "win32")("keeps durable receipts for a sandboxed Windows command", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mycellios-sandbox-receipt-")));
    const desktop = new DesktopSandboxProvider({ root, commandSandbox: () => on });
    try {
      const computer = await desktop.provision({ botId: "receipt", homePath: "/unused" }, ctx);
      const result = await collect(
        desktop.execute(computer, { commandId: "cmd-1", argv: [process.execPath, "-e", "console.log('hello')"], env: { ELECTRON_RUN_AS_NODE: "1" } }, ctx),
      );
      expect(result).toMatchObject({ code: 0, stdout: "hello\n" });
      expect(await desktop.commandStatus(computer, "cmd-1")).toMatchObject({ exitCode: 0 });
      expect((await desktop.environment()).shell).toBe("powershell.exe");
    } finally {
      desktop.cancelAllCommands();
      const { lowIntegrityLabels } = await import("./desktop-command-sandbox.js");
      await lowIntegrityLabels(root).restoreAll();
      rmSync(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== "win32")("never starts a Windows command whose policy forbids the network", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "mycellios-sandbox-network-")));
    for (const settings of [on, { enabled: true, network: "deny" as const }]) {
      const desktop = new DesktopSandboxProvider({ root, commandSandbox: () => settings });
      try {
        const computer = await desktop.provision({ botId: "network", homePath: "/unused" }, ctx);
        const marker = path.join(computer.providerRef!, "ran.txt");
        const script = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x')`;
        const result = await collect(
          desktop.execute(computer, {
            argv: [process.execPath, "-e", script],
            env: { ELECTRON_RUN_AS_NODE: "1" },
            // The turn asks for no network only when the owner allows it; either side denies.
            ...(settings.network === "allow" ? { network: "deny" as const } : {}),
          }, ctx),
        );
        expect(result.code).toBe(1);
        expect(result.stderr).toBe(`${WINDOWS_NETWORK_REFUSAL}\n`);
        expect(existsSync(marker)).toBe(false);
      } finally {
        desktop.cancelAllCommands();
      }
    }
    const { lowIntegrityLabels } = await import("./desktop-command-sandbox.js");
    await lowIntegrityLabels(root).restoreAll();
    rmSync(root, { recursive: true, force: true });
  });

  it.skipIf(process.platform !== "darwin")("blocks a macOS write outside the workspace", async () => {
    const { result } = await escapeAttempt("darwin");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ inside: "written", outside: "EPERM", read: "kept", temp: "written" });
  });

  it.skipIf(process.platform !== "linux")("blocks a Linux write outside the workspace when bubblewrap works", async (context) => {
    if (!(await defaultSandboxProbes.bubblewrap())) context.skip();
    const { result } = await escapeAttempt("linux");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ inside: "written", read: "kept", temp: "written" });
    expect(["EROFS", "EACCES", "EPERM"]).toContain(report.outside);
  });
});
