import { BrowserWindow, ipcMain, screen } from "electron";
import path from "node:path";
import { DEFAULT_DESKTOP_COMPANIONS, DesktopCompanionPreferencesSchema, DesktopCompanionSnapshotSchema,
  DesktopQuestionAnswerSchema, desktopQuestionAnswerText,
  type DesktopQuestionRequest, type DesktopQuestionResult,
  type DesktopCompanionPreferences, type DesktopCompanionSnapshot } from "@mycellios/contracts";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";
import { validDesktopIcon } from "./appearance-settings.js";
import { windowIcon } from "./window-icon.js";
import { keepCompanionAbove } from "./floating-window.js";

export function companionBounds(area: { x: number; y: number; width: number; height: number }, kind: "dock" | "island", prefs: DesktopCompanionPreferences, count: number, expanded = false) {
  if (kind === "island") {
    // Four transparent pixels on each side leave a 212 x 32 detached capsule.
    const width = Math.min(area.width, Math.round((expanded ? 560 : 220) * prefs.island.width / 100));
    return { x: Math.round(area.x + (area.width - width) / 2), y: area.y + 2, width,
      height: Math.min(area.height, Math.round((expanded ? 400 : 40) * prefs.island.height / 100)) };
  }
  const horizontal = prefs.dock.edge === "bottom";
  const scale = prefs.dock.size / 100;
  const length = Math.min(horizontal ? area.width - 16 : area.height - 16, Math.max(72, Math.min(count, 8) * 58 + 38) * scale);
  const width = Math.max(1, Math.round(Math.min(Math.max(1, area.width - 8), horizontal ? length : (prefs.dock.results ? 270 : 72) * scale)));
  const height = Math.max(1, Math.round(Math.min(Math.max(1, area.height - 8), horizontal ? 72 * scale : length)));
  return { x: Math.round(prefs.dock.edge === "left" ? area.x + 4 : horizontal ? area.x + 4 + Math.max(0, area.width - width - 8) * prefs.dock.offset / 100 : area.x + area.width - width - 4),
    y: Math.round(horizontal ? area.y + area.height - height - 4 : area.y + 4 + Math.max(0, area.height - height - 8) * prefs.dock.offset / 100), width, height };
}

/** Owned, sandboxed OS windows. Only the app main frame publishes their scoped data. */
export async function installDesktopCompanions(options: {
  platform?: NodeJS.Platform;
  mainWindow?: () => BrowserWindow | null;
  profile: string; allowed: (event: Electron.IpcMainInvokeEvent) => boolean;
  reveal: (target: { scope: string; botId: string; respond?: boolean }) => void;
  requestReply?: (request: DesktopQuestionRequest) => void;
  openChat?: (target: { scope: string; botId: string }) => Promise<void>;
  scopeChanged?: (scope: string) => void;
}) {
  const nativeFocusGate = (options.platform ?? process.platform) === "win32";
  let prefs = structuredClone(DEFAULT_DESKTOP_COMPANIONS);
  let snapshot: DesktopCompanionSnapshot = { scope: "", theme: "light", agents: [] };
  let disposed = false;
  const windows = new Map<string, BrowserWindow>();
  let drag: { window: BrowserWindow; scope: string; edge: string; grab: number; offset: number } | undefined;
  let mainFingerprint = "";
  const previousResults = new Map<string, { result: string; working: boolean }>();
  const resultUntil = new Map<string, number>();
  const expanded = new Set<string>();
  const islandExpanded = new Set<string>();
  const resolved = new Set<string>();
  const replies = new Map<string, { signature: string; settled: boolean; promise: Promise<DesktopQuestionResult["outcome"]>;
    finish: (outcome: DesktopQuestionResult["outcome"]) => void }>();
  function resetQuestions() {
    drag = undefined; previousResults.clear(); resultUntil.clear();
    for (const reply of replies.values()) reply.finish("stale");
    replies.clear(); resolved.clear(); islandExpanded.clear();
  }
  const companionWindow = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    [...windows].find(([, win]) => win.webContents === event.sender && event.senderFrame === event.sender.mainFrame);
  const populated = new WeakSet<BrowserWindow>();
  const ready = new WeakSet<BrowserWindow>();
  const keepAbove = (win: BrowserWindow) => {
    keepCompanionAbove(win);
  };
  const revealReady = (win: BrowserWindow) => {
    if (!win.isDestroyed() && populated.has(win) && ready.has(win)) {
      win.showInactive();
      const owned = [...windows].find(([, candidate]) => candidate === win);
      if (owned?.[0].startsWith("dock:") && !prefs.dock.autoHide) win.setIgnoreMouseEvents(false);
      // Windows can clear the native topmost flag during the first show.
      keepAbove(win);
    }
  };
  // Loading HTML is not evidence that a hidden transparent window has painted.
  // Only its own sandboxed renderer may acknowledge the first rendered frame.
  const painted = (event: Electron.IpcMainEvent) => {
    const owned = companionWindow(event);
    if (owned && !owned[1].isDestroyed()) { populated.add(owned[1]); revealReady(owned[1]); }
  };
  ipcMain.on("companion.painted", painted);

  let queue = Promise.resolve();
  const file = path.join(options.profile, "desktop-companions.json");
  try { prefs = DesktopCompanionPreferencesSchema.parse(JSON.parse(await readPrivateFile(file, 65_536) ?? "null")); } catch { /* Safe defaults. */ }
  const payload = (kind: "dock" | "island") => ({ kind, prefs, snapshot: { ...snapshot,
    questions: kind === "island" ? snapshot.questions?.filter(prompt => !resolved.has(prompt.id)) : [],
    agents: snapshot.agents.filter(agent => kind === "island" || prefs.dock.agents[agent.id] !== false)
      .map(agent => ({ ...agent, result: kind === "dock" && prefs.dock.results && !agent.working && (resultUntil.get(agent.id) ?? 0) > Date.now() ? agent.result : "" })) } });
  const windowDisplay = () => {
    const main = options.mainWindow?.();
    return main && !main.isDestroyed() ? screen.getDisplayMatching(main.getBounds()) : screen.getPrimaryDisplay();
  };
  function sync() {
    if (disposed) return;
    const visible = new Set<string>();
    const displays = screen.getAllDisplays();
    for (const kind of ["island", "dock"] as const) {
      if (!prefs[kind].shown || !snapshot.scope || !snapshot.agents.length && (kind === "dock" || !prefs.island.idle)) continue;
      if (kind === "island" && (prefs.island.scopes[snapshot.scope] ?? prefs.island.futureScopes) === false) continue;
      if (kind === "dock" && !payload(kind).snapshot.agents.length) continue;
      const main = options.mainWindow?.();
      if (kind === "dock" && prefs.dock.layer === "app" && (!main || main.isDestroyed() || !main.isVisible() || main.isMinimized() ||
        !(main.isFocused() || [...windows].some(([key, win]) => key.startsWith("dock:") && !win.isDestroyed() && win.isFocused())))) continue;
      if (kind === "island" && !prefs.island.idle && !payload(kind).snapshot.questions?.length && !snapshot.agents.some(agent => agent.working || agent.unread)) continue;
      const selected = kind === "island" && prefs.island.additionalDisplays ? displays : [kind === "dock" && typeof prefs.dock.display === "number"
        ? displays.find(display => display.id === prefs.dock.display) ?? windowDisplay() : kind === "dock" && prefs.dock.display === "window" ? windowDisplay() : screen.getPrimaryDisplay()];
      for (const display of selected) {
        const key = `${kind}:${display.id}`; visible.add(key);
        let win = windows.get(key);
        const data = payload(kind);
        const layout = kind === "dock" ? { ...prefs, dock: { ...prefs.dock, results: prefs.dock.results && data.snapshot.agents.some(agent => Boolean(agent.result)), offset: drag?.scope === snapshot.scope ? drag.offset : prefs.dock.offset } } : prefs;
        if (!win || win.isDestroyed()) {
          win = new BrowserWindow({ ...companionBounds(display.workArea, kind, layout, data.snapshot.agents.length, islandExpanded.has(key)),
            frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false,
            icon: windowIcon(import.meta.dirname, path.resolve(import.meta.dirname, ".."), process.platform),
            alwaysOnTop: true, skipTaskbar: true, show: false, focusable: !nativeFocusGate && kind !== "island", title: kind === "island" ? "Mycellios · Island" : "Mycellios · Dock",
            webPreferences: { preload: path.join(import.meta.dirname, "companion-preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
          keepAbove(win);
          if (kind === "island") win.setHasShadow(false);
          windows.set(key, win);
          const created = win;
          // A transparent companion must not reactivate itself when a renderer
          // removes a previously focused element during a background update.
          if (nativeFocusGate) win.on("blur", () => { if (!created.isDestroyed() && created.isFocusable()) created.setFocusable(false); });
          win.once("ready-to-show", () => { ready.add(created); revealReady(created); });
          win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
          win.webContents.on("will-navigate", event => event.preventDefault());
          win.webContents.once("did-finish-load", () => { if (!win!.isDestroyed()) { if (kind === "dock") win!.webContents.setZoomFactor(prefs.dock.size / 100); win!.webContents.send("companion.state", { ...payload(kind), expanded: islandExpanded.has(key), focused: win!.isFocused() }); } });
          win.on("closed", () => { if (windows.get(key) === win) windows.delete(key); });
          void win.loadFile(path.join(import.meta.dirname, "companion.html")).catch(() => { if (!win!.isDestroyed()) win!.destroy(); });
        } else {
          // Publishing chat state must not repeatedly change native placement or
          // focusability while the user is dragging the main OS window.
          if (kind === "dock") {
            if (!win.isAlwaysOnTop()) keepAbove(win);
            const zoom = prefs.dock.size / 100;
            if (win.webContents.getZoomFactor() !== zoom) win.webContents.setZoomFactor(zoom);
          }
          if (kind === "island") {
            if (!nativeFocusGate) win.setFocusable(islandExpanded.has(key));
            else if (!islandExpanded.has(key) && win.isFocusable()) win.setFocusable(false);
          }
          const bounds = companionBounds(display.workArea, kind, layout, data.snapshot.agents.length, islandExpanded.has(key));
          const current = win.getBounds();
          if (current.x !== bounds.x || current.y !== bounds.y || current.width !== bounds.width || current.height !== bounds.height) win.setBounds(bounds);
          if (kind === "dock" && !prefs.dock.autoHide) { win.setIgnoreMouseEvents(false); expanded.delete(key); }
          win.webContents.send("companion.state", { ...data, expanded: islandExpanded.has(key), focused: win.isFocused() });
        }
      }
    }
    for (const [key, win] of windows) if (!visible.has(key)) { windows.delete(key); win.destroy(); }
  }
  const check = (event: Electron.IpcMainInvokeEvent) => {
    if (disposed || !options.allowed(event)) throw new Error("Desktop companions require the main app window");
  };
  ipcMain.handle("desktop.companions.state", event => { check(event); return structuredClone(prefs); });
  ipcMain.handle("desktop.companions.displays", event => { check(event); return screen.getAllDisplays().map(display => ({ id: display.id, label: display.label || `${display.size.width} × ${display.size.height}` })); });
  ipcMain.handle("desktop.companions.save", (event, value: unknown) => {
    check(event); const requested = DesktopCompanionPreferencesSchema.parse(value);
    const save = queue.then(async () => {
      // Position is owned by the handle; an already-open settings view may be stale.
      const next = { ...requested, dock: { ...requested.dock, offset: prefs.dock.offset } };
      await writePrivateFile(file, JSON.stringify(next)); prefs = next; sync(); return structuredClone(prefs);
    });
    queue = save.then(() => undefined, () => undefined); return save;
  });
  ipcMain.handle("desktop.companions.publish", (event, value: unknown) => {
    check(event); const next = DesktopCompanionSnapshotSchema.parse(value);
    if (next.agents.some(agent => agent.avatar && !validDesktopIcon(agent.avatar))) throw new Error("Invalid companion avatar");
    if (next.questions?.some(prompt => !next.agents.some(agent => agent.id === prompt.botId))) throw new Error("Question owner is unavailable");
    if (next.scope !== snapshot.scope) resetQuestions();
    options.scopeChanged?.(next.scope);
    const ids = new Set(next.agents.map(agent => agent.id));
    for (const id of previousResults.keys()) if (!ids.has(id)) { previousResults.delete(id); resultUntil.delete(id); }
    for (const agent of next.agents) {
      const old = previousResults.get(agent.id);
      if (old && agent.result && !agent.working && (old.working || old.result !== agent.result)) resultUntil.set(agent.id, Date.now() + 8000);
      if (agent.working) resultUntil.delete(agent.id);
      previousResults.set(agent.id, { result: agent.result, working: agent.working });
    }
    snapshot = next; sync();
  });
  const expandIsland = (event: Electron.IpcMainEvent, open: unknown) => {
    const owned = companionWindow(event);
    if (!owned?.[0].startsWith("island:") || typeof open !== "boolean") return;
    open ? islandExpanded.add(owned[0]) : islandExpanded.delete(owned[0]);
    sync();
    if (open) { if (nativeFocusGate) owned[1].setFocusable(true); owned[1].focus(); }
  };
  ipcMain.on("companion.expand", expandIsland);
  const activateCompanion = (event: Electron.IpcMainEvent) => {
    if (!nativeFocusGate) return;
    const owned = companionWindow(event);
    if (!owned || owned[1].isDestroyed() || owned[0].startsWith("island:") && !islandExpanded.has(owned[0])) return;
    if (!owned[1].isFocusable()) owned[1].setFocusable(true);
    owned[1].focus();
  };
  ipcMain.on("companion.activate", activateCompanion);
  const openQuestion = (event: Electron.IpcMainEvent, id: unknown) => {
    if (!companionWindow(event)?.[0].startsWith("island:") || typeof id !== "string") return;
    const prompt = snapshot.questions?.find(prompt => prompt.id === id && !resolved.has(id));
    if (!prompt) return;
    islandExpanded.clear(); sync();
    options.reveal({ scope: snapshot.scope, botId: prompt.botId, respond: true });
  };
  ipcMain.on("companion.question.open", openQuestion);
  ipcMain.handle("companion.answer", (event, value: unknown) => {
    if (!companionWindow(event)?.[0].startsWith("island:") || !options.requestReply) throw new Error("Unavailable");
    const reply = DesktopQuestionAnswerSchema.parse(value);
    if (reply.scope !== snapshot.scope) throw new Error("The account changed");
    const prompt = snapshot.questions?.find(prompt => prompt.id === reply.promptId && !resolved.has(prompt.id));
    if (!prompt) return "stale";
    desktopQuestionAnswerText(prompt, reply);
    const signature = JSON.stringify(reply);
    const previous = replies.get(reply.nonce);
    if (previous) {
      if (previous.signature !== signature) throw new Error("The answer changed");
      return previous.promise;
    }
    if (replies.size >= 64) for (const [nonce, cached] of replies) { if (cached.settled) replies.delete(nonce); }
    if ([...replies.values()].filter(reply => !reply.settled).length >= 8) throw new Error("An answer is already being processed");
    let finish!: (outcome: DesktopQuestionResult["outcome"]) => void;
    const promise = new Promise<DesktopQuestionResult["outcome"]>(resolve => {
      const timer = setTimeout(() => finish("error"), 20_000); timer.unref();
      finish = outcome => { clearTimeout(timer); const cached = replies.get(reply.nonce); if (cached) cached.settled = true; resolve(outcome); };
    });
    replies.set(reply.nonce, { signature, promise, finish, settled: false });
    try { options.requestReply({ ...reply, prompt }); } catch { finish("error"); }
    return promise;
  });
  ipcMain.handle("desktop.companions.questionResult", (event, value: unknown) => {
    check(event);
    const result = value as DesktopQuestionResult | null;
    if (!result || result.scope !== snapshot.scope || typeof result.nonce !== "string" || !["ok", "stale", "error"].includes(result.outcome)) return;
    const reply = replies.get(result.nonce);
    if (!reply) return;
    if (result.outcome === "ok" || result.outcome === "stale") {
      const original = JSON.parse(reply.signature) as { promptId: string };
      resolved.add(original.promptId); if (resolved.size > 512) resolved.delete(resolved.values().next().value!); sync();
    }
    reply.finish(result.outcome);
  });
  ipcMain.handle("desktop.companions.openChat", (event, value: unknown) => {
    check(event);
    const target = value as { scope?: unknown; botId?: unknown } | null;
    if (!target || target.scope !== snapshot.scope || typeof target.botId !== "string" ||
        !snapshot.agents.some(agent => agent.id === target.botId) || !options.openChat) {
      throw new Error("This Mico is unavailable in the current Space");
    }
    return options.openChat({ scope: snapshot.scope, botId: target.botId });
  });
  const select = (event: Electron.IpcMainEvent, id: unknown) => {
    if (![...windows.values()].some(win => win.webContents === event.sender && event.senderFrame === event.sender.mainFrame)) return;
    if (typeof id !== "string" || !snapshot.agents.some(agent => agent.id === id)) return;
    if (companionWindow(event)?.[0].startsWith("dock:") && prefs.dock.agents[id] === false) return;
    const target = { scope: snapshot.scope, botId: id };
    if (prefs.dock.chatAction === "floating" && options.openChat) {
      void options.openChat(target).catch(() => options.reveal(target));
    } else options.reveal(target);
  };
  ipcMain.on("companion.select", select);
  screen.on("display-added", sync); screen.on("display-removed", sync); screen.on("display-metrics-changed", sync);
  const moveDock = (event: Electron.IpcMainEvent, phase: unknown) => {
    const owned = companionWindow(event); if (!owned?.[0].startsWith("dock:") || !["start", "move", "end", "cancel", "previous", "next"].includes(String(phase))) return;
    const win = owned[1];
    if (phase === "previous" || phase === "next") {
      const save = queue.then(async () => {
        const next = { ...prefs, dock: { ...prefs.dock, offset: Math.max(0, Math.min(100, prefs.dock.offset + (phase === "next" ? 5 : -5))) } };
        await writePrivateFile(file, JSON.stringify(next)); prefs = next; sync();
      });
      queue = save.then(() => undefined, () => undefined);
      void save.then(() => { if (!win.isDestroyed()) win.webContents.send("companion.dock.saved", true); }, () => { if (!win.isDestroyed()) win.webContents.send("companion.dock.saved", false); });
      return;
    }
    const point = screen.getCursorScreenPoint(), bounds = win.getBounds();
    const horizontal = prefs.dock.edge === "bottom";
    if (phase === "start") { drag = { window: win, scope: snapshot.scope, edge: prefs.dock.edge, grab: horizontal ? point.x - bounds.x : point.y - bounds.y, offset: prefs.dock.offset }; return; }
    if (!drag || drag.window !== win || drag.scope !== snapshot.scope || drag.edge !== prefs.dock.edge) return;
    if (phase === "cancel") { drag = undefined; sync(); return; }
    const display = screen.getAllDisplays().find(d => `dock:${d.id}` === owned[0]) ?? windowDisplay();
    const area = display.workArea;
    const travel = Math.max(1, horizontal ? area.width - bounds.width - 8 : area.height - bounds.height - 8);
    drag.offset = Math.max(0, Math.min(100, ((horizontal ? point.x - area.x : point.y - area.y) - drag.grab - 4) / travel * 100));
    if (phase === "move") { sync(); return; }
    const completedDrag = drag, offset = drag.offset;
    const save = queue.then(async () => { const next = { ...prefs, dock: { ...prefs.dock, offset } }; await writePrivateFile(file, JSON.stringify(next)); prefs = next; if (drag === completedDrag) drag = undefined; sync(); });
    queue = save.then(() => undefined, () => { if (drag === completedDrag) drag = undefined; sync(); });
    void save.then(() => { if (!win.isDestroyed()) win.webContents.send("companion.dock.saved", true); }, () => { if (!win.isDestroyed()) win.webContents.send("companion.dock.saved", false); });
  };
  ipcMain.on("companion.dock.drag", moveDock);
  // Hidden transparent parts must not steal clicks from the application underneath.
  const hoverTimer = setInterval(() => {
    let expired = false; for (const [id, until] of resultUntil) if (until <= Date.now()) { resultUntil.delete(id); expired = true; }
    if (expired) sync();
    if (prefs.dock.shown && (prefs.dock.layer === "app" || prefs.dock.display === "window" || typeof prefs.dock.display === "number")) {
      const main = options.mainWindow?.();
      // The dock follows a display, not each intermediate pixel of a native drag.
      const fingerprint = JSON.stringify(main && !main.isDestroyed() ? [windowDisplay().id, main.isVisible(), main.isMinimized(), main.isFocused(), [...windows].some(([key, win]) => key.startsWith("dock:") && !win.isDestroyed() && win.isFocused())] : null);
      if (fingerprint !== mainFingerprint) { mainFingerprint = fingerprint; sync(); }
    }
    if (!prefs.dock.autoHide || !prefs.dock.shown) return;
    const point = screen.getCursorScreenPoint();
    for (const [key, win] of windows) {
      if (!key.startsWith("dock:") || win.isDestroyed()) continue;
      const b = win.getBounds();
      const inside = point.x >= b.x && point.x < b.x + b.width && point.y >= b.y && point.y < b.y + b.height;
      const atEdge = prefs.dock.edge === "left" ? point.x < b.x + 20 : prefs.dock.edge === "right" ? point.x > b.x + b.width - 20 : point.y > b.y + b.height - 20;
      const shown = inside && (expanded.has(key) || atEdge);
      win.setIgnoreMouseEvents(!shown, { forward: true });
      if (shown !== expanded.has(key)) {
        if (shown) expanded.add(key); else expanded.delete(key);
        win.webContents.send("companion.hover", shown);
      }
    }
  }, 120);
  hoverTimer.unref();
  return { clear: () => {
      if (disposed) return;
      resetQuestions(); options.scopeChanged?.(""); snapshot = { scope: "", theme: "light", agents: [] }; sync();
    },
    dispose: () => {
      if (disposed) return;
      // Renderer messages and saves already in flight must never recreate windows during quit.
      disposed = true;
      clearInterval(hoverTimer);
      screen.off("display-added", sync); screen.off("display-removed", sync); screen.off("display-metrics-changed", sync);
      ipcMain.removeListener("companion.select", select); ipcMain.removeListener("companion.dock.drag", moveDock);
      ipcMain.removeListener("companion.expand", expandIsland);
      ipcMain.removeListener("companion.activate", activateCompanion);
      ipcMain.removeListener("companion.painted", painted);
      ipcMain.removeListener("companion.question.open", openQuestion);
      for (const action of ["state", "displays", "save", "publish", "questionResult", "openChat"]) {
        ipcMain.removeHandler(`desktop.companions.${action}`);
      }
      ipcMain.removeHandler("companion.answer");
      resetQuestions();
      for (const win of windows.values()) if (!win.isDestroyed()) win.destroy();
      windows.clear();
    } };
}
