import { app, dialog, globalShortcut, nativeImage, Notification, powerMonitor, powerSaveBlocker, screen, type BrowserWindow } from "electron";
import { createRequire } from "node:module";
import { NATIVE_SCREEN_JPEG_LIMIT } from "@mycellios/contracts";
import { NativeScreenSession } from "./native-screen-session.js";
import { createWindowsScreenCapture } from "./windows-screen-capture.js";
import { createWindowsScreenInput } from "./windows-screen-input.js";

const STOP_SHORTCUT = "Control+Shift+F12";

export function createWindowsSessionCheck() {
  const koffi: typeof import("koffi") = createRequire(import.meta.url)("koffi");
  const wts = koffi.load("Wtsapi32.dll");
  const query = wts.func("int __stdcall WTSQuerySessionInformationW(uintptr_t server, uint32_t session, int kind, _Out_ void **buffer, _Out_ uint32_t *size)");
  const free = wts.func("void __stdcall WTSFreeMemory(void *buffer)");
  // WTSINFOEXW's Data union starts at offset 8. Decode only its first three fields.
  const header = koffi.struct({
    level: "uint32_t", padding: "uint32_t", sessionId: "uint32_t", state: "int", flags: "long",
  });
  return () => {
    const buffer = [null], size = [0];
    // Current server and session, WTSSessionInfoEx, WTSActive and WTS_SESSIONSTATE_UNLOCK.
    if (!query(0, 0xffffffff, 25, buffer, size) || !buffer[0]) return false;
    try {
      if (size[0]! < koffi.sizeof(header)) return false;
      const result = koffi.decode(buffer[0], header);
      return result.level === 1 && result.state === 0 && result.flags === 1;
    } finally {
      free(buffer[0]);
    }
  };
}

export function windowsNativeScreenSource(input: ReturnType<typeof createWindowsScreenInput>, unlocked = createWindowsSessionCheck()) {
  const { id, bounds, scaleFactor, rotation } = screen.getPrimaryDisplay();
  const scale = Math.min(1, 1280 / bounds.width, 800 / bounds.height);
  const thumbnailSize = { width: Math.round(bounds.width * scale), height: Math.round(bounds.height * scale) };
  const capture = createWindowsScreenCapture();
  const physical = screen.dipToScreenRect(null, bounds);
  const currentDisplay = () => {
    const current = screen.getPrimaryDisplay();
    return current.id === id && current.scaleFactor === scaleFactor && current.rotation === rotation &&
      current.bounds.x === bounds.x && current.bounds.y === bounds.y &&
      current.bounds.width === bounds.width && current.bounds.height === bounds.height;
  };
  return {
    async capture() {
      if (!unlocked() || !currentDisplay()) return {};
      const pixels = capture(physical, thumbnailSize);
      if (!pixels || !currentDisplay()) return {};
      const jpeg = nativeImage.createFromBitmap(pixels, thumbnailSize).toJPEG(62).toString("base64");
      if (jpeg.length > NATIVE_SCREEN_JPEG_LIMIT) return {};
      const cursor = screen.getCursorScreenPoint();
      return { jpeg, ...(cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width &&
        cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
        ? { cursor: { x: (cursor.x - bounds.x) / bounds.width, y: (cursor.y - bounds.y) / bounds.height } }
        : {}) };
    },
    input: (event: Parameters<typeof input>[0]) => unlocked() && currentDisplay() && input(event, bounds, point => screen.dipToScreenPoint(point)),
  };
}

export function installWindowsNativeScreen(mainWindow: () => BrowserWindow | null | undefined) {
  if (process.platform !== "win32") return;
  let input: ReturnType<typeof createWindowsScreenInput>;
  let unlocked: ReturnType<typeof createWindowsSessionCheck>;
  try {
    input = createWindowsScreenInput();
    unlocked = createWindowsSessionCheck();
  } catch { return; }
  let stopped = false;
  let registered = false;
  let awake: number | undefined;
  let notice: Notification | undefined;
  const spanish = app.getLocale().toLowerCase().startsWith("es");
  const text = (en: string, es: string) => spanish ? es : en;
  const currentWindow = () => {
    const win = mainWindow();
    return win && !win.isDestroyed() ? win : undefined;
  };
  const session: NativeScreenSession = new NativeScreenSession({
    available: () => !stopped && Boolean(currentWindow()),
    interactive: unlocked,
    source: () => windowsNativeScreenSource(input, unlocked),
    async approve(mode, signal) {
      const win = currentWindow();
      if (!win || stopped || signal.aborted || !unlocked()) return false;
      if (win.isMinimized()) win.restore();
      win.show();
      const { response } = await dialog.showMessageBox(win, {
        type: "warning", title: "Mycellios", noLink: true, signal,
        message: mode === "view"
          ? text("Share your main screen with Mycellios?", "¿Compartir tu pantalla principal con Mycellios?")
          : text("Allow remote keyboard and mouse?", "¿Permitir teclado y ratón remotos?"),
        detail: text(
          "Approve only a request you just made in Mycellios. The whole main screen can be seen. Press Ctrl+Shift+F12 on this PC to stop sharing.",
          "Acepta solo si acabas de pedirlo en Mycellios. Se verá toda la pantalla principal. Pulsa Ctrl+Mayús+F12 en este PC para dejar de compartir.",
        ),
        buttons: [text("Deny", "Rechazar"), text("Allow once", "Permitir una vez")],
        defaultId: 0, cancelId: 0,
      });
      return response === 1 && unlocked();
    },
    start() {
      registered = globalShortcut.register(STOP_SHORTCUT, () => session.stop());
      if (!registered) return false;
      awake = powerSaveBlocker.start("prevent-display-sleep");
      if (Notification.isSupported()) {
        notice = new Notification({
          title: "Mycellios",
          body: text("Screen sharing is on. Press Ctrl+Shift+F12 to stop.", "Pantalla compartida. Pulsa Ctrl+Mayús+F12 para detenerla."),
        });
        notice.on("click", () => session.stop());
        notice.show();
      }
      return true;
    },
    end() {
      if (registered) globalShortcut.unregister(STOP_SHORTCUT);
      registered = false;
      if (awake !== undefined) powerSaveBlocker.stop(awake);
      awake = undefined;
      notice?.close();
      notice = undefined;
    },
  });
  const stop = () => session.stop();
  powerMonitor.on("lock-screen", stop);
  powerMonitor.on("suspend", stop);
  app.on("browser-window-created", (_event, win) => win.on("closed", () => {
    if (win === mainWindow() || !currentWindow()) stop();
  }));
  app.once("before-quit", () => { stopped = true; stop(); });
  return session;
}
