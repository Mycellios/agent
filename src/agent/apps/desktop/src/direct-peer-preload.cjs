const { contextBridge, ipcRenderer } = require("electron");
// The hidden direct-peer window only moves opaque WebRTC data between its peers and Desktop
// main, which authenticates and parses everything (specs/direct-device-channel/spec.md).
contextBridge.exposeInMainWorld("directPeer", {
  onCommand: (listener) => {
    ipcRenderer.on("direct-peer:command", (_event, value) => listener(value));
  },
  emit: (value) => ipcRenderer.send("direct-peer:event", value),
});
