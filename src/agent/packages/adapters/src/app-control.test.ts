import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { actionResult, appControlInvocation, appControlRequest, boundedTreeResult, failureResult, forbiddenApp } from "./app-control.js";
import { forbiddenCloudApp, forbiddenCloudKeys } from "./cloud-app-policy.js";
import { AppControlRunner, type AppControlExec } from "./app-control-runner.js";
import { SimulatedPc } from "./simulated-pc.js";

const REF = "@s34h3jfj94wwtx:e1";

describe("app control requests", () => {
  it("accepts only snapshot-scoped refs, window ids and plain key combos", () => {
    expect(appControlRequest.safeParse({ op: "act", ref: REF, action: "click" }).success).toBe(true);
    for (const ref of ["@e1", "e1", "--headed", "@s34h3jfj94wwtx:e1 --headed"])
      expect(appControlRequest.safeParse({ op: "act", ref, action: "click" }).success).toBe(false);
    expect(appControlRequest.safeParse({ op: "snapshot", windowId: "--app" }).success).toBe(false);
    expect(appControlRequest.safeParse({ op: "press", windowId: "w-1", keys: "ctrl+s" }).success).toBe(true);
    expect(appControlRequest.safeParse({ op: "press", windowId: "w-1", keys: "ctrl+s --force" }).success).toBe(false);
    for (const [written, sent] of [["F6", "f6"], ["Ctrl + L", "ctrl+l"], ["Enter", "return"], ["Control+Shift+Esc", "ctrl+shift+escape"]]) {
      const parsed = appControlRequest.parse({ op: "press", windowId: "w-1", keys: written });
      expect(parsed).toMatchObject({ keys: sent });
    }
    expect(appControlRequest.safeParse({ op: "windows", app: "-v" }).success).toBe(false);
  });

  it("sends text on stdin, never in arguments, and never asks for physical input", () => {
    const set = appControlInvocation({ op: "act", ref: REF, action: "set_value", text: "secret words" });
    expect(set).toEqual({ argv: ["set-value", REF, "--stdin"], stdin: "secret words" });
    const press = appControlInvocation({ op: "press", windowId: "w-7", keys: "ctrl+s" });
    expect(press.argv).toEqual(["press", "ctrl+s", "--window-id", "w-7"]);
    for (const invocation of [set, press, appControlInvocation({ op: "act", ref: REF, action: "click" })])
      expect(invocation.argv).not.toContain("--headed");
    expect(() => appControlInvocation({ op: "act", ref: REF, action: "set_value" })).toThrow();
  });

  it("lets snapshots settle and reads a whole region below the default depth", () => {
    expect(appControlInvocation({ op: "snapshot", windowId: "w-3" }).argv).toEqual([
      "snapshot", "--window-id", "w-3", "-i", "--compact", "--timeout-ms", "10000",
    ]);
    expect(appControlInvocation({ op: "snapshot", windowId: "w-3", root: REF }).argv).toEqual([
      "snapshot", "--window-id", "w-3", "-i", "--compact", "--timeout-ms", "10000", "--root", REF, "--max-depth", "50",
    ]);
    expect(() => appControlInvocation({ op: "act", ref: REF, action: "click", text: "x" })).toThrow();
  });

  it("refuses Mycellios, password managers and security prompts", () => {
    for (const app of ["Mycellios Desktop.exe", "1Password.exe", "KeePassXC.exe", "consent.exe", "SecurityAgent", "", undefined])
      expect(forbiddenApp(app)).toBe(true);
    for (const app of ["Notepad.exe", "chrome.exe", "Finder"]) expect(forbiddenApp(app)).toBe(false);
  });

  it("counts an action as done only when the application confirmed it", () => {
    const verified = { ok: true, data: { disposition: { delivery: "delivered_verified" }, details: {} } };
    expect(actionResult(verified)).toMatchObject({ ok: true, confirmed: true });
    const notCommitted = { ok: true, data: { disposition: { delivery: "delivered_verified" }, details: { application_commit: "not_verified" } } };
    expect(actionResult(notCommitted)).toMatchObject({ confirmed: false, note: expect.stringContaining("pc_snapshot") });
    expect(actionResult({ ok: true, data: { disposition: { delivery: "delivered_unverified" } } })).toMatchObject({ confirmed: false });
  });

  it("asks for a new snapshot after stale refs and keeps retry unsafe unless the CLI says otherwise", () => {
    expect(failureResult({ ok: false, error: { code: "STALE_REF", message: "gone" } })).toMatchObject({ code: "STALE_REF", newSnapshot: true, retry: "unsafe" });
  });

  it("bounds the tree returned to the model", () => {
    expect(boundedTreeResult({ tree: "x".repeat(60_000) })).toMatchObject({ ok: false, code: "TOO_LARGE" });
    expect(boundedTreeResult({ tree: "small" })).toEqual({ ok: true, data: { tree: "small" } });
  });
});

describe("app control runner", () => {
  const binary = new TextEncoder().encode("pinned binary");
  const sha256 = createHash("sha256").update(binary).digest("hex");
  const windows = [{ id: "w-1", app_name: "Notepad.exe", title: "notes" }, { id: "w-2", app_name: "1Password.exe", title: "vault" }];
  function runner(respond: (argv: string[]) => unknown, bytes = binary) {
    const exec = vi.fn<AppControlExec>(async (_file, argv) => JSON.stringify(respond(argv)));
    const instance = new AppControlRunner({ binary: "agent-desktop.exe", sha256, stateDir, exec, readBinary: async () => bytes });
    return { instance, exec };
  }
  const signal = new AbortController().signal;
  const stateDir = path.join(tmpdir(), "mycellios-app-control-test");
  const respond = (argv: string[]) =>
    argv[0] === "list-windows"
      ? { ok: true, data: windows }
      : argv[0] === "snapshot"
        ? { ok: true, data: { app: "Notepad.exe", snapshot_id: "s34h3jfj94wwtx", tree: {} } }
        : { ok: true, data: { disposition: { delivery: "delivered_verified" }, details: {} } };

  it("refuses to run a binary that does not match its pin", async () => {
    const { instance, exec } = runner(respond, new TextEncoder().encode("tampered"));
    await expect(instance.run({ op: "windows" }, signal)).rejects.toThrow(/integrity/);
    expect(exec).not.toHaveBeenCalled();
  });

  it("hides forbidden apps and refuses to read them", async () => {
    const { instance } = runner(respond);
    const listed = await instance.run({ op: "windows" }, signal);
    expect(JSON.stringify(listed)).not.toContain("1Password");
    expect(await instance.run({ op: "snapshot", windowId: "w-2" }, signal)).toMatchObject({ ok: false, code: "APP_NOT_ALLOWED" });
  });

  it("acts only on refs from its own snapshots and keeps state in the private folder", async () => {
    const { instance, exec } = runner(respond);
    expect(await instance.run({ op: "act", ref: REF, action: "click" }, signal)).toMatchObject({ code: "STALE_REF" });
    await instance.run({ op: "snapshot", windowId: "w-1" }, signal);
    expect(await instance.run({ op: "act", ref: REF, action: "click" }, signal)).toMatchObject({ ok: true, confirmed: true });
    const env = exec.mock.calls.at(-1)![2].env;
    expect(env.AGENT_DESKTOP_HOME).toBe(stateDir);
    expect(Object.keys(env).every((key) => !/TOKEN|KEY|SECRET|PASSWORD/i.test(key))).toBe(true);
  });
});

describe("cloud Mico limits", () => {
  it("adds terminals, Windows Security and account tabs to the shared exclusions", () => {
    for (const app of ["cmd.exe", "PowerShell.EXE", "pwsh.exe", "WindowsTerminal.exe", "Símbolo del sistema", "Windows PowerShell", "Terminal",
      "Microsoft.WindowsTerminal_8wekyb3d8bbwe!App", "Microsoft.SecHealthUI_8wekyb3d8bbwe!SecHealthUI", "SecHealthUI.exe", "regedit.exe", "Taskmgr.exe", "1Password.exe", "RoboForm.exe", "RoboTaskBarIcon.exe", "",
      "ConEmu64.exe", "Tabby.exe", "Hyper.exe", "putty.exe", "Ubuntu.exe", "Windows Terminal", "ｃｍｄ.exe", "NordPass.exe", "Proton Pass"])
      expect([app, forbiddenCloudApp(app)]).toEqual([app, true]);
    for (const [app, title] of [["chrome.exe", "Mycellios - Google Chrome"], ["msedge.exe", "(3) Mycellios"], ["firefox.exe", "Bitwarden Web Vault"],
      ["chrome.exe", "Gestor de contraseñas de Google"], ["ApplicationFrameHost.exe", "Seguridad de Windows"],
      ["chrome.exe", "Agentes | Mycellios - Google Chrome"], ["browser.exe", "Mycellios"], ["chrome.exe", "Mycellios/agent: código"], ["whale.exe", "Mycellios"], ["msedge.exe", "Contraseñas"], ["chrome.exe", "Proton Pass"]])
      expect([title, forbiddenCloudApp(app, title)]).toEqual([title, true]);
    for (const [app, title] of [["WINWORD.EXE", "Mycellios plan.docx - Word"], ["explorer.exe", "Documentos"],
      ["EXCEL.EXE", "Libro1"], ["chrome.exe", "Correo"], ["Calculadora", undefined]])
      expect([title, forbiddenCloudApp(app, title)]).toEqual([title, false]);
    for (const keys of ["win", "win+s", "ctrl+meta+x", "command", "ctrl+escape", "ctrl+alt+escape", " Ctrl + Esc "]) expect(forbiddenCloudKeys(keys)).toBe(true);
    for (const keys of ["ctrl+s", "return", "alt+f", "escape"]) expect(forbiddenCloudKeys(keys)).toBe(false);
  });

  it("checks the live window again before acting, without changing local Micos", async () => {
    const signal = new AbortController().signal;
    const bytes = new TextEncoder().encode("b");
    let open = [{ id: "w-1", app_name: "chrome.exe", title: "Correo" }];
    const exec = vi.fn<AppControlExec>(async (_file, argv) => JSON.stringify(argv[0] === "list-windows" ? { ok: true, data: open }
      : argv[0] === "snapshot" ? { ok: true, data: { app: "chrome.exe", snapshot_id: "s34h3jfj94wwtx", tree: {} } }
      : { ok: true, data: { disposition: { delivery: "delivered_verified" }, details: {} } }));
    const instance = new AppControlRunner({ binary: "b", stateDir: "s", sha256: createHash("sha256").update(bytes).digest("hex"), exec, readBinary: async () => bytes });
    const click = { op: "act", ref: REF, action: "click" } as const;
    const clicks = () => exec.mock.calls.filter(([, argv]) => argv[0] === "click").length;
    await instance.run({ op: "snapshot", windowId: "w-1" }, signal, forbiddenCloudApp);
    expect(await instance.run(click, signal, forbiddenCloudApp)).toMatchObject({ ok: true });
    open = [{ id: "w-1", app_name: "chrome.exe", title: "Mycellios - Google Chrome" }];
    expect(await instance.run(click, signal, forbiddenCloudApp)).toMatchObject({ code: "APP_NOT_ALLOWED" });
    expect(await instance.run({ op: "windows" }, signal, forbiddenCloudApp)).toMatchObject({ data: [] });
    expect(await instance.restore("w-1", signal, forbiddenCloudApp)).toMatchObject({ code: "APP_NOT_ALLOWED" });
    open = [];
    expect(await instance.run(click, signal, forbiddenCloudApp)).toMatchObject({ code: "WINDOW_NOT_FOUND" });
    expect(clicks()).toBe(1);
    const calls = exec.mock.calls.length;
    expect(await instance.run(click, signal)).toMatchObject({ ok: true });
    expect(exec.mock.calls.length).toBe(calls + 1);
  });

  it("passes a dashed option as a value, never as a CLI flag", () => {
    expect(appControlInvocation({ op: "act", ref: REF, action: "select", text: "--help" }).argv).toEqual(["select", REF, "--", "--help"]);
    expect(appControlInvocation({ op: "act", ref: REF, action: "select", text: "Rojo" }).argv).toEqual(["select", REF, "Rojo"]);
  });
});

describe("app control pin", () => {
  it("matches the digest of the locked agent-desktop package", async () => {
    const { readFile } = await import("node:fs/promises");
    const { APP_CONTROL_BINARIES } = await import("./app-control-runner.js");
    const pin = APP_CONTROL_BINARIES["win32-x64"]!;
    const sidecar = path.resolve(import.meta.dirname, "../../../node_modules/agent-desktop/bin", `${pin.file}.sha256`);
    expect((await readFile(sidecar, "utf8")).trim().split(/\s+/)[0]).toBe(pin.sha256);
  });
});

describe("offline simulated PC", () => {
  const scope = { id: "turn", userId: "owner", botId: "bot", spaceId: "space", threadId: "main" };
  const signal = new AbortController().signal;
  const snapshot = { op: "snapshot", windowId: "w-1" } as const;
  function proposal(pc: SimulatedPc) {
    const result = pc.execute(scope, snapshot, signal);
    if (!result.ok) throw new Error(result.code);
    return {
      op: "act",
      ref: (result.data as { ref: string }).ref,
      action: "set_value",
      text: "Cambio",
    } as const;
  }

  it("requires device confirmation and one current ref, then reads back exactly one edit", () => {
    const pc = new SimulatedPc(scope);
    const other = { ...scope, userId: "visitor" };
    expect(pc.confirm(other)).toBe(false);
    for (const ttl of [0, -1, Number.NaN, 300_001]) expect(pc.confirm(scope, ttl)).toBe(false);
    expect(pc.execute(scope, snapshot, signal)).toMatchObject({ ok: false, code: "pending" });
    pc.confirm(scope);
    expect(pc.execute(other, snapshot, signal)).toMatchObject({ ok: false, code: "wrong_scope" });
    expect(pc.execute({ ...scope, id: "another-turn" }, snapshot, signal)).toMatchObject({
      ok: false,
      code: "wrong_turn",
    });
    const old = proposal(pc);
    const edit = proposal(pc);
    expect(pc.execute(scope, old, signal)).toMatchObject({ code: "stale_ref" });
    expect(pc.execute(scope, edit, AbortSignal.abort())).toMatchObject({ code: "aborted" });
    expect(pc.execute(scope, { ...edit, action: "click" }, signal)).toMatchObject({ ok: false });
    expect(pc.execute(scope, { ...edit, text: "é".repeat(8193) }, signal)).toMatchObject({
      ok: false,
    });
    expect(pc.execute(scope, edit, signal)).toMatchObject({
      simulated: true,
      ok: true,
      confirmed: true,
    });
    expect(pc.execute(scope, edit, signal)).toMatchObject({ code: "stale_ref" });
    expect(pc.readDocument()).toEqual({ text: "Cambio", version: 2 });
  });

  it.each(["stop", "revoke", "disconnect", "expiry"] as const)(
    "invalidates approval on %s",
    (reason) => {
      let now = 0;
      const pc = new SimulatedPc(scope, () => now);
      pc.confirm(scope, 5);
      const edit = proposal(pc);
      if (reason === "expiry") now = 5;
      else pc[reason]();
      expect(pc.execute(scope, edit, signal)).toMatchObject({ ok: false });
      if (reason === "disconnect") {
        expect(pc.confirm(scope)).toBe(false);
        pc.reconnect();
        expect(pc.execute(scope, snapshot, signal)).toMatchObject({ code: "pending" });
      }
      expect(pc.confirm(scope)).toBe(true);
      expect(pc.execute(scope, edit, signal)).toMatchObject({ code: "stale_ref" });
      expect(pc.readDocument()).toEqual({
        text: "Reunión de equipo · jueves a las 09:00",
        version: 1,
      });
    },
  );
});
