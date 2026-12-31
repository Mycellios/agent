import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { CloudAppController } from "../../../packages/adapters/src/cloud-app-session.js";
import type { DesktopLeaveReason } from "../../../../contracts/desktop-executor.js";
import { DesktopRelayClient } from "./desktop-relay.js";
import { readPrivateFile, writePrivateFile } from "./setup-store.js";
import { restoreUpdateBinding } from "./update-resume.js";

export function desktopInstanceId(profileId: string, installation: string): string {
  const hex = createHash("sha256")
    .update("mycellios-desktop-instance-v1\0")
    .update(profileId)
    .update("\0")
    .update(installation)
    .digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

const deviceIds = new Map<string, Promise<string>>();
const INSTANCE_ID = /^[a-f0-9]{8}-[a-f0-9]{4}-5[a-f0-9]{3}-a[a-f0-9]{3}-[a-f0-9]{12}$/;
/** Beside desktop-device-id: the instance id frozen for this profile folder. */
const INSTANCE_FILE = "desktop-instance-id";

/**
 * The instance id saved for this profile folder, or undefined when the file is missing,
 * damaged or was copied from a profile at another path (that copy gets its own id).
 */
export function savedInstanceId(stored: string | null | undefined, profile: string): string | undefined {
  if (!stored) return undefined;
  try {
    const value = JSON.parse(stored) as { v?: unknown; profile?: unknown; id?: unknown };
    return value?.v === 1 && value.profile === path.resolve(profile) &&
      typeof value.id === "string" && INSTANCE_ID.test(value.id) ? value.id : undefined;
  } catch {
    return undefined;
  }
}

export function instanceRecord(profile: string, id: string): string {
  return JSON.stringify({ v: 1, profile: path.resolve(profile), id });
}

/**
 * This installation's stable Desktop device id, shared by native connectors and the relay.
 * It is computed once from the profile file and the executable, then frozen beside them
 * (specs/desktop-mico-ownership/spec.md, home PC): moving or reinstalling the app (a macOS
 * copy run from another folder or translocated, a new install folder) keeps the id, so the
 * Micos whose home is this PC stay on it. A profile copied to another path, the only way
 * two instances run at once, still computes its own id.
 */
export function desktopDeviceId(profile: string): Promise<string> {
  const known = deviceIds.get(profile);
  if (known) return known;
  const loading = (async () => {
    const saved = savedInstanceId(await readPrivateFile(path.join(profile, INSTANCE_FILE), 1024), profile);
    if (saved) return saved;
    const file = path.join(profile, "desktop-device-id");
    const stored = await readPrivateFile(file, 128);
    const profileId =
      stored &&
      /^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(stored)
        ? stored
        : randomUUID();
    if (stored !== profileId) await writePrivateFile(file, profileId);
    const id = desktopInstanceId(profileId, `${process.execPath}\0${path.resolve(profile)}`);
    // An unwritable profile keeps the id computed as before; the next start tries again.
    await writePrivateFile(path.join(profile, INSTANCE_FILE), instanceRecord(profile, id)).catch(() => undefined);
    return id;
  })();
  deviceIds.set(profile, loading);
  loading.catch(() => deviceIds.delete(profile));
  return loading;
}

type Host = {
  hasRememberedAccess(scope: string): boolean;
  grant(scope: string): Promise<void>;
  activate(value: boolean): void;
  isEnabled(): boolean;
  unavailableSignal?: () => AbortSignal;
  /** Keys of the Mico folders on this PC; the server routes those Micos here. */
  workspaceKeys?(): string[];
};
type Context = { base: string; fetch: (url: string, init?: RequestInit) => Promise<Response> };
/** How often each Space's upcoming routines are read again (a failed read waits as long). */
export const UPCOMING_REFRESH_MS = 5 * 60_000;

/** One remembered account grant, independently authenticated transports for every member Space. */
export class AccountComputerConnection {
  private clients = new Map<string, DesktopRelayClient>();
  private scope?: string;
  private signature?: string;
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: Promise<void>;
  private stopped = true;
  private updating = false;
  private deviceId?: string;
  private defaultSpace?: string;
  private releasing?: Promise<void>;
  /** Per Space, the run times of the routines homed on this PC and when they were read. */
  private upcoming = new Map<string, { read: number; routines: number[][] }>();
  private upcomingReading?: Promise<void>;
  constructor(
    private readonly options: {
      profile: string;
      nativeVersion?: string;
      agentExecution?: 1;
      nativeScreen?: 1;
      cloudApps?: CloudAppController;
      pairedAntseed?: ConstructorParameters<typeof DesktopRelayClient>[0]["pairedAntseed"];
      awake?: () => () => void;
      /** The wake timer set for routines, null for none; absent where none can be set. */
      wakeAt?: () => number | null;
      /** Optional display name override (headless server `name` command). */
      deviceName?: () => string | undefined;
      /** Skip Better Auth cookie renewal when authenticating with a non-cookie device credential. */
      skipSessionRenew?: boolean;
      host: Host;
      localUrl: string;
      localToken: string;
      context(): Promise<Context | null>;
      consentScope(base: string, identity: { userId: string }): string;
      changed?(): void;
    },
  ) {}
  hasConsent() {
    return !!this.scope && this.options.host.hasRememberedAccess(this.scope);
  }
  connected(botId: string, spaceId: string | null) {
    const id = spaceId ?? this.defaultSpace;
    return id ? this.clients.get(id)?.connected(botId) === true : false;
  }
  online() {
    return [...this.clients.values()].some((c) => c.online());
  }
  async freezeForUpdate() { this.updating = true; await this.pending; }
  resumeBindings() { return [...this.clients.values()].flatMap(client => client.resumeBindings()); }
  /** Call after freezeForUpdate drains reconciliation, so every client seals admission immediately. */
  async beginUpdate() { await Promise.all([...this.clients.values()].map(client => client.beginUpdate())); }
  cancelUpdate() { this.updating = false; for (const client of this.clients.values()) client.cancelUpdate(); }
  busy() {
    return [...this.clients.values()].some((c) => c.busy());
  }
  /**
   * The future run times of the routines of the Micos homed on this PC, one list per routine,
   * across Spaces, as last read (specs/pc-away-work/spec.md §7). A read that fails keeps the
   * previous lists; signing out or losing consent clears them.
   */
  upcomingRoutines(now = Date.now()): number[][] {
    return [...this.upcoming]
      .flatMap(([id, entry]) => this.clients.has(id) ? entry.routines : [])
      .map(times => times.filter(time => time > now))
      .filter(times => times.length > 0);
  }
  start() {
    this.stopped = false;
    void this.refresh();
  }
  private disconnect() {
    for (const c of this.clients.values()) c.stop();
    this.clients.clear();
    this.upcoming.clear();
    this.signature = undefined;
    this.options.host.activate(false);
  }
  private async refreshUpcoming(now = Date.now()) {
    for (const id of this.upcoming.keys()) if (!this.clients.has(id)) this.upcoming.delete(id);
    await Promise.all([...this.clients].map(async ([id, client]) => {
      const known = this.upcoming.get(id);
      if (known && now - known.read < UPCOMING_REFRESH_MS) return;
      let routines: number[][] | undefined;
      try {
        routines = await client.upcoming();
      } catch {
        // Keep what was read before; try again after the same interval.
        routines = known?.routines ?? [];
      }
      if (this.clients.get(id) !== client) return;
      if (routines) this.upcoming.set(id, { read: now, routines });
      else this.upcoming.delete(id);
    }));
  }
  /**
   * Goes offline and tells the server at once, with why when it records presence (quit or
   * update); released() settles once it has been told.
   */
  stop(reason?: DesktopLeaveReason) {
    this.halt(true, reason);
  }
  released() {
    return this.releasing;
  }
  /** The operating system is suspending: tell the server while the connections stay as they are. */
  announceSleep() {
    const notices = [...this.clients.values()].map(client => client.announceSleep()).filter(Boolean);
    return notices.length ? Promise.allSettled(notices).then(() => undefined) : undefined;
  }
  private halt(release: boolean, reason?: DesktopLeaveReason) {
    this.stopped = true;
    clearTimeout(this.timer);
    if (release) {
      const notices = [...this.clients.values()].map(client => client.release(reason)).filter(Boolean);
      if (notices.length) {
        const releasing = Promise.allSettled([this.releasing, ...notices]).then(() => {
          if (this.releasing === releasing) this.releasing = undefined;
        });
        this.releasing = releasing;
      }
    }
    this.disconnect();
    this.options.changed?.();
  }
  async revoke() {
    const clients = [...this.clients.values()];
    this.scope = undefined;
    this.halt(false);
    await Promise.allSettled(clients.map((c) => c.revoke()));
  }
  /** False when the Mico stays on its home, another PC; `move` makes this PC its home. */
  async connect(botId: string, spaceId: string | null, move = false): Promise<boolean> {
    await this.refresh();
    const id = spaceId ?? this.defaultSpace;
    const client = id ? this.clients.get(id) : undefined;
    if (!client || !client.online())
      throw Error("The paired PC is disconnected. Start Mycellios Desktop on that computer.");
    return client.bind(botId, false, move);
  }
  refresh() {
    if (this.updating) return Promise.resolve();
    if (this.pending) return this.pending;
    this.pending = this.reconcile().finally(() => {
      this.pending = undefined;
      this.options.changed?.();
      if (!this.stopped) {
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.refresh(), 15_000);
        this.timer.unref();
      }
    });
    return this.pending;
  }
  private async reconcile() {
    try {
      const context = await this.options.context();
      if (!context) {
        if (this.signature || this.clients.size) this.disconnect();
        this.scope = undefined;
        return;
      }
      const saved = await readPrivateFile(
        path.join(this.options.profile, "host-computer-account-consent"),
        128,
      );
      this.scope = saved ?? undefined;
      if (!this.hasConsent()) {
        for (const c of this.clients.values()) c.stop();
        this.clients.clear();
        this.options.host.activate(false);
        return;
      }
      this.deviceId ??= await desktopDeviceId(this.options.profile);
      const transport = (spaceId?: string) => async (url: string, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (spaceId) headers.set("x-rakazo-space-id", spaceId);
        else headers.delete("x-rakazo-space-id");
        return context.fetch(url, { ...init, headers });
      };
      // Keep the native cookie renewed while the paired PC is online, without a renderer.
      if (!this.options.skipSessionRenew) {
        await context
          .fetch(`${context.base}/api/auth/get-session`, {
            credentials: "include",
            redirect: "error",
            signal: AbortSignal.timeout(10_000),
          })
          .then((response) => response.body?.cancel())
          .catch(() => undefined);
      }
      const root = new DesktopRelayClient({
        base: context.base,
        fetch: transport(),
        localUrl: this.options.localUrl,
        localToken: this.options.localToken,
        revoked: () => this.disconnect(),
      });
      const identity = await root.identity();
      const scope = this.options.consentScope(context.base, identity);
      if (scope !== saved || !this.options.host.hasRememberedAccess(scope)) {
        for (const c of this.clients.values()) c.stop();
        this.clients.clear();
        this.options.host.activate(false);
        return;
      }
      const signature = JSON.stringify([context.base, identity.userId, identity.connectionId]);
      this.defaultSpace = identity.spaceId;
      // The foreground can already have enabled the host for this verified account.
      // Revoke only when replacing an established background connection.
      if (this.signature !== undefined && this.signature !== signature) {
        for (const c of this.clients.values()) c.stop();
        this.clients.clear();
        this.options.host.activate(false);
      }
      this.signature = signature;
      if (!this.options.host.isEnabled()) await this.options.host.grant(scope);
      // Recheck the native grant after awaited identity/grant work, before publication.
      if (this.stopped || !this.options.host.hasRememberedAccess(scope)) return;
      this.options.host.activate(true);
      const spaces = await root.spaces();
      for (const [id, client] of this.clients)
        if (!spaces.includes(id)) {
          client.stop();
          this.clients.delete(id);
        }
      for (const spaceId of spaces) {
        if (this.stopped || !this.hasConsent()) break;
        let client = this.clients.get(spaceId);
        if (!client) {
          const cloudApps = this.options.cloudApps;
          const deviceKey = createHash("sha256").update(`mycellios-desktop-device-v1\n${this.deviceId}`).digest("hex");
          const authorized = () => this.signature === signature && !this.stopped && !this.updating && this.options.host.hasRememberedAccess(scope);
          client = new DesktopRelayClient({
            cloudApps: cloudApps && {
              available: () => authorized() && cloudApps.available(),
              handle: (message, signal, revoke) => {
                if (message.userId !== identity.userId || message.spaceId !== spaceId ||
                    message.deviceKey !== deviceKey || !authorized()) {
                  return Promise.resolve({ ok: false, code: "UNAVAILABLE", error: "Desktop authorization ended." });
                }
                return cloudApps.handle(message, signal, revoke);
              },
            } satisfies CloudAppController,
            base: context.base,
            fetch: transport(spaceId),
            localUrl: this.options.localUrl,
            localToken: this.options.localToken,
            executorUnavailable: this.options.host.unavailableSignal,
            deviceId: this.deviceId,
            agentExecution: this.options.agentExecution,
            nativeScreen: this.options.nativeScreen,
            pairedAntseed: this.options.pairedAntseed,
            awake: this.options.awake,
            wakeAt: this.options.wakeAt,
            deviceName: this.options.deviceName,
            workspaces: this.options.host.workspaceKeys ? () => this.options.host.workspaceKeys!() : undefined,
            restoreUpdate: this.options.nativeVersion ? identity => restoreUpdateBinding(this.options.profile, this.options.nativeVersion!, context.base, identity) : undefined,
            revoked: () => {
              this.clients.get(spaceId)?.stop();
              this.clients.delete(spaceId);
            },
          });
          this.clients.set(spaceId, client);
        }
        await client.registerAccount({
          userId: identity.userId,
          spaceId,
          connectionId: identity.connectionId,
        });
      }
      // In the background: binding a Mico never waits for this read.
      if (!this.stopped && !this.upcomingReading)
        this.upcomingReading = this.refreshUpcoming().catch(() => undefined).finally(() => { this.upcomingReading = undefined; });
    } catch {
      // Native polls independently expire on connectivity loss and abort uncertain commands.
      // A new account/session is never accepted by an existing account poll.
    }
  }
}
