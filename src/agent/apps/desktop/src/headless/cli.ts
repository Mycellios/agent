import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { desktopDeviceId } from "../account-computer.js";
import { computerConsentScope } from "../host-computer.js";
import { writePrivateFile } from "../setup-store.js";
import {
  clearHeadlessCredential,
  DEFAULT_SERVER_URL,
  defaultDeviceName,
  ensureStateDir,
  isProcessAlive,
  normalizeHeadlessServerUrl,
  readHeadlessCredential,
  readRuntimeStatus,
  readT3CodeConfig,
  readT3CodeOptIn,
  resolveStateDir,
  t3BridgeSocketPath,
  writeT3CodeOptIn,
  validateDeviceName,
  writeHeadlessCredential,
} from "./credential-store.js";
import { startHeadlessServer } from "./server-host.js";
import {
  findT3Cli,
  localT3CliRunner,
  serveT3CodeBridge,
  T3CodeBridgeClient,
  T3CodeService,
} from "@mycellios/adapters/t3-code";

const execFileAsync = promisify(execFile);

const CLAIM_RE = /^mcs_claim_[A-Za-z0-9_-]{32,128}$/;

export interface CliIo {
  stdout: (line: string) => void;
  stderr: (line: string) => void;
  readStdin: () => Promise<string>;
  fetch?: typeof fetch;
  runSystemctl?: (args: string[]) => Promise<{ code: number; stdout: string; stderr: string }>;
  startServer?: typeof startHeadlessServer;
}

const defaultIo = (): CliIo => ({
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
  readStdin: async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      if (chunks.reduce((sum, item) => sum + item.length, 0) > 4_096) {
        throw new Error("Stdin input too large.");
      }
    }
    return Buffer.concat(chunks).toString("utf8");
  },
  fetch: globalThis.fetch,
  runSystemctl: async (args) => {
    try {
      const { stdout, stderr } = await execFileAsync("systemctl", args, { timeout: 15_000 });
      return { code: 0, stdout: stdout.trim(), stderr: stderr.trim() };
    } catch (error) {
      const err = error as { code?: number; stdout?: string; stderr?: string };
      return {
        code: typeof err.code === "number" ? err.code : 1,
        stdout: (err.stdout ?? "").trim(),
        stderr: (err.stderr ?? "").trim(),
      };
    }
  },
  startServer: startHeadlessServer,
});

function parseFlags(args: readonly string[]): { positional: string[]; flags: Map<string, string | true> } {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  const valueFlags = new Set(["--state-dir", "--server", "--name", "--claim", "--wait-online", "--user", "--socket", "--socket-fd", "--t3"]);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") {
      positional.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      if (eq > 0) {
        flags.set(arg.slice(0, eq), arg.slice(eq + 1));
      } else if (valueFlags.has(arg)) {
        const next = args[i + 1];
        if (next === undefined) throw new Error(`Missing value for ${arg}`);
        flags.set(arg, next);
        i++;
      } else {
        flags.set(arg, true);
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

function stringFlag(flags: Map<string, string | true>, key: string): string | undefined {
  const value = flags.get(key);
  return typeof value === "string" ? value : undefined;
}

function usage(): string {
  return [
    "Mycellios Agent headless Linux server",
    "",
    "Usage:",
    "  mycellios-server login --claim-stdin [--server <url>] [--name <name>] [--state-dir <dir>]",
    "  mycellios-server login --claim <token> [--server <url>] [--name <name>] [--state-dir <dir>]",
    "  mycellios-server status [--json] [--wait-online <seconds>] [--state-dir <dir>]",
    "  mycellios-server name <name> [--state-dir <dir>]",
    "  mycellios-server logout [--state-dir <dir>]",
    "  mycellios-server restart",
    "  mycellios-server run [--state-dir <dir>]",
    "  mycellios-server t3 on --user <name> [--state-dir <dir>]",
    "  mycellios-server t3 off|status [--state-dir <dir>]",
    "  mycellios-server t3-bridge (--socket-fd <n> | --socket <path>) [--t3 <path>] [--projects-root <dir>]... [--project <dir>]...",
  ].join("\n");
}

function extractClaim(raw: string): string {
  const line = raw
    .split(/\r?\n/)
    .map((entry) => entry.trim())
    .find(Boolean);
  if (!line) throw new Error("No enrollment claim provided.");
  const token = line.startsWith("MYCELLIOS_CLAIM=") ? line.slice("MYCELLIOS_CLAIM=".length).trim() : line;
  if (!CLAIM_RE.test(token)) throw new Error("Invalid enrollment claim format.");
  return token;
}

async function handleLogin(args: readonly string[], io: CliIo): Promise<number> {
  const { flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const serverUrl = normalizeHeadlessServerUrl(
    stringFlag(flags, "--server") ?? process.env.MYCELLIOS_SERVER_URL ?? DEFAULT_SERVER_URL,
  );
  const rawName = stringFlag(flags, "--name");
  const deviceName = rawName ? validateDeviceName(rawName) : defaultDeviceName();

  let claimRaw: string;
  const claimFlag = stringFlag(flags, "--claim");
  if (flags.get("--claim-stdin") === true || claimFlag === "-") {
    claimRaw = await io.readStdin();
  } else if (claimFlag) {
    claimRaw = claimFlag;
  } else if (!process.stdin.isTTY) {
    claimRaw = await io.readStdin();
  } else {
    throw new Error("Provide the one-time claim via --claim-stdin (recommended) or --claim <token>.");
  }

  const claim = extractClaim(claimRaw);
  await ensureStateDir(stateDir);
  const deviceId = await desktopDeviceId(stateDir);
  const httpFetch = io.fetch ?? globalThis.fetch;

  const response = await httpFetch(`${serverUrl}/api/desktop-relay/claim/redeem`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-mycellios-desktop": "1",
    },
    body: JSON.stringify({
      claim,
      deviceId,
      deviceName,
      platform: "linux",
    }),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    let message = `Enrollment failed (HTTP ${response.status}).`;
    try {
      const body = (await response.json()) as { error?: unknown };
      if (typeof body?.error === "string" && body.error.trim()) message = body.error.trim();
    } catch {
      // ignore non-JSON body
    }
    throw new Error(message);
  }

  const payload = (await response.json()) as {
    token?: unknown;
    userId?: unknown;
    deviceKey?: unknown;
    name?: unknown;
  };
  if (
    typeof payload?.token !== "string" ||
    typeof payload?.userId !== "string" ||
    typeof payload?.deviceKey !== "string"
  ) {
    throw new Error("Server returned an invalid enrollment response.");
  }

  await writeHeadlessCredential(stateDir, {
    version: 1,
    serverUrl,
    token: payload.token,
    userId: payload.userId,
    deviceId,
    deviceKey: payload.deviceKey,
    name: typeof payload.name === "string" && payload.name.trim() ? payload.name.trim() : deviceName,
    enrolledAt: new Date().toISOString(),
  });
  const scope = computerConsentScope(serverUrl, { userId: payload.userId });
  await writePrivateFile(path.join(stateDir, "host-computer-account-consent"), scope);

  io.stdout(
    `Enrolled "${deviceName}" (device ${payload.deviceKey.slice(0, 12)}…) with ${serverUrl}.`,
  );
  return 0;
}

async function handleStatus(args: readonly string[], io: CliIo): Promise<number> {
  const { flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const asJson = flags.get("--json") === true;
  const waitSecondsRaw = stringFlag(flags, "--wait-online");
  const waitSeconds = waitSecondsRaw ? Number(waitSecondsRaw) : 0;
  if (waitSecondsRaw !== undefined && (!Number.isFinite(waitSeconds) || waitSeconds < 0 || waitSeconds > 300)) {
    throw new Error("--wait-online must be a number of seconds between 0 and 300.");
  }

  const readSnapshot = async () => {
    const credential = await readHeadlessCredential(stateDir);
    const runtime = await readRuntimeStatus(stateDir);
    const alive = runtime ? isProcessAlive(runtime.pid) : false;
    const state = !credential
      ? "not_enrolled"
      : !runtime
        ? "stopped"
        : runtime.state === "revoked"
          ? "revoked"
          : alive
            ? runtime.state
            : "stopped";
    return {
      enrolled: Boolean(credential),
      state,
      online: state === "online",
      serverUrl: credential?.serverUrl ?? null,
      deviceKey: credential?.deviceKey ?? null,
      name: credential?.name ?? runtime?.name ?? defaultDeviceName(),
      pid: alive ? runtime!.pid : null,
      updatedAt: runtime?.updatedAt ?? null,
      ...(runtime?.lastError ? { lastError: runtime.lastError } : {}),
    };
  };

  let snapshot = await readSnapshot();
  if (waitSeconds > 0 && !snapshot.online && snapshot.state !== "revoked" && snapshot.enrolled) {
    const deadline = Date.now() + waitSeconds * 1_000;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 400));
      snapshot = await readSnapshot();
      if (snapshot.online || snapshot.state === "revoked") break;
    }
  }

  if (asJson) {
    io.stdout(JSON.stringify(snapshot, null, 2));
  } else if (!snapshot.enrolled) {
    io.stdout("Status: not enrolled");
    io.stdout("Run `mycellios-server login --claim-stdin` (or use the command from Settings > Computer use).");
  } else {
    io.stdout(`Status: ${snapshot.state}`);
    io.stdout(`Name:   ${snapshot.name}`);
    io.stdout(`Server: ${snapshot.serverUrl}`);
    io.stdout(`Device: ${snapshot.deviceKey?.slice(0, 12)}…`);
    if (snapshot.pid) io.stdout(`PID:    ${snapshot.pid}`);
    if (snapshot.lastError) io.stdout(`Note:   ${snapshot.lastError}`);
  }

  if (waitSeconds > 0) return snapshot.online ? 0 : 1;
  return snapshot.enrolled && snapshot.state !== "revoked" ? 0 : 1;
}

async function handleName(args: readonly string[], io: CliIo): Promise<number> {
  const { positional, flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const nextName = validateDeviceName(positional.join(" "));
  const credential = await readHeadlessCredential(stateDir);
  if (!credential) {
    throw new Error("Server is not enrolled. Run `mycellios-server login` first.");
  }
  await writeHeadlessCredential(stateDir, { ...credential, name: nextName });
  const runtime = await readRuntimeStatus(stateDir);
  // The recorded pid may belong to a daemon in this same process (tests or an embedded run):
  // never signal ourselves, the next heartbeat or an explicit reload picks the name up.
  if (runtime && runtime.pid !== process.pid && isProcessAlive(runtime.pid)) {
    try {
      process.kill(runtime.pid, "SIGHUP");
    } catch {
      // Service user may differ from caller; next heartbeat or restart picks up the name.
    }
  }
  io.stdout(`Server name updated to "${nextName}".`);
  return 0;
}

async function handleLogout(args: readonly string[], io: CliIo): Promise<number> {
  const { flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const credential = await readHeadlessCredential(stateDir);
  const httpFetch = io.fetch ?? globalThis.fetch;
  if (credential) {
    try {
      const response = await httpFetch(`${credential.serverUrl}/api/desktop-relay/revoke`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-mycellios-desktop": "1",
          authorization: `Bearer ${credential.token}`,
        },
        body: JSON.stringify({ deviceId: credential.deviceId }),
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });
      await response.body?.cancel();
    } catch {
      // Local credentials are still removed even when the server is unreachable.
    }
  }
  await clearHeadlessCredential(stateDir);
  io.stdout("Logged out and removed local server credentials.");
  return 0;
}

async function handleRestart(io: CliIo): Promise<number> {
  const run = io.runSystemctl ?? defaultIo().runSystemctl!;
  const result = await run(["restart", "mycellios-server.service"]);
  if (result.code !== 0) {
    throw new Error(result.stderr || "Could not restart mycellios-server.service (try running with sudo).");
  }
  io.stdout("Restarted mycellios-server.service.");
  return 0;
}

/** Pings the running daemon so it reads the T3 Code opt-in again; a restart does the same. */
async function signalDaemon(stateDir: string) {
  const runtime = await readRuntimeStatus(stateDir);
  if (runtime && runtime.pid !== process.pid && isProcessAlive(runtime.pid)) {
    try {
      process.kill(runtime.pid, "SIGHUP");
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * The owner's T3 Code for this server's Micos (specs/agent-t3-code-threads/spec.md). Only someone
 * with this server's service account can turn it on, and it is bound to the enrolled account.
 */
async function handleT3(args: readonly string[], io: CliIo): Promise<number> {
  const { positional, flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const action = positional[0];
  const credential = await readHeadlessCredential(stateDir);
  if (action === "on") {
    if (!credential) throw new Error("Server is not enrolled. Run `mycellios-server login` first.");
    const user = stringFlag(flags, "--user");
    if (!user) throw new Error("Name the OS user whose T3 Code the Micos use: --user <name>.");
    const socket = stringFlag(flags, "--socket") ?? t3BridgeSocketPath(user);
    const account = computerConsentScope(credential.serverUrl, { userId: credential.userId });
    await writeT3CodeOptIn(stateDir, { config: { version: 1, socket, user }, account });
    const signalled = await signalDaemon(stateDir);
    io.stdout(`T3 Code of ${user} is on for this server's Micos (bridge ${socket}).`);
    io.stdout(
      signalled
        ? "The running server picked it up. If the bridge socket changed, run `mycellios-server restart`."
        : "Start or restart mycellios-server to use it.",
    );
    io.stdout(`The bridge must be running: systemctl enable --now mycellios-t3-bridge@${user}.socket`);
    return 0;
  }
  if (action === "off") {
    await writeT3CodeOptIn(stateDir, null);
    await signalDaemon(stateDir);
    io.stdout("T3 Code is off for this server's Micos.");
    return 0;
  }
  if (action === "status" || action === undefined) {
    const config = await readT3CodeConfig(stateDir);
    const optIn = await readT3CodeOptIn(stateDir);
    const account = credential ? computerConsentScope(credential.serverUrl, { userId: credential.userId }) : undefined;
    const on = Boolean(config && account && optIn === account);
    io.stdout(on ? `T3 Code: on (user ${config!.user}, bridge ${config!.socket})` : "T3 Code: off");
    if (on) {
      const result = await new T3CodeBridgeClient(config!.socket).handle({ op: "threads", limit: 1 });
      io.stdout(
        result.ok
          ? `Bridge: reachable, projects: ${(result.projects as string[] | undefined)?.join(", ") || "none"}`
          : `Bridge: ${result.error}`,
      );
    }
    return 0;
  }
  throw new Error("Use `mycellios-server t3 on --user <name>`, `t3 off` or `t3 status`.");
}

/** Every value of a repeatable flag. */
function repeatedFlag(args: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === name && args[i + 1] !== undefined) values.push(args[++i]!);
    else if (arg.startsWith(`${name}=`)) values.push(arg.slice(name.length + 1));
  }
  return values;
}

/**
 * Runs as the owner (mycellios-t3-bridge@<user>.service) and answers the host's T3 Code requests
 * with the owner's own `t3`. It never runs anything else.
 */
async function handleT3Bridge(args: readonly string[], io: CliIo): Promise<number> {
  const { flags } = parseFlags(args);
  const fdFlag = stringFlag(flags, "--socket-fd");
  const socketPath = stringFlag(flags, "--socket");
  const fd = fdFlag !== undefined ? Number(fdFlag) : undefined;
  if (fd !== undefined && (!Number.isInteger(fd) || fd < 3)) throw new Error("--socket-fd must be an inherited descriptor (3 or more).");
  if (fd === undefined && !socketPath) throw new Error("Give the bridge --socket-fd <n> (systemd socket) or --socket <path>.");
  const binary = stringFlag(flags, "--t3") ?? findT3Cli();
  if (!binary) throw new Error("T3 Code (t3) was not found for this user. Pass --t3 <path>.");
  const home = process.env.HOME;
  const roots = repeatedFlag(args, "--projects-root");
  const service = new T3CodeService({
    run: localT3CliRunner(binary),
    projectRoots: roots.length ? roots : home ? [path.join(home, "projects")] : [],
    projects: repeatedFlag(args, "--project"),
  });
  const server = serveT3CodeBridge(service, fd !== undefined ? { fd } : { path: socketPath! }, io.stdout);
  io.stdout(`mycellios t3-bridge: serving ${binary} on ${fd !== undefined ? `fd ${fd}` : socketPath}`);
  return new Promise<number>((resolve) => {
    const stop = () => server.close(() => resolve(0));
    process.once("SIGTERM", stop);
    process.once("SIGINT", stop);
  });
}

async function handleRun(args: readonly string[], io: CliIo): Promise<number> {
  const { flags } = parseFlags(args);
  const stateDir = resolveStateDir(stringFlag(flags, "--state-dir"));
  const start = io.startServer ?? startHeadlessServer;
  const server = await start({
    stateDir,
    fetch: io.fetch,
    checkUpdates: true,
    onLog: io.stdout,
  });
  io.stdout(`mycellios-server started (device ${server.deviceKey.slice(0, 12)}…, relay ${server.serverUrl})`);

  return new Promise<number>((resolve) => {
    let shuttingDown = false;
    const shutdown = (reason: "quit" | "update") => {
      if (shuttingDown) return;
      shuttingDown = true;
      process.off("SIGTERM", onTerm);
      process.off("SIGINT", onInt);
      process.off("SIGHUP", onHup);
      void server.stop(reason).finally(() => resolve(0));
    };
    const onTerm = () => shutdown("quit");
    const onInt = () => shutdown("quit");
    const onHup = () => {
      void server.reloadName().then(
        (name) => io.stdout(`mycellios-server: reloaded device name "${name}"`),
        () => undefined,
      );
      void server.reloadT3Code().then(
        (on) => io.stdout(`mycellios-server: T3 Code ${on ? "on" : "off"}`),
        () => undefined,
      );
    };
    process.on("SIGTERM", onTerm);
    process.on("SIGINT", onInt);
    process.on("SIGHUP", onHup);
  });
}

export async function runCli(argv: readonly string[], overrides: Partial<CliIo> = {}): Promise<number> {
  const io: CliIo = { ...defaultIo(), ...overrides };
  const [command, ...rest] = argv;
  if (!command || command === "-h" || command === "--help" || command === "help") {
    io.stdout(usage());
    return 0;
  }
  try {
    switch (command) {
      case "login":
        return await handleLogin(rest, io);
      case "status":
        return await handleStatus(rest, io);
      case "name":
        return await handleName(rest, io);
      case "logout":
        return await handleLogout(rest, io);
      case "restart":
        return await handleRestart(io);
      case "run":
        return await handleRun(rest, io);
      case "t3":
        return await handleT3(rest, io);
      case "t3-bridge":
        return await handleT3Bridge(rest, io);
      default:
        io.stderr(`Unknown command: ${command}`);
        io.stderr(usage());
        return 2;
    }
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

const isDirectEntry =
  Boolean(process.argv[1]) &&
  (path.resolve(process.argv[1]!) === fileURLToPath(import.meta.url) ||
    path.basename(process.argv[1]!) === "mycellios-server.mjs" ||
    path.basename(process.argv[1]!) === "mycellios-server");

if (isDirectEntry) {
  const argv = process.argv.slice(2);
  // Last resort if the orderly stop itself never finishes: leave before systemd's stop timeout.
  if (argv[0] === "run") {
    const forceExit = () => setTimeout(() => process.exit(0), 10_000).unref();
    process.once("SIGTERM", forceExit);
    process.once("SIGINT", forceExit);
  }
  void runCli(argv).then((code) => {
    process.exitCode = code;
    // The service has already stopped its connection and written its final status. Child agent
    // processes and sockets can keep the loop alive, which made systemd wait out its stop timeout
    // and kill the unit as failed. Leave after a short grace instead.
    if (argv[0] === "run") setTimeout(() => process.exit(code), 3_000).unref();
  });
}
