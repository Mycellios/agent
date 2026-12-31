import {
  CLOUD_APP_CONSENT_MS,
  CLOUD_APP_TTL_MS,
  appBinding,
  sameAppBinding,
  type CloudAppBinding,
  type CloudAppController,
  type CloudAppEnd,
  type CloudAppMessage,
  type CloudAppReply,
} from "../../../packages/adapters/src/cloud-app-session.js";
import { snapshotIdOfRef } from "../../../packages/adapters/src/app-control.js";
import { forbiddenCloudKeys } from "../../../packages/adapters/src/cloud-app-policy.js";
import type { prepareHostComputer } from "./host-computer.js";

type Host = Awaited<ReturnType<typeof prepareHostComputer>>;
type Lease = NonNullable<ReturnType<Host["acquireCloudApps"]>>;
type Open = Extract<CloudAppMessage, { kind: "open" }>;
export interface CloudAppsUI {
  /** One native question for the whole session. Nothing is read or opened before it. */
  allow(request: Open, signal: AbortSignal): Promise<boolean>;
  indicate(request: Open, stop: () => void, signal: AbortSignal): Promise<{ close(): void }>;
}
export type OpenApp = (name: string, signal: AbortSignal) => Promise<CloudAppReply>;

function denied(code: string, ended?: CloudAppEnd): CloudAppReply {
  return {
    ok: false,
    code,
    error: "Desktop did not authorize this operation.",
    ...(ended ? { ended } : {}),
  };
}

/** What is typed in a protected field never leaves the PC, whatever the driver returned. */
export function withoutSecrets(data: unknown): unknown {
  if (Array.isArray(data)) return data.map(withoutSecrets);
  if (!data || typeof data !== "object") return data;
  const node = data as Record<string, unknown>;
  const secure =
    node.is_password === true || (Array.isArray(node.states) && node.states.includes("secure"));
  return Object.fromEntries(
    Object.entries(node)
      .filter(([key]) => !secure || key !== "value")
      .map(([key, value]) => [key, withoutSecrets(value)]),
  );
}

export function createCloudApps(
  host: Pick<Host, "acquireCloudApps" | "isEnabled" | "appControl">,
  ui: CloudAppsUI,
  openApp: OpenApp,
): CloudAppController {
  type Session = {
    binding: CloudAppBinding;
    lease: Lease;
    ui?: Awaited<ReturnType<CloudAppsUI["indicate"]>>;
    /** Windows read in this session. Refs from another session or a local Mico do not count. */
    snapshots: Set<string>;
    busy: boolean;
    end(reason: CloudAppEnd, notify?: boolean): void;
  };
  let session: Session | undefined;
  const available = () =>
    host.isEnabled() && host.appControl().enabled && host.appControl().available;

  async function open(m: Open, signal: AbortSignal, revoke: (reason: CloudAppEnd) => void) {
    const ttl = m.expiresAt - Date.now();
    if (session || !available() || signal.aborted || !(ttl > 0 && ttl <= CLOUD_APP_TTL_MS))
      return denied("UNAVAILABLE", "unavailable");
    const lease = host.acquireCloudApps();
    if (!lease) return denied("BUSY", "unavailable");
    const stop = () => s.end("stopped");
    const timer = setTimeout(() => s.end("expired"), ttl);
    const s: Session = {
      binding: appBinding(m),
      lease,
      snapshots: new Set(),
      busy: true,
      end(reason, notify = true) {
        if (session !== s) return;
        session = undefined;
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
        lease.release();
        s.ui?.close();
        if (notify) revoke(reason);
      },
    };
    session = s;
    signal.addEventListener("abort", stop, { once: true });
    lease.signal.addEventListener("abort", () => s.end("revoked"), { once: true });
    try {
      const answer = AbortSignal.any([lease.signal, AbortSignal.timeout(CLOUD_APP_CONSENT_MS)]);
      const allowed = await ui.allow(m, answer);
      if (session !== s) return denied("CLOSED");
      if (!allowed || answer.aborted) {
        s.end("declined", false);
        return denied("DECLINED", "declined");
      }
      const indicator = await ui.indicate(m, () => s.end("revoked"), lease.signal);
      if (session !== s) {
        indicator.close();
        return denied("CLOSED");
      }
      s.ui = indicator;
      s.busy = false;
      return { ok: true as const, confirmed: true, data: { active: true } };
    } catch {
      s.end("unavailable", false);
      return denied("UNAVAILABLE", "unavailable");
    }
  }

  return {
    available,
    async handle(m, signal, revoke) {
      if (m.kind === "open") return open(m, signal, revoke);
      const s = session;
      if (!s || !sameAppBinding(s.binding, m)) return denied("SESSION_CLOSED");
      if (m.kind === "close") {
        s.end(m.reason, false);
        return { ok: true, data: { closed: true } };
      }
      const stop = () => s.end("stopped");
      if (signal.aborted) {
        stop();
        return denied("STOPPED", "stopped");
      }
      if (s.busy || !s.ui) return denied("BUSY");
      if (!available()) {
        s.end("revoked", false);
        return denied("UNAVAILABLE", "revoked");
      }
      const { call } = m;
      const ref = call.op === "act" ? call.ref : call.op === "snapshot" ? call.root : undefined;
      if (ref && !s.snapshots.has(snapshotIdOfRef(ref)))
        return {
          ok: false,
          code: "STALE_REF",
          error: "Take a new pc_snapshot and use its refs. Nothing was done.",
          newSnapshot: true,
        };
      if (call.op === "press" && forbiddenCloudKeys(call.keys))
        return {
          ok: false,
          code: "KEYS_NOT_ALLOWED",
          error:
            "Shortcuts with the Windows key and Ctrl+Esc are not available. Nothing was done. Do not repeat them; use the window's own controls or pc_act open_app.",
          retry: "safe",
        };
      s.busy = true;
      signal.addEventListener("abort", stop, { once: true });
      try {
        const reply =
          call.op === "open"
            ? await openApp(call.app, s.lease.signal)
            : call.op === "restore"
              ? await s.lease.restore(call.windowId)
              : await s.lease.run(call);
        if (session !== s) return denied("SESSION_CLOSED");
        if (call.op !== "snapshot" || !reply.ok) return reply;
        const id = (reply.data as { snapshot_id?: unknown } | undefined)?.snapshot_id;
        if (typeof id === "string") s.snapshots.add(id);
        return { ...reply, data: withoutSecrets(reply.data) };
      } catch {
        if (session !== s) return denied("SESSION_CLOSED");
        // The driver gave no answer. The app may still have received an action.
        return {
          ok: false,
          code: "UNCERTAIN",
          error:
            "The PC did not confirm this. Read the window again and check it before continuing.",
          retry: call.op === "windows" || call.op === "snapshot" ? "safe" : "unsafe",
          newSnapshot: true,
        };
      } finally {
        signal.removeEventListener("abort", stop);
        s.busy = false;
      }
    },
  };
}
