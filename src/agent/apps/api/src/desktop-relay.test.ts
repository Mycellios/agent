import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { afterEach, expect, it, vi } from "vitest";
import { desktopAgentSelection, desktopDeviceKey, desktopRelayKey, desktopRelayTransport, signDesktopRelay } from "../../../packages/adapters/src/desktop-relay.js";
import { DesktopAgentRuntime } from "../../../packages/adapters/src/desktop-agent-runtime.js";
import { HostComputerSandbox } from "../../../packages/adapters/src/host-computer-sandbox.js";
import { startHostComputerServer } from "../../../packages/adapters/src/host-computer-server.js";
import { DesktopRelayClient } from "../../desktop/src/desktop-relay.js";
import { NativeScreenSession } from "../../desktop/src/native-screen-session.js";
import { DESKTOP_UPCOMING_RUN_LIMIT, parseDesktopUpcoming } from "../../../../contracts/desktop-executor.js";
import { mountDesktopRelay } from "./desktop-relay.js";
import { mountCloudAppWorker } from "./cloud-apps.js";
import { cloudAppClient, type CloudAppWorkerRequest } from "../../../packages/adapters/src/cloud-app-chat.js";
import { removeProjectFixture } from "./project-fixture-cleanup.js";

const owner = {
  userId: "test-user",
  spaceId: "test-space",
  email: "qa@mycellios.invalid",
  isDeploymentOwner: false,
};
let close = () => {};
afterEach(() => close());
function fixture(enabled = true, desktopExecution?: (actor: { userId: string; spaceId: string }, enabled?: boolean) => Promise<boolean>) {
  const app = new Hono();
  close = mountDesktopRelay(app, {
    enabled,
    secret: "test-purpose-secret",
    desktopExecution,
    authenticate: async (request) =>
      request.headers.get("x-test-auth") === "yes"
        ? { actor: owner, sessionId: "test-session" }
        : null,
    ownsBot: async (_actor, id) => id === "test-bot",

  });
  return app;
}

it("carries a consented screen frame and input over the account relay", async () => {
  const app = fixture();
  const root = await mkdtemp(path.join(tmpdir(), "mycellios-native-screen-"));
  const token = "5".repeat(64);
  const input = vi.fn(() => true);
  const approve = vi.fn(async () => true);
  const host = await startHostComputerServer({
    root, token, hostname: "127.0.0.1", nativeScreen: new NativeScreenSession({
      available: () => true, approve, start: () => true, end: () => undefined,
      source: () => ({ capture: async () => ({ jpeg: "dGVzdA==" }), input }),
    }),
  });
  host.setEnabled(true);
  const native = new DesktopRelayClient({
    base: "http://native-screen-fixture",
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("x-test-auth", "yes");
      return Promise.resolve(app.request(url, { ...init, headers }));
    },
    agentExecution: 1, nativeScreen: 1, localUrl: `http://127.0.0.1:${host.port}`, localToken: token,
    revoked: () => host.setEnabled(false),
  });
  const adapter = new HostComputerSandbox("", "", (request, scope) => {
    const body = JSON.stringify({ request, scope: { userId: scope.userId, spaceId: scope.spaceId }, nonce: randomUUID() });
    const time = String(Date.now());
    return Promise.resolve(app.request("/api/desktop-relay/internal", {
      method: "POST", body, signal: scope.signal, headers: {
        "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body),
      },
    }));
  });
  const computer = { id: "pc", botId: "test-bot", kind: "desktop", providerRef: "host:test-bot" } as const;
  const context = { ...owner, botId: computer.botId, operationId: "viewer", traceId: "viewer", signal: AbortSignal.timeout(20_000) };
  const send = (request: Parameters<typeof adapter.nativeScreen>[1]) => adapter.nativeScreen(computer, request, context);
  const sessionId = randomUUID();
  try {
    await native.registerAccount(await native.identity());
    await vi.waitFor(async () => expect(await send({ action: "status" })).toEqual({ state: "available" }), { timeout: 10_000 });
    expect(await send({ action: "open", sessionId })).toEqual({ state: "viewing" });
    expect(await send({ action: "frame", sessionId })).toEqual({ state: "viewing", jpeg: "dGVzdA==" });
    const click = { kind: "click", x: 0.25, y: 0.75, button: "left", count: 1 } as const;
    expect(await send({ action: "input", sessionId, input: click })).toEqual({ state: "viewing" });
    expect(input).not.toHaveBeenCalled();
    expect(await send({ action: "control", sessionId })).toEqual({ state: "controlling" });
    expect(await send({ action: "input", sessionId, input: click })).toEqual({ state: "controlling" });
    expect(input).toHaveBeenCalledExactlyOnceWith(click);
    expect(approve.mock.calls).toHaveLength(2);
    expect(await send({ action: "close", sessionId })).toEqual({ state: "closed" });
    expect(await send({ action: "frame", sessionId })).toEqual({ state: "closed" });
  } finally {
    native.stop();
    await host.close();
    await removeProjectFixture(root, "mycellios-native-screen-");
  }
});
it("remembers Desktop execution across API restarts without admitting old clients or foreign bots", async () => {
  let preferred = false;
  let writes = 0;
  const preference = async (_actor: {userId:string;spaceId:string}, enabled?: boolean) => { if (enabled !== undefined) { writes++; preferred = enabled; } return preferred; };
  let app = fixture(true, preference);
  const headers = { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" };
  const identity = await (await app.request("/api/desktop-relay/identity", { method:"POST", headers, body:"{}" })).json();
  const registration = { deviceId: randomUUID(), generation: randomUUID(), identity };
  expect((await app.request("/api/desktop-relay/account", { method:"POST", headers, body:JSON.stringify(registration) })).status).toBe(200);
  expect(preferred).toBe(false);
  expect((await app.request("/api/desktop-relay/account", { method:"POST", headers, body:JSON.stringify({...registration,agentExecution:1}) })).status).toBe(200);
  expect((await app.request("/api/desktop-relay/account", { method:"POST", headers, body:JSON.stringify({...registration,agentExecution:1}) })).status).toBe(200);
  expect(writes).toBe(1);
  const probe = async (botId = "test-bot") => {
    const body=JSON.stringify({probe:botId,agentExecution:1,scope:{userId:owner.userId,spaceId:owner.spaceId},nonce:randomUUID()});
    const timestamp=String(Date.now());
    return app.request("/api/desktop-relay/internal",{method:"POST",headers:{"x-desktop-time":timestamp,"x-desktop-signature":signDesktopRelay(desktopRelayKey("test-purpose-secret"),timestamp,body)},body});
  };
  expect(await (await probe()).json()).toEqual({agentExecution:1,available:true,preferred:true});
  expect((await probe("foreign-bot")).status).toBe(404);
  close();app=fixture(true,preference);
  expect(await (await probe()).json()).toEqual({agentExecution:1,available:false,preferred:true});
});

it("claims callbacks only after reauthentication and delivers each claim in that response", async () => {
  const app = new Hono();
  let onReauthenticate: (() => Promise<void>) | undefined;
  let pollAuthentications = 0;
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    authenticate: async (request) => {
      if (new URL(request.url).pathname.endsWith("/poll") && ++pollAuthentications === 2)
        await onReauthenticate?.();
      return { actor: owner, sessionId: "test-session" };
    },
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const headers = { "x-mycellios-desktop": "1", "content-type": "application/json" };
  const native = (action: string, payload: unknown) =>
    app.request(`/api/desktop-relay/${action}`, { method: "POST", headers, body: JSON.stringify(payload) });
  const identity = await (await native("identity", {})).json();
  const deviceId = randomUUID();
  expect((await native("account", { deviceId, generation: randomUUID(), identity, agentExecution: 1 })).status).toBe(200);
  const sessionId = randomUUID();
  const dispatch = async (message: string) => {
    const body = JSON.stringify({
      nonce: randomUUID(),
      scope: { userId: owner.userId, spaceId: owner.spaceId },
      request: { method: "agentMessage", botId: "test-bot", runId: "test-run", sessionId, message },
    });
    const time = String(Date.now());
    return app.request("/api/desktop-relay/internal", {
      method: "POST",
      headers: {
        "x-desktop-time": time,
        "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body),
      },
      body,
    });
  };
  const first = await dispatch("first");
  let second: Response | undefined;
  onReauthenticate = async () => { second = await dispatch("during-reauthentication"); };
  try {
    const state = await (await native("poll", { deviceId, wait: true, active: [] })).json();
    expect(state.operations.map((op: { request: { message: string } }) => op.request.message))
      .toEqual(["first", "during-reauthentication"]);
    expect(state.active).toEqual(state.operations.map((op: { id: string }) => op.id));

    const next = await (await native("poll", { deviceId, active: state.active })).json();
    expect(next.operations).toEqual([]);
    expect(next.active).toEqual(state.active);
  } finally {
    await first.body?.cancel();
    await second?.body?.cancel();
  }
});
it("requires an authenticated native session and owned agent, and stays off by default", async () => {
  const app = fixture();
  const payload = { deviceId: randomUUID(), generation: randomUUID(), botId: "test-bot" };
  const call = (headers: Record<string, string>, input = payload) =>
    app.request("/api/desktop-relay/bind", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(input),
    });
  expect((await call({})).status).toBe(403);
  expect((await call({ "x-mycellios-desktop": "1" })).status).toBe(401);
  const headers = { "x-mycellios-desktop": "1", "x-test-auth": "yes" };
  expect((await call({ ...headers, origin: "https://evil.invalid" })).status).toBe(403);
  expect((await call(headers, { ...payload, botId: "another-user-bot" })).status).toBe(404);
  expect((await call(headers)).status).toBe(200);
  close();
  const disabled = fixture(false);
  expect((await disabled.request("/api/desktop-relay/identity", { method: "POST" })).status).toBe(
    404,
  );
});
it.each([false, true])(
  "executes real file and command work over the outbound native bridge (development copy=%s)",
  async (managedDevelopment) => {
    const app = fixture(true);
    const root = await mkdtemp(path.join(tmpdir(), "mc-relay-"));
    const token = "a".repeat(64);
    const server = await startHostComputerServer({
      root: path.join(root, "home"),
      token,
      hostname: "127.0.0.1",
    });
    const project = path.join(root, "project");
    await import("node:fs/promises").then((fs) => fs.mkdir(project));
    await writeFile(path.join(project, "example.txt"), "before");
    server.setEnabled(true);
    let valid = true;
    await server.selectProject(
      "test-bot",
      project,
      managedDevelopment
        ? {
            defaultFiles:true,
            validate: async () => {
              if (!valid)
                throw new Error("Link this agent's project on this computer before continuing.");
            },
          }
        : undefined,
    );
    const native = new DesktopRelayClient({
      base: "http://unit",
      fetch: async (url, init) => {
        const headers = new Headers(init?.headers);
        headers.set("x-test-auth", "yes");
        return app.request(new URL(url).pathname, { ...init, headers });
      },
      localUrl: `http://127.0.0.1:${server.port}`,
      localToken: token,
      revoked: () => server.setEnabled(false),
    });
    const context = {
      operationId: "test",
      traceId: "test",
      userId: owner.userId,
      spaceId: owner.spaceId,
      botId: "test-bot",
      runId: "test-run",
      signal: new AbortController().signal,
    };
    const adapter = new HostComputerSandbox("", "", async (input) => {
      const body = JSON.stringify({
        request: input,
        scope: { userId: owner.userId, spaceId: owner.spaceId },
        nonce: randomUUID(),
      });
      const time = String(Date.now());
      return app.request("/api/desktop-relay/internal", {
        method: "POST",
        headers: {
          "x-desktop-time": time,
          "x-desktop-signature": signDesktopRelay(
            desktopRelayKey("test-purpose-secret"),
            time,
            body,
          ),
        },
        body,
      });
    });
    try {
        await native.bind("test-bot");
      const computer = await adapter.provision({ botId: "test-bot", homePath: "" }, context);
      await adapter.writeFile(
        computer,
        { path: "project/example.txt", content: new TextEncoder().encode("after") },
        context,
      );
      if (managedDevelopment) {
        await adapter.writeFile(
          computer,
          { path: "relative.txt", content: new TextEncoder().encode("relative-project-root") },
          context,
        );
        expect(await readFile(path.join(project, "relative.txt"), "utf8")).toBe(
          "relative-project-root",
        );
        await import("node:fs/promises").then((fs) => fs.mkdir(path.join(project, "nested")));
        const nested = [];
        for await (const event of adapter.execute(
          computer,
          {
            cwd: "nested",
            argv: [
              process.execPath,
              "-e",
              "const fs=require('node:fs');console.log(fs.readFileSync('../relative.txt','utf8'))",
            ],
          },
          context,
        ))
          nested.push(event);
        expect(JSON.stringify(nested)).toContain("relative-project-root");
      }
      expect(await readFile(path.join(project, "example.txt"), "utf8")).toBe("after");
      const events = [];
      for await (const event of adapter.execute(
        computer,
        {
          argv: [
            process.execPath,
            "-e",
            "const fs=require('node:fs');if(fs.readFileSync('example.txt','utf8')!=='after')process.exit(1);console.log('project-test-ok')",
          ],
        },
        context,
      ))
        events.push(event);
      expect(JSON.stringify(events)).toContain("project-test-ok");
      expect(JSON.stringify(events)).not.toContain(token);
      if (managedDevelopment) {
        const environment = await adapter.environment(computer, context);
        expect(environment.projectRoot).toBe(true);
        expect(environment.projectPath).toBe(project);
        valid = false;
        await expect(
          adapter.writeFile(
            computer,
            { path: "project/example.txt", content: new TextEncoder().encode("unauthorized") },
            context,
          ),
        ).rejects.toThrow("Link this agent");
        expect(await readFile(path.join(project, "example.txt"), "utf8")).toBe("after");
      }
    } finally {
      native.stop();
      await server.close();
      await removeProjectFixture(root, "mc-relay-");
    }
  },
  30_000,
);


it("fences account registration to the exact native identity and rejects browser admission",async()=>{
 const app=fixture();const headers={"x-mycellios-desktop":"1","x-test-auth":"yes"};
 const call=(action:string,input:unknown,extra:Record<string,string>={})=>app.request("/api/desktop-relay/"+action,{method:"POST",headers:{...headers,...extra},body:JSON.stringify(input)});
 const identity=await(await call("identity",{})).json();
 const input={deviceId:randomUUID(),generation:randomUUID(),identity};
 expect((await call("account",input,{origin:"https://example.test"})).status).toBe(403);
 expect((await call("account",{...input,identity:{...identity,userId:"other"}})).status).toBe(403);
 expect((await call("account",{...input,identity:{...identity,connectionId:"stale"}})).status).toBe(403);
 expect((await call("account",input)).status).toBe(200);
 expect(await(await call("spaces",{})).json()).toEqual({spaces:[owner.spaceId]});
});

it("keeps a connected PC available while parallel calls wait, and reports queue pressure separately",async()=>{
 const app=fixture();const native={"x-mycellios-desktop":"1","x-test-auth":"yes"};const binding={deviceId:randomUUID(),generation:randomUUID(),botId:"test-bot"};
 expect((await app.request("/api/desktop-relay/bind",{method:"POST",headers:native,body:JSON.stringify(binding)})).status).toBe(200);
 const dispatch=(request:unknown)=>{const body=JSON.stringify({scope:{userId:owner.userId,spaceId:owner.spaceId},request,nonce:randomUUID()}),time=String(Date.now());return app.request("/api/desktop-relay/internal",{method:"POST",headers:{"x-desktop-time":time,"x-desktop-signature":signDesktopRelay(desktopRelayKey("test-purpose-secret"),time,body)},body});};
 const responses=await Promise.all(Array.from({length:8},()=>dispatch({method:"environment",botId:"test-bot"})));
 expect(responses.every(r=>r.status===200)).toBe(true);
 const excess=await dispatch({method:"environment",botId:"test-bot"});expect(excess.status).toBe(429);expect(excess.headers.get("x-mycellios-desktop-error")).toBe("desktop_busy");expect(await excess.json()).toMatchObject({code:"desktop_busy"});
 for(const response of responses)await response.body?.cancel();
 const missing=await dispatch({method:"environment",botId:"unowned"});expect(missing.status).toBe(404);
});

it("keeps the other signed-in desktop online when one instance disconnects", async () => {
  const app = new Hono();
  let preferred = false;
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async (_actor, enabled) => {
      if (enabled !== undefined) preferred = enabled;
      return preferred;
    },
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
      ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
      : null,
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const prodIdentity = await (await call("session-a", "identity", {})).json();
  const devIdentity = await (await call("session-b", "identity", {})).json();
  const prodDevice = randomUUID();
  const devDevice = randomUUID();
  const prodGeneration = randomUUID();
  const devGeneration = randomUUID();
  const prod = { deviceId: prodDevice, generation: prodGeneration, identity: prodIdentity, agentExecution: 1 };
  const dev = { deviceId: devDevice, generation: devGeneration, identity: devIdentity, agentExecution: 1 };
  expect((await call("session-a", "account", prod)).status).toBe(200);
  expect((await call("session-a", "bind", { deviceId: prodDevice, generation: prodGeneration, botId: "test-bot" })).status).toBe(200);
  expect((await call("session-b", "account", dev)).status).toBe(200);
  expect((await call("session-a", "account", prod)).status).toBe(200);
  const probe = () => {
    const body = JSON.stringify({ probe: "test-bot", agentExecution: 1, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
    const time = String(Date.now());
    return app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body });
  };
  expect(await (await probe()).json()).toEqual({ agentExecution: 1, available: true, preferred: true });
  expect((await call("session-b", "revoke", { deviceId: devDevice })).status).toBe(200);
  expect(preferred).toBe(true);
  expect(await (await probe()).json()).toMatchObject({ available: true, preferred: true });
  expect((await call("session-a", "revoke", { deviceId: prodDevice })).status).toBe(200);
  expect(preferred).toBe(false);
});

it("marks a quitting PC offline at once while keeping its owner's choice to run on it", async () => {
  const app = new Hono();
  let preferred = false;
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async (_actor, enabled) => {
      if (enabled !== undefined) preferred = enabled;
      return preferred;
    },
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "session-a" } : null,
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const call = (action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const deviceId = randomUUID();
  const identity = await (await call("identity", {})).json();
  expect((await call("account", { deviceId, generation: randomUUID(), identity, agentExecution: 1 })).status).toBe(200);
  const probe = async () => {
    const body = JSON.stringify({ probe: "test-bot", agentExecution: 1, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
    const time = String(Date.now());
    return (await app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body })).json();
  };
  expect(await probe()).toEqual({ agentExecution: 1, available: true, preferred: true });
  expect((await call("release", { deviceId })).status).toBe(200);
  expect(await probe()).toEqual({ agentExecution: 1, available: false, preferred: true });
  expect(preferred).toBe(true);
});

it("reports actual disconnection distinctly from queue pressure without accepting work",async()=>{
 const app=fixture();const body=JSON.stringify({scope:{userId:owner.userId,spaceId:owner.spaceId},request:{method:"environment",botId:"test-bot"},nonce:randomUUID()}),time=String(Date.now());
 const r=await app.request("/api/desktop-relay/internal",{method:"POST",headers:{"x-desktop-time":time,"x-desktop-signature":signDesktopRelay(desktopRelayKey("test-purpose-secret"),time,body)},body});
 expect(r.status).toBe(409);expect(r.headers.get("x-mycellios-desktop-error")).toBe("desktop_disconnected");expect(await r.json()).toMatchObject({code:"desktop_disconnected"});
});

it("routes a Mico from its workspace or a server-confirmed mode match and reports others as unresolved", async () => {
  const app = new Hono();
  const matchMode = vi.fn(async (): Promise<string | undefined> => undefined);
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
      ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
      : null,
    ownsBot: async (_actor, id) => id === "test-bot" || id === "other-bot",
    chosenDevice: { get: async () => undefined, remember: async () => {}, matchMode },
  });
  const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const probe = async (botId: string, agentExecution = true) => {
    const body = JSON.stringify({ probe: botId, ...(agentExecution ? { agentExecution: 1 } : {}), scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
    const time = String(Date.now());
    return (await app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body })).json();
  };
  const windows = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("session-a", "identity", {})).json(), agentExecution: 1 };
  const mac = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("session-b", "identity", {})).json(), agentExecution: 1 };
  // The account response tells a new Desktop that this server accepts its folder report.
  // It also offers the agent channel, which opens as a stream for that same PC session.
  expect(await (await call("session-a", "account", windows)).json()).toMatchObject({ ownership: 1, agentChannel: 1 });
  const channel = await call("session-a", "channel", { deviceId: windows.deviceId });
  expect(channel.headers.get("content-type")).toBe("application/x-ndjson");
  const reader = channel.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe(`{"keepalive":1}${"\n"}`);
  await reader.cancel();
  expect((await call("session-b", "channel", { deviceId: windows.deviceId })).status).toBe(409);
  expect((await call("session-b", "account", mac)).status).toBe(200);
  expect(await probe("test-bot")).toEqual({ agentExecution: 1, available: false, preferred: true, unresolved: true });
  expect(await probe("test-bot", false)).toEqual({ available: false, unresolved: true });
  const folder = createHash("sha256").update("test-bot").digest("hex");
  expect((await call("session-b", "account", { ...mac, workspaces: [folder] })).status).toBe(200);
  expect(await probe("test-bot")).toEqual({ agentExecution: 1, available: true, preferred: true });
  expect(await probe("other-bot")).toEqual({ agentExecution: 1, available: false, preferred: true, unresolved: true });
  // A unique Team/This PC match the server confirmed for exactly these PCs settles it.
  matchMode.mockResolvedValueOnce(desktopDeviceKey(windows.deviceId));
  expect(await probe("other-bot")).toEqual({ agentExecution: 1, available: true, preferred: true });
  expect(matchMode).toHaveBeenLastCalledWith(expect.objectContaining({ userId: owner.userId, spaceId: owner.spaceId }),
    "other-bot", [desktopDeviceKey(windows.deviceId), desktopDeviceKey(mac.deviceId)]);
  expect(((await (await call("session-a", "poll", { deviceId: windows.deviceId })).json()) as { bindings: Array<{ botId: string }> }).bindings)
    .toMatchObject([{ botId: "other-bot" }]);
  // Only folder keys are accepted, never names or paths.
  expect((await call("session-b", "account", { ...mac, workspaces: ["Writer"] })).status).toBe(409);
  expect((await call("session-b", "account", { ...mac, workspaces: Array.from({ length: 257 }, (_, n) => createHash("sha256").update(String(n)).digest("hex")) })).status).toBe(409);
});

it("says a Mico is working on another PC instead of asking to sign in again", async () => {
  const app = new Hono();
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
      ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
      : null,
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const windows = { deviceId: randomUUID(), generation: randomUUID() };
  const mac = { deviceId: randomUUID(), generation: randomUUID() };
  expect((await call("session-a", "bind", { ...windows, botId: "test-bot" })).status).toBe(200);
  // Windows is running this Mico's work.
  const body = JSON.stringify({ request: { method: "environment", botId: "test-bot" }, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
  const time = String(Date.now());
  const running = app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body });
  await new Promise((resolve) => setTimeout(resolve, 0));
  const refused = await call("session-b", "bind", { ...mac, botId: "test-bot" });
  expect(refused.status).toBe(409);
  const answer = await refused.json() as { error: string; code: string };
  expect(answer.code).toBe("busy_elsewhere");
  expect(answer.error).toContain("working on another computer");
  expect(answer.error).not.toContain("Sign in");
  close();
  await Promise.resolve(running).catch(() => undefined);
});

it("remembers the PC the owner chose for a Mico after the API forgets the binding", async () => {
  const chosen = new Map<string, string>();
  let failLookup = false;
  const mount = () => {
    const app = new Hono();
    close = mountDesktopRelay(app, {
      enabled: true,
      secret: "test-purpose-secret",
      desktopExecution: async () => true,
      authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
        ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
        : null,
      ownsBot: async (_actor, id) => id === "test-bot" || id === "other-bot",
      chosenDevice: {
        get: async (scope, botId) => {
          if (failLookup) throw new Error("database unavailable");
          return chosen.get(JSON.stringify([scope.userId, scope.spaceId, botId]));
        },
        remember: async (scope, botId, deviceKey) => { chosen.set(JSON.stringify([scope.userId, scope.spaceId, botId]), deviceKey); },
      },
    });
    const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
      method: "POST",
      headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const probe = async (botId: string) => {
      const body = JSON.stringify({ probe: botId, agentExecution: 1, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
      const time = String(Date.now());
      return (await app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body })).json();
    };
    return { call, probe };
  };
  let api = mount();
  const windows = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await api.call("session-a", "identity", {})).json(), agentExecution: 1 };
  const mac = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await api.call("session-b", "identity", {})).json(), agentExecution: 1 };
  const folder = createHash("sha256").update("test-bot").digest("hex");
  // Both PCs hold the Mico's folder, so its folder alone cannot settle which runs it.
  expect((await api.call("session-a", "account", { ...windows, workspaces: [folder] })).status).toBe(200);
  expect((await api.call("session-b", "account", { ...mac, workspaces: [folder] })).status).toBe(200);
  expect(await api.probe("test-bot")).toMatchObject({ available: false, unresolved: true });
  // Sending from Desktop on the Mac binds it there, and that choice is saved hashed.
  expect((await api.call("session-b", "bind", { deviceId: mac.deviceId, botId: "test-bot", generation: mac.generation })).status).toBe(200);
  expect([...chosen.values()]).toEqual([desktopDeviceKey(mac.deviceId)]);
  expect([...chosen.values()]).not.toContain(mac.deviceId);
  expect(await api.probe("test-bot")).toEqual({ agentExecution: 1, available: true, preferred: true });

  // A restarted API has no bindings: the saved choice routes the routine to the Mac.
  close();
  api = mount();
  expect((await api.call("session-a", "account", { ...windows, workspaces: [folder] })).status).toBe(200);
  // The Windows PC never takes the Mac's Mico, even as the only PC online with a workspace copy.
  expect(await api.probe("test-bot")).toMatchObject({ available: false, unresolved: true });
  expect((await api.call("session-b", "account", { ...mac, workspaces: [folder] })).status).toBe(200);
  expect(await api.probe("test-bot")).toEqual({ agentExecution: 1, available: true, preferred: true });
  const bound = async (session: string, deviceId: string) =>
    ((await (await api.call(session, "poll", { deviceId })).json()) as { bindings?: Array<{ botId: string }> }).bindings?.map(item => item.botId);
  expect(await bound("session-b", mac.deviceId)).toEqual(["test-bot"]);
  expect(await bound("session-a", windows.deviceId)).toEqual([]);
  // A Mico nobody chose stays unresolved, and an unavailable store never guesses a PC.
  expect(await api.probe("other-bot")).toMatchObject({ available: false, unresolved: true });
  failLookup = true;
  close();
  api = mount();
  expect((await api.call("session-a", "account", { ...windows, workspaces: [folder] })).status).toBe(200);
  expect((await api.call("session-b", "account", { ...mac, workspaces: [folder] })).status).toBe(200);
  expect(await api.probe("test-bot")).toMatchObject({ available: false, unresolved: true });
});

it("keeps a Mico on its home PC until the owner moves it, and names that PC while it is offline", async () => {
  const chosen = new Map<string, string>();
  const registry = new Map<string, { deviceKey: string; name: string | null; platform: string | null; lastSeenAt: Date }>();
  let storeDown = false;
  let relay!: ReturnType<typeof mountDesktopRelay>;
  const mount = () => {
    const app = new Hono();
    relay = mountDesktopRelay(app, {
      enabled: true,
      secret: "test-purpose-secret",
      desktopExecution: async () => true,
      authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
        ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
        : null,
      ownsBot: async (_actor, id) => id === "test-bot",
      chosenDevice: {
        get: async (_scope, botId) => {
          if (storeDown) throw new Error("database unavailable");
          return chosen.get(botId);
        },
        remember: async (_scope, botId, deviceKey) => { chosen.set(botId, deviceKey); },
        list: async () => [...chosen].map(([botId, deviceKey]) => ({ botId, deviceKey })),
      },
      devices: {
        seen: async (_scope, device) => {
          const known = registry.get(device.deviceKey);
          registry.set(device.deviceKey, { deviceKey: device.deviceKey, name: device.name ?? known?.name ?? null, platform: device.platform ?? known?.platform ?? null, lastSeenAt: new Date() });
        },
        list: async () => [...registry.values()],
      },
    });
    close = relay;
    const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
      method: "POST",
      headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const probe = async () => {
      const body = JSON.stringify({ probe: "test-bot", agentExecution: 1, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
      const time = String(Date.now());
      return (await app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body })).json();
    };
    return { call, probe };
  };
  let api = mount();
  const windows = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await api.call("session-a", "identity", {})).json(), agentExecution: 1, deviceName: "DESKTOP-1", platform: "windows" };
  const mac = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await api.call("session-b", "identity", {})).json(), agentExecution: 1, deviceName: "MacBook", platform: "macos" };
  const account = await api.call("session-a", "account", windows);
  expect(await account.json()).toMatchObject({ homes: 1 });
  expect((await api.call("session-b", "account", mac)).status).toBe(200);
  await vi.waitFor(() => expect(registry.size).toBe(2));
  const bind = async (session: string, pc: typeof windows, move?: 1) =>
    (await api.call(session, "bind", { deviceId: pc.deviceId, botId: "test-bot", generation: pc.generation, ...(move ? { move } : {}) })).json();

  // Without a home, the first PC that binds the Mico keeps it.
  expect(await bind("session-b", mac)).toEqual({ ok: true, home: "here" });
  expect(chosen.get("test-bot")).toBe(desktopDeviceKey(mac.deviceId));
  // Sending from the other PC never moves it: the turn runs on its home.
  expect(await bind("session-a", windows)).toEqual({ ok: true, home: "elsewhere" });
  expect(chosen.get("test-bot")).toBe(desktopDeviceKey(mac.deviceId));
  expect(relay.homes).toBeDefined();
  expect((await relay.homes.list(owner, "test-bot")).bound).toBe(desktopDeviceKey(mac.deviceId));
  // Its home is online: nothing to warn about.
  expect((await relay.homes.alerts(owner)).blocked).toEqual([]);

  // The home asleep while the other PC is online: the turn names that, and never moves.
  close();
  api = mount();
  expect((await api.call("session-a", "account", windows)).status).toBe(200);
  expect(await api.probe()).toMatchObject({ available: false, unresolved: true, homeOffline: true });
  // The owner sees it waiting for that PC, with the PC it could move to; nothing moves it. A
  // home under a key no PC reports any more (an old Mac id) is treated the same way.
  chosen.set("old-bot", "a".repeat(64));
  expect(await relay.homes.alerts(owner)).toEqual({
    blocked: [
      { botId: "test-bot", home: desktopDeviceKey(mac.deviceId), name: "MacBook", lastSeenAt: expect.any(String) },
      { botId: "old-bot", home: "a".repeat(64), name: null, lastSeenAt: null },
    ],
    online: [{ deviceKey: desktopDeviceKey(windows.deviceId), name: "DESKTOP-1", platform: "windows" }],
  });
  chosen.delete("old-bot");
  expect(chosen.get("test-bot")).toBe(desktopDeviceKey(mac.deviceId));
  expect(await bind("session-a", windows)).toEqual({ ok: true, home: "elsewhere" });
  // An unreadable home never binds the Mico to whichever PC sent: it asks for a retry.
  storeDown = true;
  expect(await bind("session-a", windows)).toMatchObject({ code: "desktop_home_unavailable" });
  expect(await api.probe()).toMatchObject({ available: false, unresolved: true });
  storeDown = false;
  const listed = await relay.homes.list(owner, "test-bot");
  expect(listed.home).toBe(desktopDeviceKey(mac.deviceId));
  // The home comes first, then the PCs online.
  expect(listed.devices).toEqual([
    expect.objectContaining({ deviceKey: desktopDeviceKey(mac.deviceId), name: "MacBook", platform: "macos", online: false }),
    expect.objectContaining({ deviceKey: desktopDeviceKey(windows.deviceId), name: "DESKTOP-1", platform: "windows", online: true }),
  ]);

  // An explicit move (This PC, the settings) makes this PC the home at once.
  expect(await bind("session-a", windows, 1)).toEqual({ ok: true, home: "here" });
  expect(chosen.get("test-bot")).toBe(desktopDeviceKey(windows.deviceId));
  expect(await api.probe()).toEqual({ agentExecution: 1, available: true, preferred: true });
  expect((await relay.homes.alerts(owner)).blocked).toEqual([]);

  // Moving it back to the sleeping Mac from the settings drops the Windows binding.
  expect(await relay.homes.move(owner, "test-bot", desktopDeviceKey(mac.deviceId))).toEqual({ online: false });
  expect(chosen.get("test-bot")).toBe(desktopDeviceKey(mac.deviceId));
  expect(await api.probe()).toMatchObject({ available: false, unresolved: true, homeOffline: true });
  // A PC the account never registered is refused.
  await expect(relay.homes.move(owner, "test-bot", "f".repeat(64))).rejects.toThrow("That PC is not connected to this account.");
  expect((await api.call("session-b", "account", mac)).status).toBe(200);
  expect(await api.probe()).toEqual({ agentExecution: 1, available: true, preferred: true });
});

it("starts the work waiting for a PC when it opens a new session or a Mico gets a new home", async () => {
  const chosen = new Map<string, string>();
  const pcReturned = vi.fn(async () => undefined);
  const homeMoved = vi.fn(async () => undefined);
  const app = new Hono();
  const relay = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes"
      ? { actor: owner, sessionId: request.headers.get("x-test-session") ?? "session-a" }
      : null,
    ownsBot: async (_actor, id) => id === "test-bot",
    chosenDevice: {
      get: async (_scope, botId) => chosen.get(botId),
      remember: async (_scope, botId, deviceKey) => { chosen.set(botId, deviceKey); },
      list: async () => [...chosen].map(([botId, deviceKey]) => ({ botId, deviceKey })),
    },
    devices: { seen: async () => undefined, list: async () => [] },
    waitingWork: { pcReturned, homeMoved },
  });
  close = relay;
  const call = (session: string, action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "x-test-session": session, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const windows = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("session-a", "identity", {})).json(), agentExecution: 1 };
  const mac = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("session-b", "identity", {})).json(), agentExecution: 1 };
  const scope = expect.objectContaining({ userId: owner.userId, spaceId: owner.spaceId });

  expect((await call("session-a", "account", windows)).status).toBe(200);
  expect(pcReturned).toHaveBeenCalledExactlyOnceWith(scope, desktopDeviceKey(windows.deviceId));
  // The same PC registering again while its session is live has not come back.
  expect((await call("session-a", "account", windows)).status).toBe(200);
  expect(pcReturned).toHaveBeenCalledOnce();
  expect((await call("session-b", "account", mac)).status).toBe(200);
  expect(pcReturned).toHaveBeenLastCalledWith(scope, desktopDeviceKey(mac.deviceId));

  // The first home and every move send the Mico's waiting work to ask for its PC again.
  await call("session-b", "bind", { deviceId: mac.deviceId, botId: "test-bot", generation: mac.generation });
  expect(homeMoved).toHaveBeenCalledExactlyOnceWith(scope, "test-bot");
  // A send from another PC moves nothing.
  await call("session-a", "bind", { deviceId: windows.deviceId, botId: "test-bot", generation: windows.generation });
  expect(homeMoved).toHaveBeenCalledOnce();
  await call("session-a", "bind", { deviceId: windows.deviceId, botId: "test-bot", generation: windows.generation, move: 1 });
  expect(homeMoved).toHaveBeenCalledTimes(2);
  await relay.homes.move(owner, "test-bot", desktopDeviceKey(mac.deviceId));
  expect(homeMoved).toHaveBeenCalledTimes(3);
});

it("records when a PC comes online, why it leaves, and when it goes quiet without saying", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-05T20:00:00.000Z") });
  try {
    const writes: string[] = [];
    const seen = vi.fn(async () => { writes.push("seen"); });
    const presence = vi.fn(async (_scope: unknown, _deviceKey: string, transition: { state: string; reason?: string }) => {
      writes.push([transition.state, transition.reason].filter(Boolean).join(":"));
    });
    const app = new Hono();
    close = mountDesktopRelay(app, {
      enabled: true,
      secret: "test-purpose-secret",
      desktopExecution: async () => true,
      authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "session-a" } : null,
      ownsBot: async () => false,
      devices: { seen, list: async () => [], presence },
    });
    const call = (action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
      method: "POST",
      headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const settle = () => new Promise(resolve => setImmediate(resolve));
    const pc = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("identity", {})).json(), agentExecution: 1 };
    const deviceKey = desktopDeviceKey(pc.deviceId);
    // Any request reads presence, which ends leases that ran out.
    const tick = async (ms: number) => { vi.setSystemTime(Date.now() + ms); await call("release", { deviceId: randomUUID() }); await settle(); };

    const answer = await (await call("account", pc)).json();
    expect(answer.presence).toBe(1);
    await call("account", pc);
    await settle();
    // The registry row first, then one `online` while its session stays live.
    expect(writes).toEqual(["seen", "online"]);
    expect(presence).toHaveBeenCalledWith(expect.objectContaining({ userId: owner.userId, spaceId: owner.spaceId }), deviceKey,
      expect.objectContaining({ state: "online", at: new Date("2026-12-05T20:00:00.000Z") }));

    expect((await call("release", { deviceId: pc.deviceId, reason: "update" })).status).toBe(200);
    await call("account", pc);
    await settle();
    expect(writes.slice(2)).toEqual(["offline:update", "online"]);

    // Sleep keeps the lease: its end is not counted as away, and waking within it is online again.
    expect((await call("release", { deviceId: pc.deviceId, reason: "sleep" })).status).toBe(200);
    await settle();
    expect(writes.slice(4)).toEqual(["offline:sleep"]);
    await tick(91_000);
    expect(writes.slice(5)).toEqual([]);
    await call("account", pc);
    await settle();
    expect(writes.slice(5)).toEqual(["online"]);

    // Silence without a reason is away; an older Desktop's release without one is offline.
    await tick(91_000);
    expect(writes.slice(6)).toEqual(["away"]);
    await call("account", pc);
    expect((await call("release", { deviceId: pc.deviceId })).status).toBe(200);
    await settle();
    expect(writes.slice(7)).toEqual(["online", "offline"]);
    // A release from a PC that is not online here, and an unknown reason, record nothing.
    expect((await call("release", { deviceId: pc.deviceId, reason: "quit" })).status).toBe(200);
    expect((await call("release", { deviceId: pc.deviceId, reason: "hibernate" })).status).toBe(409);
    await settle();
    expect(writes).toHaveLength(9);
  } finally {
    vi.useRealTimers();
  }
});

it("lists when the routines of the Micos homed on a PC run next, only times and within the bound", async () => {
  const at = (hours: number) => new Date(Date.parse("2026-12-05T10:00:00.000Z") + hours * 3_600_000);
  const upcomingRoutines = vi.fn(async () => [
    [at(1), at(25)],
    Array.from({ length: 70 }, (_, index) => at(2 + index / 2)),
  ]);
  const mount = (withUpcoming: boolean) => {
    const app = new Hono();
    close = mountDesktopRelay(app, {
      enabled: true,
      secret: "test-purpose-secret",
      authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "session-a" } : null,
      ownsBot: async () => false,
      ...(withUpcoming ? { upcomingRoutines } : {}),
    });
    return (action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
      method: "POST",
      headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  };
  const call = mount(true);
  const pc = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("identity", {})).json() };
  expect((await (await call("account", pc)).json()).upcoming).toBe(1);
  const response = await call("upcoming", { deviceId: pc.deviceId });
  expect(response.status).toBe(200);
  const answer = parseDesktopUpcoming(await response.json());
  expect(answer.routines[0]).toEqual({ times: [at(1).toISOString(), at(25).toISOString()] });
  expect(answer.routines[1]!.times).toHaveLength(DESKTOP_UPCOMING_RUN_LIMIT - 2);
  expect(upcomingRoutines).toHaveBeenCalledWith(expect.objectContaining({ userId: owner.userId, spaceId: owner.spaceId }),
    desktopDeviceKey(pc.deviceId), expect.any(Date));

  // A server without the read offers nothing and refuses the request, as an older one does.
  close();
  const older = mount(false);
  expect((await (await older("account", pc)).json()).upcoming).toBeUndefined();
  expect((await older("upcoming", { deviceId: pc.deviceId })).status).toBe(404);
});

it("keeps the wake time a PC set for routines, clears it when Desktop quits and shows only one ahead", async () => {
  const seen = vi.fn(async (_scope: unknown, _device: { deviceKey: string; nextWakeAt?: Date | null }) => undefined);
  const records: { deviceKey: string; name: string | null; platform: string | null; lastSeenAt: Date; nextWakeAt: Date | null }[] = [];
  const app = new Hono();
  const relay = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "session-a" } : null,
    ownsBot: async () => false,
    devices: { seen, list: async () => records },
  });
  close = relay;
  const call = (action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const settle = () => new Promise(resolve => setImmediate(resolve));
  const pc = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("identity", {})).json() };
  const deviceKey = desktopDeviceKey(pc.deviceId);
  const soon = new Date(Date.now() + 3_600_000);

  expect((await (await call("account", pc)).json()).wake).toBe(1);
  await settle();
  expect(seen).toHaveBeenCalledTimes(1);
  expect(seen.mock.calls[0]![1]).not.toHaveProperty("nextWakeAt");
  await call("account", { ...pc, nextWakeAt: soon.toISOString() });
  await call("account", { ...pc, nextWakeAt: soon.toISOString() });
  await settle();
  // Written once when it changes, not on every registration.
  expect(seen).toHaveBeenCalledTimes(2);
  expect(seen.mock.calls[1]![1]).toEqual({ deviceKey, nextWakeAt: soon });
  expect((await call("account", { ...pc, nextWakeAt: "tomorrow" })).status).toBe(409);

  expect((await call("release", { deviceId: pc.deviceId, reason: "quit" })).status).toBe(200);
  await settle();
  expect(seen.mock.calls.at(-1)![1]).toEqual({ deviceKey, nextWakeAt: null });

  // The Devices panel shows a saved wake only while it is still ahead.
  records.push({ deviceKey, name: "Desk", platform: "windows", lastSeenAt: new Date(), nextWakeAt: soon });
  expect((await relay.homes.devices(owner)).devices[0]!.nextWakeAt).toBe(soon.toISOString());
  records[0]!.nextWakeAt = new Date(Date.now() - 60_000);
  expect((await relay.homes.devices(owner)).devices[0]!.nextWakeAt).toBeNull();
});

it("lists a Mico of an away PC only while its work waits for that PC, even with no PC online", async () => {
  const mac = "a".repeat(64);
  const chosen = new Map([["waiting-bot", mac], ["idle-bot", mac], ["moved-bot", mac]]);
  const waiting = vi.fn(async () => [
    { botId: "waiting-bot", deviceKey: mac, count: 3 },
    // Work that waits for another PC than the saved home does not make this one needed.
    { botId: "moved-bot", deviceKey: "b".repeat(64), count: 1 },
  ]);
  const relay = mountDesktopRelay(new Hono(), {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async () => null,
    ownsBot: async () => true,
    chosenDevice: {
      get: async (_scope, botId) => chosen.get(botId),
      remember: async () => undefined,
      list: async () => [...chosen].map(([botId, deviceKey]) => ({ botId, deviceKey })),
    },
    devices: {
      seen: async () => undefined,
      list: async () => [{ deviceKey: mac, name: "MAC", platform: "macos", lastSeenAt: new Date("2026-12-01T00:00:00.000Z") }],
    },
    waitingWork: { pcReturned: async () => undefined, homeMoved: async () => undefined, waiting },
  });
  close = relay;

  expect(await relay.homes.alerts(owner)).toEqual({
    blocked: [{ botId: "waiting-bot", home: mac, name: "MAC", lastSeenAt: "2026-12-01T00:00:00.000Z", waiting: 3 }],
    online: [],
  });
  expect(waiting).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: owner.userId, spaceId: owner.spaceId }));
});

it("gives each away PC's alert its learned threshold once, and keeps the alerts when that read fails", async () => {
  const [mac, gone] = ["a".repeat(64), "c".repeat(64)];
  const chosen = new Map([["writer", mac], ["ops", mac], ["lost", gone]]);
  const macRecord = { deviceKey: mac, name: "MAC", platform: "macos", lastSeenAt: new Date("2026-12-01T00:00:00.000Z") };
  let failing = false;
  const alertAt = vi.fn(async (_scope: unknown, devices: readonly { deviceKey: string }[]) => {
    if (failing) throw new Error("history unavailable");
    return new Map(devices.map(device => [device.deviceKey, new Date("2026-12-01T12:00:00.000Z")]));
  });
  const relay = mountDesktopRelay(new Hono(), {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async () => null,
    ownsBot: async () => true,
    chosenDevice: {
      get: async (_scope, botId) => chosen.get(botId),
      remember: async () => undefined,
      list: async () => [...chosen].map(([botId, deviceKey]) => ({ botId, deviceKey })),
    },
    devices: { seen: async () => undefined, list: async () => [macRecord], alertAt },
    waitingWork: {
      pcReturned: async () => undefined, homeMoved: async () => undefined,
      waiting: async () => [{ botId: "writer", deviceKey: mac, count: 1 }, { botId: "ops", deviceKey: mac, count: 2 }, { botId: "lost", deviceKey: gone, count: 1 }],
    },
  });
  close = relay;

  // One read for the registered PC, shared by its Micos; a key that never registered gets none.
  expect((await relay.homes.alerts(owner)).blocked).toEqual([
    { botId: "writer", home: mac, name: "MAC", lastSeenAt: "2026-12-01T00:00:00.000Z", waiting: 1, alertAfter: "2026-12-01T12:00:00.000Z" },
    { botId: "ops", home: mac, name: "MAC", lastSeenAt: "2026-12-01T00:00:00.000Z", waiting: 2, alertAfter: "2026-12-01T12:00:00.000Z" },
    { botId: "lost", home: gone, name: null, lastSeenAt: null, waiting: 1 },
  ]);
  expect(alertAt).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ userId: owner.userId }), [macRecord]);
  failing = true;
  expect((await relay.homes.alerts(owner)).blocked.map(entry => "alertAfter" in entry)).toEqual([false, false, false]);
});

it("lists each PC with its state, its Micos and what waits for it", async () => {
  const [mac, desk, old, gone] = ["a", "b", "c", "d"].map(letter => letter.repeat(64)) as [string, string, string, string];
  const at = (day: number) => new Date(Date.UTC(2026, 11, day));
  const relay = mountDesktopRelay(new Hono(), {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async () => null,
    ownsBot: async () => true,
    chosenDevice: {
      get: async () => undefined,
      remember: async () => undefined,
      list: async () => [{ botId: "writer", deviceKey: mac }, { botId: "ops", deviceKey: mac }, { botId: "lost", deviceKey: gone }],
    },
    devices: {
      seen: async () => undefined,
      list: async () => [
        { deviceKey: mac, name: "MAC", platform: "macos", lastSeenAt: at(3), state: "offline", stateReason: "sleep", stateAt: at(3), nextWakeAt: null },
        // Still online in its row, but not connected: it left while the API restarted.
        { deviceKey: desk, name: "Desk", platform: "windows", lastSeenAt: at(4), state: "online", stateReason: null, stateAt: at(1), nextWakeAt: null },
        // From before presence was recorded.
        { deviceKey: old, name: null, platform: "plan9", lastSeenAt: at(2) },
      ],
    },
    waitingWork: {
      pcReturned: async () => undefined,
      homeMoved: async () => undefined,
      waiting: async () => [{ botId: "writer", deviceKey: mac, count: 2 }, { botId: "moved", deviceKey: mac, count: 1 }],
    },
  });
  close = relay;

  expect(await relay.homes.devices(owner)).toEqual({
    devices: [
      {
        deviceKey: desk, name: "Desk", platform: "windows", state: "away", reason: null, since: at(4).toISOString(),
        lastSeenAt: at(4).toISOString(), nextWakeAt: null, micos: [], waiting: 0,
      },
      {
        deviceKey: mac, name: "MAC", platform: "macos", state: "offline", reason: "sleep", since: at(3).toISOString(),
        lastSeenAt: at(3).toISOString(), nextWakeAt: null,
        micos: [{ botId: "writer", waiting: 2 }, { botId: "ops", waiting: 0 }], waiting: 3,
      },
      {
        deviceKey: old, name: null, platform: null, state: "away", reason: null, since: at(2).toISOString(),
        lastSeenAt: at(2).toISOString(), nextWakeAt: null, micos: [], waiting: 0,
      },
      // A home nobody has seen since PCs were recorded still lists its Micos.
      {
        deviceKey: gone, name: null, platform: null, state: "away", reason: null, since: null,
        lastSeenAt: null, nextWakeAt: null, micos: [{ botId: "lost", waiting: 0 }], waiting: 0,
      },
    ],
  });
});

it("rechecks every Mico bound to a PC in one ownership read and drops the ones no longer owned", async () => {
  const app = new Hono();
  const owned = new Set(["test-bot", "other-bot", "third-bot"]);
  const batches: string[][] = [];
  let single = 0;
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    desktopExecution: async () => true,
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "session-a" } : null,
    ownsBot: async (_actor, id) => { single++; return owned.has(id); },
    ownedBots: async (_actor, ids) => { batches.push([...ids].sort()); return new Set(ids.filter(id => owned.has(id))); },
  });
  const call = (action: string, body: unknown) => app.request(`/api/desktop-relay/${action}`, {
    method: "POST",
    headers: { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const probe = async (botId: string) => {
    const body = JSON.stringify({ probe: botId, agentExecution: 1, scope: { userId: owner.userId, spaceId: owner.spaceId }, nonce: randomUUID() });
    const time = String(Date.now());
    return (await app.request("/api/desktop-relay/internal", { method: "POST", headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body) }, body })).json();
  };
  const pc = { deviceId: randomUUID(), generation: randomUUID(), identity: await (await call("identity", {})).json(), agentExecution: 1 };
  expect((await call("account", pc)).status).toBe(200);
  for (const botId of owned) expect(await probe(botId)).toMatchObject({ available: true });
  batches.length = 0;
  single = 0;
  owned.delete("other-bot");
  expect((await call("account", pc)).status).toBe(200);
  // One read for all three Micos, never one per Mico.
  expect(batches).toEqual([["other-bot", "test-bot", "third-bot"]]);
  expect(single).toBe(0);
  expect((await call("account", pc)).status).toBe(200);
  expect(batches.at(-1)).toEqual(["test-bot", "third-bot"]);
});

it("hands the relay to a new server version only on a signed request from inside the deployment", async () => {
  const app = new Hono();
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    revision: "test-revision",
    authenticate: async () => ({ actor: owner, sessionId: "test-session" }),
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const signed = (path: string, payload: unknown, headers: Record<string, string> = {}) => {
    const body = JSON.stringify(payload);
    const time = String(Date.now());
    return app.request(path, {
      method: "POST",
      headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-purpose-secret"), time, body), ...headers },
      body,
    });
  };
  const handoff = (action: unknown, headers?: Record<string, string>) =>
    signed("/internal/desktop-relay/handoff", { action }, headers);
  expect((await app.request("/internal/desktop-relay/handoff", { method: "POST", body: JSON.stringify({ action: "start" }) })).status).toBe(401);
  expect((await handoff("start", { "x-forwarded-for": "203.0.113.7" })).status).toBe(404);
  expect((await handoff("drop")).status).toBe(400);
  const idle = await (await handoff("status")).json();
  expect(idle).toMatchObject({ revision: "test-revision", handingOff: false, openOperations: 0, connectedComputers: 0 });
  expect(idle.instance).toMatch(/^[0-9a-f-]{36}$/);
  expect(await (await handoff("start")).json()).toMatchObject({ instance: idle.instance, handingOff: true });
  // While it hands off, a check or new work waits for the new version instead of reading
  // the PC as offline; nothing is dispatched.
  const scope = { userId: owner.userId, spaceId: owner.spaceId };
  for (const payload of [
    { probe: "test-bot", scope, nonce: randomUUID() },
    { request: { method: "environment", botId: "test-bot" }, scope, nonce: randomUUID() },
  ]) {
    const refused = await signed("/api/desktop-relay/internal", payload);
    expect(refused.status).toBe(503);
    expect(refused.headers.get("x-mycellios-desktop-error")).toBe("desktop_updating");
  }
  expect(await (await handoff("cancel")).json()).toMatchObject({ instance: idle.instance, handingOff: false });
  expect((await signed("/api/desktop-relay/internal", { probe: "test-bot", scope, nonce: randomUUID() })).status).toBe(200);
});

it("drains for a deployment: refuses new operations, finishes open ones and binds the evidence to this process", async () => {
  const app = new Hono();
  const revision = "a".repeat(40);
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    revision,
    authenticate: async () => ({ actor: owner, sessionId: "test-session" }),
    ownsBot: async (_actor, id) => id === "test-bot",
  });
  const key = desktopRelayKey("test-purpose-secret");
  const signed = (method: "GET" | "POST", url: string, body = "", headers: Record<string, string> = {}) => {
    const time = String(Date.now());
    return app.request(url, {
      method,
      headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(key, time, body), ...headers },
      ...(method === "POST" ? { body } : {}),
    });
  };
  const drain = async (method: "GET" | "POST" = "GET", url = "/internal/desktop-relay/drain") => {
    const response = await signed(method, url);
    expect(response.status).toBe(200);
    return response.json() as Promise<Record<string, unknown>>;
  };
  const scope = { userId: owner.userId, spaceId: owner.spaceId };
  const dispatch = (request: unknown) => {
    const body = JSON.stringify({ scope, request, nonce: randomUUID() });
    return signed("POST", "/api/desktop-relay/internal", body);
  };
  const native = { "x-mycellios-desktop": "1" };
  const call = (action: string, input: unknown) =>
    app.request(`/api/desktop-relay/${action}`, { method: "POST", headers: native, body: JSON.stringify(input) });

  // Only a signed request from inside the deployment reads or changes it.
  expect((await app.request("/internal/desktop-relay/drain")).status).toBe(401);
  expect((await app.request("/internal/desktop-relay/drain", { method: "POST", body: "" })).status).toBe(401);
  expect((await signed("POST", "/internal/desktop-relay/drain", "", { "x-forwarded-for": "203.0.113.7" })).status).toBe(404);

  const idle = await drain();
  expect(idle).toMatchObject({
    schemaVersion: 1, releaseSha: revision, draining: false, openOperations: 0, openStreams: 0,
    drainingSince: null, drained: false,
  });
  expect(idle.bootId).toMatch(/^[0-9a-f-]{36}$/);
  expect(typeof idle.instanceId).toBe("string");
  expect(JSON.stringify(idle)).not.toContain(owner.userId);

  // One operation is already open on this instance when the drain starts.
  const identity = await (await call("identity", {})).json();
  const deviceId = randomUUID(), generation = randomUUID();
  expect((await call("account", { deviceId, generation, identity })).status).toBe(200);
  expect((await call("bind", { deviceId, generation, botId: "test-bot" })).status).toBe(200);
  const open = await dispatch({ method: "environment", botId: "test-bot" });
  expect(open.status).toBe(200);

  const draining = await drain("POST");
  expect(draining).toMatchObject({ bootId: idle.bootId, draining: true, openOperations: 1, openStreams: 1, drained: false });
  expect(typeof draining.drainingSince).toBe("string");
  // Idempotent: asking again renews it but keeps when it started.
  const renewed = await drain("POST");
  expect(renewed).toMatchObject({ bootId: idle.bootId, draining: true, drainingSince: draining.drainingSince });

  // New work is refused with a retry hint and the code turns already wait on.
  const refused = await dispatch({ method: "environment", botId: "test-bot" });
  expect(refused.status).toBe(503);
  expect(refused.headers.get("x-mycellios-desktop-error")).toBe("desktop_updating");
  expect(refused.headers.get("retry-after")).toBe("5");
  expect(await refused.json()).toMatchObject({ code: "desktop_updating", reason: "desktop_relay_draining" });

  // The open operation is still delivered and its result accepted.
  const polled = await (await call("poll", { deviceId })).json();
  expect(polled.operations).toHaveLength(1);
  const id = polled.operations[0].id as string;
  expect((await call("result", { deviceId, id, seq: 0, data: Buffer.from('{"ok":true}\n').toString("base64"), done: true })).status).toBe(200);
  // Closed, but its answer has not been read yet: not drained.
  expect(await drain()).toMatchObject({ openOperations: 0, openStreams: 1, drained: false });
  expect(await open.text()).toBe('{"ok":true}\n');
  expect(await drain()).toMatchObject({ bootId: idle.bootId, draining: true, openOperations: 0, openStreams: 0, drained: true });

  // Undrain is the rollback: work is admitted again.
  expect(await drain("POST", "/internal/desktop-relay/undrain")).toMatchObject({
    bootId: idle.bootId, draining: false, drainingSince: null, drained: false,
  });
  const admitted = await dispatch({ method: "environment", botId: "test-bot" });
  expect(admitted.status).toBe(200);
  await admitted.body?.cancel();
  expect(await drain()).toMatchObject({ bootId: idle.bootId, openStreams: 0 });
});

it("finishes an active conversation exactly once before replacing its relay, then accepts a follow-up", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "mc-relay-"));
  const project = path.join(root, "project");
  const token = "a".repeat(64);
  const secret = desktopRelayKey("test-purpose-secret");
  const signal = new AbortController();
  const closeRelays: Array<() => Promise<void>> = [];
  const startApi = async () => {
    const app = fixture(true, async () => true);
    const closeBroker = close;
    let server!: ReturnType<typeof serve>;
    const base = await new Promise<string>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, ({port}) => resolve(`http://127.0.0.1:${port}`));
    });
    let closed = false;
    closeRelays.push(async () => {
      if (closed) return;
      closed = true;
      closeBroker();
      await new Promise<void>(resolve => {
        server.close(() => resolve());
        if ("closeAllConnections" in server) server.closeAllConnections();
      });
    });
    return base;
  };
  let base = await startApi();
  const handoff = async (action: "start" | "status") => {
    const body = JSON.stringify({ action });
    const time = String(Date.now());
    const response = await fetch(`${base}/internal/desktop-relay/handoff`, {
      method: "POST",
      headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(secret, time, body) },
      body,
    });
    expect(response.status).toBe(200);
    return response.json();
  };
  const descriptor = () => ({ id: "restart-rehearsal", contractVersion: "1", adapterVersion: "1", capabilities: {
    streaming: true, tools: true, compaction: false, scripted: false,
  } });
  const fallback = { describe: descriptor, abort: async () => {}, run: vi.fn() };
  const host = await startHostComputerServer({
    root: path.join(root, "home"), token, hostname: "127.0.0.1",
    agentRuntime: {
      describe: descriptor, abort: async () => {},
      async *run(input) {
        if (input.prompt === "Start the operation") {
          await input.executeTool!("shell", {}, "write-once");
          yield { type: "text", text: "The operation finished." };
        } else {
          expect(input.history).toEqual([expect.objectContaining({ content: "The operation finished." })]);
          yield { type: "text", text: "The conversation continued." };
        }
        yield { type: "done" };
      },
    },
  });
  host.setEnabled(true);
  const native = new DesktopRelayClient({
    base: "http://desktop-fixture", agentExecution: 1,
    fetch: (url, init) => {
      const headers = new Headers(init?.headers);
      headers.set("x-test-auth", "yes");
      return fetch(`${base}${new URL(url).pathname}`, { ...init, headers });
    },
    localUrl: `http://127.0.0.1:${host.port}`, localToken: token, revoked: () => host.setEnabled(false),
  });
  const relayUrl = () => `${base}/api/desktop-relay/internal`;
  const context = {
    operationId: "operation", traceId: "trace", userId: owner.userId, spaceId: owner.spaceId,
    botId: "test-bot", runId: "active-run", signal: signal.signal,
  };
  const adapter = new HostComputerSandbox("", "", (input, ctx) => desktopRelayTransport(relayUrl(), secret)(input, ctx));
  const runtime = new DesktopAgentRuntime({
    fallback, select: ctx => desktopAgentSelection(relayUrl(), secret)(ctx),
    transport: (input, ctx) => desktopRelayTransport(relayUrl(), secret)(input, ctx),
  });
  const input = {
    botId: context.botId, threadId: "same-thread", runId: context.runId, instructions: "Restart rehearsal",
    prompt: "Start the operation", history: [], tools: [], model: { provider: "openai", id: "fixture" },
  };
  const commandOutput = path.join(project, "command-receipt.txt");
  let activeTurn: Promise<unknown> | undefined;
  try {
    await mkdir(project);
    await host.selectProject("test-bot", project);
    await native.registerAccount(await native.identity());
    await native.bind("test-bot");
    await vi.waitFor(async () => expect((await desktopAgentSelection(relayUrl(), secret)(context)).available).toBe(true), { timeout: 10_000 });
    const computer = await adapter.provision({ botId: "test-bot", homePath: "" }, context);
    const events: string[] = [];
    activeTurn = (async () => {
      for await (const event of runtime.run({
        ...input,
        executeTool: async () => {
          for await (const chunk of adapter.execute(computer, { argv: [
            process.execPath, "-e",
            "const fs=require('node:fs');fs.appendFileSync('command-receipt.txt','executed;');const timer=setInterval(()=>{if(fs.existsSync('finish'))clearInterval(timer)},25);",
          ] }, context)) if (chunk.type === "exit") expect(chunk.code).toBe(0);
          return { ok: true };
        },
      }, context)) if (event.type === "text") events.push(event.text);
    })();
    await Promise.race([
      activeTurn.then(() => { throw new Error("The turn ended before the controlled shutdown"); }),
      vi.waitFor(async () => expect(await readFile(commandOutput, "utf8")).toBe("executed;"), { timeout: 8_000 }),
    ]);
    const draining = await handoff("start");
    expect(draining).toMatchObject({ handingOff: true, agentRuns: 1, openOperations: 2 });
    await expect(desktopAgentSelection(relayUrl(), secret)(context)).rejects.toMatchObject({ name: "ComputerUpdatingError", dispatched: false });
    await writeFile(path.join(project, "finish"), "");
    await activeTurn;
    expect(events).toEqual(["The operation finished."]);
    expect(await handoff("status")).toMatchObject({ instance: draining.instance, handingOff: true, openOperations: 0 });

    await closeRelays[0]!();
    base = await startApi();
    expect((await handoff("status")).instance).not.toBe(draining.instance);
    await vi.waitFor(async () => expect((await desktopAgentSelection(relayUrl(), secret)(context)).available).toBe(true), { timeout: 10_000 });
    for await (const event of runtime.run({
      ...input, runId: "follow-up-run", prompt: "Continue the conversation",
      history: [{ role: "assistant", content: events[0]! }],
    }, context)) if (event.type === "text") events.push(event.text);
    expect(events).toEqual(["The operation finished.", "The conversation continued."]);
    expect(await readFile(commandOutput, "utf8")).toBe("executed;");
    expect(fallback.run).not.toHaveBeenCalled();
  } finally {
    await writeFile(path.join(project, "finish"), "").catch(() => undefined);
    signal.abort();
    native.stop();
    for (const closeApi of closeRelays.reverse()) await closeApi();
    await activeTurn?.catch(() => undefined);
    await host.close();
    await removeProjectFixture(root, "mc-relay-");
  }
}, 35_000);

it("negotiates app access only for a Windows x64 account and accepts a receipt once on its original channel", async () => {
  const app = new Hono();
  const relay = mountDesktopRelay(app, {
    enabled: true, secret: "test-purpose-secret", ownsBot: async () => true,
    authenticate: async request => ({ actor: owner, sessionId: request.headers.get("x-session") ?? "signed-in" }),
  });
  close = relay;
  const call = (action: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/desktop-relay/${action}`, { method: "POST",
      headers: { "x-mycellios-desktop": "1", "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const deviceId = randomUUID(), generation = randomUUID(), channelId = randomUUID();
  const identity = await (await call("identity", {})).json();
  const legacy = { deviceId, generation, identity, agentExecution: 1, platform: "windows", deviceName: "Chosen" };
  expect((await call("account", { ...legacy, cloudApps: 1, arch: "x64" })).status).toBe(409);
  expect(await (await call("account", legacy)).json()).toMatchObject({ cloudApps: 1 });
  const stream = await call("channel", { deviceId }, { "x-mycellios-app-channel": channelId, "x-mycellios-app-generation": generation });
  const reader = stream.body!.getReader();
  await reader.read();
  expect(relay.cloudAppDevices(owner)).toEqual([]);
  const registration = { ...legacy, cloudApps: 1, arch: "x64" };
  for (const invalid of [{ arch: "arm64" }, { platform: "linux" }, { agentExecution: undefined }, { cloudApps: 2 }])
    expect((await call("account", { ...registration, ...invalid })).ok).toBe(false);
  expect((await call("account", registration)).ok).toBe(true);
  const deviceKey = desktopDeviceKey(deviceId);
  expect(relay.cloudAppDevices(owner)).toEqual([{ deviceKey, name: "Chosen" }]);
  const ended = vi.fn();
  const pending = relay.cloudAppRequest(owner, { userId: owner.userId, spaceId: owner.spaceId, deviceKey,
    kind: "open", botName: "Mico", deviceName: "Chosen", prompt: "Edit", sessionId: "grant", runId: "run",
    botId: "test-bot", threadId: "thread", sourceMessageId: "source", expiresAt: Date.now() + 30_000 },
    new AbortController().signal, ended);
  const { cloudApps, message, ...route } = JSON.parse(new TextDecoder().decode((await reader.read()).value));
  expect(route).toMatchObject({ channelId, generation, deviceId });
  const reply = { ok: true, confirmed: true, data: { active: true } };
  const receipt = { ...route, reply };
  expect((await call("cloud-app-result", receipt, { "x-session": "foreign" })).ok).toBe(false);
  expect((await call("cloud-app-result", { ...receipt, reply: { ...reply, command: "unexpected" } })).ok).toBe(false);
  expect((await call("cloud-app-result", receipt)).ok).toBe(true);
  await expect(pending).resolves.toEqual(reply);
  expect((await call("cloud-app-result", receipt)).status).toBe(409);
  expect((await call("cloud-app-result", { ...route, end: "revoked" })).ok).toBe(true);
  expect(ended).toHaveBeenCalledWith("revoked");
  await reader.cancel();
});

it("routes a signed worker request only once, without a generic desktop operation or a retry", async () => {
  const app = new Hono();
  const secret = randomUUID();
  const key = desktopRelayKey(secret);
  const input: CloudAppWorkerRequest = {
    userId: owner.userId, spaceId: owner.spaceId, botId: "test-bot", runId: "turn",
    threadId: "main", sourceMessageId: "owner-message", leaseOwner: "worker", leaseFence: 4,
    action: { op: "read", call: { op: "snapshot", windowId: "w-10" } },
  };
  const request = vi.fn(async () => ({ ok: true as const, data: { windowId: "w-10", elements: [] } }));
  mountCloudAppWorker(app, { request }, secret);
  const url = "http://api.test/api/desktop-relay/internal/cloud-apps";
  const signal = new AbortController().signal;
  let envelope: RequestInit | undefined;
  const client = cloudAppClient(url, key, async (_url, init) => {
    envelope = init;
    return app.request(url, init);
  });
  await expect(client(input, signal)).resolves.toMatchObject({ ok: true, data: { windowId: "w-10" } });
  expect(request).toHaveBeenCalledWith(input, expect.any(AbortSignal));
  expect((await app.request(url, envelope)).status).toBe(409);
  const invalid = JSON.stringify({ nonce: randomUUID(), request: input });
  const time = String(Date.now());
  expect((await app.request(url, {
    method: "POST", body: invalid,
    headers: { "x-desktop-time": time, "x-desktop-signature": signDesktopRelay(key, time, invalid) },
  })).status).toBe(401);
  await expect(client({ ...input, action: { op: "read", call: { op: "shell", command: "whoami" } } } as unknown as CloudAppWorkerRequest, signal)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(1);
  const lost = vi.fn(async () => { throw new Error("lost"); });
  await expect(cloudAppClient(url, key, lost)(input, signal)).rejects.toThrow("lost");
  expect(lost).toHaveBeenCalledTimes(1);
});
