import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import type { AgentRuntime } from "@mycellios/adapter-kit";
import type { DesktopPasswordManagerState } from "@mycellios/contracts";
import { startHostComputerServer } from "@mycellios/adapters/host-computer-server";
import { parseCommandSandboxSettings } from "@mycellios/adapters/command-sandbox";
import {
  type BitwardenUnlockRequest,
  PasswordManagerHost,
  type PasswordUseApproval,
} from "@mycellios/adapters/password-manager-host";
import type { T3CodeHandler } from "@mycellios/adapters/t3-code";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";
import { desktopExceptionFields, recordDesktopDiagnostic } from "./diagnostics.js";

/** Remember the account and server, independently of sessions, Spaces and host credentials. */
export function computerConsentScope(serverUrl: string, identity: { userId: string }) {
  const server = new URL(serverUrl);
  if (!["https:", "http:"].includes(server.protocol) || !identity.userId || identity.userId.length > 256)
    throw new Error("Invalid computer consent account");
  return createHash("sha256")
    .update(JSON.stringify([server.origin, server.pathname.replace(/\/+$/, ""), identity.userId]))
    .digest("hex");
}

/** App-private credentials and consent, never sent to a renderer or a connected remote server. */
export async function prepareHostComputer(
  userDataDir: string,
  agentRuntime?: AgentRuntime,
  listen: { hostname?: string } = {},
  /** Pinned accessibility component, when this build ships one for the platform. */
  appControlComponent?: { binary: string; sha256: string },
  /** Visible parent of new Mico folders (from the OS home in native main); absent keeps them private. */
  micoFolders?: string,
  /**
   * The native prompt for each password a Mico asks to use; absent (tests, older callers)
   * means no password tools at all.
   */
  passwordPrompts?: {
    approve: (request: PasswordUseApproval) => Promise<boolean>;
    /** The native Bitwarden unlock prompt; the session it opens stays in this process. */
    unlock?: (request: BitwardenUnlockRequest) => Promise<boolean>;
  },
  nativeScreen?: Parameters<typeof startHostComputerServer>[0]["nativeScreen"],
  /** The owner's T3 Code (the CLI or a bridge to it); absent means no T3 Code tools. */
  t3Code?: T3CodeHandler,
  renderAnimation?: Parameters<typeof startHostComputerServer>[0]["renderAnimation"],
) {
  const configFile = path.join(userDataDir, "host-computer.json");
  const consentFile = path.join(userDataDir, "host-computer-consent");
  const accountConsentFile = path.join(userDataDir, "host-computer-account-consent");
  const appControlConsentFile = path.join(userDataDir, "app-control-consent");
  // Separate opt-in for the password manager tools, bound to the host consent like app control.
  const passwordConsentFile = path.join(userDataDir, "password-manager-consent");
  // T3 Code for the Micos (specs/agent-t3-code-threads/spec.md): holds the account that turned it
  // on, so it never carries over to another account on this PC.
  const t3ConsentFile = path.join(userDataDir, "t3-code-consent");
  // Per-PC owner choice for the OS command sandbox (specs/agent-command-sandbox/spec.md).
  const commandSandboxFile = path.join(userDataDir, "command-sandbox.json");
  let storedCommandSandbox = parseCommandSandboxSettings(undefined);
  try {
    storedCommandSandbox = parseCommandSandboxSettings(JSON.parse((await readPrivateFile(commandSandboxFile, 256)) ?? "null"));
  } catch {
    /* An unreadable choice keeps the sandbox off. */
  }
  let rememberedAccount = await readPrivateFile(accountConsentFile, 128);
  const raw = await readPrivateFile(configFile, 1024);
  let token = randomBytes(32).toString("hex");
  let port = 0;
  try {
    const saved = JSON.parse(raw ?? "null");
    if (/^[a-f0-9]{64}$/.test(saved?.token)) token = saved.token;
    if (Number.isInteger(saved?.port) && saved.port >= 1024 && saved.port <= 65535)
      port = saved.port;
  } catch {
    /* Invalid local configuration is replaced. */
  }
  let server: Awaited<ReturnType<typeof startHostComputerServer>>;
  const options: Parameters<typeof startHostComputerServer>[0] = {
    root: path.join(userDataDir, "computers"),
    token,
    agentRuntime,
    ...listen,
    ...(micoFolders ? { micoFolders } : {}),
    commandSandbox: storedCommandSandbox,
    nativeScreen,
    onListenerRecovery: (event, error) =>
      recordDesktopDiagnostic(`executor_listener_${event}`, error ? desktopExceptionFields(error) : undefined),
    ...(passwordPrompts ? { passwordManager: new PasswordManagerHost(passwordPrompts) } : {}),
    ...(t3Code ? { t3Code } : {}),
    ...(renderAnimation ? { renderAnimation } : {}),
    ...(appControlComponent
      ? { appControl: { ...appControlComponent, stateDir: path.join(userDataDir, "app-control") } }
      : {}),
  };
  try {
    server = await startHostComputerServer({ ...options, port });
  } catch (error) {
    if (!error || typeof error !== "object" || !("code" in error) || !["EADDRINUSE", "EACCES"].includes(String(error.code)))
      throw error;
    // A listener on the old port may have received the old credential from a still-running backend.
    if (error.code === "EADDRINUSE") token = randomBytes(32).toString("hex");
    server = await startHostComputerServer({ ...options, token });
  }
  // Group folder ids derive from this key rather than the host token, which a busy port renews.
  const groupFolderKeyFile = path.join(userDataDir, "group-folder-key");
  let groupFolderSecret = (await readPrivateFile(groupFolderKeyFile, 128)) ?? "";
  try {
    await writePrivateFile(configFile, JSON.stringify({ token, port: server.port }));
    if (!/^[a-f0-9]{64}$/.test(groupFolderSecret)) {
      groupFolderSecret = randomBytes(32).toString("hex");
      await writePrivateFile(groupFolderKeyFile, groupFolderSecret);
    }
  } catch (error) {
    await server.close();
    throw error;
  }
  const storedConsent = await readPrivateFile(consentFile, 128);
  let allowed = storedConsent === token;
  let accountGrantAllowed = /^[a-f0-9]{64}$/.test(storedConsent ?? "");
  let active = false;
  let consentIntent = 0;
  const disabled = new Set<() => void>();
  const notifyDisabled = () => disabled.forEach(listener => listener());
  let consentWrites: Promise<void> = Promise.resolve();
  // A separate opt-in, bound to the current host consent: revoking PC access also ends it.
  let appControlOn = allowed && (await readPrivateFile(appControlConsentFile, 128)) === token;
  server.setAppControlAllowed(appControlOn);
  let passwordsOn = allowed && (await readPrivateFile(passwordConsentFile, 128)) === token;
  server.setPasswordManagerAllowed(passwordsOn);
  let t3Account = await readPrivateFile(t3ConsentFile, 128);
  const t3On = () =>
    allowed && /^[a-f0-9]{64}$/.test(rememberedAccount ?? "") && t3Account === rememberedAccount;
  server.setT3CodeAllowed(t3On());
  function setT3(value: boolean) {
    t3Account = value ? rememberedAccount : "";
    server.setT3CodeAllowed(t3On());
    const write = consentWrites.then(() => writePrivateFile(t3ConsentFile, t3Account ?? ""));
    consentWrites = write.catch(() => undefined);
    return write;
  }
  function setPasswords(value: boolean) {
    passwordsOn = value;
    server.setPasswordManagerAllowed(value);
    const write = consentWrites.then(() => writePrivateFile(passwordConsentFile, value ? token : ""));
    consentWrites = write.catch(() => undefined);
    return write;
  }
  function setAppControl(value: boolean) {
    appControlOn = value;
    server.setAppControlAllowed(value);
    const write = consentWrites.then(() => writePrivateFile(appControlConsentFile, value ? token : ""));
    consentWrites = write.catch(() => undefined);
    return write;
  }
  function persistConsent(value: string, account?: string) {
    const write = consentWrites.then(async () => {
      await writePrivateFile(consentFile, value);
      if (account !== undefined) {
        await writePrivateFile(accountConsentFile, account);
      }
    });
    consentWrites = write.catch(() => undefined);
    return write;
  }
  return {
    connection: { url: `http://host.docker.internal:${server.port}`, token },
    unavailableSignal: server.unavailableSignal,
    selectProject: server.selectProject,
    bindTaskProject: server.bindTaskProject,
    taskProject: server.taskProject,
    lockProject: server.lockProject,
    project: server.project,
    workspace: server.workspace,
    workspaceKeys: server.workspaceKeys,
    micoFolder: server.micoFolder,
    grantGroupFolder: server.grantGroupFolder,
    groupFolders: server.groupFolders,
    revokeGroupFolder: server.revokeGroupFolder,
    pruneGroupFolders: server.pruneGroupFolders,
    /** Private per-profile key for group folder ids, so they stay stable across sessions. */
    groupFolderSecret: () => groupFolderSecret,
    isEnabled: server.isEnabled,
    onDisabled(listener: () => void) { disabled.add(listener); },
    executionScope: () => server.isEnabled() && /^[a-f0-9]{64}$/.test(rememberedAccount ?? "") ? rememberedAccount! : undefined,
    hasActiveWork: server.hasActiveWork,
    prepareUpdate: server.prepareUpdate,
    cancelUpdate: server.cancelUpdate,
    hasRememberedAccess(scope: string) {
      return accountGrantAllowed && /^[a-f0-9]{64}$/.test(scope) && rememberedAccount === scope;
    },
    activate(value: boolean) {
      active = value;
      const admit = active && allowed;
      if (!admit) notifyDisabled();
      // A failed presence check must not abort a run whose command already finished.
      server.setEnabled(admit, admit || !server.hasActiveWork());
    },
    async grant(scope?: string) {
      if (scope !== undefined && !/^[a-f0-9]{64}$/.test(scope)) throw new Error("Invalid computer consent scope");
      const intent = ++consentIntent;
      // Another account's folder grants (ordinary and group) never carry over to this one.
      if (scope !== undefined && rememberedAccount && rememberedAccount !== scope) { notifyDisabled(); server.clearProjects(); }
      await persistConsent(token, scope);
      if (intent === consentIntent) {
        if (scope !== undefined) rememberedAccount = scope;
        accountGrantAllowed = true;
        allowed = true;
        server.setEnabled(active);
        server.setT3CodeAllowed(t3On());
      }
    },
    async revoke() {
      // Revoke first, even if persisting the choice fails.
      ++consentIntent;
      notifyDisabled();
      allowed = false;
      accountGrantAllowed = false;
      rememberedAccount = null;
      server.setEnabled(false);
      server.clearProjects();
      appControlOn = false;
      server.setAppControlAllowed(false);
      passwordsOn = false;
      server.setPasswordManagerAllowed(false);
      server.setT3CodeAllowed(false);
      await persistConsent("", "");
      await setAppControl(false);
      await setPasswords(false);
      await setT3(false);
    },
    acquireCloudApps: server.acquireCloudApps,
    appControl: () => ({ available: server.appControlAvailable(), enabled: appControlOn && allowed }),
    async setAppControl(value: boolean) {
      if (value && (!allowed || !server.appControlAvailable()))
        throw new Error("Allow access to this PC first.");
      await setAppControl(value);
    },
    /** Installed password manager CLIs and the owner's opt-in; unavailable behind the flag. */
    async passwordManager(): Promise<DesktopPasswordManagerState> {
      const managers = server.passwordManagers();
      const enabled = passwordsOn && allowed && managers.length > 0;
      // Each manager's state is read only while the tools are on; reading never prompts.
      const statuses = enabled ? await server.passwordManagerStatuses().catch(() => ({})) : {};
      return { available: managers.length > 0, enabled, managers, ...(enabled ? { statuses } : {}) };
    },
    /** Opens the native Bitwarden unlock prompt for the owner. */
    async unlockBitwarden() {
      if (!passwordsOn || !allowed) throw new Error("Turn on passwords from your password manager first.");
      return server.unlockBitwarden();
    },
    async setPasswordManager(value: boolean) {
      if (value && (!allowed || !server.passwordManagers().length))
        throw new Error("Allow access to this PC first.");
      await setPasswords(value);
    },
    /** The owner's T3 Code opt-in on this PC, bound to the account that turned it on. */
    t3Code: () => ({ available: server.t3CodeAvailable(), enabled: t3On() }),
    async setT3Code(value: boolean) {
      if (value && (!allowed || !rememberedAccount || !server.t3CodeAvailable()))
        throw new Error("Allow access to this PC first.");
      await setT3(value);
    },
    /** Reads the opt-in again after another process (the headless CLI) changed it. */
    async reloadT3Code() {
      t3Account = await readPrivateFile(t3ConsentFile, 128);
      server.setT3CodeAllowed(t3On());
      return t3On();
    },
    commandSandbox: server.commandSandbox,
    async setCommandSandbox(value: unknown) {
      const next = parseCommandSandboxSettings(value);
      await server.setCommandSandbox(next);
      const write = consentWrites.then(() => writePrivateFile(commandSandboxFile, JSON.stringify(next)));
      consentWrites = write.catch(() => undefined);
      await write;
      return server.commandSandbox();
    },
    close() { notifyDisabled(); return server.close(); },
  };
}
