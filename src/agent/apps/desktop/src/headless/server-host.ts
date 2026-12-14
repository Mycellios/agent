import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentRuntime } from "@mycellios/adapter-kit";
import { createDesktopAgentEngine } from "@mycellios/adapters/desktop-agent-engine";
import { T3CodeBridgeClient } from "@mycellios/adapters/t3-code";
import type { DesktopLeaveReason } from "../../../../../contracts/desktop-executor.js";
import { AccountComputerConnection, desktopDeviceId } from "../account-computer.js";
import { createActivityTracker } from "./activity.js";
import { startDesktopExecutor } from "../executor-startup.js";
import { computerConsentScope, prepareHostComputer } from "../host-computer.js";
import {
  defaultDeviceName,
  ensureStateDir,
  readT3CodeConfig,
  type HeadlessDaemonState,
  type HeadlessRuntimeStatus,
  readHeadlessCredential,
  writeRuntimeStatus,
} from "./credential-store.js";

/** The package version the updater writes next to the bundle; absent when running from source. */
function readInstalledVersion(): string | undefined {
  try {
    const file = path.join(path.dirname(fileURLToPath(import.meta.url)), "server-version.json");
    const value = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown };
    return typeof value.version === "string" && /^\d+\.\d+\.\d+$/.test(value.version) ? value.version : undefined;
  } catch {
    return undefined;
  }
}

export interface HeadlessServerOptions {
  stateDir: string;
  micoFolders?: string;
  /** Injectable HTTP fetch for tests; defaults to Node's built-in fetch. */
  fetch?: typeof fetch;
  /** Injectable AgentRuntime for tests; defaults to createDesktopAgentEngine. */
  agentRuntime?: AgentRuntime;
  /** Whether managed native CLI update checks run at startup (default false in tests, true in daemon). */
  checkUpdates?: boolean;
  onStatus?: (status: HeadlessRuntimeStatus) => void;
  onLog?: (line: string) => void;
}

export interface RunningHeadlessServer {
  readonly stateDir: string;
  readonly serverUrl: string;
  readonly deviceKey: string;
  readonly deviceId: string;
  readonly hostPort: number;
  status(): HeadlessRuntimeStatus;
  reloadName(): Promise<string>;
  /** Reads the T3 Code opt-in again (`mycellios-server t3 on|off`); true when it is on. */
  reloadT3Code(): Promise<boolean>;
  waitForOnline(timeoutMs?: number): Promise<boolean>;
  stop(reason?: DesktopLeaveReason): Promise<void>;
}

/**
 * Plain-Node headless execution host for Linux servers (specs/headless-linux-server/spec.md).
 * Reuses the exact Desktop relay, AccountComputerConnection, HostComputerServer and
 * DesktopAgentEngine with zero Electron imports and zero inbound network ports.
 */
export async function startHeadlessServer(options: HeadlessServerOptions): Promise<RunningHeadlessServer> {
  const stateDir = path.resolve(options.stateDir);
  await ensureStateDir(stateDir);
  const credential = await readHeadlessCredential(stateDir);
  if (!credential) {
    throw new Error("Server is not enrolled. Run `mycellios-server login` first.");
  }

  const deviceId = await desktopDeviceId(stateDir);
  if (deviceId !== credential.deviceId) {
    throw new Error(
      "Local device identity does not match the saved credential. Run `mycellios-server logout` and enroll again.",
    );
  }

  const log = options.onLog ?? ((line: string) => console.log(line));
  const httpFetch = options.fetch ?? globalThis.fetch;
  let currentName = credential.name ?? defaultDeviceName();
  let revoked = false;
  let stopped = false;
  let lastError: string | undefined;
  let currentStatus: HeadlessRuntimeStatus = {
    version: 1,
    pid: process.pid,
    state: "starting",
    serverUrl: credential.serverUrl,
    deviceKey: credential.deviceKey,
    name: currentName,
    updatedAt: new Date().toISOString(),
  };

  let hostComputer: Awaited<ReturnType<typeof prepareHostComputer>> | undefined;
  // Counts the runs streaming through this server and republishes the status whenever that
  // changes, so a host updater never restarts the service in the middle of a run.
  let activityChanged = () => {};
  const activity = createActivityTracker({ onChange: () => activityChanged() });
  const appVersion = readInstalledVersion();
  const agentEngine = activity.track(
    options.agentRuntime ??
      createDesktopAgentEngine(
        stateDir,
        () => hostComputer?.executionScope(),
        undefined,
        {},
        undefined,
        { checkUpdates: options.checkUpdates === true },
      ),
  );

  const micoFolders = options.micoFolders ?? path.join(stateDir, "micos");
  // The owner's T3 Code through its bridge (specs/agent-t3-code-threads/spec.md). The socket is
  // read at start; the opt-in itself is read again on SIGHUP.
  const t3Config = await readT3CodeConfig(stateDir);
  const t3Code = t3Config ? new T3CodeBridgeClient(t3Config.socket) : undefined;
  hostComputer = await startDesktopExecutor(
    () =>
      prepareHostComputer(
        stateDir,
        agentEngine,
        { hostname: "127.0.0.1" },
        undefined,
        micoFolders,
        undefined,
        undefined,
        t3Code,
      ),
    {
      report: (code) => {
        log(`mycellios-server: local host executor startup retry (${code})`);
      },
    },
  );

  const scope = computerConsentScope(credential.serverUrl, { userId: credential.userId });
  await hostComputer.grant(scope);
  const localUrl = hostComputer.connection.url.replace("host.docker.internal", "127.0.0.1");
  const hostPort = Number(new URL(localUrl).port);

  const listeners = new Set<(status: HeadlessRuntimeStatus, written: Promise<void>) => void>();
  let statusWrite: Promise<void> = Promise.resolve();

  const emitStatus = (state: HeadlessDaemonState, errorText?: string) => {
    const snapshot = activity.snapshot();
    currentStatus = {
      version: 1,
      pid: process.pid,
      state,
      serverUrl: credential.serverUrl,
      deviceKey: credential.deviceKey,
      name: currentName,
      updatedAt: new Date().toISOString(),
      ...(errorText ? { lastError: errorText } : {}),
      ...(appVersion ? { appVersion } : {}),
      activeRuns: snapshot.activeRuns,
      activityGeneration: snapshot.generation,
      idleSince: snapshot.idleSince,
      safeToRestart: snapshot.safeToRestart,
    };
    // Queue the write before notifying, so `status` readers (and `--wait-online`) observe the
    // state they were told about instead of the previous status file.
    statusWrite = statusWrite
      .catch(() => undefined)
      .then(() => writeRuntimeStatus(stateDir, currentStatus))
      .catch(() => undefined);
    const written = statusWrite;
    options.onStatus?.(currentStatus);
    for (const listener of listeners) listener(currentStatus, written);
  };

  emitStatus("starting");

  const authenticatedFetch = async (url: string, init?: RequestInit): Promise<Response> => {
    const headers = new Headers(init?.headers);
    headers.set("authorization", `Bearer ${credential.token}`);
    headers.delete("origin");
    try {
      const response = await httpFetch(url, { ...init, headers });
      if (response.status === 401 && url.includes("/api/desktop-relay/")) {
        revoked = true;
        lastError = "Device credential was revoked. Re-enroll this server from Mycellios Settings.";
        emitStatus("revoked", lastError);
        log("mycellios-server: device credential was revoked by the server");
      } else if (response.ok) {
        lastError = undefined;
      }
      return response;
    } catch (error) {
      if (!stopped && !revoked) {
        lastError = error instanceof Error ? error.message : "Relay connection error";
      }
      throw error;
    }
  };

  const syncState = () => {
    if (stopped) return;
    if (revoked) {
      emitStatus("revoked", lastError);
      return;
    }
    if (connection.online()) {
      emitStatus("online");
    } else if (currentStatus.state === "online" || lastError) {
      emitStatus("reconnecting", lastError);
    } else {
      emitStatus("starting");
    }
  };

  const connection = new AccountComputerConnection({
    profile: stateDir,
    agentExecution: 1,
    skipSessionRenew: true,
    deviceName: () => currentName,
    host: hostComputer,
    localUrl,
    localToken: hostComputer.connection.token,
    consentScope: computerConsentScope,
    context: async () => {
      if (revoked || stopped) return null;
      const latest = await readHeadlessCredential(stateDir).catch(() => null);
      if (!latest || latest.token !== credential.token) {
        revoked = true;
        emitStatus("revoked", "Local device credential was removed or replaced.");
        return null;
      }
      currentName = latest.name ?? defaultDeviceName();
      return { base: credential.serverUrl, fetch: authenticatedFetch };
    },
    changed: syncState,
  });

  activityChanged = syncState;
  const heartbeat = setInterval(syncState, 15_000);
  heartbeat.unref?.();

  connection.start();

  return {
    stateDir,
    serverUrl: credential.serverUrl,
    deviceKey: credential.deviceKey,
    deviceId,
    hostPort,
    status: () => currentStatus,
    async reloadName() {
      const latest = await readHeadlessCredential(stateDir);
      if (latest?.name) currentName = latest.name;
      else currentName = defaultDeviceName();
      syncState();
      void connection.refresh();
      return currentName;
    },
    async reloadT3Code() {
      const on = await hostComputer.reloadT3Code();
      void connection.refresh();
      return on;
    },
    async waitForOnline(timeoutMs = 30_000) {
      if (currentStatus.state === "online") return true;
      if (currentStatus.state === "revoked" || currentStatus.state === "stopped") return false;
      return new Promise<boolean>((resolve) => {
        const done = (online: boolean) => {
          clearTimeout(timer);
          listeners.delete(onUpdate);
          resolve(online);
        };
        const onUpdate = (next: HeadlessRuntimeStatus, written: Promise<void>) => {
          if (next.state === "online") void written.then(() => done(true));
          else if (next.state === "revoked" || next.state === "stopped") void written.then(() => done(false));
        };
        const timer = setTimeout(() => done(false), timeoutMs);
        timer.unref?.();
        listeners.add(onUpdate);
      });
    },
    async stop(reason: DesktopLeaveReason = "quit") {
      if (stopped) return;
      stopped = true;
      clearInterval(heartbeat);
      connection.stop(reason);
      await Promise.race([
        connection.released() ?? Promise.resolve(),
        new Promise((resolve) => setTimeout(resolve, 2_500)),
      ]);
      await hostComputer.close().catch(() => undefined);
      emitStatus("stopped");
      await statusWrite;
    },
  };
}
