import path from "node:path";

/**
 * OS sandbox for agent commands that Desktop runs on the owner's PC
 * (specs/agent-command-sandbox/spec.md). This module only plans: it turns a command, its
 * writable roots and the turn's network policy into the argv/environment that run it under
 * sandbox-exec (macOS), bubblewrap (Linux) or a low-integrity token (Windows). It never
 * spawns, labels folders or reads secrets.
 */

export type CommandSandboxNetwork = "allow" | "deny";

/** The owner's per-PC choice. Off until the sandbox is qualified on each platform. */
export interface CommandSandboxSettings {
  enabled: boolean;
  /** Default network policy for sandboxed commands; a turn may still ask for "deny". */
  network: CommandSandboxNetwork;
}

export const COMMAND_SANDBOX_FLAG = "MYCELLIOS_COMMAND_SANDBOX";
export const DEFAULT_COMMAND_SANDBOX_SETTINGS: CommandSandboxSettings = Object.freeze({
  enabled: false,
  network: "allow",
});

/** The feature exists only behind this flag until the platform qualification passes. */
export function commandSandboxFeatureEnabled(env: NodeJS.ProcessEnv = process.env) {
  const value = env[COMMAND_SANDBOX_FLAG]?.trim().toLowerCase();
  return value === "1" || value === "true";
}

/** Invalid or partial stored settings fall back to the safe defaults field by field. */
export function parseCommandSandboxSettings(raw: unknown): CommandSandboxSettings {
  const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    enabled: value.enabled === true,
    network: value.network === "deny" ? "deny" : "allow",
  };
}

/** A deny from either the owner or the turn wins. */
export function effectiveSandboxNetwork(
  settings: CommandSandboxSettings,
  requested?: CommandSandboxNetwork,
): CommandSandboxNetwork {
  return settings.network === "deny" || requested === "deny" ? "deny" : "allow";
}

export type CommandSandboxMode = "seatbelt" | "bubblewrap" | "windows-low-integrity";

export interface CommandSandboxInput {
  platform: NodeJS.Platform;
  argv: readonly string[];
  cwd: string;
  /** Real (symlink-resolved) folders the command may write, before safety filtering. */
  writableRoots: readonly string[];
  /** The OS user's home: never writable as a whole, and the base of tool caches. */
  osHome: string;
  /** Private temporary folder for this computer; already inside writableRoots. */
  tempDir: string;
  /** Private tool cache folder for platforms whose user caches stay read-only (Windows). */
  cacheDir?: string;
  network: CommandSandboxNetwork;
  /** Usable sandbox tools on this PC; absent means unavailable. */
  tools: { sandboxExec?: string; bubblewrap?: string };
}

export type CommandSandboxPlan =
  | {
      mode: CommandSandboxMode;
      argv: string[];
      /** Overlays the command environment (temporary and cache folders). */
      env: Record<string, string>;
      writableRoots: string[];
      /** Windows only: folders that must carry the low-integrity label before the command. */
      labelRoots: string[];
      notice?: string;
    }
  | { mode: "unavailable"; argv: string[]; env: Record<string, string>; notice: string }
  | { mode: "refused"; message: string };

export const SANDBOX_UNAVAILABLE_NOTICE: Record<string, string> = {
  darwin:
    "Command sandbox unavailable: /usr/bin/sandbox-exec was not found. This command ran with your user's full permissions.",
  linux:
    "Command sandbox unavailable: bubblewrap (bwrap) is not installed or cannot create namespaces on this PC. This command ran with your user's full permissions.",
  other: "Command sandbox is not supported on this platform. This command ran with your user's full permissions.",
};

/**
 * Windows has no unprivileged way to take network access from a command inside the existing
 * Job Object launcher: WFP filters and firewall rules need an administrator, and an
 * AppContainer must be chosen when the process is created and also blocks ordinary reads of
 * the owner's files. A command whose policy forbids the network is refused instead of run
 * with network access.
 */
export const WINDOWS_NETWORK_REFUSAL =
  "This command must run without network access, and the command sandbox cannot block the network on Windows yet. It did not run. The owner can allow network access for commands in Settings, or do this step without a command.";

/** Whether this platform's sandbox can take network access away from a command. */
export function commandSandboxNetworkControl(platform: NodeJS.Platform = process.platform) {
  return platform === "darwin" || platform === "linux";
}

export const WINDOWS_MSYS_REFUSAL =
  "The command sandbox on this PC runs commands in PowerShell: Git Bash and other MSYS programs cannot start with the restricted Windows token. Run the command with PowerShell, cmd or the program directly.";

/** Folders whose whole tree must never become writable: the file system root, home or its parents. */
export function isUnsafeWritableRoot(
  root: string,
  osHome: string,
  platform: NodeJS.Platform = process.platform,
) {
  const operations = platform === "win32" ? path.win32 : path.posix;
  const resolved = operations.resolve(root);
  if (operations.parse(resolved).root === resolved) return true;
  const fold = (value: string) => (platform === "win32" || platform === "darwin" ? value.toLowerCase() : value);
  const home = operations.resolve(osHome);
  const relative = operations.relative(fold(resolved), fold(home));
  // The root is the home itself or one of its ancestors.
  return relative === "" || (!relative.startsWith("..") && !operations.isAbsolute(relative));
}

/** Writable roots after safety filtering and de-duplication, in a stable order. */
export function safeWritableRoots(
  roots: readonly string[],
  osHome: string,
  platform: NodeJS.Platform = process.platform,
) {
  const operations = platform === "win32" ? path.win32 : path.posix;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const root of roots) {
    if (!root || !operations.isAbsolute(root) || root.includes("\0")) continue;
    const resolved = operations.resolve(root);
    const key = platform === "win32" || platform === "darwin" ? resolved.toLowerCase() : resolved;
    if (seen.has(key) || isUnsafeWritableRoot(resolved, osHome, platform)) continue;
    seen.add(key);
    result.push(resolved);
  }
  return result;
}

/**
 * Tool caches that stay writable on macOS and Linux so package managers keep working.
 * Windows commands get a private cache folder instead (see cacheEnvironment).
 */
export function sandboxCacheRoots(platform: NodeJS.Platform, osHome: string) {
  const join = (...parts: string[]) => path.posix.join(osHome, ...parts);
  if (platform === "darwin")
    return [join("Library", "Caches"), join(".cache"), join(".npm"), join(".cargo", "registry"), join(".cargo", "git"), join("go", "pkg", "mod")];
  if (platform === "linux")
    return [join(".cache"), join(".npm"), join(".cargo", "registry"), join(".cargo", "git"), join("go", "pkg", "mod")];
  return [];
}

/** Shared system temporary folders that many tools use regardless of TMPDIR. */
export function systemTempRoots(platform: NodeJS.Platform) {
  if (platform === "darwin") return ["/private/tmp", "/private/var/tmp"];
  if (platform === "linux") return ["/tmp", "/var/tmp"];
  return [];
}

/** Git Bash, its sh and every MSYS2 program fail at low integrity (NtCreateDirectoryObject denied). */
export function isMsysExecutable(file: string) {
  const normalized = file.replace(/\//g, "\\").toLowerCase();
  const base = path.win32.basename(normalized);
  if (/^(?:ba|z|da)?sh(?:\.exe)?$/.test(base)) return true;
  return /\\git\\usr\\bin\\/.test(normalized) || /\\msys(?:64|32)?\\/.test(normalized) || /\\cygwin(?:64)?\\/.test(normalized);
}

/** Quote a path for a sandbox profile string literal. */
export function seatbeltString(value: string) {
  if (value.includes("\0") || /[\n\r]/.test(value)) throw new Error("Unsupported sandbox path");
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * macOS profile: reads and process execution follow the normal user rules, every write is
 * denied except the listed folders and terminal/null devices, Apple Events are denied so a
 * command cannot ask another app to write for it, and the network follows the turn policy.
 * Later rules take precedence over earlier ones in a sandbox profile.
 */
export function seatbeltProfile(input: { writableRoots: readonly string[]; network: CommandSandboxNetwork }) {
  const lines = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    "(allow file-write*",
    ...input.writableRoots.map((root) => `  (subpath ${seatbeltString(root)})`),
    '  (literal "/dev/null") (literal "/dev/zero") (literal "/dev/tty") (literal "/dev/ptmx")',
    '  (literal "/dev/dtracehelper") (regex #"^/dev/ttys[0-9]+$") (regex #"^/dev/fd/"))',
    "(deny appleevent-send)",
    '(deny mach-lookup (global-name "com.apple.coreservices.launchservicesd"))',
  ];
  if (input.network === "deny") {
    lines.push(
      "(deny network-outbound (remote ip))",
      "(deny network-inbound (local ip))",
      "(deny network-bind (local ip))",
    );
  }
  return `${lines.join("\n")}\n`;
}

/**
 * Linux namespaces: the whole file system read-only, fresh /dev and /proc, then the writable
 * roots bound read-write on top. Later binds win, so the order matters. The sandbox dies with
 * its parent, so the existing process-group kill still ends the whole command.
 */
export function bubblewrapArgv(input: {
  bubblewrap: string;
  argv: readonly string[];
  cwd: string;
  writableRoots: readonly string[];
  network: CommandSandboxNetwork;
}) {
  return [
    input.bubblewrap,
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--tmpfs", "/dev/shm",
    "--proc", "/proc",
    ...input.writableRoots.flatMap((root) => ["--bind", root, root]),
    ...(input.network === "deny" ? ["--unshare-net"] : []),
    "--chdir", input.cwd,
    "--",
    ...input.argv,
  ];
}

/** Windows package managers otherwise write to the user's (unlabeled) profile caches. */
export function windowsCacheEnvironment(cacheDir: string) {
  return {
    npm_config_cache: path.win32.join(cacheDir, "npm"),
    YARN_CACHE_FOLDER: path.win32.join(cacheDir, "yarn"),
    PIP_CACHE_DIR: path.win32.join(cacheDir, "pip"),
    UV_CACHE_DIR: path.win32.join(cacheDir, "uv"),
    XDG_CACHE_HOME: cacheDir,
  };
}

function tempEnvironment(tempDir: string) {
  return { TMPDIR: tempDir, TEMP: tempDir, TMP: tempDir };
}

export function planCommandSandbox(input: CommandSandboxInput): CommandSandboxPlan {
  const argv = [...input.argv];
  if (!argv.length || argv.some((part) => typeof part !== "string" || part.includes("\0")))
    return { mode: "refused", message: "command rejected" };
  if (input.platform === "win32") {
    if (isMsysExecutable(argv[0]!)) return { mode: "refused", message: WINDOWS_MSYS_REFUSAL };
    // Fail closed: a restriction that was asked for and cannot be applied stops the command.
    if (input.network === "deny") return { mode: "refused", message: WINDOWS_NETWORK_REFUSAL };
    const writableRoots = safeWritableRoots(
      [...input.writableRoots, input.tempDir, ...(input.cacheDir ? [input.cacheDir] : [])],
      input.osHome,
      "win32",
    );
    return {
      mode: "windows-low-integrity",
      argv,
      env: {
        ...tempEnvironment(input.tempDir),
        ...(input.cacheDir ? windowsCacheEnvironment(input.cacheDir) : {}),
      },
      writableRoots,
      labelRoots: writableRoots,
    };
  }
  if (input.platform === "darwin" || input.platform === "linux") {
    const tool = input.platform === "darwin" ? input.tools.sandboxExec : input.tools.bubblewrap;
    if (!tool) return { mode: "unavailable", argv, env: {}, notice: SANDBOX_UNAVAILABLE_NOTICE[input.platform]! };
    const writableRoots = safeWritableRoots(
      [
        ...input.writableRoots,
        input.tempDir,
        ...systemTempRoots(input.platform),
        ...sandboxCacheRoots(input.platform, input.osHome),
      ],
      input.osHome,
      input.platform,
    );
    const env = tempEnvironment(input.tempDir);
    if (input.platform === "darwin") {
      return {
        mode: "seatbelt",
        argv: [tool, "-p", seatbeltProfile({ writableRoots, network: input.network }), "--", ...argv],
        env,
        writableRoots,
        labelRoots: [],
      };
    }
    return {
      mode: "bubblewrap",
      argv: bubblewrapArgv({ bubblewrap: tool, argv, cwd: input.cwd, writableRoots, network: input.network }),
      env,
      writableRoots,
      labelRoots: [],
    };
  }
  return { mode: "unavailable", argv, env: {}, notice: SANDBOX_UNAVAILABLE_NOTICE.other! };
}

/**
 * Claude Code's own sandbox and bypass lock, added when Mycellios launches it behind the
 * sandbox flag. Defense in depth only: Mycellios already removes its built-in tools
 * (`--tools ""`) and routes every command through the app's executor and this sandbox.
 * `--settings` still applies in `--restricted` mode.
 */
export function claudeCodeSandboxArgs() {
  return [
    "--settings",
    JSON.stringify({
      sandbox: { enabled: true, allowUnsandboxedCommands: false },
      permissions: { disableBypassPermissionsMode: "disable" },
    }),
  ];
}

const TEMP_VARIABLES = new Set(["TMPDIR", "TEMP", "TMP"]);

/**
 * Applies the plan's variables over the command environment: temporary folders always (they
 * must be writable), cache folders only where the command did not choose its own.
 */
export function overlaySandboxEnvironment(
  base: Record<string, string | undefined>,
  overlay: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
) {
  const fold = (name: string) => (platform === "win32" ? name.toUpperCase() : name);
  const present = new Set(Object.keys(base).filter((name) => base[name] !== undefined).map(fold));
  const result = { ...base };
  for (const [name, value] of Object.entries(overlay)) {
    const temporary = TEMP_VARIABLES.has(name.toUpperCase());
    if (!temporary && present.has(fold(name))) continue;
    if (platform === "win32")
      for (const key of Object.keys(result)) if (key.toUpperCase() === name.toUpperCase()) delete result[key];
    result[name] = value;
  }
  return result;
}

/** Fixed locations only: a sandbox tool found through PATH could be replaced by the command. */
export const SANDBOX_EXEC_PATH = "/usr/bin/sandbox-exec";
export const BUBBLEWRAP_PATHS = ["/usr/bin/bwrap", "/usr/local/bin/bwrap", "/bin/bwrap"];
