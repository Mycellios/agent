import path from "node:path";
import { BrowserWindow, ipcMain } from "electron";
import { BitwardenUnlockPrompt, type UnlockWindow } from "./password-unlock.js";

/**
 * Creates the native Bitwarden unlock prompt: a small modal window over the app window with a
 * local page and its own preload, never the web app. Its channels answer only that window.
 */
export function createBitwardenUnlockPrompt(owner: () => BrowserWindow | null) {
  const prompt = new BitwardenUnlockPrompt(() => {
    const parent = owner();
    const usableParent = parent && !parent.isDestroyed() ? parent : undefined;
    if (usableParent?.isMinimized()) usableParent.restore();
    const win = new BrowserWindow({
      ...(usableParent ? { parent: usableParent, modal: true } : {}),
      width: 420,
      height: 280,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      autoHideMenuBar: true,
      show: false,
      title: "Unlock Bitwarden",
      webPreferences: {
        preload: path.join(import.meta.dirname, "password-unlock-preload.cjs"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    win.setMenu(null);
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.once("ready-to-show", () => {
      win.show();
      win.focus();
    });
    void win.loadFile(path.join(import.meta.dirname, "password-unlock.html"));
    const window: UnlockWindow = {
      senderId: win.webContents.id,
      close: () => win.close(),
      isDestroyed: () => win.isDestroyed(),
      onClosed: (listener) => win.once("closed", listener),
    };
    return window;
  });
  ipcMain.handle("desktop.passwordUnlock.details", (event) => prompt.details(event.sender.id) ?? null);
  ipcMain.handle("desktop.passwordUnlock.submit", (event, value: unknown) => prompt.submit(event.sender.id, value));
  ipcMain.handle("desktop.passwordUnlock.cancel", (event) => prompt.cancel(event.sender.id));
  return prompt;
}
