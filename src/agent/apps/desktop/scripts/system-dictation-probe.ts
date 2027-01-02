/** Electron entry of verify-system-dictation.mjs; never part of the packaged app. */
import { spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { app, BrowserWindow, clipboard, ipcMain } from "electron";
import { LocalVoice } from "../src/local-voice.js";
import { installSystemDictation } from "../src/system-dictation-window.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
const x11 = koffi.load("libX11.so.6"),
  xtest = koffi.load("libXtst.so.6");
const display = x11.func("void *XOpenDisplay(const char *name)")(null);
const keycode = x11.func("uint8_t XKeysymToKeycode(void *display, unsigned long keysym)");
const sync = x11.func("int XSync(void *display, int discard)");
const fake = xtest.func(
  "int XTestFakeKeyEvent(void *display, unsigned int key, int down, unsigned long delay)",
);
const setFocus = x11.func(
  "int XSetInputFocus(void *display, unsigned long window, int revert, unsigned long time)",
);
const CONTROL = 0xffe3,
  ALT = 0xffe9,
  D = 0x64,
  ESCAPE = 0xff1b;
const keys = (down: boolean, ...names: number[]) => {
  for (const name of names) fake(display, keycode(display, name), down ? 1 : 0, 0);
  sync(display, 0);
};
const check = (name: string, ok: boolean, detail: unknown = "") => {
  console.log(`${ok ? "ok" : "FAILED"} - ${name}`, detail);
  if (!ok) throw new Error(name);
};
const until = async (what: string, ready: () => Promise<boolean> | boolean, ms = 25_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(50)) if (await ready()) return;
  throw new Error(`Timed out: ${what} ${JSON.stringify(await explain())}`);
};
let explain: () => Promise<unknown> = async () => "";

/** A text field in a process of its own: the "other app" the person is writing in. */
type OtherApp = {
  window: number;
  ask: (what: "text" | "empty") => Promise<string>;
  close: () => void;
};
async function openApp(): Promise<OtherApp> {
  const child = spawn(
    process.execPath,
    [app.getAppPath(), "--no-sandbox", `--user-data-dir=${app.getPath("userData")}-${++apps}`],
    {
      env: { ...process.env, DICTATION_EDITOR: "1" },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const reply = () =>
    new Promise<string>((resolve) => child.once("message", (value) => resolve(String(value))));
  const window = Number(await reply());
  return {
    window,
    ask: async (what) => {
      const answer = reply();
      child.send(what);
      return answer;
    },
    close: () => child.kill(),
  };
}
let apps = 0;
async function editorApp() {
  await app.whenReady();
  const win = new BrowserWindow({ width: 900, height: 500, x: 60, y: 60 });
  await win.loadURL(
    "data:text/html,<body><textarea autofocus style='width:90%25;height:300px;font:22px sans-serif'></textarea>",
  );
  process.on(
    "message",
    (what) =>
      void win.webContents
        .executeJavaScript(
          `(() => { const field = document.querySelector("textarea"); field.focus(); if (${JSON.stringify(what)} === "empty") field.value = ""; return field.value; })()`,
        )
        .then((value) => process.send!(value)),
  );
  process.on("disconnect", () => app.exit(0));
  process.send!(win.getNativeWindowHandle().readUInt32LE());
}

async function main() {
  await app.whenReady();
  const editor = await openApp(),
    other = await openApp();
  const focus = async (target: OtherApp) => {
    // No window manager on this display: hand over the keyboard focus as one would.
    setFocus(display, target.window, 1, 0);
    sync(display, 0);
    await wait(200);
  };
  const text = () => editor.ask("text");
  const empty = () => editor.ask("empty");
  const handlers = new Map<string, (event: unknown, value?: unknown) => Promise<unknown>>();
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    handlers.set(channel, listener as never);
    handle(channel, listener);
  };
  let saved: string | null = null;
  const voice = new LocalVoice(process.env.DICTATION_MODELS!, process.env.DICTATION_NODE!);
  const dictation = await installSystemDictation({
    allowed: () => true,
    voice,
    keepAbove: () => undefined,
    read: async () => saved,
    write: async (raw) => {
      saved = raw;
    },
  });
  const call = (name: string, value?: unknown) =>
    handlers.get(`desktop.systemDictation.${name}`)!({}, value);
  const state = (await call("update", { enabled: true })) as Record<string, unknown>;
  check(
    "shortcut registered, with hold and writing available",
    state.status === "ready" && state.hold === true && state.inserts === true,
    state,
  );
  const pill = BrowserWindow.getAllWindows()[0]!;
  const shot = async (name: string) => {
    if (process.env.DICTATION_SHOTS)
      await writeFile(
        path.join(process.env.DICTATION_SHOTS, `${name}.png`),
        (await pill.webContents.capturePage()).toPNG(),
      );
  };
  const status = () =>
    pill.webContents.executeJavaScript(
      "document.getElementById('status').textContent",
    ) as Promise<string>;
  const steps: string[] = [];
  const transcribe = voice.transcribe.bind(voice);
  voice.transcribe = async (owner, samples, model) => {
    const from = Date.now(),
      seconds = (samples as Float32Array).length / 16_000;
    try {
      const result = await transcribe(owner, samples, model);
      steps.push(`${seconds.toFixed(1)}s -> "${result.text}" in ${Date.now() - from}ms`);
      return result;
    } catch (error) {
      steps.push(`${seconds.toFixed(1)}s -> ${String(error)}`);
      throw error;
    }
  };
  for (const name of ["readText", "writeText", "read", "write"] as const) {
    const real = clipboard[name].bind(clipboard) as (...args: unknown[]) => Promise<unknown>;
    (clipboard as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => {
      const from = Date.now();
      try {
        return await real(...args);
      } finally {
        steps.push(`clipboard.${name} ${Date.now() - from}ms at ${from % 100_000}`);
      }
    };
  }
  explain = async () => ({
    steps,
    pill: await status(),
    shown: pill.isVisible(),
    clipboard: await clipboard.readText(),
  });
  await until("model check", async () => (await voice.statusFromDisk()).models!.asr.ready);
  const heard = (value: string) => /abre el chat/i.test(value);

  await clipboard.writeText("lo que había copiado");
  await focus(editor);
  await empty();
  keys(true, CONTROL, ALT, D);
  await until("pill", () => pill.isVisible());
  check("the pill does not take the focus", BrowserWindow.getFocusedWindow() === null);
  await wait(3_500);
  check("still listening while held", (await text()) === "", await status());
  await shot("held");
  keys(false, D, ALT, CONTROL);
  const released = Date.now();
  await wait(60);
  await shot("transcribing");
  await until("held dictation", async () => (await text()) !== "");
  check("held dictation written at the cursor", heard(await text()), {
    text: await text(),
    afterReleaseMs: Date.now() - released,
    released: released % 100_000,
    steps,
  });
  await wait(900);
  check("clipboard given back", (await clipboard.readText()) === "lo que había copiado");
  check("pill hidden", !pill.isVisible());

  await empty();
  keys(true, CONTROL, ALT, D);
  await wait(80);
  keys(false, D, ALT, CONTROL);
  await wait(3_500);
  await shot("tapped");
  check("a tap keeps listening", pill.isVisible(), await status());
  keys(true, CONTROL, ALT, D);
  await wait(80);
  keys(false, D, ALT, CONTROL);
  const second = Date.now();
  await until("tapped dictation", async () => (await text()) !== "");
  check("tapped dictation written", heard(await text()), {
    text: await text(),
    afterPressMs: Date.now() - second,
  });
  await wait(900);

  await empty();
  keys(true, CONTROL, ALT, D);
  await wait(80);
  keys(false, D, ALT, CONTROL);
  await wait(1_000);
  keys(true, ESCAPE);
  keys(false, ESCAPE);
  await wait(1_500);
  check("Escape writes nothing", (await text()) === "" && !pill.isVisible());

  keys(true, CONTROL, ALT, D);
  await wait(3_500);
  // Release, then change window before the text is ready.
  const original = voice.transcribe.bind(voice);
  voice.transcribe = async (...args) => {
    const result = await original(...args);
    await focus(other);
    return result;
  };
  keys(false, D, ALT, CONTROL);
  await until("copied notice", async () => heard(await clipboard.readText()));
  await wait(200);
  await shot("copied");
  check(
    "another window: copied, not written",
    (await text()) === "" && (await other.ask("text")) === "",
    await status(),
  );

  await call("update", { enabled: false });
  check("turning it off closes the recorder", pill.isDestroyed());
  await call("update", { enabled: true });
  dictation.dispose();
  await voice.stop();
  editor.close();
  other.close();
}
app.on("window-all-closed", () => undefined);
if (process.env.DICTATION_EDITOR) void editorApp();
else {
  const limit = setTimeout(() => {
    console.error("System dictation probe timed out");
    app.exit(2);
  }, 90_000);
  main().then(
    () => {
      clearTimeout(limit);
      app.exit(0);
    },
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
}
