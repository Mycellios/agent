const { contextBridge, ipcRenderer } = require("electron");
// The dictation pill records when told to, hands the samples back and sends two actions.
contextBridge.exposeInMainWorld("systemDictation", {
  onCommand: (listener) => {
    ipcRenderer.on("systemDictation.command", (_event, command, id) => listener(command, id));
  },
  onView: (listener) => {
    ipcRenderer.on("systemDictation.view", (_event, view) => listener(view));
  },
  answer: (id, value) => ipcRenderer.send("systemDictation.answer", id, value),
  action: (name) => {
    if (name === "finish" || name === "cancel") ipcRenderer.send("systemDictation.action", name);
  },
});
