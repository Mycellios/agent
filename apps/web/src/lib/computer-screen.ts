import { t } from "@lingui/core/macro";
import {
  SCREEN_RECONNECT_DELAY_MS,
  type ScreenReconnect,
  screenProbeUrl,
  waitForScreenPage,
} from "@mycellios/core/screen-reconnect";
import { errorText } from "./user-error";

export interface ComputerScreenResult {
  url: string | null;
  error: string | null;
}

/** Only the latest request for the visible computer may replace its screen or error. */
export async function loadComputerScreen(options: {
  load: () => Promise<{ url: string | null }>;
  isCurrent: () => boolean;
  commit: (result: ComputerScreenResult) => void;
  fallbackError: string;
}): Promise<string | null> {
  let result: ComputerScreenResult;
  try {
    const screen = await options.load();
    result = { url: screen.url, error: null };
  } catch (error) {
    result = {
      url: null,
      error: errorText(error, options.fallbackError),
    };
  }
  if (!options.isCurrent()) return null;
  options.commit(result);
  return result.url;
}

/** The web server's screen proxy route, at the root or under the app's base path (/agent/). */
const SCREEN_PROXY_PATH = /^(?:\/[A-Za-z0-9_-]+)*\/novnc\//;

export function embeddableScreenUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, window.location.href);
    const page = new URL(window.location.href);
    // The server that served this page proxies /novnc/. Keep the frame on this origin even when the
    // API's WEB_ORIGIN names another host for it (localhost vs 127.0.0.1), as the CSP frames 'self'.
    if (SCREEN_PROXY_PATH.test(parsed.pathname)) {
      return `${page.origin}${parsed.pathname}${parsed.search}${parsed.hash}`;
    }
    const local = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
    const pagePort = page.port || (page.protocol === "https:" ? "443" : "80");
    if (local && parsed.port && parsed.port !== pagePort) {
      return null;
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

export function screenIframeSandbox(url: string | null) {
  if (!url) return undefined;
  try {
    return SCREEN_PROXY_PATH.test(new URL(url, window.location.href).pathname)
      ? "allow-scripts allow-pointer-lock"
      : undefined;
  } catch {
    return undefined;
  }
}

/** Deduplicate only the boot request; callers can still take over and refresh. */
export async function bootComputerOnce<T>(
  inFlight: Map<string, symbol>,
  botId: string,
  boot: () => Promise<T>,
): Promise<T | undefined> {
  if (inFlight.has(botId)) return;
  const token = Symbol(botId);
  inFlight.set(botId, token);
  try {
    return await boot();
  } finally {
    if (inFlight.get(botId) === token) inFlight.delete(botId);
  }
}

/** Only pages the web proxy serves carry the shim that reports their state to the app. */
export function isProxiedScreenUrl(url: string | null): url is string {
  return screenIframeSandbox(url) !== undefined;
}

/** Only the managed VNC viewer understands this client-side quality hint. */
export function reducedVncScreenUrl(url: string | null): string | null {
  if (!isProxiedScreenUrl(url)) return null;
  const parsed = new URL(url, window.location.href);
  if (!parsed.pathname.endsWith("/embed.html")) return null;
  const fragment = new URLSearchParams(parsed.hash.slice(1));
  fragment.set("low_bandwidth", "1");
  parsed.hash = fragment.toString();
  return parsed.toString();
}

/** Give the proxy's 20-second upstream deadline time to return a specific failure. */
export const SCREEN_FRAME_LOAD_TIMEOUT_MS = 30_000;
/** A running viewer may still be waiting for its first picture. */
export const SCREEN_FIRST_PICTURE_TIMEOUT_MS = 60_000;

export type ScreenFrameState = "loading" | "connecting" | "connected" | "failed" | "disconnected";

export interface ScreenFrameMessage {
  state: ScreenFrameState;
  detail?: string;
}

const SCREEN_FRAME_STATES: ReadonlySet<string> = new Set<ScreenFrameState>([
  "loading",
  "connecting",
  "connected",
  "failed",
  "disconnected",
]);

/** A state report posted by a framed screen page, or null for any other message. */
export function screenFrameMessage(data: unknown): ScreenFrameMessage | null {
  if (!data || typeof data !== "object") return null;
  // The tab view page reports under the product name; noVNC pages keep the original key.
  const { rakazoScreen, mycelliosScreen, detail } = data as Record<string, unknown>;
  const state = rakazoScreen ?? mycelliosScreen;
  if (typeof state !== "string" || !SCREEN_FRAME_STATES.has(state)) return null;
  const text = typeof detail === "string" ? detail.trim().slice(0, 200) : "";
  return { state: state as ScreenFrameState, ...(text ? { detail: text } : {}) };
}

/** Whether a report shows the page got past loading; a page stalled there is still silent. */
export function screenFrameStarted(message: ScreenFrameMessage): boolean {
  return message.state !== "loading";
}

/** The error a frame report means for the screen, or null while it is fine. */
export function screenFrameError(message: ScreenFrameMessage, fallback: string): string | null {
  if (message.state !== "failed" && message.state !== "disconnected") return null;
  return message.state === "disconnected" ? t`The screen connection closed.` : fallback;
}

/**
 * Ask the proxy for the page before framing it. A frame cannot say why it failed to load, so a
 * refused or unreachable screen would otherwise stay blank.
 */
export async function probeScreen(
  url: string,
  fallback: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ error: string; retryable: boolean } | null> {
  try {
    const response = await fetchImpl(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      signal,
    });
    if (response.status === 502) {
      const body = await response.text().catch(() => "");
      return {
        error: body.trim() === "Screen unavailable (upstream_timeout)"
          ? t`The screen did not respond.`
          : fallback,
        retryable: true,
      };
    }
    void response.body?.cancel().catch(() => undefined);
    if (response.ok) return null;
    if (response.status === 403) return { error: t`The screen link expired.`, retryable: false };
    return { error: fallback, retryable: response.status === 503 };
  } catch {
    return { error: fallback, retryable: true };
  }
}

/**
 * The screen page's status through the proxy's access check, or null if it couldn't be asked.
 * Only the status is read; the body is dropped unread.
 */
export async function probeScreenStatus(
  url: string,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<number | null> {
  try {
    const response = await fetchImpl(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      signal,
    });
    void response.body?.cancel().catch(() => undefined);
    return response.type === "opaqueredirect" ? 0 : response.status;
  } catch {
    return null;
  }
}

/**
 * Whether a reconnected screen takes the keyboard back: only a screen that had it when it
 * dropped, and only if the user hasn't moved on. Focus anywhere else in the app, or the screen
 * failing, forgets it, and it happens at most once per drop.
 */
export function createScreenRefocus() {
  let pending = false;
  return {
    dropped(hadFocus: boolean) {
      pending = hadFocus;
    },
    forget() {
      pending = false;
    },
    /** On a reconnected screen's "connected": whether to give it the keyboard now. */
    connected(active: Element | null, frame: Element, body: Element | null): boolean {
      if (!pending) return false;
      pending = false;
      return !active || active === body || active === frame;
    },
  };
}

/** Watch one mounted viewer. A retry reloads the same authorized screen and keeps its lease. */
export function watchScreenFrame(options: {
  frame: HTMLIFrameElement;
  url: string | null;
  reconnect: ScreenReconnect;
  refocus: ReturnType<typeof createScreenRefocus>;
  fallback: string;
  onError: (error: string | null) => void;
  reload: (reduceQuality: boolean) => void;
  renew: (signal: AbortSignal) => Promise<string | null>;
}) {
  const { frame, url, reconnect, refocus, fallback, onError, reload, renew } = options;
  const proxiedUrl = isProxiedScreenUrl(url) ? url : null;
  const lifetime = new AbortController();
  let initialTimer: ReturnType<typeof setTimeout> | undefined;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let retry: AbortController | undefined;
  let viewerReported = false;
  let waitingForPicture = false;
  let connected = false;
  let ended = false;
  reconnect.loaded();

  function cancelRetry() {
    clearTimeout(retryTimer);
    retry?.abort();
    retry = undefined;
  }

  function armInitialDeadline() {
    clearTimeout(initialTimer);
    if (!proxiedUrl || document.hidden || connected || ended || retry) return;
    initialTimer = setTimeout(
      () => {
        if (!document.hidden) {
          recover(
            "failed",
            waitingForPicture ? t`The screen did not respond.` : fallback,
            waitingForPicture,
          );
        }
      },
      waitingForPicture ? SCREEN_FIRST_PICTURE_TIMEOUT_MS : SCREEN_FRAME_LOAD_TIMEOUT_MS,
    );
  }

  function fail(error: string) {
    ended = true;
    clearTimeout(initialTimer);
    cancelRetry();
    refocus.forget();
    onError(error);
  }

  function recover(state: "failed" | "disconnected", error: string, pictureTimeout = false) {
    if (ended || retry) return;
    clearTimeout(initialTimer);
    if ((!connected && !proxiedUrl) || reconnect.report(state) !== "reconnect") {
      fail(error);
      return;
    }
    refocus.dropped(document.activeElement === frame);
    const attempt = new AbortController();
    retry = attempt;
    retryTimer = setTimeout(async () => {
      const lastProbe: { status: number | null } = { status: null };
      const outcome = await waitForScreenPage(
        async (signal) => {
          lastProbe.status = proxiedUrl
            ? await probeScreenStatus(screenProbeUrl(proxiedUrl), fetch, signal)
            : 200;
          return lastProbe.status;
        },
        { signal: attempt.signal },
      );
      if (attempt.signal.aborted) return;
      // An authorized proxy can lose its route after a restart. A fresh screen request
      // goes back through the supervisor so it can restore the connection to the computer.
      const shouldRenew = outcome === "timeout" && lastProbe.status === 502;
      // Renewal can replace the viewer on the computer. Ignore late reports from the old one.
      if (shouldRenew) ended = true;
      const renewed = shouldRenew ? await renew(attempt.signal).catch(() => null) : null;
      if (attempt.signal.aborted) return;
      if (outcome === "ready" || renewed) {
        ended = true;
        reload(pictureTimeout && reducedVncScreenUrl(proxiedUrl) !== null);
      } else {
        fail(lastProbe.status === 403 ? t`The screen link expired.` : error);
      }
    }, SCREEN_RECONNECT_DELAY_MS);
  }

  function onMessage(event: MessageEvent) {
    if (ended || event.source !== frame.contentWindow) return;
    const message = screenFrameMessage(event.data);
    if (!message) return;
    if (screenFrameStarted(message)) viewerReported = true;
    const { state } = message;
    if (state === "connecting" && !waitingForPicture && !connected) {
      waitingForPicture = true;
      armInitialDeadline();
    }
    if (state === "connected") {
      connected = true;
      clearTimeout(initialTimer);
      cancelRetry();
      reconnect.report(state);
      if (refocus.connected(document.activeElement, frame, document.body)) {
        frame.focus();
        frame.contentWindow?.postMessage({ rakazoScreenFocus: true }, "*");
      }
      onError(null);
    } else if (state === "failed" || state === "disconnected") {
      recover(state, screenFrameError(message, fallback) ?? fallback);
    }
  }

  function onFocusIn(event: FocusEvent) {
    if (event.target !== frame) refocus.forget();
  }

  window.addEventListener("message", onMessage);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("visibilitychange", armInitialDeadline);
  if (proxiedUrl) {
    armInitialDeadline();
    void probeScreen(proxiedUrl, fallback, fetch, lifetime.signal).then((failure) => {
      if (lifetime.signal.aborted || ended || viewerReported || !failure) return;
      if (failure.retryable) recover("failed", failure.error);
      else fail(failure.error);
    });
  }
  return () => {
    ended = true;
    lifetime.abort();
    cancelRetry();
    clearTimeout(initialTimer);
    window.removeEventListener("message", onMessage);
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("visibilitychange", armInitialDeadline);
  };
}
