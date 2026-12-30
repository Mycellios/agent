import { randomBytes, randomUUID } from "node:crypto";
import {
  CLOUD_APP_TEXT_LIMIT,
  CLOUD_APP_TTL_MS,
  type CloudAppBinding,
  type CloudAppController,
  type CloudAppEnd,
  type CloudAppMessage,
  type CloudAppReply,
} from "../../../packages/adapters/src/cloud-app-session.js";
import { appBinding, sameAppBinding } from "../../../packages/adapters/src/cloud-app-session.js";
import type { prepareHostComputer } from "./host-computer.js";

type Host = Awaited<ReturnType<typeof prepareHostComputer>>;
type Lease = NonNullable<ReturnType<Host["acquireCloudApps"]>>;
export type LocalWindow = Awaited<ReturnType<Lease["windows"]>>[number];
type Open = Extract<CloudAppMessage, { kind: "open" }>;
export interface CloudAppsUI {
  choose(
    request: Open,
    windows: LocalWindow[],
    signal: AbortSignal,
  ): Promise<LocalWindow | undefined>;
  indicate(
    request: Open,
    window: LocalWindow,
    stop: () => void,
    signal: AbortSignal,
  ): Promise<{
    confirm(before: string, after: string, signal: AbortSignal): Promise<boolean>;
    close(): void;
  }>;
}

function denied(code: string, ended?: CloudAppEnd): CloudAppReply {
  return {
    ok: false,
    code,
    error: "Desktop did not authorize this operation.",
    ...(ended ? { ended } : {}),
  };
}
function same(a: LocalWindow, b: LocalWindow) {
  return (
    a.id === b.id &&
    a.pid === b.pid &&
    a.app === b.app &&
    a.instance === b.instance &&
    sameTitle(a.title, b.title)
  );
}
function sameTitle(a: string, b: string) {
  // Notepad marks an unsaved edit with a single leading asterisk.
  return a.replace(/^\*/, "") === b.replace(/^\*/, "");
}
function record(input: unknown): Record<string, unknown> {
  return input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
}
function documentField(data: unknown, window: LocalWindow) {
  const d = record(data),
    owner = record(d.window),
    tree = record(d.tree);
  if (
    d.app !== window.app ||
    owner.id !== window.id ||
    typeof owner.title !== "string" ||
    !sameTitle(owner.title, window.title) ||
    d.complete !== true ||
    d.identity_unproven ||
    tree.role !== "window" ||
    typeof tree.name !== "string" ||
    !sameTitle(tree.name, window.title) ||
    !Array.isArray(tree.children) ||
    typeof d.snapshot_id !== "string" ||
    !/^[a-z0-9]{4,64}$/.test(d.snapshot_id)
  )
    return;
  // agent-desktop 1.3.1 exposes an editable UIA Document as a textfield. Passwords
  // have a "secure" state. An empty states vector is omitted from the JSON.
  const bodies: Record<string, unknown>[] = [];
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop()!;
    if (
      node.subtree_truncated ||
      node.role === "dialog" ||
      node.role === "alertdialog" ||
      (node.states !== undefined && (!Array.isArray(node.states) || node.states.includes("secure")))
    )
      return;
    if (node.role === "textfield" || node.role === "document") bodies.push(node);
    if (Array.isArray(node.children)) pending.push(...node.children.map(record));
  }
  if (bodies.length !== 1) return;
  const n = bodies[0]!,
    nativeId = record(n.native_id);
  // No fallback to the first control. A search field or a renamed document is never a target.
  if (
    nativeId.kind !== "automation_id" ||
    (nativeId.value !== "RichEditBox" && nativeId.value !== "15") ||
    (Array.isArray(n.states) &&
      n.states.some(
        (x) => !["focused", "focusable", "multiline", "enabled", "editable"].includes(x),
      )) ||
    n.is_password === true ||
    !Array.isArray(n.available_actions) ||
    !n.available_actions.includes("SetValue") ||
    typeof n.ref_id !== "string" ||
    !n.ref_id.startsWith(`@${d.snapshot_id}:`) ||
    !/^@[a-z0-9]{4,64}:e\d{1,6}$/.test(n.ref_id) ||
    typeof n.value !== "string" ||
    n.value.length > CLOUD_APP_TEXT_LIMIT
  )
    return;
  return { id: nativeId.value, native: n.ref_id, value: n.value };
}

export function createCloudApps(
  host: Pick<Host, "acquireCloudApps" | "isEnabled" | "appControl">,
  ui: CloudAppsUI,
): CloudAppController {
  type Session = {
    binding: CloudAppBinding;
    lease: Lease;
    id: string;
    selected?: LocalWindow;
    ui?: Awaited<ReturnType<CloudAppsUI["indicate"]>>;
    field?: { id: string; ref: string; native: string; value: string };
    busy: boolean;
    end(reason: CloudAppEnd, notify?: boolean): void;
  };
  let session: Session | undefined;
  const available = () =>
    host.isEnabled() && host.appControl().enabled && host.appControl().available;
  return {
    available,
    async handle(m, signal, revoke) {
      if (m.kind === "open") {
        if (
          session ||
          !available() ||
          signal.aborted ||
          !Number.isSafeInteger(m.expiresAt) ||
          m.expiresAt <= Date.now() ||
          m.expiresAt - Date.now() > CLOUD_APP_TTL_MS
        )
          return denied("UNAVAILABLE", "unavailable");
        const lease = host.acquireCloudApps();
        if (!lease) return denied("BUSY", "unavailable");
        const s: Session = {
          binding: appBinding(m),
          lease,
          id: `w-${randomBytes(8).readBigUInt64BE()}`,
          busy: true,
          end(reason, notify = true) {
            if (session !== s) return;
            session = undefined;
            clearTimeout(timer);
            signal.removeEventListener("abort", stop);
            s.field = undefined;
            lease.release();
            s.ui?.close();
            if (notify) revoke(reason);
          },
        };
        session = s;
        const stop = () => s.end("stopped");
        const timer = setTimeout(() => s.end("expired"), m.expiresAt - Date.now());
        signal.addEventListener("abort", stop, { once: true });
        lease.signal.addEventListener("abort", () => s.end("revoked"), { once: true });
        try {
          const windows = await lease.windows();
          lease.signal.throwIfAborted();
          if (!windows.length) {
            s.end("unavailable", false);
            return denied("NO_WINDOW", "unavailable");
          }
          const picked = await ui.choose(m, windows, lease.signal);
          lease.signal.throwIfAborted();
          if (!picked || !windows.includes(picked)) {
            s.end("declined", false);
            return denied("DECLINED", "declined");
          }
          // Keep an independent snapshot even if a window provider reuses its rows.
          s.selected = Object.freeze({ ...picked });
          const indicator = await ui.indicate(m, picked, () => s.end("revoked"), lease.signal);
          if (session !== s) {
            indicator.close();
            return denied("CLOSED");
          }
          s.ui = indicator;
          s.busy = false;
          return { ok: true, confirmed: true, data: { active: true } };
        } catch {
          s.end("unavailable", false);
          return denied("UNAVAILABLE", "unavailable");
        }
      }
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
      if (s.busy || !s.selected || !s.ui) return denied("BUSY");
      s.busy = true;
      signal.addEventListener("abort", stop, { once: true });
      const window = s.selected;
      const valid = async () => {
        const windows = await s.lease.windows();
        s.lease.signal.throwIfAborted();
        if (!available() || Date.now() >= m.expiresAt || !windows.some((w) => same(w, window))) {
          s.end(Date.now() >= m.expiresAt ? "expired" : "revoked");
          throw new Error("Window authorization ended");
        }
      };
      let dispatched = false;
      try {
        await valid();
        const call = m.call;
        if (call.op === "windows")
          return { ok: true, data: [{ id: s.id, app: window.app, title: window.title }] };
        if (call.op === "snapshot") {
          s.field = undefined;
          if (call.windowId !== s.id) return denied("WINDOW_NOT_ALLOWED");
          const result = await s.lease.snapshot(window.id);
          await valid();
          const field = result.ok && documentField(result.data, window);
          if (field) s.field = { ...field, ref: `@${randomUUID().replaceAll("-", "")}:e1` };
          return {
            ok: true,
            data: {
              windowId: s.id,
              elements: s.field
                ? [
                    {
                      ref: s.field.ref,
                      role: "document",
                      value: s.field.value,
                      actions: ["set_value"],
                    },
                  ]
                : [],
            },
          };
        }
        const field = s.field;
        s.field = undefined;
        if (
          call.op !== "act" ||
          call.action !== "set_value" ||
          !field ||
          call.ref !== field.ref ||
          typeof call.text !== "string" ||
          call.text.length > CLOUD_APP_TEXT_LIMIT
        )
          return denied("ACTION_NOT_ALLOWED");
        if (!(await s.ui.confirm(field.value, call.text, s.lease.signal)))
          return denied("DECLINED");
        await valid();
        const read = await s.lease.snapshot(window.id);
        const fresh = read.ok && documentField(read.data, window);
        if (!fresh || fresh.id !== field.id || fresh.value !== field.value)
          return denied("STALE_REF");
        await valid();
        dispatched = true;
        const receipt = await s.lease.setValue(fresh.native, call.text);
        s.lease.signal.throwIfAborted();
        if (receipt.ok) {
          await valid();
          const after = await s.lease.snapshot(window.id);
          const changed = after.ok && documentField(after.data, window);
          await valid();
          if (changed && changed.id === field.id && changed.value === call.text)
            return { ok: true, confirmed: true, data: receipt.data };
        }
        throw new Error("Uncertain delivery");
      } catch {
        s.end("unavailable", false);
        return dispatched
          ? {
              ok: false,
              code: "UNCERTAIN",
              error: "Check the document locally.",
              retry: "unsafe",
              ended: "unavailable",
            }
          : denied("UNAVAILABLE", "unavailable");
      } finally {
        signal.removeEventListener("abort", stop);
        s.busy = false;
      }
    },
  };
}
