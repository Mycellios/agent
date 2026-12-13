const { contextBridge, ipcRenderer } = require("electron");

// The Bitwarden unlock prompt only: who asked, one submit and cancel. Nothing else is exposed.
contextBridge.exposeInMainWorld("mycelliosUnlock", {
  details: () => ipcRenderer.invoke("desktop.passwordUnlock.details"),
  submit: (masterPassword) => ipcRenderer.invoke("desktop.passwordUnlock.submit", masterPassword),
  cancel: () => ipcRenderer.invoke("desktop.passwordUnlock.cancel"),
});
