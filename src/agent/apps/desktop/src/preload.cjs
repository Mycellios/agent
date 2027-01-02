const { contextBridge, ipcRenderer } = require("electron");
let developmentIdentity;
try {
  const arg=process.argv.find(value=>value.startsWith("--mycellios-development="));
  const value=arg?JSON.parse(decodeURIComponent(arg.slice("--mycellios-development=".length))):null;
  if(value && typeof value.branch==="string" && value.branch.length<=100 && Number.isInteger(value.hue) && value.hue>=0 && value.hue<360)
    developmentIdentity={branch:value.branch,hue:value.hue};
}catch{}

const desktopBridge = {
  development: {isDevelopment: Boolean(developmentIdentity), identity:developmentIdentity, open: botId => ipcRenderer.invoke("desktop.development.open",botId), status: () => ipcRenderer.invoke("desktop.development.status"), stop: () => ipcRenderer.invoke("desktop.development.stop")},
  videoEdit: { request: input => ipcRenderer.invoke("desktop.apps.video-edit", input) },
  appsStudio: { request: input => ipcRenderer.invoke("desktop.apps.studio", input) },
  hostedApps: {
    list: () => ipcRenderer.invoke("desktop.hostedApps.list"),
    install: input => ipcRenderer.invoke("desktop.hostedApps.install", input),
    uninstall: input => ipcRenderer.invoke("desktop.hostedApps.uninstall", input),
    open: input => ipcRenderer.invoke("desktop.hostedApps.open", input),
  },
  servers: { list: () => ipcRenderer.invoke("desktop.servers.list"), manage: url => ipcRenderer.invoke("desktop.servers.manage", url), updateIdentity: (url, identity) => ipcRenderer.invoke("desktop.servers.updateIdentity", url, identity), connect: (url, name) => ipcRenderer.invoke("desktop.servers.connect", url, name) },
  platform: process.platform,
  localScripts: {
    state: () => ipcRenderer.invoke("desktop.localScripts.state"),
    configure: patch => ipcRenderer.invoke("desktop.localScripts.configure", patch),
  },
  settings: {
    fonts: () => ipcRenderer.invoke("desktop.settings.fonts"),
    logo: png => ipcRenderer.invoke("desktop.settings.logo", png),
    state: () => ipcRenderer.invoke("desktop.settings.state"),
    update: patch => ipcRenderer.invoke("desktop.settings.update", patch),
  },
  companions: {
    state: () => ipcRenderer.invoke("desktop.companions.state"),
    save: value => ipcRenderer.invoke("desktop.companions.save", value),
    displays: () => ipcRenderer.invoke("desktop.companions.displays"),
    publish: value => ipcRenderer.invoke("desktop.companions.publish", value),
    openChat: target => ipcRenderer.invoke("desktop.companions.openChat", target),
    onQuestion: listener => {
      const handler = (_event, request) => listener(request);
      ipcRenderer.on("desktop.companions.question", handler);
      return () => ipcRenderer.off("desktop.companions.question", handler);
    },
    questionResult: result => ipcRenderer.invoke("desktop.companions.questionResult", result),
    onSelect: listener => {
      const handler = (_event, target) => listener(target);
      ipcRenderer.on("desktop.companions.select", handler);
      return () => ipcRenderer.off("desktop.companions.select", handler);
    },
  },
  voiceOverlay: {
    update: state => ipcRenderer.invoke("desktop.voiceOverlay.update", state),
    onAction: listener => {
      const handler = (_event, action) => { if (action === "mute" || action === "end" || action === "open") listener(action); };
      ipcRenderer.on("desktop.voiceOverlay.action", handler);
      return () => ipcRenderer.off("desktop.voiceOverlay.action", handler);
    },
  },
  ...(process.argv.includes("--mycellios-meet") ? {
    meeting: input => ipcRenderer.invoke("desktop.meeting", input),
  } : {}),
  localVoice: {
    status: () => ipcRenderer.invoke("desktop.localVoice.status"),
    prepare: () => ipcRenderer.invoke("desktop.localVoice.prepare"),
    prepareModel: kind => ipcRenderer.invoke("desktop.localVoice.prepareModel", kind),
    removeModel: kind => ipcRenderer.invoke("desktop.localVoice.removeModel", kind),
    transcribe: (samples, options) => options === undefined
      ? ipcRenderer.invoke("desktop.localVoice.transcribe", samples)
      : ipcRenderer.invoke("desktop.localVoice.transcribe", samples, options),
    speak: input => ipcRenderer.invoke("desktop.localVoice.speak", input),
    stop: () => ipcRenderer.invoke("desktop.localVoice.stop"),
  },
  systemDictation: {
    state: () => ipcRenderer.invoke("desktop.systemDictation.state"),
    update: patch => ipcRenderer.invoke("desktop.systemDictation.update", patch),
    capture: on => ipcRenderer.invoke("desktop.systemDictation.capture", on),
  },
  localModels: {
    status: () => ipcRenderer.invoke("desktop.localModels.status"),
    inspect: () => ipcRenderer.invoke("desktop.localModels.inspect"),
    install: modelId => ipcRenderer.invoke("desktop.localModels.install", modelId),
    cancel: () => ipcRenderer.invoke("desktop.localModels.cancel"),
    remove: modelId => ipcRenderer.invoke("desktop.localModels.remove", modelId),
    unload: () => ipcRenderer.invoke("desktop.localModels.unload"),
    warm: modelId => ipcRenderer.invoke("desktop.localModels.warm", modelId),
  },
  // Private Micos (specs/private-mico/spec.md): main answers only the owned main frame.
  privateMicos: {
    status: () => ipcRenderer.invoke("desktop.privateMicos.status"),
    list: () => ipcRenderer.invoke("desktop.privateMicos.list"),
    create: input => ipcRenderer.invoke("desktop.privateMicos.create", input),
    update: input => ipcRenderer.invoke("desktop.privateMicos.update", input),
    remove: id => ipcRenderer.invoke("desktop.privateMicos.remove", id),
    conversations: micoId => ipcRenderer.invoke("desktop.privateMicos.conversations", micoId),
    createConversation: micoId => ipcRenderer.invoke("desktop.privateMicos.createConversation", micoId),
    messages: input => ipcRenderer.invoke("desktop.privateMicos.messages", input),
    send: input => ipcRenderer.invoke("desktop.privateMicos.send", input),
    attach: conversationId => ipcRenderer.invoke("desktop.privateMicos.attach", conversationId),
    stop: conversationId => ipcRenderer.invoke("desktop.privateMicos.stop", conversationId),
    notes: micoId => ipcRenderer.invoke("desktop.privateMicos.notes", micoId),
    saveNote: input => ipcRenderer.invoke("desktop.privateMicos.saveNote", input),
    removeNote: input => ipcRenderer.invoke("desktop.privateMicos.removeNote", input),
    engines: () => ipcRenderer.invoke("desktop.privateMicos.engines"),
    setKey: input => ipcRenderer.invoke("desktop.privateMicos.setKey", input),
    removeKey: provider => ipcRenderer.invoke("desktop.privateMicos.removeKey", provider),
    setCredits: input => ipcRenderer.invoke("desktop.privateMicos.setCredits", input),
    creditModels: micoId => ipcRenderer.invoke("desktop.privateMicos.creditModels", micoId),
    mcpServers: () => ipcRenderer.invoke("desktop.privateMicos.mcpServers"),
    addMcpServer: input => ipcRenderer.invoke("desktop.privateMicos.addMcpServer", input),
    removeMcpServer: id => ipcRenderer.invoke("desktop.privateMicos.removeMcpServer", id),
    exportFile: input => ipcRenderer.invoke("desktop.privateMicos.exportFile", input),
    importFile: input => ipcRenderer.invoke("desktop.privateMicos.importFile", input),
    importFromCloud: input => ipcRenderer.invoke("desktop.privateMicos.importFromCloud", input),
    prepareCloudMove: id => ipcRenderer.invoke("desktop.privateMicos.prepareCloudMove", id),
    finishCloudMove: id => ipcRenderer.invoke("desktop.privateMicos.finishCloudMove", id),
    signedOut: () => ipcRenderer.invoke("desktop.privateMicos.signedOut"),
    onEvent: listener => {
      const handler = (_event, value) => listener(value);
      ipcRenderer.on("desktop.privateMicos.event", handler);
      return () => ipcRenderer.off("desktop.privateMicos.event", handler);
    },
  },

  nativeWindowFrame: process.platform !== "darwin",
  projectRunner: {
    state: botId => ipcRenderer.invoke("desktop.projectRunner.state", botId),
    play: request => ipcRenderer.invoke("desktop.projectRunner.play", request),
    stop: botId => ipcRenderer.invoke("desktop.projectRunner.stop", botId),
  },
  preview: {
    show: request => ipcRenderer.invoke("desktop.preview.show", request),
    layout: request => ipcRenderer.invoke("desktop.preview.layout", request),
    command: request => ipcRenderer.invoke("desktop.preview.command", request),
    close: id => ipcRenderer.invoke("desktop.preview.close", id),
    onChanged: listener => {
      const handler = (_event, state) => listener(state);
      ipcRenderer.on("desktop.preview.changed", handler);
      return () => ipcRenderer.off("desktop.preview.changed", handler);
    },
  },
  ...(process.platform === "linux" ? { turboGpu: {
    status: () => ipcRenderer.invoke("desktop.turboGpu", "status"),
    enable: () => ipcRenderer.invoke("desktop.turboGpu", "enable"),
    disable: () => ipcRenderer.invoke("desktop.turboGpu", "disable"),
    measure: () => ipcRenderer.invoke("desktop.turboGpu", "measure"),
  } } : {}),
  // The Microsoft Store package cannot install the contribution Windows service;
  // without the runtime bridge the web app keeps only browser contribution.
  ...(process.argv.includes("--mycellios-store") ? {} : { runtime: {
    status: () => ipcRenderer.invoke("desktop.runtime.status"),
    identify: () => ipcRenderer.invoke("desktop.runtime.identify"),
    upgrade: () => ipcRenderer.invoke("desktop.runtime.upgrade"),
    enroll: (bundle) => ipcRenderer.invoke("desktop.runtime.enroll", bundle),
    repair: (bundle) => ipcRenderer.invoke("desktop.runtime.repair", bundle),
  } }),
  badge: {
    set: (count) => ipcRenderer.invoke("desktop.badge.set", count),
  },
  notifications: {
    clear: () => ipcRenderer.invoke("desktop.notifications.clear"),
    status: () => ipcRenderer.invoke("desktop.notifications.status"),
    show: input => ipcRenderer.invoke("desktop.notifications.show", input),
    openSettings: () => ipcRenderer.invoke("desktop.notifications.settings"),
    onOpen: listener => {
      const handler = (_event, url) => listener(url);
      ipcRenderer.on("desktop.notifications.open", handler);
      return () => ipcRenderer.off("desktop.notifications.open", handler);
    },
  },
  computer: {
    ade: request => ipcRenderer.invoke("desktop.computer.ade", request),
    prepareTask: request => ipcRenderer.invoke("desktop.computer.prepareTask", request),
    managesHostChoice: true,
    requestAccess: () => ipcRenderer.invoke("desktop.computer.requestAccess"),
    revokeAccess: () => ipcRenderer.invoke("desktop.computer.revokeAccess"),
    // `{ move: true }` makes this PC the Mico's home; nothing else crosses the bridge.
    connect: (botId, options) => options && options.move === true
      ? ipcRenderer.invoke("desktop.computer.connect", botId, { move: true })
      : ipcRenderer.invoke("desktop.computer.connect", botId),
    connected: (botId) => ipcRenderer.invoke("desktop.computer.connected", botId),
    chooseProject: (botId) => ipcRenderer.invoke("desktop.computer.chooseProject", botId),
    project: (botId) => ipcRenderer.invoke("desktop.computer.project", botId),
    micoFolder: (botId) => ipcRenderer.invoke("desktop.computer.micoFolder", botId),
    openMicoFolder: (botId) => ipcRenderer.invoke("desktop.computer.openMicoFolder", botId),
    projectAvailable: () => ipcRenderer.invoke("desktop.computer.projectAvailable"),
    chooseGroupFolder: (groupId, folderId) => ipcRenderer.invoke("desktop.computer.chooseGroupFolder", groupId, folderId),
    groupFolders: (groupId) => ipcRenderer.invoke("desktop.computer.groupFolders", groupId),
    removeGroupFolder: (groupId, folderId) => ipcRenderer.invoke("desktop.computer.removeGroupFolder", groupId, folderId),
    appControl: () => ipcRenderer.invoke("desktop.computer.appControl"),
    setAppControl: (value) => ipcRenderer.invoke("desktop.computer.setAppControl", value),
    commandSandbox: () => ipcRenderer.invoke("desktop.computer.commandSandbox"),
    setCommandSandbox: (value) => ipcRenderer.invoke("desktop.computer.setCommandSandbox", value),
    t3Code: () => ipcRenderer.invoke("desktop.computer.t3Code"),
    setT3Code: (value) => ipcRenderer.invoke("desktop.computer.setT3Code", value),
    passwordManager: () => ipcRenderer.invoke("desktop.computer.passwordManager"),
    setPasswordManager: (value) => ipcRenderer.invoke("desktop.computer.setPasswordManager", value),
    passwordManagerAction: (manager) => ipcRenderer.invoke("desktop.computer.passwordManagerAction", manager),
    onConfigure: (listener) => {
      const handler = () => listener();
      ipcRenderer.on("desktop.computer.configure", handler);
      return () => ipcRenderer.off("desktop.computer.configure", handler);
    },
  },
  conversationHistory: {
    read: (scope) => ipcRenderer.invoke("desktop.conversationHistory.read", scope),
    save: (scope, recent) => ipcRenderer.invoke("desktop.conversationHistory.save", scope, recent),
    clear: () => ipcRenderer.invoke("desktop.conversationHistory.clear"),
  },
  whatsapp: {
    available: () => ipcRenderer.invoke("desktop.whatsapp.available"),
    status: () => ipcRenderer.invoke("desktop.whatsapp.status"),
    link: (input) => ipcRenderer.invoke("desktop.whatsapp.link", input),
    cancel: (sessionKey) => ipcRenderer.invoke("desktop.whatsapp.cancel", sessionKey),
    disconnect: (linkId) => ipcRenderer.invoke("desktop.whatsapp.disconnect", linkId),
    onStatus: (listener) => {
      const handler = (_event, status) => listener(status);
      ipcRenderer.on("desktop.whatsapp.status", handler);
      return () => ipcRenderer.off("desktop.whatsapp.status", handler);
    },
  },
  passkeys: {
    rpIds: () => ipcRenderer.invoke("desktop.passkeys.rpIds"),
  },
  window: {
    close: () => ipcRenderer.invoke("desktop.window.close"),
    minimize: () => ipcRenderer.invoke("desktop.window.minimize"),
    toggleMaximize: () => ipcRenderer.invoke("desktop.window.toggleMaximize"),
    state: () => ipcRenderer.invoke("desktop.window.state"),
  },
  update: {
    preferences: () => ipcRenderer.invoke("desktop.update.preferences"),
    savePreferences: patch => ipcRenderer.invoke("desktop.update.savePreferences", patch),
    restartWhenIdle: () => ipcRenderer.invoke("desktop.update.restartWhenIdle"),
    relaunchWhenIdle: () => ipcRenderer.invoke("desktop.update.relaunchWhenIdle"),
    cancelRestart: () => ipcRenderer.invoke("desktop.update.cancelRestart"),
    state: () => ipcRenderer.invoke("desktop.update.state"),
    check: () => ipcRenderer.invoke("desktop.update.check"),
    download: () => ipcRenderer.invoke("desktop.update.download"),
    install: () => ipcRenderer.invoke("desktop.update.install"),
    cancelInstall: () => ipcRenderer.invoke("desktop.update.cancelInstall"),
    forceInstall: () => ipcRenderer.invoke("desktop.update.forceInstall"),
    onPrepare: listener => {
      const handler = async (_event, nonce) => {
        if (typeof nonce !== "string" || !/^[a-f0-9]{32}$/.test(nonce)) return;
        let ready = false;
        try { ready = await listener() === true; } catch { /* Keep unsaved work open. */ }
        ipcRenderer.send("desktop.update.prepared", { nonce, ready });
      };
      ipcRenderer.on("desktop.update.prepare", handler);
      return () => ipcRenderer.off("desktop.update.prepare", handler);
    },
  },
  oauth: {
    open: (url) => ipcRenderer.invoke("desktop.oauth.open", url),
    cancel: (url) => ipcRenderer.invoke("desktop.oauth.cancel", url),
    onCallback: (listener) => {
      // The IpcRendererEvent stays in the preload: the renderer only sees the code.
      const handler = (_event, callback) => listener(callback);
      ipcRenderer.on("desktop.oauth.callback", handler);
      return () => ipcRenderer.off("desktop.oauth.callback", handler);
    },
  },
};

contextBridge.exposeInMainWorld("mycelliosDesktop", desktopBridge);
contextBridge.exposeInMainWorld("rakazoDesktop", desktopBridge);
