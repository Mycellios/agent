const { contextBridge, ipcRenderer } = require("electron");
const spaceArgument = process.argv.find(value => value.startsWith("--mycellios-quick-ask-space="))?.split("=")[1];
const spaceId = spaceArgument && /^[a-zA-Z0-9_-]{1,160}$/.test(spaceArgument) ? spaceArgument : undefined;

// The quick ask prompt can only close itself and name the Mico it asked.
const desktopBridge = {
  platform: process.platform,
  nativeWindowFrame: true,
  quickAsk: {
    shortcut: "CommandOrControl+Shift+Space",
    ...(spaceId ? { spaceId } : {}),
    close: () => ipcRenderer.invoke("desktop.quickAsk.close"),
    sent: botId => ipcRenderer.invoke("desktop.quickAsk.sent", botId),
  },
};

contextBridge.exposeInMainWorld("mycelliosDesktop", desktopBridge);
