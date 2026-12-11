import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { desktopRelayKey, signDesktopRelay } from "../../../../packages/adapters/src/desktop-relay.js";
import { HostComputerSandbox } from "../../../../packages/adapters/src/host-computer-sandbox.js";
import { serveT3CodeBridge } from "../../../../packages/adapters/src/t3-code.js";
import { mountDesktopRelay } from "../../../api/src/desktop-relay.js";
import {
  createDesktopServerEnrollmentService,
  mountDesktopServerEnrollment,
  type ServerEnrollmentStore,
} from "../../../api/src/desktop-server-enrollment.js";
import { runCli } from "./cli.js";
import { readHeadlessCredential } from "./credential-store.js";
import { startHeadlessServer, type RunningHeadlessServer } from "./server-host.js";

const execFileAsync = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../../../../..");

const owner = {
  userId: "user-vps",
  spaceId: "space-vps",
  email: "vps@mycellios.invalid",
  isDeploymentOwner: false,
};

function createMemoryStore(): ServerEnrollmentStore {
  const claims = new Map<string, { userId: string; spaceId: string; expiresAt: Date; redeemedAt: Date | null }>();
  const creds = new Map<string, { id: string; userId: string; deviceKey: string; revokedAt: Date | null }>();
  return {
    async createClaim({ userId, spaceId, claimHash, expiresAt }) {
      claims.set(claimHash, { userId, spaceId, expiresAt, redeemedAt: null });
      return "ok";
    },
    async redeemClaim({ claimHash, deviceKey, tokenHash, now }) {
      const row = claims.get(claimHash);
      if (!row || row.redeemedAt || row.expiresAt.getTime() <= now.getTime()) return null;
      row.redeemedAt = now;
      const id = randomUUID();
      creds.set(tokenHash, { id, userId: row.userId, deviceKey, revokedAt: null });
      return { credentialId: id, userId: row.userId, spaceId: row.spaceId, deviceKey };
    },
    async authenticateDeviceToken({ tokenHash }) {
      const cred = creds.get(tokenHash);
      if (!cred || cred.revokedAt) return null;
      return { id: cred.id, userId: cred.userId, deviceKey: cred.deviceKey };
    },
    async revokeCredentialById(id, now) {
      for (const cred of creds.values()) {
        if (cred.id === id && !cred.revokedAt) {
          cred.revokedAt = now;
          return true;
        }
      }
      return false;
    },
    async revokeDeviceCredentials(userId, deviceKey, now) {
      let found = false;
      for (const cred of creds.values()) {
        if (cred.userId === userId && cred.deviceKey === deviceKey && !cred.revokedAt) {
          cred.revokedAt = now;
          found = true;
        }
      }
      return found;
    },
    async activeDeviceKeys(userId) {
      const keys = new Set<string>();
      for (const cred of creds.values()) if (cred.userId === userId && !cred.revokedAt) keys.add(cred.deviceKey);
      return keys;
    },
  };
}

const tempDirs: string[] = [];
const runningServers: RunningHeadlessServer[] = [];
const relayCleanups: Array<() => void> = [];
const bridges: Array<import("node:net").Server> = [];

afterEach(async () => {
  for (const server of runningServers.splice(0)) await server.stop("quit").catch(() => undefined);
  for (const bridge of bridges.splice(0)) await new Promise((resolve) => bridge.close(resolve));
  for (const close of relayCleanups.splice(0)) close();
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function createRelayFixture() {
  const store = createMemoryStore();
  const service = createDesktopServerEnrollmentService({
    enabled: true,
    webOrigin: "http://127.0.0.1:4199",
    store,
  });
  const app = new Hono();
  mountDesktopServerEnrollment(app, {
    enabled: true,
    service,
    clientIp: () => "127.0.0.1",
  });
  const relay = mountDesktopRelay(app, {
    enabled: true,
    secret: "headless-test-secret",
    authenticate: async (request) => {
      const device = await service.authenticateDeviceRequest(request);
      if (!device || device.userId !== owner.userId) return null;
      return {
        actor: owner,
        sessionId: `device-cred:${device.credentialId}`,
        deviceKey: device.deviceKey,
        credentialId: device.credentialId,
      };
    },
    deviceCredentials: {
      activeKeys: (userId) => service.activeDeviceKeys(userId),
      revokeDevice: (userId, deviceKey) => service.revokeDevice(userId, deviceKey),
      revokeCredential: (id) => service.revokeCredential(id),
    },
    ownsBot: async (actor, botId) => actor.userId === owner.userId && botId === "mico-vps",
  });
  relayCleanups.push(relay);
  const relayFetch: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(app.request(url, init));
  };
  return { app, service, relay, relayFetch };
}

describe("headless Linux server host and CLI", () => {
  it("contains zero Electron imports in headless source modules", async () => {
    for (const file of ["credential-store.ts", "server-host.ts", "cli.ts"]) {
      const source = await readFile(path.join(here, file), "utf8");
      expect(source).not.toMatch(/from\s+["']electron["']|require\(["']electron["']\)/);
    }
  });

  it("enrolls via stdin claim, writes 0600 credentials, connects without Electron, executes tools, renames, and revokes", async () => {
    const stateDir = await makeTempDir("mycellios-headless-state-");
    const { app, service, relay, relayFetch } = createRelayFixture();

    const issued = await service.createClaim(owner);
    const stdout: string[] = [];
    const stderr: string[] = [];

    const loginCode = await runCli(
      ["login", "--claim-stdin", "--server", "http://127.0.0.1:4199", "--name", "hetzner-eu-01", "--state-dir", stateDir],
      {
        stdout: (line) => stdout.push(line),
        stderr: (line) => stderr.push(line),
        readStdin: async () => `MYCELLIOS_CLAIM=${issued.claim}\n`,
        fetch: relayFetch,
      },
    );
    expect(loginCode).toBe(0);
    expect(stderr).toEqual([]);
    // Never leaks claim or device token to output.
    expect(stdout.join("\n")).not.toContain(issued.claim);
    expect(stdout.join("\n")).not.toContain("mcs_dev_");
    expect(stdout.join("\n")).toContain('Enrolled "hetzner-eu-01"');

    // Credential file is 0600 inside 0700 state directory.
    const cred = await readHeadlessCredential(stateDir);
    expect(cred).not.toBeNull();
    expect(cred!.name).toBe("hetzner-eu-01");
    if (process.platform !== "win32") {
      expect((await stat(stateDir)).mode & 0o777).toBe(0o700);
      expect((await stat(path.join(stateDir, "device-credential.json"))).mode & 0o777).toBe(0o600);
    }

    // T3 Code through the owner's bridge (specs/agent-t3-code-threads/spec.md), turned on by the
    // service account before the server starts, so the server reads the bridge socket at start.
    const bridgeSocket = path.join(stateDir, "t3-bridge.sock");
    const bridgeCalls: unknown[] = [];
    const bridge = serveT3CodeBridge(
      { handle: async (request) => (bridgeCalls.push(request), { ok: true as const, projects: ["jarvis"], threads: [] }) },
      { path: bridgeSocket },
    );
    await new Promise((resolve) => bridge.once("listening", resolve));
    bridges.push(bridge);
    expect(
      await runCli(["t3", "on", "--user", "owner", "--socket", bridgeSocket, "--state-dir", stateDir], {
        stdout: () => undefined,
        stderr: (line) => stderr.push(line),
      }),
    ).toBe(0);
    expect(stderr).toEqual([]);

    // Boot headless server without Electron and wait until online.
    const server = await startHeadlessServer({
      stateDir,
      fetch: relayFetch,
      checkUpdates: false,
      onLog: () => undefined,
    });
    runningServers.push(server);
    expect(await server.waitForOnline(10_000)).toBe(true);
    expect(server.hostPort).toBeGreaterThan(0);

    // Status CLI reports online with PID and device details.
    const statusLines: string[] = [];
    const statusCode = await runCli(["status", "--json", "--state-dir", stateDir], {
      stdout: (line) => statusLines.push(line),
      stderr: () => undefined,
    });
    expect(statusCode).toBe(0);
    expect(JSON.parse(statusLines.join("\n"))).toMatchObject({
      enrolled: true,
      state: "online",
      online: true,
      name: "hetzner-eu-01",
      deviceKey: cred!.deviceKey,
      pid: process.pid,
    });

    // Appears in Devices list as linux, online, revocable.
    expect((await relay.homes.devices(owner)).devices).toEqual([
      expect.objectContaining({
        deviceKey: cred!.deviceKey,
        name: "hetzner-eu-01",
        platform: "linux",
        state: "online",
        revocable: true,
      }),
    ]);

    // Dispatch a real file write + read through the relay to the headless host.
    const sandbox = new HostComputerSandbox("", "", (request, scope) => {
      const body = JSON.stringify({
        request,
        scope: { userId: scope.userId, spaceId: scope.spaceId },
        nonce: randomUUID(),
      });
      const time = String(Date.now());
      return Promise.resolve(
        app.request("/api/desktop-relay/internal", {
          method: "POST",
          body,
          signal: scope.signal,
          headers: {
            "x-desktop-time": time,
            "x-desktop-signature": signDesktopRelay(desktopRelayKey("headless-test-secret"), time, body),
          },
        }),
      );
    });
    const computer = { id: "vps-pc", botId: "mico-vps", kind: "desktop", providerRef: "host:mico-vps" } as const;
    const ctx = {
      ...owner,
      botId: "mico-vps",
      operationId: "headless-op-1",
      traceId: "headless-op-1",
      signal: AbortSignal.timeout(15_000),
    };
    await sandbox.provision({ botId: computer.botId, homePath: "" }, ctx);
    await sandbox.writeFile(
      computer,
      { path: "hello.txt", content: Buffer.from("hello from headless linux") },
      ctx,
    );
    expect(Buffer.from(await sandbox.readFile(computer, "hello.txt", ctx)).toString("utf8")).toBe(
      "hello from headless linux",
    );

    // The Micos reach T3 Code only while it is on; off stops it on the running server.
    expect(await sandbox.t3Code(computer, { op: "threads", project: "jarvis" }, ctx)).toEqual({ ok: true, projects: ["jarvis"], threads: [] });
    expect(bridgeCalls).toEqual([{ op: "threads", project: "jarvis" }]);
    const t3Status: string[] = [];
    await runCli(["t3", "status", "--state-dir", stateDir], { stdout: (line) => t3Status.push(line), stderr: () => undefined });
    expect(t3Status.join("\n")).toContain("T3 Code: on (user owner");
    // `t3 status` checks that the bridge answers.
    expect(t3Status.join("\n")).toContain("Bridge: reachable, projects: jarvis");
    const callsBeforeOff = bridgeCalls.length;
    expect(await runCli(["t3", "off", "--state-dir", stateDir], { stdout: () => undefined, stderr: () => undefined })).toBe(0);
    expect(await server.reloadT3Code()).toBe(false);
    expect(await sandbox.t3Code(computer, { op: "threads" }, ctx)).toMatchObject({ ok: false, code: "T3_CODE_OFF" });
    expect(bridgeCalls).toHaveLength(callsBeforeOff);

    // Rename server via CLI and reload name on the running daemon.
    const renameCode = await runCli(["name", "prod-debian-13", "--state-dir", stateDir], {
      stdout: () => undefined,
      stderr: () => undefined,
    });
    expect(renameCode).toBe(0);
    expect(await server.reloadName()).toBe("prod-debian-13");

    // Revoking from the app immediately disconnects and invalidates the credential.
    expect(await relay.homes.revokeDevice(owner, cred!.deviceKey)).toEqual({ ok: true, revoked: true });
    await server.stop("quit");

    // Logout removes local credentials cleanly.
    const logoutCode = await runCli(["logout", "--state-dir", stateDir], {
      stdout: () => undefined,
      stderr: () => undefined,
      fetch: relayFetch,
    });
    expect(logoutCode).toBe(0);
    expect(await readHeadlessCredential(stateDir)).toBeNull();
  }, 30_000);

  it("validates install-server.sh syntax and systemd hardening directives", async () => {
    const installScript = path.join(repoRoot, "deploy/linux/install-server.sh");
    const unitFile = path.join(repoRoot, "deploy/systemd/mycellios-server.service");
    expect(existsSync(installScript)).toBe(true);
    expect(existsSync(unitFile)).toBe(true);

    const { stderr } = await execFileAsync("bash", ["-n", installScript]);
    expect(stderr).toBe("");
    const { stdout: help } = await execFileAsync("bash", [installScript, "--help"]);
    expect(help).toContain("--tarball <path>");

    const scriptText = await readFile(installScript, "utf8");
    expect(scriptText).toContain("unset MYCELLIOS_CLAIM");
    expect(scriptText).toContain("Refusing to install into /opt/mycellios");
    expect(scriptText).toContain("--claim-stdin");
    // The bundle loads Koffi at startup, so its native package must be installed beside it.
    expect(scriptText).toContain("lib/node_modules");
    const packageScript = await readFile(
      path.join(here, "../../scripts/package-headless-server.mjs"),
      "utf8",
    );
    expect(packageScript).toContain("@koromix/koffi-linux-x64");
    expect(packageScript).toContain("--help");

    const unitText = await readFile(unitFile, "utf8");
    expect(unitText).toContain("User=mycellios-server");
    expect(unitText).toContain("StateDirectoryMode=0700");
    expect(unitText).toContain("NoNewPrivileges=true");
    expect(unitText).toContain("ProtectSystem=strict");
    expect(unitText).toContain("ProtectHome=true");
    expect(unitText).toContain("UMask=0077");

    // The T3 Code bridge: shipped and installed, never enabled; its socket only for the service.
    const socketUnit = await readFile(path.join(repoRoot, "deploy/systemd/mycellios-t3-bridge@.socket"), "utf8");
    expect(socketUnit).toContain("SocketGroup=mycellios-server");
    expect(socketUnit).toContain("SocketMode=0660");
    const bridgeUnit = await readFile(path.join(repoRoot, "deploy/systemd/mycellios-t3-bridge@.service"), "utf8");
    expect(bridgeUnit).toContain("User=%i");
    expect(bridgeUnit).toContain("t3-bridge --socket-fd 3");
    expect(packageScript).toContain("mycellios-t3-bridge@.socket");
    expect(scriptText).toContain("mycellios-t3-bridge@.service");
  });
});
