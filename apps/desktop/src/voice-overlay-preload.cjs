const { contextBridge, ipcRenderer } = require("electron");
// The floating voice pill only mirrors the conversation, sends three actions back and
// asks to be moved; the main process reads the pointer position itself.
contextBridge.exposeInMainWorld("voiceOverlay", {
  onState: listener => { ipcRenderer.on("voiceOverlay.state", (_event, value) => listener(value)); },
  action: name => { if (name === "mute" || name === "end" || name === "open") ipcRenderer.send("voiceOverlay.action", name); },
  drag: phase => { if (phase === "start" || phase === "move" || phase === "end") ipcRenderer.send("voiceOverlay.drag", phase); },
});
