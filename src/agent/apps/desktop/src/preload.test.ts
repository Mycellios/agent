import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import type { MycelliosDesktop, RakazoSetup } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";

function runPreload(file: string, ipc: { invoke?: unknown; on?: unknown; off?: unknown; send?: unknown } = {}, argv: string[] = []) {
  const invoke =
    (ipc.invoke as ReturnType<typeof vi.fn>) ?? vi.fn(async (channel: string) => ({ channel }));
  const on = (ipc.on as ReturnType<typeof vi.fn>) ?? vi.fn();
  const off = (ipc.off as ReturnType<typeof vi.fn>) ?? vi.fn();
  const send = (ipc.send as ReturnType<typeof vi.fn>) ?? vi.fn();
  const exposeInMainWorld = vi.fn();
  const addEventListener = vi.fn();
  const source = readFileSync(path.join(import.meta.dirname, file), "utf8");

  vm.runInNewContext(source, {
    document: { addEventListener },
    process: { platform: "linux", argv: ["--mycellios-chat-space=space-a", "--mycellios-quick-ask-space=space-q", ...argv] },
    require(moduleName: string) {
      if (moduleName !== "electron") throw new Error(`Unexpected preload import: ${moduleName}`);
      return { contextBridge: { exposeInMainWorld }, ipcRenderer: { invoke, on, off, send } };
    },
  });

  return { invoke, on, off, send, exposeInMainWorld, addEventListener };
}

it("activates a companion only for a trusted primary pointer gesture without exposing an activation method", () => {
  const f = runPreload("companion-preload.cjs");
  const pointer = f.addEventListener.mock.calls.find(([name]) => name === "pointerdown")![1];
  pointer({ isTrusted: false, button: 0 }); pointer({ isTrusted: true, button: 1 });
  expect(f.send).not.toHaveBeenCalled();
  pointer({ isTrusted: true, button: 0 }); expect(f.send).toHaveBeenCalledExactlyOnceWith("companion.activate");
  expect(f.exposeInMainWorld.mock.calls[0]![1].activate).toBeUndefined();
});

it("exposes bounded native notification operations and removes click listeners", async () => {
  const f = runPreload("preload.cjs");
  const bridge = f.exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
  await bridge.notifications!.status(); await bridge.notifications!.openSettings(); await bridge.notifications!.clear();
  const input = { title: "Mycellios", body: "Test", url: "/app", tag: "test", silent: true };
  await bridge.notifications!.show(input);
  expect(f.invoke.mock.calls).toEqual([["desktop.notifications.status"], ["desktop.notifications.settings"], ["desktop.notifications.clear"], ["desktop.notifications.show", input]]);
  const listener = vi.fn(); const remove = bridge.notifications!.onOpen(listener);
  const handler = f.on.mock.calls.find(([name]) => name === "desktop.notifications.open")![1];
  handler({}, "/app/bot"); expect(listener).toHaveBeenCalledWith("/app/bot");
  remove(); expect(f.off).toHaveBeenCalledWith("desktop.notifications.open", handler);
});

describe("desktop preload bridge", () => {
  it("offers the contribution service everywhere except the Microsoft Store package", () => {
    const bridge = (argv: string[]) => runPreload("preload.cjs", {}, argv).exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    expect(bridge([]).runtime?.enroll).toBeTypeOf("function");
    expect(bridge(["--mycellios-store"]).runtime).toBeUndefined();
  });

  it.each(["preload.cjs", "floating-chat-preload.cjs", "development-preload.cjs"])(
    "publishes matching bridge bindings in %s",
    (file) => {
      const { exposeInMainWorld } = runPreload(file);
      const bridge = exposeInMainWorld.mock.calls[0]?.[1];
      expect(exposeInMainWorld.mock.calls.map(([name]) => name)).toEqual(["mycelliosDesktop", "rakazoDesktop"]);
      expect(exposeInMainWorld.mock.calls[1]?.[1]).toBe(bridge);
    },
  );
  it("exposes only named device-local connection identity edits", async () => {
    const f=runPreload("preload.cjs"), bridge=f.exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    await bridge.servers!.updateIdentity!("https://a.test",{name:"Team",color:"#334455"});
    expect(f.invoke).toHaveBeenCalledWith("desktop.servers.updateIdentity","https://a.test",{name:"Team",color:"#334455"});
    await bridge.servers!.connect!("https://b.test","Work");
    expect(f.invoke).toHaveBeenCalledWith("desktop.servers.connect","https://b.test","Work");
  });
  it("keeps floating chat access limited to its pinned Space and update acknowledgement", async () => {
    const { invoke, exposeInMainWorld } = runPreload("floating-chat-preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    expect(Object.keys(bridge).sort()).toEqual(["chatWindow", "nativeWindowFrame", "platform"]);
    expect(bridge.chatWindow?.spaceId).toBe("space-a");
    await bridge.chatWindow!.returnToMain();
    expect(invoke).toHaveBeenCalledWith("desktop.chat.return");
  });
  it("limits Quick Ask to closing itself and naming the Mico it asked", async () => {
    const { invoke, exposeInMainWorld } = runPreload("quick-ask-preload.cjs");
    expect(exposeInMainWorld.mock.calls.map(([name]) => name)).toEqual(["mycelliosDesktop"]);
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    expect(Object.keys(bridge).sort()).toEqual(["nativeWindowFrame", "platform", "quickAsk"]);
    expect(Object.keys(bridge.quickAsk!).sort()).toEqual(["close", "sent", "shortcut", "spaceId"]);
    expect(bridge.quickAsk?.shortcut).toBe("CommandOrControl+Shift+Space");
    expect(bridge.quickAsk?.spaceId).toBe("space-q");
    await bridge.quickAsk!.close();
    await bridge.quickAsk!.sent("mico");
    expect(invoke.mock.calls).toEqual([["desktop.quickAsk.close"], ["desktop.quickAsk.sent", "mico"]]);
  });
  it("exposes settings as named IPC methods without a raw IPC capability", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    await bridge.settings!.state(); await bridge.settings!.update({ keepAwake: true });
    expect(invoke.mock.calls).toEqual([["desktop.settings.state"], ["desktop.settings.update", { keepAwake: true }]]);
    expect((bridge as unknown as Record<string, unknown>).ipcRenderer).toBeUndefined();
  });
  it("exposes only named local script settings, never the connection key or an RPC proxy", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    await bridge.localScripts!.state(); await bridge.localScripts!.configure({ enabled: true, requestsPerHour: 30 });
    expect(invoke.mock.calls).toEqual([["desktop.localScripts.state"], ["desktop.localScripts.configure", { enabled: true, requestsPerHour: 30 }]]);
    expect(Object.keys(bridge.localScripts!).sort()).toEqual(["configure", "state"]);
  });
  it("acknowledges only bounded native update requests without exposing IPC events", async () => {
    const { on, off, send, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    const listener = vi.fn(() => true), unsubscribe = bridge.update.onPrepare!(listener);
    const handler = on.mock.calls.find(([channel]) => channel === "desktop.update.prepare")![1];
    await handler({ privateEvent: true }, "invalid"); expect(send).not.toHaveBeenCalled();
    await handler({ privateEvent: true }, "a".repeat(32));
    expect(listener).toHaveBeenCalledWith();
    expect(send).toHaveBeenCalledWith("desktop.update.prepared", { nonce: "a".repeat(32), ready: true });
    unsubscribe(); expect(off).toHaveBeenCalledWith("desktop.update.prepare", handler);
  });
  it("exposes bounded preview and development operations without raw IPC", async () => {
    const { invoke, on, off, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    expect(bridge.development?.isDevelopment).toBe(false);
    expect(Object.keys(bridge.development!).sort()).toEqual(["identity", "isDevelopment", "open", "status", "stop"]);
    await bridge.development!.open("mico");
    expect(invoke).toHaveBeenCalledWith("desktop.development.open", "mico");
    await bridge.development!.status!();
    expect(invoke).toHaveBeenCalledWith("desktop.development.status");
    invoke.mockClear();
    const request = { id: "page", url: "http://localhost:3000", bounds: {x:600,y:100,width:500,height:500} };
    await bridge.preview!.show(request);
    await bridge.preview!.layout({ id: "page", bounds: null });
    await bridge.preview!.command({ id: "page", action: "select", enabled: true });
    await bridge.preview!.close("page");
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(["desktop.preview.show", "desktop.preview.layout", "desktop.preview.command", "desktop.preview.close"]);
    const listener = vi.fn();
    const stop = bridge.preview!.onChanged(listener);
    const handler = on.mock.calls.find(([channel]) => channel === "desktop.preview.changed")![1];
    handler({ secret: "native-only" }, { id: "page", url: request.url });
    expect(listener).toHaveBeenCalledWith({ id: "page", url: request.url });
    stop();
    expect(off).toHaveBeenCalledWith("desktop.preview.changed", handler);
  });
  it("exposes the hosted app installs as plain invokes", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    const app = { space: "space-a", siteId: "00000000-0000-4000-8000-000000000001" };
    await bridge.hostedApps!.list(); await bridge.hostedApps!.open(app);
    await bridge.hostedApps!.install({ ...app, title: "Radar", cover: null }); await bridge.hostedApps!.uninstall(app);
    expect(invoke.mock.calls).toEqual([["desktop.hostedApps.list"], ["desktop.hostedApps.open", app],
      ["desktop.hostedApps.install", { ...app, title: "Radar", cover: null }], ["desktop.hostedApps.uninstall", app]]);
    expect(Object.keys(bridge.hostedApps!).sort()).toEqual(["install", "list", "open", "uninstall"]);
  });
  it("exposes the scoped desktop bridges", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");

    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, MycelliosDesktop];
    expect(bridge.platform).toBe("linux");
    expect(bridge.nativeWindowFrame).toBe(true);
    expect(Object.keys(bridge).sort()).toEqual([
      "appsStudio",
      "badge",
      "companions",
      "computer",
      "conversationHistory",
      "development",
      "hostedApps",
      "localModels",
      "localScripts",
      "localVoice",
      "nativeWindowFrame",
      "notifications",
      "oauth",
      "passkeys",
      "platform",
      "preview",
      "privateMicos",
      "projectRunner",
      "runtime",
      "servers",
      "settings",
      "systemDictation",
      "turboGpu",
      "update",
      "videoEdit",
      "voiceOverlay",
      "whatsapp",
      "window",
    ]);
    expect(Object.keys(bridge.whatsapp!).sort()).toEqual(["available", "cancel", "disconnect", "link", "onStatus", "status"]);
    const scope = { userId: "owner", spaceId: "personal", botId: "mico", threadId: "thread" };
    await bridge.conversationHistory!.read(scope);
    await bridge.conversationHistory!.save(scope, []);
    await bridge.conversationHistory!.clear();
    expect(invoke).toHaveBeenCalledWith("desktop.conversationHistory.read", scope);
    expect(invoke).toHaveBeenCalledWith("desktop.conversationHistory.save", scope, []);
    expect(invoke).toHaveBeenCalledWith("desktop.conversationHistory.clear");
    invoke.mockClear();
    expect(Object.keys(bridge.window).sort()).toEqual([
      "close",
      "minimize",
      "state",
      "toggleMaximize",
    ]);
    expect(Object.keys(bridge.update).sort()).toEqual(["cancelInstall", "cancelRestart", "check", "download", "forceInstall", "install", "onPrepare", "preferences", "relaunchWhenIdle", "restartWhenIdle", "savePreferences", "state"]);
    expect(Object.keys(bridge.runtime!).sort()).toEqual(["enroll", "identify", "repair", "status", "upgrade"]);

    await bridge.systemDictation!.state();
    await bridge.systemDictation!.update({ enabled: true });
    await bridge.systemDictation!.capture(true);
    expect(invoke.mock.calls).toEqual([["desktop.systemDictation.state"], ["desktop.systemDictation.update", { enabled: true }],
      ["desktop.systemDictation.capture", true]]);
    invoke.mockClear();
    expect(Object.keys(bridge.localVoice!).sort()).toEqual(["prepare", "prepareModel", "removeModel", "speak", "status", "stop", "transcribe"]);
    await bridge.localVoice!.status();
    await bridge.localVoice!.prepare();
    await bridge.localVoice!.prepareModel!("asr");
    await bridge.localVoice!.removeModel!("tts");
    await bridge.localVoice!.transcribe(new Float32Array([0, 0.1]));
    await bridge.localVoice!.speak({ text: "Hola", language: "es", speed: 1 });
    await bridge.localVoice!.stop();
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.status");
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.prepare");
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.prepareModel", "asr");
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.removeModel", "tts");
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.speak", { text: "Hola", language: "es", speed: 1 });
    expect(invoke).toHaveBeenCalledWith("desktop.localVoice.stop");

    expect(Object.keys(bridge.localModels!).sort()).toEqual(["cancel", "inspect", "install", "remove", "status", "unload", "warm"]);
    await bridge.localModels!.install("qwen3.5-2b");
    await bridge.localModels!.remove("qwen3.5-2b");
    expect(invoke).toHaveBeenCalledWith("desktop.localModels.install", "qwen3.5-2b");
    expect(invoke).toHaveBeenCalledWith("desktop.localModels.remove", "qwen3.5-2b");

    expect(Object.keys(bridge.privateMicos!).sort()).toEqual([
      "addMcpServer", "attach", "conversations", "create", "createConversation", "creditModels", "engines", "exportFile", "finishCloudMove",
      "importFile", "importFromCloud", "list", "mcpServers", "messages", "notes", "onEvent", "prepareCloudMove", "remove",
      "removeKey", "removeMcpServer", "removeNote", "saveNote", "send", "setCredits", "setKey", "signedOut", "status", "stop",
      "update",
    ]);
    const send = { conversationId: `pconv_${"a".repeat(32)}`, text: "Hola", clientId: "00000000-0000-4000-8000-000000000000" };
    await bridge.privateMicos!.send(send);
    await bridge.privateMicos!.stop(send.conversationId);
    expect(invoke).toHaveBeenCalledWith("desktop.privateMicos.send", send);
    expect(invoke).toHaveBeenCalledWith("desktop.privateMicos.stop", send.conversationId);

    expect(Object.keys(bridge.badge!)).toEqual(["set"]);
    await bridge.badge!.set(7);
    expect(invoke).toHaveBeenCalledWith("desktop.badge.set", 7);

    await bridge.oauth.open?.("https://provider.example.com/authorize");
    await bridge.oauth.cancel?.("https://provider.example.com/authorize");
    await bridge.passkeys?.rpIds();
    await bridge.window.close();
    await bridge.window.minimize();
    await bridge.window.toggleMaximize();
    await bridge.window.state();
    await bridge.update.state();
    await bridge.update.check();
    await bridge.update.download();
    await bridge.update.install();
    await bridge.update.forceInstall?.();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      "desktop.localVoice.status",
      "desktop.localVoice.prepare",
      "desktop.localVoice.prepareModel",
      "desktop.localVoice.removeModel",
      "desktop.localVoice.transcribe",
      "desktop.localVoice.speak",
      "desktop.localVoice.stop",
      "desktop.localModels.install",
      "desktop.localModels.remove",
      "desktop.privateMicos.send",
      "desktop.privateMicos.stop",
      "desktop.badge.set",
      "desktop.oauth.open",
      "desktop.oauth.cancel",
      "desktop.passkeys.rpIds",
      "desktop.window.close",
      "desktop.window.minimize",
      "desktop.window.toggleMaximize",
      "desktop.window.state",
      "desktop.update.state",
      "desktop.update.check",
      "desktop.update.download",
      "desktop.update.install",
      "desktop.update.forceInstall",
    ]);
  });

  it("exposes update choices and idle-restart commands without a general IPC escape hatch", async () => {
    const { invoke, exposeInMainWorld } = runPreload("preload.cjs");
    const bridge = exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
    await bridge.update.preferences!();
    await bridge.update.savePreferences!({ autoDownload: false });
    await bridge.update.restartWhenIdle!(); await bridge.update.relaunchWhenIdle!(); await bridge.update.cancelRestart!();
    expect(invoke.mock.calls).toEqual([
      ["desktop.update.preferences"], ["desktop.update.savePreferences", { autoDownload: false }],
      ["desktop.update.restartWhenIdle"], ["desktop.update.relaunchWhenIdle"], ["desktop.update.cancelRestart"],
    ]);
  });

  it("forwards captured codes without leaking the IPC event to the renderer", () => {
    const listeners: Array<(event: unknown, callback: unknown) => void> = [];
    const on = vi.fn((channel: string, handler: (event: unknown, callback: unknown) => void) => {
      if (channel === "desktop.oauth.callback") listeners.push(handler);
    });
    const off = vi.fn();
    const { exposeInMainWorld } = runPreload("preload.cjs", { on, off });

    const [, bridge] = exposeInMainWorld.mock.calls[0] as [string, MycelliosDesktop];
    const received: unknown[] = [];
    const unsubscribe = bridge.oauth.onCallback((callback) => received.push(callback));

    expect(on).toHaveBeenCalledWith("desktop.oauth.callback", expect.any(Function));
    listeners[0]?.({ sender: "ipc-event" }, { code: "ac_123", state: "verifier_456" });
    expect(received).toEqual([{ code: "ac_123", state: "verifier_456" }]);

    unsubscribe();
    expect(off).toHaveBeenCalledWith("desktop.oauth.callback", expect.any(Function));
  });
});

describe("setup preload bridge", () => {
  it("exposes only the first-run setup operations", async () => {
    const { invoke, on, exposeInMainWorld } = runPreload("setup-preload.cjs");

    expect(exposeInMainWorld).toHaveBeenCalledTimes(1);
    const [globalName, bridge] = exposeInMainWorld.mock.calls[0] as [string, RakazoSetup];
    expect(globalName).toBe("rakazoSetup");
    expect(bridge.platform).toBe("linux");
    expect(Object.keys(bridge).sort()).toEqual([
      "forgetServer",
      "openLink",
      "platform",
      "quit",
      "retry",
      "save",
      "servers",
      "stack",
      "state",
      "test",
    ]);
    expect(Object.keys(bridge.stack).sort()).toEqual(["onChange", "start", "state"]);

    await bridge.state();
    await bridge.test("http://127.0.0.1:5173");
    await bridge.save({ mode: "new", serverUrl: "http://127.0.0.1:5173" });
    await bridge.quit();
    await bridge.openLink("orbstack");
    await bridge.stack.state();
    await bridge.stack.start();
    expect(invoke.mock.calls.map(([channel]) => channel)).toEqual([
      "desktop.setup.state",
      "desktop.setup.test",
      "desktop.setup.save",
      "desktop.setup.quit",
      "desktop.setup.openLink",
      "desktop.setup.stack.state",
      "desktop.setup.stack.start",
    ]);
    expect(invoke).toHaveBeenCalledWith("desktop.setup.openLink", "orbstack");

    const listener = vi.fn();
    bridge.stack.onChange(listener);
    const [channel, handler] = on.mock.calls.at(-1) as [string, (...args: unknown[]) => void];
    expect(channel).toBe("desktop.setup.stack.changed");
    handler({}, { phase: "pulling" });
    expect(listener).toHaveBeenCalledWith({ phase: "pulling" });
  });
});

it("limits Turbo GPU to fixed operations on the main bridge", async () => {
  const main = runPreload("preload.cjs");
  const bridge = main.exposeInMainWorld.mock.calls[0]![1] as MycelliosDesktop;
  for (const action of ["status", "enable", "measure", "disable"] as const) {
    await bridge.turboGpu![action]();
    expect(main.invoke).toHaveBeenLastCalledWith("desktop.turboGpu", action);
  }
  expect(runPreload("floating-chat-preload.cjs").exposeInMainWorld.mock.calls[0]![1].turboGpu).toBeUndefined();
});
