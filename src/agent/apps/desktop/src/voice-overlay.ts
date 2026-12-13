import { BrowserWindow, ipcMain, screen } from "electron";
import path from "node:path";
import { windowIcon } from "./window-icon.js";

/**
 * While a voice conversation is open and the person works in another app, a small window
 * stays above everything with the Mico, what the conversation is doing and its controls.
 * The app's own pill covers the time the app is in front. The renderer owns the
 * conversation; this window only mirrors it and sends back three actions. The person can
 * drag it anywhere; the place is kept until the app quits.
 */

export type VoiceOverlayPhase = "starting" | "listening" | "thinking" | "speaking" | "ready" | "preparing";
export type VoiceOverlayAction = "mute" | "end" | "open";
export type VoiceOverlayDrag = "start" | "move" | "end";

export type VoiceOverlayState = {
  name: string;
  color: string;
  phase: VoiceOverlayPhase;
  status: string;
  caption: string;
  muted: boolean;
  level: number;
  labels: { mute: string; unmute: string; end: string; open: string };
};

type Area = { x: number; y: number; width: number; height: number };
type Point = { x: number; y: number };

const PHASES = new Set<VoiceOverlayPhase>(["starting", "listening", "thinking", "speaking", "ready", "preparing"]);
const ACTIONS = new Set<VoiceOverlayAction>(["mute", "end", "open"]);
const DRAGS = new Set<VoiceOverlayDrag>(["start", "move", "end"]);
const WIDTH = 340;
const HEIGHT = 64;
const CAPTION_HEIGHT = 58;
export const VOICE_OVERLAY_CAPTION_CHARS = 240;

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/** Only plain bounded fields cross from the renderer; anything else clears the window. */
export function parseVoiceOverlayState(raw: unknown): VoiceOverlayState | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as Record<string, unknown>;
  const labels = value.labels && typeof value.labels === "object" ? (value.labels as Record<string, unknown>) : null;
  const name = text(value.name, 120);
  const color = typeof value.color === "string" && /^#[0-9a-f]{3,8}$/i.test(value.color) ? value.color : null;
  const phase = typeof value.phase === "string" && PHASES.has(value.phase as VoiceOverlayPhase) ? (value.phase as VoiceOverlayPhase) : null;
  const status = text(value.status, 200);
  const caption = value.caption === undefined ? "" : text(value.caption, VOICE_OVERLAY_CAPTION_CHARS);
  const level = typeof value.level === "number" && Number.isFinite(value.level) ? Math.max(0, Math.min(1, value.level)) : 0;
  const mute = text(labels?.mute, 60), unmute = text(labels?.unmute, 60), end = text(labels?.end, 60), open = text(labels?.open, 60);
  if (!name || !color || !phase || status === null || caption === null || typeof value.muted !== "boolean" || !mute || !unmute || !end || !open)
    return null;
  return { name, color, phase, status, caption: caption.trim(), muted: value.muted, level, labels: { mute, unmute, end, open } };
}

export function voiceOverlayHeight(caption: boolean) {
  return caption ? HEIGHT + CAPTION_HEIGHT : HEIGHT;
}

/**
 * Bottom centre of the work area by default, or where the person left it. The window
 * grows upwards for the caption, so its bottom edge stays put, and it never leaves the area.
 */
export function voiceOverlayBounds(area: Area, caption = false, placed?: { x: number; bottom: number } | null) {
  const width = Math.min(WIDTH, area.width);
  const height = Math.min(voiceOverlayHeight(caption), area.height);
  const x = placed ? placed.x : area.x + (area.width - width) / 2;
  const bottom = placed ? placed.bottom : area.y + area.height - 16;
  return {
    x: Math.round(Math.max(area.x, Math.min(x, area.x + area.width - width))),
    y: Math.round(Math.max(area.y, Math.min(bottom - height, area.y + area.height - height))),
    width, height,
  };
}

/** The main window is out of the person's sight: another app is in front, or it is minimized. */
export function voiceOverlayWanted(main: Pick<BrowserWindow, "isDestroyed" | "isVisible" | "isMinimized" | "isFocused"> | null) {
  return !main || main.isDestroyed() || !main.isVisible() || main.isMinimized() || !main.isFocused();
}

export function installVoiceOverlay(options: {
  mainWindow: () => BrowserWindow | null;
  allowed: (event: Electron.IpcMainInvokeEvent) => boolean;
  keepAbove?: (win: BrowserWindow) => void;
}) {
  let state: VoiceOverlayState | null = null;
  let overlay: BrowserWindow | null = null;
  let throttledOff: BrowserWindow | null = null;
  // Where the person dragged it (left edge and bottom edge), kept for this app session.
  let placed: { x: number; bottom: number } | null = null;
  let drag: { offset: Point } | null = null;
  const watched = new WeakSet<BrowserWindow>();

  const watch = (main: BrowserWindow) => {
    if (watched.has(main)) return;
    watched.add(main);
    for (const name of ["focus", "blur", "minimize", "restore", "show", "hide"] as const) main.on(name as "focus", sync);
    // A reload or a crash ends the conversation the renderer owned.
    main.webContents.on("did-start-navigation", (details) => {
      if (details.isMainFrame && !details.isSameDocument) clear();
    });
    main.webContents.on("render-process-gone", clear);
    main.on("closed", clear);
  };

  const workArea = (main: BrowserWindow | null) => {
    if (overlay && !overlay.isDestroyed() && overlay.isVisible()) return screen.getDisplayMatching(overlay.getBounds()).workArea;
    if (placed) return screen.getDisplayNearestPoint({ x: placed.x, y: placed.bottom - 1 }).workArea;
    return (main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay()).workArea;
  };

  const ensure = (main: BrowserWindow | null) => {
    if (overlay && !overlay.isDestroyed()) return overlay;
    const win = new BrowserWindow({
      ...voiceOverlayBounds(workArea(main), Boolean(state?.caption), placed),
      frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      alwaysOnTop: true, skipTaskbar: true, show: false, focusable: false, hasShadow: false,
      title: "Mycellios · Voice",
      icon: windowIcon(import.meta.dirname, path.resolve(import.meta.dirname, ".."), process.platform),
      webPreferences: {
        preload: path.join(import.meta.dirname, "voice-overlay-preload.cjs"),
        sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, "floating");
    options.keepAbove?.(win);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed() && state) win.webContents.send("voiceOverlay.state", state);
    });
    win.on("closed", () => { if (overlay === win) { overlay = null; drag = null; } });
    void win.loadFile(path.join(import.meta.dirname, "voice-overlay.html")).catch(() => { if (!win.isDestroyed()) win.destroy(); });
    overlay = win;
    return win;
  };

  // Background timers keep the microphone's end-of-speech detection on time while the
  // app sits behind another window; normal throttling returns when the conversation ends.
  const throttle = (main: BrowserWindow | null, off: boolean) => {
    if (off && main && !main.isDestroyed() && throttledOff !== main) {
      main.webContents.setBackgroundThrottling(false);
      throttledOff = main;
    } else if (!off && throttledOff) {
      if (!throttledOff.isDestroyed()) throttledOff.webContents.setBackgroundThrottling(true);
      throttledOff = null;
    }
  };

  function sync() {
    const main = options.mainWindow();
    if (!state) {
      throttle(main, false);
      drag = null;
      if (overlay && !overlay.isDestroyed()) overlay.destroy();
      overlay = null;
      return;
    }
    if (main && !main.isDestroyed()) watch(main);
    throttle(main, true);
    if (!voiceOverlayWanted(main)) {
      if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.hide();
      drag = null;
      return;
    }
    const win = ensure(main);
    if (!win.webContents.isLoading()) win.webContents.send("voiceOverlay.state", state);
    if (drag) return;
    const shown = win.isVisible();
    const current = win.getBounds();
    const anchor = shown ? { x: current.x, bottom: current.y + current.height } : placed;
    const next = voiceOverlayBounds(workArea(main), Boolean(state.caption), anchor);
    if (!shown || next.height !== current.height || next.x !== current.x || next.y !== current.y) win.setBounds(next);
    if (!shown) {
      win.showInactive();
      options.keepAbove?.(win);
    }
  }

  function clear() {
    state = null;
    sync();
  }

  ipcMain.handle("desktop.voiceOverlay.update", (event, raw: unknown) => {
    if (!options.allowed(event)) throw new Error("Not allowed");
    state = raw === null ? null : parseVoiceOverlayState(raw);
    sync();
  });

  ipcMain.on("voiceOverlay.action", (event, raw: unknown) => {
    // Only the overlay window itself can act, and only while a conversation is open.
    if (!overlay || overlay.isDestroyed() || event.sender !== overlay.webContents || !state) return;
    if (typeof raw !== "string" || !ACTIONS.has(raw as VoiceOverlayAction)) return;
    const main = options.mainWindow();
    if (!main || main.isDestroyed()) return;
    if (raw === "open") {
      if (main.isMinimized()) main.restore();
      main.show();
      main.focus();
    }
    main.webContents.send("desktop.voiceOverlay.action", raw);
  });

  // The pointer position comes from the OS, never from the page.
  ipcMain.on("voiceOverlay.drag", (event, raw: unknown) => {
    if (!overlay || overlay.isDestroyed() || event.sender !== overlay.webContents || !state) return;
    if (typeof raw !== "string" || !DRAGS.has(raw as VoiceOverlayDrag)) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = overlay.getBounds();
    if (raw === "start") { drag = { offset: { x: cursor.x - bounds.x, y: cursor.y - bounds.y } }; return; }
    if (!drag) return;
    const area = screen.getDisplayNearestPoint(cursor).workArea;
    const next = voiceOverlayBounds(area, Boolean(state.caption), { x: cursor.x - drag.offset.x, bottom: cursor.y - drag.offset.y + bounds.height });
    overlay.setBounds(next);
    if (raw === "end") {
      placed = { x: next.x, bottom: next.y + next.height };
      drag = null;
      sync();
    }
  });

  return {
    dispose() {
      state = null;
      sync();
      ipcMain.removeHandler("desktop.voiceOverlay.update");
      ipcMain.removeAllListeners("voiceOverlay.action");
      ipcMain.removeAllListeners("voiceOverlay.drag");
    },
  };
}
