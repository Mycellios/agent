import {
  CLIENT_UPDATE_REQUIRED_STATUS,
  compareBuilds,
  SERVER_BUILD_HEADER,
} from "@mycellios/contracts";
import { appPath } from "./app-path";
import { getSnapshot as activeCall } from "./call-session";
import { CLIENT_BUILD } from "./client-build";
import { composerHoldsUnsavedWork, hasUnsentComposerDraft } from "./composer-draft";
import { dictation } from "./dictation";
import { recoveringByReload, recoveryReload } from "./preload-recovery";
import { onRpcResponse } from "./rpc";

const ATTEMPT_KEY = "rk:client-update-attempt";
/** No keys, pointer, or scrolling for this long counts as idle. */
export const CLIENT_UPDATE_IDLE_MS = 5 * 60_000;
/** Ask the web server at most this often whether it already serves the newer build. */
export const CLIENT_UPDATE_CHECK_SPACING_MS = 30_000;
/** A refused tab re-checks the served build each minute for this many minutes (a rollout). */
export const CLIENT_UPDATE_REQUIRED_RETRIES = 10;
const INPUT_EVENTS = ["keydown", "pointerdown", "input", "wheel", "touchstart"] as const;

type Moment = "hidden" | "navigation" | "idle" | "manual" | "required";
type UpdateResult = "reloading" | "work-pending" | "unavailable";

export type ClientUpdateDeps = {
  build: string;
  document: Pick<Document, "visibilityState" | "activeElement" | "querySelector">;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
  listen: (type: string, listener: () => void) => () => void;
  /** Every API reply. */
  responses: (listener: (response: Response) => void) => () => void;
  /** The build the web server serves right now, from `/build-id`. */
  servedBuild: () => Promise<string | null>;
  /** The shared recovery reload; true if a reload is already under way or can start. */
  reload: () => boolean;
  /** Work a reload would lose at any moment: a call, a send in flight, attachments in memory. */
  holdsUnsavedWork: () => boolean;
  /** Saved-but-unsent text also postpones updates, regardless of focus. */
  hasUnsentDraft: () => boolean;
  now: () => number;
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
};

/**
 * Moves an open tab onto a newer deployment without interrupting anyone. API replies name the
 * deployed build; once it is newer than this bundle, the tab reloads at the first safe moment —
 * hidden, navigating, or idle with nothing unsent — and only after the web server confirms it
 * already serves a newer build, which it may not yet mid-deploy. A refused client (426) retries
 * promptly but retains the same unsaved-work guards. Server tasks are not cancelled or replayed.
 *
 * Loops are impossible by construction: every reload records the build it left and the build it
 * expected, and a tab that comes back on the same build never reloads for that target again (a
 * desktop app's bundled renderer, or a cache that served the old page). The shared recovery guard
 * also allows at most one automatic reload per cooldown.
 */
export function createClientUpdates(deps: ClientUpdateDeps) {
  let target: string | null = null;
  let lastInput = deps.now();
  let lastCheck = Number.NEGATIVE_INFINITY;
  let reloadRequest: Promise<UpdateResult> | undefined;
  let reloadMoment: Moment;
  let requiredRetries = 0;
  let ready: string | null = null;
  let probeRequest: Promise<string | null | undefined> | undefined;
  const subscribers = new Set<() => void>();
  const probe = (): Promise<string | null | undefined> => {
    // The web can deploy independently of the API. Do not require a newer API
    // header before checking the actual shell served to browsers and PWAs.
    if (probeRequest) return probeRequest;
    if (!deps.build || reloadRequest || !subscribers.size || deps.document.visibilityState === "hidden") return Promise.resolve(undefined);
    probeRequest = (async () => {
    try {
      const served = await deps.servedBuild().catch(() => null);
      if (newer(served) && !attempted(served) && ready !== served) {
        target = served;
        ready = served;
        for (const notify of subscribers) notify();
      }
      return served;
    } finally { probeRequest = undefined; }
    })();
    return probeRequest;
  };

  const attempted = (build: string): boolean => {
    try {
      const saved: unknown = JSON.parse(deps.storage?.getItem(ATTEMPT_KEY) ?? "null");
      if (!saved || typeof saved !== "object") return false;
      const { from, to } = saved as { from?: unknown; to?: unknown };
      return from === deps.build && (compareBuilds(to, build) ?? -1) >= 0;
    } catch {
      return false;
    }
  };
  const newer = (build: string | null | undefined): build is string =>
    (compareBuilds(deps.build, build) ?? 0) < 0;

  const editing = (): boolean => {
    const element = deps.document.activeElement as
      | (Element & { value?: unknown; isContentEditable?: boolean })
      | null;
    if (!element) return false;
    if (typeof element.value === "string") return element.value !== "";
    return Boolean(element.isContentEditable && element.textContent);
  };
  const safe = (moment: Moment): boolean => {
    if (editing() || deps.holdsUnsavedWork()) return false;
    // An explicit update can restore text already persisted by the composer.
    // Automatic updates still wait for all unsent drafts.
    if (moment !== "manual" && deps.hasUnsentDraft()) return false;
    if (deps.document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) {
      return false;
    }
    if (moment !== "idle") return true;
    return deps.now() - lastInput >= CLIENT_UPDATE_IDLE_MS;
  };

  const remember = (value: string | null) => {
    try {
      if (value === null) deps.storage?.removeItem(ATTEMPT_KEY);
      else deps.storage?.setItem(ATTEMPT_KEY, value);
    } catch {
      // Without session storage the recovery guard still bounds reloads to one per cooldown.
    }
  };

  /**
   * Reload only onto a build the server already serves, and only once per build pair. A soft
   * update and refused build both re-check that the moment is still safe after the fetch.
   */
  const checkAndReload = async (): Promise<UpdateResult> => {
    lastCheck = deps.now();
    const served = await deps.servedBuild().catch(() => null);
    if (!newer(served) || attempted(served)) return "unavailable";
    // Even a required upgrade must not discard an attachment, a recording,
    // an in-flight send or a form edited while the version request was pending.
    if (!safe(reloadMoment)) return "work-pending";
    let previous: string | null = null;
    try {
      previous = deps.storage?.getItem(ATTEMPT_KEY) ?? null;
    } catch {
      // Nothing to restore.
    }
    remember(JSON.stringify({ from: deps.build, to: served }));
    if (deps.reload()) return "reloading";
    // The recovery guard refused (offline, or cooling down): this pair was never tried.
    remember(previous);
    return "unavailable";
  };

  const reloadOntoServedBuild = (moment: Moment): Promise<UpdateResult> => {
    // A click can join a background check and explicitly allow a persisted draft.
    // The safety check still runs after the server confirms the new build.
    if (moment === "manual" || !reloadRequest) reloadMoment = moment;
    reloadRequest ??= checkAndReload().then((result) => {
      // Keep returning success while the browser replaces this document.
      if (result !== "reloading") reloadRequest = undefined;
      return result;
    }, (error: unknown) => {
      reloadRequest = undefined;
      throw error;
    });
    return reloadRequest;
  };

  const tryAt = (moment: Moment) => {
    if (!target || reloadRequest || !safe(moment)) return;
    if (deps.now() - lastCheck < CLIENT_UPDATE_CHECK_SPACING_MS) return;
    void reloadOntoServedBuild(moment);
  };

  const updates = {
    checkForUpdates: probe,
    getSnapshot: () => ready,
    subscribe(notify: () => void) {
      subscribers.add(notify);
      void probe();
      return () => { subscribers.delete(notify); };
    },
    async applyUpdate(): Promise<UpdateResult> {
      if (!ready) return "unavailable";
      if (!safe("manual")) return "work-pending";
      return reloadOntoServedBuild("manual");
    },
    /** Every API reply names the deployed build. */
    noteServerBuild(build: string | null | undefined) {
      if (!newer(build) || attempted(build)) return;
      if (target && (compareBuilds(target, build) ?? 0) >= 0) return;
      target = build;
      if (deps.document.visibilityState === "hidden") tryAt("hidden");
      else void probe();
    },
    /**
     * The server refused this build: retry without discarding local work. Mid-rollout the web
     * server may still serve this build, so keep checking each minute for a while.
     */
    updateRequired() {
      if (!deps.build) return;
      requiredRetries = CLIENT_UPDATE_REQUIRED_RETRIES;
      if (!reloadRequest) void reloadOntoServedBuild("required");
    },
    navigated() {
      tryAt("navigation");
    },
    install(): () => void {
      if (!deps.build) return () => {};
      const noteInput = () => {
        lastInput = deps.now();
      };
      const stops = [
        deps.responses((response) => {
          if (response.status === CLIENT_UPDATE_REQUIRED_STATUS) updates.updateRequired();
          else updates.noteServerBuild(response.headers.get(SERVER_BUILD_HEADER));
        }),
        ...INPUT_EVENTS.map((type) => deps.listen(type, noteInput)),
        deps.listen("visibilitychange", () => {
          if (deps.document.visibilityState === "hidden") tryAt("hidden");
          else void probe();
        }),
      ];
      const idle = deps.setInterval(() => {
        if (requiredRetries > 0 && !reloadRequest) {
          requiredRetries--;
          void reloadOntoServedBuild("required");
        } else {
          void probe();
          tryAt("idle");
        }
      }, 60_000);
      return () => {
        for (const stop of stops) stop();
        deps.clearInterval(idle);
      };
    },
  };
  return updates;
}

let shared: ReturnType<typeof createClientUpdates> | undefined;

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** The tab's one update tracker. */
export function clientUpdates(): ReturnType<typeof createClientUpdates> {
  shared ??= createClientUpdates({
    build: typeof window === "undefined" ? "" : CLIENT_BUILD,
    document: globalThis.document,
    storage: typeof window === "undefined" ? null : sessionStorageOrNull(),
    listen: (type, listener) => {
      const target = type === "visibilitychange" ? document : window;
      target.addEventListener(type, listener, { capture: true, passive: true });
      return () => target.removeEventListener(type, listener, { capture: true });
    },
    responses: onRpcResponse,
    servedBuild: async () => {
      const response = await fetch(appPath("/build-id"), {
        cache: "no-store",
        credentials: "omit",
        signal: AbortSignal.timeout(10_000),
      });
      return response.ok ? (await response.text()).trim() : null;
    },
    reload: () => recoveringByReload() || recoveryReload(),
    holdsUnsavedWork: () => activeCall() !== null || dictation.state.status !== "idle" || composerHoldsUnsavedWork(),
    hasUnsentDraft: () => hasUnsentComposerDraft(),
    now: () => Date.now(),
    setInterval: (callback, ms) => window.setInterval(callback, ms),
    clearInterval: (handle) => window.clearInterval(handle as number),
  });
  return shared;
}
