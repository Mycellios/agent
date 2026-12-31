import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCloudApps, type CloudAppsUI } from "./cloud-app-controller.js";
import type { CloudAppCall, CloudAppMessage } from "../../../packages/adapters/src/cloud-app-session.js";
import type { AppControlResult } from "../../../packages/adapters/src/app-control.js";
import { parseStartApps, startAppOpener } from "./start-apps.js";
import { computerConsentScope, prepareHostComputer } from "./host-computer.js";

describe("desktop local computer consent", () => {
  let root: string;
  let computer: Awaited<ReturnType<typeof prepareHostComputer>>;
  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), "mycellios-native-consent-"));
    computer = await prepareHostComputer(root);
  });
  afterEach(async () => {
    await computer.close();
    await rm(root, { recursive: true, force: true });
  });

  it("exposes the persistent agent workspace to the runner without requiring a folder selection", async () => {
    const botId = "runner-agent";
    const key = createHash("sha256").update(botId).digest("hex");
    const expected = path.join(root, "computers", "desktop-computers", key);
    expect(computer.workspace(botId)).toBe(expected);
    expect(computer.project(botId)).toBeNull();
    expect(computer.isEnabled()).toBe(false);
    await computer.close();
    computer = await prepareHostComputer(root);
    expect(computer.workspace(botId)).toBe(expected);
    expect(computer.workspace("another-agent")).not.toBe(expected);
  });

  it("restores the account grant after a real host restart without enabling another account or server", async () => {
    const scope = computerConsentScope("https://example.test/agent", { userId: "owner" });
    await computer.grant(scope);
    await computer.close();
    computer = await prepareHostComputer(root);
    expect(computer.hasRememberedAccess(scope)).toBe(true);
    expect(computer.hasRememberedAccess(computerConsentScope("https://example.test/agent", {userId:"other"}))).toBe(false);
    expect(computer.hasRememberedAccess(computerConsentScope("https://other.test/agent", {userId:"owner"}))).toBe(false);
    expect(computer.isEnabled()).toBe(false);
    await computer.grant(scope);
    computer.activate(true);
    expect(computer.isEnabled()).toBe(true);
    expect(computer.executionScope()).toBe(scope);
    let stops = 0;
    computer.onDisabled(() => stops++);
    computer.activate(false);
    expect(stops).toBe(1);
    computer.activate(true);
    const revoke = computer.revoke();
    expect(stops).toBe(2);
    await revoke;
    expect(computer.executionScope()).toBeUndefined();
  });

  it("keeps T3 Code for the account that turned it on, never for another account on this PC", async () => {
    const owner = computerConsentScope("https://example.test/agent", { userId: "owner" });
    const other = computerConsentScope("https://example.test/agent", { userId: "other" });
    const t3 = { handle: async () => ({ ok: true as const, threads: [] }) };
    const open = () => prepareHostComputer(root, undefined, {}, undefined, undefined, undefined, undefined, t3);
    await computer.close();
    computer = await open();
    expect(computer.t3Code()).toEqual({ available: true, enabled: false });
    await expect(computer.setT3Code(true)).rejects.toThrow();
    await computer.grant(owner);
    await computer.setT3Code(true);
    expect(computer.t3Code().enabled).toBe(true);
    await computer.close();
    computer = await open();
    await computer.grant(owner);
    expect(computer.t3Code().enabled).toBe(true);
    await computer.grant(other);
    expect(computer.t3Code().enabled).toBe(false);
    await computer.grant(owner);
    expect(computer.t3Code().enabled).toBe(true);
    await computer.revoke();
    await computer.grant(owner);
    expect(computer.t3Code().enabled).toBe(false);
  });

  it("clears folder grants when another account takes over this PC, and keeps group folder ids stable", async () => {
    const owner = computerConsentScope("https://example.test/agent", { userId: "owner" });
    const other = computerConsentScope("https://example.test/agent", { userId: "other" });
    const folder = await mkdtemp(path.join(tmpdir(), "mycellios-group-grant-"));
    const secret = computer.groupFolderSecret();
    expect(secret).toMatch(/^[a-f0-9]{64}$/);
    try {
      await computer.grant(owner);
      computer.activate(true);
      await computer.grantGroupFolder("group-1", "a".repeat(64), folder);
      await computer.grant(owner);
      expect(computer.groupFolders("group-1")).toHaveLength(1);
      await computer.grant(other);
      expect(computer.groupFolders("group-1")).toEqual([]);
      await computer.close();
      computer = await prepareHostComputer(root);
      expect(computer.groupFolderSecret()).toBe(secret);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  });

  it("does not forget account consent when transport credentials must rotate", async () => {
    const scope = computerConsentScope("https://example.test", {userId:"owner"});
    await computer.grant(scope);
    const port = Number(new URL(computer.connection.url).port);
    const previousToken = computer.connection.token;
    await computer.close();
    const occupied = createServer();
    await new Promise<void>(resolve=>occupied.listen(port,"0.0.0.0",resolve));
    try {
      computer = await prepareHostComputer(root);
      expect(computer.connection.token).not.toBe(previousToken);
      expect(computer.hasRememberedAccess(scope)).toBe(true);
      expect(computer.isEnabled()).toBe(false);
      await computer.grant(scope);
      computer.activate(true);
      expect(computer.isEnabled()).toBe(true);
    } finally { await new Promise<void>(resolve=>occupied.close(()=>resolve())); }
  });

  it("persists revocation of both the local and account grants during concurrent writes", async () => {
    const scope=computerConsentScope("https://example.test",{userId:"owner"});
    await Promise.all([computer.grant(scope),computer.revoke()]);
    expect(computer.isEnabled()).toBe(false);
    expect(computer.hasRememberedAccess(scope)).toBe(false);
    await computer.close();
    computer=await prepareHostComputer(root);
    expect(computer.hasRememberedAccess(scope)).toBe(false);
  });

  it("does not revive a stale account record after local permission was revoked", async () => {
    const scope=computerConsentScope("https://example.test",{userId:"owner"});
    await computer.grant(scope);
    await computer.revoke();
    await computer.close();
    await writeFile(path.join(root,"host-computer-account-consent"),scope);
    computer=await prepareHostComputer(root);
    expect(computer.hasRememberedAccess(scope)).toBe(false);
  });

  it("rotates the credential and requires consent again if another listener claims the saved port", async () => {
    await computer.grant();
    const previous = computer.connection;
    const port = Number(new URL(previous.url).port);
    await computer.close();
    const occupied = createServer();
    await new Promise<void>((resolve) => occupied.listen(port, "0.0.0.0", resolve));
    try {
      computer = await prepareHostComputer(root);
      expect(computer.connection.token).not.toBe(previous.token);
      computer.activate(true);
      expect(computer.isEnabled()).toBe(false);
    } finally {
      await new Promise<void>((resolve) => occupied.close(() => resolve()));
    }
  });

  it("keeps a later revocation when an earlier grant is still being persisted", async () => {
    computer.activate(true);
    await Promise.all([computer.grant(), computer.revoke()]);
    expect(computer.isEnabled()).toBe(false);
    await computer.close();
    computer = await prepareHostComputer(root);
    computer.activate(true);
    expect(computer.isEnabled()).toBe(false);
  });

  it("forgets the selected folder on revocation before allowing a new grant", async () => {
    computer.activate(true);
    await computer.grant();
    await computer.selectProject("project-agent", root);
    expect(computer.project("project-agent")?.path).toBe(root);
    await computer.revoke();
    await computer.grant();
    expect(computer.project("project-agent")).toBeNull();
  });

  it("remembers consent but only activates for the app-managed instance", async () => {
    computer.activate(true);
    expect(computer.isEnabled()).toBe(false);
    await computer.grant();
    expect(computer.isEnabled()).toBe(true);
    computer.activate(false);
    expect(computer.isEnabled()).toBe(false);
    const connection = computer.connection;
    await computer.close();
    computer = await prepareHostComputer(root);
    expect(computer.connection).toEqual(connection);
    expect(computer.isEnabled()).toBe(false);
    computer.activate(true);
    expect(computer.isEnabled()).toBe(true);
    await computer.revoke();
    expect(computer.isEnabled()).toBe(false);
    expect(await readFile(path.join(root, "host-computer-consent"), "utf8")).toBe("");
    computer.activate(true);
    expect(computer.isEnabled()).toBe(false);
    await computer.close();
    computer = await prepareHostComputer(root);
    computer.activate(true);
    expect(computer.isEnabled()).toBe(false);
  });
});

it("normalizes the server path and does not bind permission to a transient session or Space", () => {
  const scope=computerConsentScope("https://example.test/agent/",{userId:"owner"});
  const nextSession={userId:"owner",spaceId:"another-space",connectionId:"another-session"};
  expect(computerConsentScope("https://example.test/agent",nextSession)).toBe(scope);
  expect(computerConsentScope("https://example.test/other",nextSession)).not.toBe(scope);
});

describe("a cloud chat turn on the whole PC", () => {
  function fixture(allow: CloudAppsUI["allow"] = async () => true) {
    const auth = new AbortController();
    const binding = { userId: "owner", spaceId: "personal", botId: "mico", threadId: "chat",
      sourceMessageId: "owner-turn", runId: "run", deviceKey: "pc", sessionId: "one", expiresAt: Date.now() + 60_000 };
    const open: CloudAppMessage = { ...binding, kind: "open", botName: "Mico", deviceName: "PC", prompt: "Do my work" };
    const enabled = { value: true };
    const close = vi.fn();
    const revoked = vi.fn();
    let stop!: () => void;
    const run = vi.fn(async (request: { op: string }): Promise<AppControlResult> => request.op === "snapshot"
      ? { ok: true, data: { app: "EXCEL.EXE", snapshot_id: "s1111", tree: { role: "window", children: [
          { role: "button", name: "Save", ref_id: "@s1111:e1" },
          { role: "textfield", name: "PIN", states: ["secure"], value: "1234", ref_id: "@s1111:e2" }] } } }
      : { ok: true, confirmed: true, data: {} });
    const restore = vi.fn(async (): Promise<AppControlResult> => ({ ok: true, confirmed: true, data: {} }));
    const openApp = vi.fn(async () => ({ ok: true as const, data: {} }));
    const ctl = createCloudApps({
      appControl: () => ({ available: true, enabled: enabled.value }), isEnabled: () => true,
      acquireCloudApps: () => ({ release: () => auth.abort(), signal: auth.signal, run, restore }),
    }, { allow, indicate: async (_open, end) => { stop = end; return { close }; } }, openApp);
    const lifetime = new AbortController();
    const handle = (message: CloudAppMessage) => ctl.handle(message, lifetime.signal, revoked);
    const call = (arg: CloudAppCall) => handle({ ...binding, kind: "call", call: arg });
    return { call, handle, open, run, restore, openApp, enabled, close, revoked, lifetime, auth, stop: () => stop() };
  }
  const click = { op: "act", action: "click", ref: "@s1111:e1" } as const;

  it("reads, acts, presses keys, opens and restores after one confirmation", async () => {
    const f = fixture();
    expect(await f.call({ op: "windows" })).toMatchObject({ ok: false, code: "SESSION_CLOSED" });
    expect(await f.handle(f.open)).toMatchObject({ ok: true, confirmed: true });
    expect(await f.call({ op: "windows" })).toMatchObject({ ok: true });
    // Only what this session read can be acted on.
    expect(await f.call(click)).toMatchObject({ ok: false, code: "STALE_REF" });
    const read = await f.call({ op: "snapshot", windowId: "w-2" });
    expect(read).toMatchObject({ ok: true, data: { app: "EXCEL.EXE" } });
    expect(JSON.stringify(read)).not.toContain("1234");
    expect(await f.call(click)).toMatchObject({ ok: true, confirmed: true });
    expect(await f.call({ op: "press", windowId: "w-2", keys: "ctrl+s" })).toMatchObject({ ok: true });
    expect(await f.call({ op: "press", windowId: "w-2", keys: "win+s" })).toMatchObject({ ok: false, code: "KEYS_NOT_ALLOWED" });
    expect(await f.call({ op: "open", app: "Excel" })).toMatchObject({ ok: true });
    expect(await f.call({ op: "restore", windowId: "w-3" })).toMatchObject({ ok: true });
    expect(f.run.mock.calls.map(([request]) => request.op)).toEqual(["windows", "snapshot", "act", "press"]);
    expect(f.openApp).toHaveBeenCalledWith("Excel", expect.any(AbortSignal));
    expect(f.restore).toHaveBeenCalledWith("w-3");
    f.lifetime.abort();
  });

  it("touches nothing when the owner declines on the PC", async () => {
    const f = fixture(async () => false);
    expect(await f.handle(f.open)).toMatchObject({ ok: false, ended: "declined" });
    expect(await f.call({ op: "windows" })).toMatchObject({ ok: false });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.auth.signal.aborted).toBe(true);
  });

  it.each(["indicator", "setting", "chat", "host"] as const)("ends at once from the %s", async source => {
    const f = fixture();
    await f.handle(f.open);
    expect(await f.handle({ ...f.open, spaceId: "other", sessionId: "two" })).toMatchObject({ ok: false });
    if (source === "indicator") f.stop();
    if (source === "setting") f.enabled.value = false;
    if (source === "chat") f.lifetime.abort();
    if (source === "host") f.auth.abort();
    expect(await f.call({ op: "windows" })).toMatchObject({ ok: false });
    expect(f.run).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(1);
  });

  it("does not report an action as done when Stop arrives during it, nor when the driver gives no answer", async () => {
    const f = fixture();
    await f.handle(f.open);
    await f.call({ op: "snapshot", windowId: "w-2" });
    f.run.mockRejectedValueOnce(new Error("timeout"));
    expect(await f.call(click)).toMatchObject({ ok: false, code: "UNCERTAIN", retry: "unsafe" });
    f.run.mockImplementationOnce(async () => { f.stop(); return { ok: true, confirmed: true, data: {} }; });
    expect(await f.call(click)).toMatchObject({ ok: false, code: "SESSION_CLOSED" });
    expect(f.revoked).toHaveBeenCalledExactlyOnceWith("revoked");
  });
});

describe("opening an app from the Start menu", () => {
  const listed = parseStartApps(`\uFEFF${JSON.stringify([
    { Name: "Excel", AppID: "Microsoft.Office.EXCEL.EXE.15" }, { Name: "Paint", AppID: "Microsoft.Paint_8wekyb3d8bbwe!App" },
    { Name: "Calculadora", AppID: "calc" }, { Name: "Café Uno", AppID: "one" }, { Name: "Café Dos", AppID: "two" },
    { Name: "1Password", AppID: "x" }, { Name: "Símbolo del sistema", AppID: "{1AC1}\\cmd.exe" }, { Name: "Consola", AppID: "{1AC1}\\WindowsPowerShell\\v1.0\\powershell.exe" },
    { Name: "Seguridad de Windows", AppID: "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI" }, { Name: "Contraseñas", AppID: "{6D80}\\KeePass\\KeePass.exe" }, { Name: "", AppID: "y" }])}`);
  const signal = new AbortController().signal;
  it("opens only one unambiguous listed app, never a password manager", async () => {
    const launch = vi.fn(async () => {});
    const open = startAppOpener(async () => listed, launch);
    expect(await open("excel.exe", signal)).toMatchObject({ ok: true, confirmed: false });
    expect(await open("calcu", signal)).toMatchObject({ ok: true });
    expect(await open("cafe", signal)).toMatchObject({ ok: false, code: "AMBIGUOUS_APP" });
    for (const name of ["1Password", "Contraseñas", "Símbolo del sistema", "Consola", "Seguridad de Windows", "C:\\tool.exe & calc"])
      expect(await open(name, signal)).toMatchObject({ ok: false, code: "APP_NOT_FOUND" });
    expect(launch.mock.calls).toEqual([[listed[0]], [listed[2]]]);
  });
  it("accepts a Start menu with a single app", () => {
    expect(parseStartApps('{"Name":"Paint","AppID":"p"}')).toEqual([{ name: "Paint", id: "p" }]);
    expect(parseStartApps("")).toEqual([]);
  });
});
