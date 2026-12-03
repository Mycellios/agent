import type { Server } from "node:http";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import type { AdapterContext } from "@mycellios/adapter-kit";
import { DesktopRelayBroker } from "../../../packages/adapters/src/desktop-relay.js";
import { HostComputerSandbox } from "../../../packages/adapters/src/host-computer-sandbox.js";
import { DesktopRelayClient } from "./desktop-relay.js";
import { computerConsentScope, prepareHostComputer } from "./host-computer.js";

const native = vi.hoisted(() => ({ server: undefined as Server | undefined }));
vi.mock("node:http", async importOriginal => {
  const http = await importOriginal<typeof import("node:http")>();
  return {
    ...http,
    createServer(...args: Parameters<typeof http.createServer>) {
      native.server = http.createServer(...args);
      return native.server;
    },
  };
});

function loseListener(server: Server) {
  return new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}

it("withdraws a PC when its real listener drops and executes new work once it recovers", async () => {
  const profile = await realpath(await mkdtemp(path.join(tmpdir(), "desktop-executor-recovery-")));
  const base = "https://fixture.test/agent";
  const owner = { userId: "owner", spaceId: "space", sessionId: "session" };
  const identity = { userId: owner.userId, spaceId: owner.spaceId, connectionId: owner.sessionId };
  const broker = new DesktopRelayBroker();
  const host = await prepareHostComputer(profile, undefined, { hostname: "127.0.0.1" });
  const localUrl = host.connection.url.replace("host.docker.internal", "127.0.0.1");
  const registrations: string[] = [];
  const releases: string[] = [];
  const transport: typeof fetch = async (url, init) => {
    const action = String(url).split("/").at(-1);
    const data = JSON.parse(String(init?.body ?? "{}"));
    if (action === "identity") return Response.json(identity);
    if (action === "account") {
      expect(host.unavailableSignal().aborted).toBe(false);
      registrations.push(data.generation);
      broker.register(owner, data);
      broker.connectAccountBot(owner, "mico");
      const state = await broker.waitPoll(owner, data.deviceId, init!.signal!, data.wait, data.active);
      return Response.json({ ...state, identity });
    }
    if (action === "release") {
      releases.push(data.deviceId);
      broker.release(owner, data.deviceId);
      return Response.json({ ok: true });
    }
    if (action === "result") {
      broker.result(owner, data.deviceId, data.id, data.seq, data.data, data.done);
      return Response.json({ ok: true });
    }
    throw Error("Unexpected fixture request");
  };
  const relay = new DesktopRelayClient({
    base, fetch: transport, localUrl, localToken: host.connection.token,
    executorUnavailable: host.unavailableSignal, agentExecution: 1, revoked: () => {},
  });
  const context = (runId: string): AdapterContext => ({
    ...owner, botId: "mico", operationId: runId, traceId: runId, runId, signal: AbortSignal.timeout(12_000),
  });

  try {
    const scope = computerConsentScope(base, owner);
    await host.grant(scope);
    host.activate(true);
    const direct = new HostComputerSandbox(localUrl, host.connection.token);
    const computer = await direct.provision({ botId: "mico", homePath: "unused" }, context("setup"));
    const project = host.workspace("mico");
    const server = native.server!;
    await relay.registerAccount(identity);
    expect(relay.online()).toBe(true);
    const worker = new HostComputerSandbox("", "", (request, ctx) => broker.dispatch(request, ctx));
    const marker = path.join(project, "once.txt");
    const active = worker.execute(computer, {
      commandId: "before-crash",
      argv: [process.execPath, "-e", "require('node:fs').appendFileSync(process.argv[1], 'x'); console.log('running'); setInterval(() => {}, 500)", marker],
      timeoutMs: 12_000,
    }, context("active"))[Symbol.asyncIterator]();
    expect((await active.next()).value).toMatchObject({ type: "stdout" });
    const interrupted = active.next().then(() => false, () => true);

    await loseListener(server);
    expect(host.unavailableSignal().aborted).toBe(true);
    expect(relay.online()).toBe(false);
    await expect(fetch(localUrl)).rejects.toThrow();
    await vi.waitFor(() => expect(releases).toHaveLength(1), { timeout: 5_000 });
    expect(await interrupted).toBe(true);
    await vi.waitFor(() => expect(relay.online()).toBe(true), { timeout: 5_000 });
    expect(new Set(registrations).size).toBe(1);
    expect(host.hasRememberedAccess(scope)).toBe(true);
    expect(host.workspace("mico")).toBe(project);

    const events = [];
    for await (const event of worker.execute(computer, {
      commandId: "after-crash", argv: [process.execPath, "-e", "console.log('recovered')"], timeoutMs: 5_000,
    }, context("recovered"))) events.push(event);
    expect(events).toContainEqual({ type: "exit", code: 0 });
    expect(await readFile(marker, "utf8")).toBe("x");
  } finally {
    relay.stop();
    broker.close();
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}, 30_000);

it("does not restart a failed listener if Desktop shuts down during backoff", async () => {
  const profile = await mkdtemp(path.join(tmpdir(), "desktop-executor-shutdown-"));
  const host = await prepareHostComputer(profile, undefined, { hostname: "127.0.0.1" });
  const server = native.server!;
  try {
    // Only the restart timer uses fake time; the owned socket actually goes down.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    await loseListener(server);
    await host.close();
    await vi.advanceTimersByTimeAsync(15_000);
    expect(host.unavailableSignal().aborted).toBe(true);
    expect(server.listening).toBe(false);
  } finally {
    vi.useRealTimers();
    await host.close();
    await rm(profile, { recursive: true, force: true });
  }
});
