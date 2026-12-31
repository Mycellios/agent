import path from "node:path";
import {
  app,
  BrowserWindow,
  ClipboardItem,
  clipboard,
  globalShortcut,
  ipcMain,
  screen,
  session,
  systemPreferences,
  webContents,
} from "electron";
import type { LocalVoice } from "./local-voice.js";
import { type DictationNotice, type DictationView, SystemDictation } from "./system-dictation.js";
import { createDictationKeyboard } from "./system-dictation-keyboard.js";
import { voiceOverlayBounds } from "./voice-overlay.js";

const PAGE = "system-dictation.html";
/** Larger clipboard content (a big image, for example) is not copied just to put it back. */
const MAX_SAVED_CLIPBOARD_BYTES = 32 * 1024 * 1024;
const MAX_SAMPLES = 16_000 * 60 * 6;
const START_TIMEOUT_MS = 15_000;
/** Stopping also converts the whole recording, up to five minutes of it. */
const STOP_TIMEOUT_MS = 60_000;

const TEXT = {
  en: {
    title: "Dictation",
    held: "Release to write",
    tapped: "Press {shortcut} to finish",
    transcribing: "Writing…",
    finish: "Finish",
    cancel: "Cancel",
    "no-speech": "No speech heard",
    copied: "Copied. Paste it where you want it",
    "no-model": "Download a dictation model in Settings",
    microphone: "The microphone is not available",
    failed: "Could not transcribe. Try again",
    busy: "Local voice is busy. Try again",
  },
  es: {
    title: "Dictado",
    held: "Suelta para escribir",
    tapped: "Pulsa {shortcut} para terminar",
    transcribing: "Escribiendo…",
    finish: "Terminar",
    cancel: "Cancelar",
    "no-speech": "No se ha oído nada",
    copied: "Copiado. Pégalo donde quieras",
    "no-model": "Descarga un modelo de dictado en Ajustes",
    microphone: "El micrófono no está disponible",
    failed: "No se pudo transcribir. Inténtalo otra vez",
    busy: "La voz local está ocupada. Inténtalo otra vez",
  },
} satisfies Record<
  string,
  Record<
    DictationNotice | "title" | "held" | "tapped" | "transcribing" | "finish" | "cancel",
    string
  >
>;

export function shortcutLabel(shortcut: string, platform: string): string {
  const names: Record<string, string> =
    platform === "darwin"
      ? { Control: "⌃", Alt: "⌥", Shift: "⇧", Command: "⌘", Super: "⌘" }
      : { Control: "Ctrl", Command: "Win", Super: platform === "win32" ? "Win" : "Super" };
  return shortcut
    .split("+")
    .map((name) => names[name] ?? name)
    .join(platform === "darwin" ? " " : "+");
}

/** What the pill shows for each step, in the computer's language. */
export function dictationPill(view: DictationView, locale: string, platform: string) {
  const text = locale.toLowerCase().startsWith("es") ? TEXT.es : TEXT.en;
  const status =
    view.phase === "notice"
      ? text[view.notice]
      : view.phase === "transcribing"
        ? text.transcribing
        : view.held
          ? text.held
          : text.tapped.replace("{shortcut}", shortcutLabel(view.shortcut, platform));
  return { phase: view.phase, title: text.title, status, finish: text.finish, cancel: text.cancel };
}

/** Copies every readable format, so restoring gives back text, rich text and images alike. */
async function saveClipboard(): Promise<() => Promise<void>> {
  try {
    const saved: Record<string, string | Blob>[] = [];
    let bytes = 0;
    for (const item of await clipboard.read()) {
      const record: Record<string, string | Blob> = {};
      for (const type of item.types) {
        const value = await item.getType(type).catch(() => null);
        if (!value || !("arrayBuffer" in value)) continue;
        bytes += value.size;
        if (bytes > MAX_SAVED_CLIPBOARD_BYTES) return async () => undefined;
        record[type] = value;
      }
      if (Object.keys(record).length) saved.push(record);
    }
    return async () => {
      if (!saved.length) {
        clipboard.clear();
        return;
      }
      await clipboard.write(saved.map((record) => new ClipboardItem(record))).catch(async () => {
        // A format this system reads but does not write: at least the text comes back.
        const text = saved.find((record) => record["text/plain"])?.["text/plain"];
        if (text) await clipboard.writeText(typeof text === "string" ? text : await text.text());
        else clipboard.clear();
      });
    };
  } catch {
    // Unreadable content is not worth losing the dictated words.
    return async () => undefined;
  }
}

/** Whether the focused element of a page takes text; frames are asked one by one. */
const EDITABLE = `(() => {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  if (!field) return false;
  if (field.isContentEditable) return true;
  if (field.tagName === "TEXTAREA") return !field.readOnly && !field.disabled;
  return field.tagName === "INPUT" && !field.readOnly && !field.disabled &&
    !/^(button|checkbox|color|file|hidden|image|radio|range|reset|submit)$/.test(field.type);
})()`;

/**
 * Simulated keys do not reliably reach this app's own windows: there it pastes directly, and
 * only into a field, so the words stay on the clipboard when none has the focus.
 */
function dictationKeyboard() {
  const keyboard = createDictationKeyboard();
  if (!keyboard) return undefined;
  return {
    ...keyboard,
    async paste() {
      const own = BrowserWindow.getFocusedWindow();
      if (!own) return keyboard.paste();
      const contents = webContents.getFocusedWebContents() ?? own.webContents;
      const editable: unknown = await (contents.focusedFrame ?? contents.mainFrame)
        .executeJavaScript(EDITABLE)
        .catch(() => false);
      if (editable !== true || contents.isDestroyed()) return false;
      // The answer took a moment; WebContents.isFocused() is false here even while the person types.
      if (BrowserWindow.getFocusedWindow() !== own) return false;
      contents.paste();
      return true;
    },
  };
}

type Pending = { resolve: (value: never) => void; reject: (error: Error) => void };

export async function installSystemDictation(options: {
  allowed: (event: Electron.IpcMainInvokeEvent) => boolean;
  voice: Pick<LocalVoice, "status" | "statusFromDisk" | "transcribe" | "stop">;
  keepAbove: (win: BrowserWindow) => void;
  read: () => Promise<string | null>;
  write: (raw: string) => Promise<void>;
}) {
  const dirname = import.meta.dirname;
  let win: BrowserWindow | null = null;
  let ready: Promise<void> = Promise.resolve();
  let view: DictationView | null = null;
  let request = 0;
  const pending = new Map<number, Pending>();

  const failPending = () => {
    for (const { reject } of pending.values()) reject(new Error("Dictation window closed"));
    pending.clear();
  };

  const ensure = () => {
    if (win && !win.isDestroyed()) return win;
    // A session of its own: no cookies, no server page and only the microphone, only for this file.
    const own = session.fromPartition("system-dictation");
    const created = new BrowserWindow({
      width: 340,
      height: 64,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      focusable: false,
      hasShadow: false,
      ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
      title: "Mycellios · Dictation",
      webPreferences: {
        preload: path.join(dirname, "system-dictation-preload.cjs"),
        session: own,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    const ours = (contents: Electron.WebContents | null) => contents === created.webContents;
    own.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(
        ours(contents) &&
          permission === "media" &&
          "mediaTypes" in details &&
          details.mediaTypes?.length === 1 &&
          details.mediaTypes[0] === "audio",
      ),
    );
    own.setPermissionCheckHandler(
      (contents, permission, _origin, details) =>
        ours(contents) && permission === "media" && details.mediaType === "audio",
    );
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    created.webContents.on("will-navigate", (event) => event.preventDefault());
    created.setAlwaysOnTop(true, "floating");
    created.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    created.webContents.on("render-process-gone", () => {
      if (!created.isDestroyed()) created.destroy();
    });
    created.on("closed", () => {
      if (win === created) {
        win = null;
        failPending();
      }
    });
    win = created;
    ready = created.loadFile(path.join(dirname, PAGE)).catch((error) => {
      if (!created.isDestroyed()) created.destroy();
      throw error;
    });
    ready.catch(() => undefined);
    return created;
  };

  const send = (channel: string, ...values: unknown[]) => {
    if (win && !win.isDestroyed()) win.webContents.send(channel, ...values);
  };
  const ask = async <T>(command: "start" | "stop"): Promise<T> => {
    ensure();
    await ready;
    const id = ++request;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => {
          pending.delete(id);
          reject(new Error("The microphone did not answer"));
        },
        command === "stop" ? STOP_TIMEOUT_MS : START_TIMEOUT_MS,
      );
      const settle =
        <V>(done: (value: V) => void) =>
        (value: V) => {
          clearTimeout(timer);
          pending.delete(id);
          done(value);
        };
      pending.set(id, { resolve: settle(resolve) as Pending["resolve"], reject: settle(reject) });
      send("systemDictation.command", command, id);
    });
  };

  const paint = () => {
    if (!view) {
      if (win && !win.isDestroyed()) win.hide();
      return;
    }
    const current = ensure();
    const shown = view;
    void ready
      .then(() => {
        if (view !== shown || current.isDestroyed()) return;
        send("systemDictation.view", dictationPill(shown, app.getLocale(), process.platform));
        if (current.isVisible()) return;
        current.setBounds(
          voiceOverlayBounds(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea),
        );
        current.showInactive();
        options.keepAbove(current);
      })
      .catch(() => undefined);
  };

  const dictation = new SystemDictation({
    platform: process.platform,
    read: options.read,
    write: options.write,
    shortcuts: globalShortcut,
    keyboard: dictationKeyboard(),
    trusted: (prompt) =>
      process.platform !== "darwin" || systemPreferences.isTrustedAccessibilityClient(prompt),
    voice: {
      status: () => options.voice.status(),
      statusFromDisk: () => options.voice.statusFromDisk(),
      transcribe: (samples, model) => options.voice.transcribe(ensure().id, samples, model),
    },
    recorder: {
      start: () => ask<void>("start"),
      stop: () => ask<Float32Array>("stop"),
      cancel: () => {
        failPending();
        send("systemDictation.command", "cancel", 0);
      },
    },
    clipboard: {
      readText: () => clipboard.readText(),
      writeText: (text) => clipboard.writeText(text),
      // An app that never hands over what it copied must not hold the words back.
      save: () =>
        Promise.race([
          saveClipboard(),
          new Promise<() => Promise<void>>((resolve) =>
            setTimeout(() => resolve(async () => undefined), 1_000),
          ),
        ]),
    },
    show: (next) => {
      view = next;
      paint();
    },
    enabled: (on) => {
      if (on) ensure();
      else if (win && !win.isDestroyed()) win.destroy();
    },
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    now: () => Date.now(),
  });

  const fromPill = (event: Electron.IpcMainEvent) =>
    win !== null && !win.isDestroyed() && event.sender === win.webContents;
  ipcMain.on("systemDictation.answer", (event, id: unknown, answer: unknown) => {
    if (!fromPill(event) || typeof id !== "number") return;
    const waiting = pending.get(id);
    if (!waiting) return;
    if (answer === true) waiting.resolve(undefined as never);
    else if (answer instanceof Float32Array && answer.length <= MAX_SAMPLES)
      waiting.resolve(answer as never);
    else waiting.reject(new Error("The microphone is not available"));
  });
  ipcMain.on("systemDictation.action", (event, action: unknown) => {
    if (!fromPill(event)) return;
    if (action === "finish") void dictation.finish();
    if (action === "cancel") dictation.cancel();
  });
  const guard = (event: Electron.IpcMainInvokeEvent) => {
    if (!options.allowed(event)) throw new Error("Dictation settings require the main app window");
  };
  ipcMain.handle("desktop.systemDictation.state", (event) => {
    guard(event);
    return dictation.state();
  });
  ipcMain.handle("desktop.systemDictation.update", (event, patch: unknown) => {
    guard(event);
    return dictation.update(patch);
  });
  ipcMain.handle("desktop.systemDictation.capture", (event, on: unknown) => {
    guard(event);
    dictation.capture(on === true);
  });

  // The hidden pill must not keep the app alive once every real window is gone.
  const watch = (_event: unknown, other: BrowserWindow) =>
    other.once("closed", () => {
      const left = BrowserWindow.getAllWindows().filter((value) => !value.isDestroyed());
      if (win && left.length === 1 && left[0] === win) win.destroy();
    });
  for (const other of BrowserWindow.getAllWindows()) watch(null, other);
  app.on("browser-window-created", watch);

  await dictation.load();
  return {
    dispose() {
      dictation.dispose();
      app.off("browser-window-created", watch);
      if (win && !win.isDestroyed()) win.destroy();
    },
  };
}
