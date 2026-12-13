import type { DesktopUpdatePreferences, DesktopUpdateState } from "@mycellios/contracts";
import { recordDesktopDiagnostic } from "./diagnostics.js";

type Ports = {
  packaged: boolean; allowed: boolean;
  read(): Promise<string | null>; write(raw: string): Promise<void>;
  state(): DesktopUpdateState; download(): Promise<DesktopUpdateState>;
  install(force?: boolean): Promise<DesktopUpdateState>; cancelInstall(): Promise<DesktopUpdateState>;
  busy(): boolean; prepare(): Promise<boolean>; relaunch(): Promise<void>;
  /** Package-manager installs are explicit only; unattended installation stays off. */
  installSupported?: boolean;
  autoInstallByDefault?: boolean;
  now?: () => number;
};

type RestartWait = NonNullable<DesktopUpdateState["relaunchWaitingFor"]>;

function updateIsPreparing(state: DesktopUpdateState) {
  return state.phase === "checking" || state.phase === "available" || state.phase === "downloading";
}

function restartAwaitsDownload(state: DesktopUpdateState, intent: "update" | "relaunch") {
  return updateIsPreparing(state) && (intent === "update" || state.phase !== "available");
}

/** User-owned update choices. Every restart still requires a fresh idle and renderer check. */
export class UpdatePreferences {
  private value: DesktopUpdatePreferences;
  private writes = Promise.resolve();
  private working = false;
  private intent: "update" | "relaunch" | null = null;
  private revision = 0;
  private waiting: RestartWait | undefined;
  private lastReportedWait: RestartWait | undefined;
  private failed = false;
  private deferredVersion: string | null = null;
  private readonly installSupported: boolean;
  private automaticIntent = false;
  private automaticRestartAt: number | undefined;
  private automaticVersion: string | null = null;
  constructor(private ports: Ports) {
    this.installSupported = ports.installSupported !== false;
    this.value = { channel: ports.packaged ? "stable" : "development", supported: ports.packaged && ports.allowed,
      autoDownload: true, autoInstall: ports.packaged && ports.allowed && this.installSupported && ports.autoInstallByDefault === true };
  }
  preferences() { return { ...this.value, installSupported: this.installSupported }; }
  state(): DesktopUpdateState {
    const state = this.ports.state();
    return { ...state, canQueueUpdate: this.canQueueUpdate(state), updateQueued: this.intent === "update",
      relaunchPending: this.intent !== null, relaunchWaitingFor: this.waiting,
      relaunchError: this.failed, autoInstallEnabled: this.value.supported && this.installSupported && this.value.autoInstall,
      automaticRestartAt: this.automaticRestartAt };
  }
  private canQueueUpdate(state: DesktopUpdateState) {
    return this.value.supported && state.installAction === "restart";
  }
  async load() {
    try {
      const raw = await this.ports.read();
      const saved = raw === null ? null : JSON.parse(raw);
      if (raw !== null && (!saved || saved.schema !== 1 ||
          ["autoInstall", "autoDownload"].some(key => saved[key] !== undefined && typeof saved[key] !== "boolean")))
        throw new Error("Unreadable update preference");
      if (saved?.schema === 1) {
        if (typeof saved.autoDownload === "boolean") this.value.autoDownload = saved.autoDownload;
        if (typeof saved.autoInstall === "boolean") this.value.autoInstall = saved.autoInstall;
      }
    } catch { this.value.autoInstall = false; } // An unreadable opt-out must not turn into an automatic restart.
    if (!this.installSupported) this.value.autoInstall = false;
  }
  save(patch: unknown): Promise<DesktopUpdatePreferences> {
    const run = this.writes.then(async () => {
      if (!patch || typeof patch !== "object" || Array.isArray(patch) || Object.entries(patch).some(([key, value]) =>
        !["autoDownload", "autoInstall"].includes(key) || typeof value !== "boolean")) throw new Error("Invalid update preference");
      if (!this.value.supported) throw new Error("Updates are managed by this installation");
      const choice = patch as { autoInstall?: boolean };
      if (choice.autoInstall === true && !this.installSupported) throw new Error("This installation applies updates from the system installer");
      const next = { ...this.value, ...patch };
      await this.ports.write(JSON.stringify({ schema: 1, autoDownload: next.autoDownload, autoInstall: next.autoInstall }));
      this.value = next;
      if ("autoInstall" in patch) { this.deferredVersion = null; if (!next.autoInstall) await this.cancel(); }
      return this.preferences();
    });
    this.writes = run.then(() => undefined, () => undefined); return run;
  }
  request(kind: "update" | "relaunch") {
    const state = this.ports.state();
    recordDesktopDiagnostic("update_requested");
    if (kind === "update" && state.phase !== "ready" &&
        (!this.canQueueUpdate(state) || !updateIsPreparing(state) || !state.availableVersion)) {
      this.failed = true;
      recordDesktopDiagnostic("update_request_failed");
      return this.state();
    }
    ++this.revision; this.intent = kind; this.waiting = undefined; this.lastReportedWait = undefined; this.failed = false;
    this.automaticIntent = false; this.automaticRestartAt = undefined;
    if (restartAwaitsDownload(state, kind)) this.waitFor("update_download");
    void this.tick(); return this.state();
  }
  async forceInstall() {
    const state = this.ports.state();
    if (state.phase !== "ready" || state.supportsForceRestart !== true) return this.state();
    // Transfer ownership to the manual controller. Otherwise a queued idle
    // restart can remain pending (or retry again) after this handoff fails.
    await this.cancel();
    return this.ports.install(true);
  }
  async cancel() {
    if (this.intent || this.ports.state().installPending) recordDesktopDiagnostic("update_cancelled");
    ++this.revision; this.intent = null; this.waiting = undefined; this.failed = false;
    this.automaticIntent = false; this.automaticRestartAt = undefined;
    this.deferredVersion = this.ports.state().availableVersion;
    await this.ports.cancelInstall(); return this.state();
  }
  private waitFor(reason: RestartWait) {
    this.waiting = reason;
    this.automaticRestartAt = undefined;
    if (reason !== this.lastReportedWait) {
      this.lastReportedWait = reason;
      recordDesktopDiagnostic("update_waiting", { updateWait: reason });
    }
  }
  async tick() {
    if (this.working) return;
    this.working = true;
    let revision = this.revision;
    try {
      let state = this.ports.state();
      if (this.value.supported && state.phase === "available" && (this.value.autoDownload || this.intent === "update")) {
        if (this.intent === "update") this.waitFor("update_download");
        state = await this.ports.download();
      }
      // install() accepts a pending handoff immediately. Its helper may fail later,
      // after that request has settled. Do not silently start the same helper on
      // every tick: retain the failure until an explicit retry or a new release.
      if (!this.intent && state.phase === "ready" && !state.installPending &&
          !state.handoffComplete && state.message) {
        if (!this.failed || this.deferredVersion !== state.availableVersion) recordDesktopDiagnostic("update_request_failed");
        this.deferredVersion = state.availableVersion;
        this.failed = true;
      }
      if (!this.intent && this.value.supported && this.installSupported && this.value.autoInstall && state.phase === "ready" &&
          !state.installPending && state.availableVersion !== this.deferredVersion) {
        this.intent = "update"; this.automaticIntent = true; this.failed = false; ++this.revision;
        this.lastReportedWait = undefined;
      }
      if (!this.intent || state.installPending) return;
      revision = this.revision;
      const intent = this.intent;
      if (restartAwaitsDownload(state, intent)) {
        this.waitFor("update_download");
        return;
      }
      if (intent === "update" && state.phase !== "ready") throw new Error("Update is no longer ready");
      if (this.ports.busy()) { this.waitFor("local_work"); return; }
      this.waiting = "unsaved_work";
      const prepared = await this.ports.prepare();
      if (revision !== this.revision) return;
      if (!prepared) { this.waitFor("unsaved_work"); return; }
      if (this.ports.busy()) { this.waitFor("local_work"); return; }
      // The renderer acknowledgement can outlive the staged package it was checked for.
      const latest = this.ports.state();
      if (restartAwaitsDownload(latest, intent)) {
        this.waitFor("update_download");
        return;
      }
      if (intent === "update" && latest.phase !== "ready") throw new Error("Update is no longer ready");
      if (intent === "update" && latest.availableVersion !== state.availableVersion) {
        this.waiting = undefined;
        this.automaticRestartAt = undefined;
        return;
      }
      if (this.automaticIntent) {
        if (this.automaticVersion !== state.availableVersion) {
          this.automaticVersion = state.availableVersion; this.automaticRestartAt = undefined;
        }
        const now = (this.ports.now ?? Date.now)();
        this.automaticRestartAt ??= now + 15_000;
        this.waiting = undefined;
        if (now < this.automaticRestartAt) return;
      }
      if (intent === "update") {
        const result = await this.ports.install();
        if (revision !== this.revision) return;
        if (!result.installPending && !result.handoffComplete && updateIsPreparing(result)) {
          this.waitFor("update_download");
          return;
        }
        if (!result.installPending && !result.handoffComplete && (result.phase !== "ready" || result.message))
          throw new Error("Update handoff failed");
      } else await this.ports.relaunch();
      if (revision === this.revision) {
        recordDesktopDiagnostic("update_handoff");
        this.intent = null; this.waiting = undefined; this.automaticRestartAt = undefined; this.automaticIntent = false;
      }
    } catch {
      if (revision !== this.revision) return;
      recordDesktopDiagnostic("update_request_failed");
      this.deferredVersion = this.ports.state().availableVersion;
      this.intent = null; this.waiting = undefined; this.failed = true; this.automaticRestartAt = undefined; this.automaticIntent = false;
    }
    finally { this.working = false; }
  }
}
