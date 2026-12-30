import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createCloudApps, type CloudAppsUI } from "./cloud-app-controller.js";
import type { CloudAppCall, CloudAppMessage } from "../../../packages/adapters/src/cloud-app-session.js";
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

describe("one local document for a cloud chat turn", () => {
  function fixture(confirm: NonNullable<Awaited<ReturnType<CloudAppsUI["indicate"]>>>["confirm"]) {
    const auth = new AbortController();
    const binding = { userId: "owner", spaceId: "personal", botId: "mico", threadId: "chat",
      sourceMessageId: "owner-turn", runId: "run", deviceKey: "pc", sessionId: "one", expiresAt: Date.now() + 60_000 };
    const open: CloudAppMessage = { ...binding, kind: "open", botName: "Mico", deviceName: "PC", prompt: "Edit my note" };
    const chosen = { id: "w-2", pid: 10, title: "Note", app: "Notepad.exe" };
    const current = { ...chosen };
    const snapshotOwner = { id: chosen.id, title: chosen.title };
    const fields: { states?: string[]; value: string; id: string } = { value: "old", id: "RichEditBox" };
    const writes: string[] = [];
    const ctl = createCloudApps({
      appControl: () => ({ available: true, enabled: true }), isEnabled: () => true,
      acquireCloudApps: () => ({
        release: () => auth.abort(), signal: auth.signal,
        windows: async () => [{ ...chosen, title: "Other" }, current],
        snapshot: async () => ({ ok: true, data: { app: chosen.app, window: snapshotOwner, complete: true, snapshot_id: "s1111",
          tree: { role: "window", name: current.title, children: [{ role: "group", children: [{
            role: "textfield", states: fields.states, native_id: { kind: "automation_id", value: fields.id },
            available_actions: ["SetValue"], value: fields.value, ref_id: "@s1111:e1",
          }] }] } } }),
        setValue: async (_ref, text) => { writes.push(text); fields.value = text; return { ok: true, confirmed: true, data: {} }; },
      }),
    }, { choose: async (_open, windows) => windows[1], indicate: async () => ({ close() {}, confirm }) });
    const lifetime = new AbortController();
    const handle = (message: CloudAppMessage) => ctl.handle(message, lifetime.signal, () => {});
    const call = (arg: CloudAppCall) => handle({ ...binding, kind: "call", call: arg });
    async function select() {
      expect(await handle(open)).toMatchObject({ ok: true, confirmed: true });
      const list = await call({ op: "windows" });
      expect(list).toMatchObject({ ok: true, data: [{ app: chosen.app, title: "Note" }] });
      const rows = (list.ok && list.data) as { id: string }[];
      return rows[0]!.id;
    }
    async function field(id: string) {
      const read = await call({ op: "snapshot", windowId: id });
      return ((read.ok && read.data) as { elements: { ref: string }[] }).elements[0]!.ref;
    }
    return { call, select, field, writes, fields, current, snapshotOwner, lifetime, handle, open };
  }

  it("exposes only the selected document, consumes a proposal once and confirms exact text", async () => {
    const f = fixture(async (before, after) => before === "old" && after === "new");
    try {
      const id = await f.select();
      expect(await f.call({ op: "snapshot", windowId: "w-2" })).toMatchObject({ ok: false });
      const button = await f.field(id);
      // @ts-expect-error Simulate an unexpected action even though it is absent from the wire format.
      expect(await f.call({ op: "act", action: "click", ref: button })).toMatchObject({ ok: false });
      const proposal = await f.field(id);
      expect(await f.call({ op: "act", action: "set_value", text: "different", ref: proposal })).toMatchObject({ ok: false });
      expect(f.writes).toEqual([]);
      const ref = await f.field(id);
      expect(await f.call({ op: "act", action: "set_value", text: "new", ref })).toMatchObject({ ok: true, confirmed: true });
      expect(await f.call({ op: "act", action: "set_value", text: "new", ref })).toMatchObject({ ok: false });
      expect(f.writes).toEqual(["new"]);
      f.fields.id = "SearchBox";
      expect(await f.call({ op: "snapshot", windowId: id })).toMatchObject({ data: { elements: [] } });
      f.fields.id = "RichEditBox";
      f.fields.states = ["secure"];
      expect(await f.call({ op: "snapshot", windowId: id })).toMatchObject({ data: { elements: [] } });
    } finally { f.lifetime.abort(); }
  });

  it("rejects a second Space and a replaced document while approval is open", async () => {
    let release!: (approved: boolean) => void;
    let prompt!: () => void;
    const prompted = new Promise<void>(resolve => { prompt = resolve; });
    const f = fixture(async () => { prompt(); return new Promise<boolean>(resolve => { release = resolve; }); });
    try {
      const id = await f.select();
      expect(await f.handle({ ...f.open, spaceId: "other" })).toMatchObject({ ok: false });
      const ref = await f.field(id);
      const pending = f.call({ op: "act", action: "set_value", ref, text: "new" });
      await prompted;
      f.current.pid++;
      release(true);
      expect(await pending).toMatchObject({ ok: false });
      expect(f.writes).toEqual([]);
    } finally { f.lifetime.abort(); }
  });

  it("refuses a snapshot from another window with the same title both before and after approval", async () => {
    const f = fixture(async () => { f.snapshotOwner.id = "w-7"; return true; });
    try {
      const id = await f.select();
      const ref = await f.field(id);
      expect(await f.call({ op: "act", action: "set_value", ref, text: "new" })).toMatchObject({ ok: false, code: "STALE_REF" });
      expect(await f.call({ op: "snapshot", windowId: id })).toMatchObject({ data: { elements: [] } });
      expect(f.writes).toEqual([]);
    } finally { f.lifetime.abort(); }
  });

  it("does not overwrite a local edit made during the native confirmation", async () => {
    const f = fixture(async () => { f.fields.value = "changed by the owner"; return true; });
    try {
      const ref = await f.field(await f.select());
      expect(await f.call({ op: "act", action: "set_value", ref, text: "new" })).toMatchObject({ ok: false, code: "STALE_REF" });
      expect(f.writes).toEqual([]);
    } finally { f.lifetime.abort(); }
  });

  it("aborts the local confirmation on channel loss and invalidates every reference", async () => {
    let prompt!: () => void;
    const prompted = new Promise<void>(resolve => { prompt = resolve; });
    const f = fixture(async (_before, _after, signal) => {
      prompt();
      return new Promise<boolean>(resolve => signal.addEventListener("abort", () => resolve(false), { once: true }));
    });
    const ref = await f.field(await f.select());
    const pending = f.call({ op: "act", action: "set_value", ref, text: "new" });
    await prompted;
    f.lifetime.abort();
    expect(await pending).toMatchObject({ ok: false });
    expect(await f.call({ op: "windows" })).toMatchObject({ ok: false });
    expect(f.writes).toEqual([]);
  });
});
