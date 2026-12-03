import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createScreenReconnect,
  SCREEN_RECONNECT_DELAY_MS,
  SCREEN_RECONNECT_WAIT_MS,
  screenProbeUrl,
} from "@mycellios/core/screen-reconnect";
import {
  bootComputerOnce,
  createScreenRefocus,
  embeddableScreenUrl,
  isProxiedScreenUrl,
  loadComputerScreen,
  probeScreen,
  probeScreenStatus,
  reducedVncScreenUrl,
  SCREEN_FIRST_PICTURE_TIMEOUT_MS,
  SCREEN_FRAME_LOAD_TIMEOUT_MS,
  screenFrameError,
  screenFrameMessage,
  screenFrameStarted,
  screenIframeSandbox,
  watchScreenFrame,
} from "./computer-screen";

describe("computer screen requests", () => {
  it("shows connection failures and lets a successful retry clear them", async () => {
    const commit = vi.fn();
    const options = {
      isCurrent: () => true,
      commit,
      fallbackError: "Could not connect",
    };
    await loadComputerScreen({
      ...options,
      load: async () => {
        throw new Error("Control stream failed to start");
      },
    });
    expect(commit).toHaveBeenLastCalledWith({
      url: null,
      error: "Control stream failed to start",
    });

    await expect(
      loadComputerScreen({
        ...options,
        load: async () => ({ url: "https://screen.example/vnc.html" }),
      }),
    ).resolves.toBe("https://screen.example/vnc.html");
    expect(commit).toHaveBeenLastCalledWith({
      url: "https://screen.example/vnc.html",
      error: null,
    });
  });

  it.each(["success", "failure"])(
    "ignores a stale %s after a newer screen failure",
    async (outcome) => {
      let finish!: (screen: { url: string | null }) => void;
      let fail!: (error: Error) => void;
      const deferred = new Promise<{ url: string | null }>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      });
      let current = 1;
      const commit = vi.fn();
      const stale = loadComputerScreen({
        load: () => deferred,
        isCurrent: () => current === 1,
        commit,
        fallbackError: "Could not connect",
      });
      current = 2;
      await loadComputerScreen({
        load: async () => {
          throw new Error("Latest connection failed");
        },
        isCurrent: () => current === 2,
        commit,
        fallbackError: "Could not connect",
      });
      if (outcome === "success") finish({ url: "https://stale.example/vnc.html" });
      else fail(new Error("Stale connection failed"));
      await expect(stale).resolves.toBeNull();
      expect(commit).toHaveBeenCalledExactlyOnceWith({
        url: null,
        error: "Latest connection failed",
      });
    },
  );

  it("uses the visible fallback for errors without a message", async () => {
    const commit = vi.fn();
    await loadComputerScreen({
      load: async () => Promise.reject(null),
      isCurrent: () => true,
      commit,
      fallbackError: "Could not connect",
    });
    expect(commit).toHaveBeenCalledExactlyOnceWith({ url: null, error: "Could not connect" });
  });
});

describe("embeddableScreenUrl", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hides a local screen whose port does not match the page", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost:5173/" } });
    expect(embeddableScreenUrl("http://127.0.0.1:6080/vnc.html")).toBeNull();
    expect(embeddableScreenUrl("http://localhost:6080/vnc.html")).toBeNull();
  });

  it("serves the screen proxy from the page origin", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost:5173/chat" } });
    expect(embeddableScreenUrl("http://127.0.0.1:5173/novnc/session/view/1.x/vnc.html?a=1")).toBe(
      "http://localhost:5173/novnc/session/view/1.x/vnc.html?a=1",
    );
  });

  it("keeps the screen proxy under the app's base path", () => {
    vi.stubGlobal("window", { location: { href: "https://app.example/agent/app" } });
    expect(embeddableScreenUrl("https://app.example/agent/novnc/session/control/1.x/tab.html?a=1")).toBe(
      "https://app.example/agent/novnc/session/control/1.x/tab.html?a=1",
    );
    expect(screenIframeSandbox("https://app.example/agent/novnc/session/control/1.x/tab.html")).toBe(
      "allow-scripts allow-pointer-lock",
    );
  });

  it("keeps a non-local screen even when the port differs", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost:5173/" } });
    expect(embeddableScreenUrl("https://screen.example:6080/vnc.html")).toBe(
      "https://screen.example:6080/vnc.html",
    );
  });
});

describe("screenIframeSandbox", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("allows scripts and pointer lock only for /novnc/ paths", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost:5173/" } });
    expect(screenIframeSandbox("http://127.0.0.1:5173/novnc/vnc.html")).toBe(
      "allow-scripts allow-pointer-lock",
    );
    expect(screenIframeSandbox("http://127.0.0.1:5173/vnc.html")).toBeUndefined();
  });
});

function pendingBoot() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

describe("computer boot ownership", () => {
  it("starts B independently and refuses a second A after switching A to B to A", async () => {
    const inFlight = new Map<string, symbol>();
    const a = pendingBoot();
    const b = pendingBoot();
    const duplicate = vi.fn();
    const first = bootComputerOnce(inFlight, "a", () => a.promise);
    const second = bootComputerOnce(inFlight, "b", () => b.promise);
    await bootComputerOnce(inFlight, "a", duplicate);
    expect(duplicate).not.toHaveBeenCalled();
    b.resolve();
    await second;
    expect(inFlight.has("a")).toBe(true);
    a.resolve();
    await first;
    await bootComputerOnce(inFlight, "a", duplicate);
    expect(duplicate).toHaveBeenCalledOnce();
    expect(inFlight.size).toBe(0);
  });

  it("lets takeover proceed while a boot request is in flight", async () => {
    const inFlight = new Map<string, symbol>();
    const boot = pendingBoot();
    const first = bootComputerOnce(inFlight, "a", () => boot.promise);
    const duplicateBoot = vi.fn();
    const takeover = vi.fn();
    await bootComputerOnce(inFlight, "a", duplicateBoot);
    await takeover();
    expect(duplicateBoot).not.toHaveBeenCalled();
    expect(takeover).toHaveBeenCalledOnce();
    expect(inFlight.has("a")).toBe(true);
    boot.resolve();
    await first;
  });

  it("allows a retry after failure", async () => {
    const inFlight = new Map<string, symbol>();
    const a = pendingBoot();
    const first = bootComputerOnce(inFlight, "a", () => a.promise);
    const rejected = expect(first).rejects.toThrow("Boot failed");
    a.reject(new Error("Boot failed"));
    await rejected;
    const retry = vi.fn();
    await bootComputerOnce(inFlight, "a", retry);
    expect(retry).toHaveBeenCalledOnce();
  });

  it("does not release a replacement owner's marker when an older request finishes", async () => {
    const inFlight = new Map<string, symbol>();
    const a = pendingBoot();
    const first = bootComputerOnce(inFlight, "a", () => a.promise);
    const replacement = Symbol("replacement");
    inFlight.set("a", replacement);
    a.resolve();
    await first;
    expect(inFlight.get("a")).toBe(replacement);
  });
});

describe("screen frame reports", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts only known states and bounds the detail", () => {
    expect(screenFrameMessage({ rakazoScreen: "connected" })).toEqual({
      state: "connected",
    });
    expect(screenFrameMessage({ rakazoScreen: "failed", detail: "  Failed to connect  " })).toEqual(
      { state: "failed", detail: "Failed to connect" },
    );
    expect(
      screenFrameMessage({ rakazoScreen: "failed", detail: "x".repeat(300) })?.detail,
    ).toHaveLength(200);
    expect(screenFrameMessage({ rakazoScreen: "failed", detail: 5 })).toEqual({
      state: "failed",
    });
    expect(screenFrameMessage({ rakazoScreen: "exploded" })).toBeNull();
    expect(screenFrameMessage("connected")).toBeNull();
    expect(screenFrameMessage(null)).toBeNull();
  });

  it("reads the tab view page's reports under the product key", () => {
    expect(Object.values(screenFrameMessage({ mycelliosScreen: "connected", detail: " tab " }) ?? {})).toEqual([
      "connected",
      "tab",
    ]);
    expect(screenFrameMessage({ mycelliosScreen: "exploded" })).toBeNull();
  });

  it("counts only reports past loading as a started page", () => {
    expect(screenFrameStarted({ state: "loading" })).toBe(false);
    expect(screenFrameStarted({ state: "connecting" })).toBe(true);
    expect(screenFrameStarted({ state: "connected" })).toBe(true);
    expect(screenFrameStarted({ state: "failed" })).toBe(true);
  });

  it("turns failures into the error to show and keeps progress silent", () => {
    expect(screenFrameError({ state: "loading" }, "fallback")).toBeNull();
    expect(screenFrameError({ state: "connecting" }, "fallback")).toBeNull();
    expect(screenFrameError({ state: "connected" }, "fallback")).toBeNull();
    expect(screenFrameError({ state: "failed", detail: "Refused" }, "fallback")).toBe(
      "fallback",
    );
    expect(screenFrameError({ state: "failed" }, "fallback")).toBe("fallback");
    expect(screenFrameError({ state: "disconnected" }, "fallback")).toBe(
      "The screen connection closed.",
    );
  });

  it("only treats the proxy's own pages as reporting frames", () => {
    vi.stubGlobal("window", { location: { href: "http://localhost:5173/" } });
    expect(isProxiedScreenUrl("http://127.0.0.1:5173/novnc/session/view/1.t/vnc.html")).toBe(true);
    expect(isProxiedScreenUrl("https://screen.example/vnc.html")).toBe(false);
    expect(isProxiedScreenUrl(null)).toBe(false);
  });
});

describe("probeScreen", () => {
  const url = "http://127.0.0.1:5173/novnc/session/view/1.t/vnc.html";
  const response = (status: number, body = "", type = "basic") =>
    ({ ok: status >= 200 && status < 300, status, type, text: async () => body }) as Response;

  it("is silent for a page the proxy serves", async () => {
    const fetchImpl = vi.fn(async () => response(200, "<html>"));
    await expect(probeScreen(url, "fallback", fetchImpl)).resolves.toBeNull();
    expect(fetchImpl).toHaveBeenCalledWith(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
      signal: undefined,
    });
  });

  it("reports the proxy's reason for a refused or failed page", async () => {
    await expect(
      probeScreen(url, "fallback", async () =>
        response(403, "Invalid or expired screen capability"),
      ),
    ).resolves.toEqual({ error: "The screen link expired.", retryable: false });
    await expect(
      probeScreen(url, "fallback", async () =>
        response(502, "Screen unavailable (upstream_timeout)"),
      ),
    ).resolves.toEqual({ error: "The screen did not respond.", retryable: true });
  });

  it("reads an access check that couldn't reach the API as a connection problem", async () => {
    await expect(
      probeScreen(url, "fallback", async () => response(503, "Screen unavailable")),
    ).resolves.toEqual({ error: "fallback", retryable: true });
  });

  it("never shows untrusted plain text", async () => {
    await expect(
      probeScreen(url, "fallback", async () => response(500, "private token")),
    ).resolves.toEqual({ error: "fallback", retryable: false });
  });

  it("never shows an upstream HTML error page as the reason", async () => {
    await expect(
      probeScreen(url, "fallback", async () =>
        response(502, "<!DOCTYPE html><html><body><h1>Bad gateway</h1></body></html>"),
      ),
    ).resolves.toEqual({ error: "fallback", retryable: true });
    const html = {
      ...response(500, "Bad gateway"),
      headers: new Headers({ "content-type": "text/html; charset=utf-8" }),
    } as Response;
    await expect(probeScreen(url, "fallback", async () => html)).resolves.toEqual({
      error: "fallback",
      retryable: false,
    });
  });

  it("falls back when the page cannot be fetched or would leave the app", async () => {
    await expect(
      probeScreen(url, "fallback", async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).resolves.toEqual({ error: "fallback", retryable: true });
    await expect(
      probeScreen(url, "fallback", async () => response(0, "", "opaqueredirect")),
    ).resolves.toEqual({ error: "fallback", retryable: false });
  });
});

describe("probeScreenStatus", () => {
  const url = "http://127.0.0.1:5173/novnc/session/control/1.t/vnc.html";

  it("returns only the status and drops the body unread", async () => {
    const cancel = vi.fn(async () => undefined);
    const text = vi.fn(async () => "Invalid or expired screen capability");
    const fetchImpl = vi.fn(
      async () => ({ status: 403, type: "basic", body: { cancel }, text }) as unknown as Response,
    );
    await expect(probeScreenStatus(url, fetchImpl)).resolves.toBe(403);
    expect(text).not.toHaveBeenCalled();
    expect(cancel).toHaveBeenCalled();
    expect(fetchImpl).toHaveBeenCalledWith(url, {
      credentials: "omit",
      cache: "no-store",
      redirect: "manual",
    });
  });

  it("gives the request the wait's abort signal, so a stalled probe can be dropped", async () => {
    const stop = new AbortController();
    const fetchImpl = vi.fn(async () => ({ status: 204, type: "basic" }) as unknown as Response);
    await probeScreenStatus(url, fetchImpl, stop.signal);
    expect(fetchImpl).toHaveBeenCalledWith(url, expect.objectContaining({ signal: stop.signal }));
  });

  it("says when the page couldn't be asked or would leave the app", async () => {
    await expect(
      probeScreenStatus(url, async () => {
        throw new TypeError("Failed to fetch");
      }),
    ).resolves.toBeNull();
    await expect(
      probeScreenStatus(url, async () => ({ status: 0, type: "opaqueredirect" }) as Response),
    ).resolves.toBe(0);
  });
});

describe("watchScreenFrame", () => {
  const url = "http://localhost:5173/agent/novnc/session/control/1.t/tab.html";

  function viewer(statuses: number[], frameUrl = url) {
    vi.useFakeTimers();
    const page = Object.assign(new EventTarget(), { location: { href: url } });
    const document = Object.assign(new EventTarget(), { activeElement: null, body: null, hidden: false });
    const contentWindow = { postMessage: vi.fn() };
    const frame = { contentWindow, focus: vi.fn() } as unknown as HTMLIFrameElement;
    const statusQueue = [...statuses];
    const fetchPage = vi.fn(async (_url: string, _options: RequestInit) =>
      new Response(null, { status: statusQueue.shift() ?? 204 }),
    );
    vi.stubGlobal("window", page);
    vi.stubGlobal("document", document);
    vi.stubGlobal("fetch", fetchPage);
    const onError = vi.fn();
    const reload = vi.fn();
    const renew = vi.fn(async (_signal: AbortSignal) => url);
    const reconnect = createScreenReconnect({ retryStartup: true });
    const refocus = createScreenRefocus();
    const mount = () => watchScreenFrame({
      frame, url: frameUrl, reconnect, refocus, fallback: "Screen failed", onError, reload, renew,
    });

    return {
      fetchPage, onError, reload, renew, mount,
      setHidden(hidden: boolean) {
        document.hidden = hidden;
        document.dispatchEvent(new Event("visibilitychange"));
      },
      report(state: string, source = contentWindow) {
        page.dispatchEvent(Object.assign(new Event("message"), {
          source,
          data: { mycelliosScreen: state },
        }));
      },
    };
  }

  afterEach(() => vi.useRealTimers());

  it("retries a viewer stuck connecting and reports failure if the retry never connects", async () => {
    const screen = viewer([200, 503, 204, 200]);
    const close = screen.mount();
    screen.report("connecting");
    // An unrelated frame cannot make this one ready.
    screen.report("connected", { postMessage: vi.fn() });

    await vi.advanceTimersByTimeAsync(SCREEN_FRAME_LOAD_TIMEOUT_MS);
    expect(screen.reload).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(
      SCREEN_FIRST_PICTURE_TIMEOUT_MS - SCREEN_FRAME_LOAD_TIMEOUT_MS + 2 * SCREEN_RECONNECT_DELAY_MS,
    );
    expect(screen.reload).toHaveBeenCalledOnce();
    expect(screen.reload).toHaveBeenCalledWith(false);
    expect(screen.onError).not.toHaveBeenCalled();
    expect(screen.fetchPage).toHaveBeenLastCalledWith(
      screenProbeUrl(url), expect.objectContaining({ credentials: "omit" }),
    );
    close();

    // A slow failed reload should still be bounded even after the cooldown has elapsed.
    vi.setSystemTime(Date.now() + 60_000);
    const closeRetry = screen.mount();
    screen.report("connecting");
    await vi.advanceTimersByTimeAsync(SCREEN_FIRST_PICTURE_TIMEOUT_MS);
    expect(screen.reload).toHaveBeenCalledOnce();
    expect(screen.onError).toHaveBeenLastCalledWith("The screen did not respond.");
    closeRetry();
  });

  it("waits for a visible viewer before starting the first-picture deadline", async () => {
    const screen = viewer([200]);
    const close = screen.mount();
    screen.report("connecting");
    screen.setHidden(true);
    await vi.advanceTimersByTimeAsync(SCREEN_FIRST_PICTURE_TIMEOUT_MS + SCREEN_RECONNECT_DELAY_MS);
    expect(screen.reload).not.toHaveBeenCalled();
    screen.setHidden(false);
    await vi.advanceTimersByTimeAsync(SCREEN_FIRST_PICTURE_TIMEOUT_MS - 1);
    expect(screen.reload).not.toHaveBeenCalled();
    screen.report("connected");
    await vi.advanceTimersByTimeAsync(2);
    expect(screen.onError.mock.calls).toEqual([[null]]);
    expect(screen.renew).not.toHaveBeenCalled();
    close();
  });

  it("requests reduced quality only for a managed VNC viewer that never paints", async () => {
    const vncUrl = url.replace("/tab.html", "/embed.html") + "?view_only=1#existing=1";
    const screen = viewer([200, 204], vncUrl);
    const close = screen.mount();
    screen.report("connecting");
    await vi.advanceTimersByTimeAsync(SCREEN_FIRST_PICTURE_TIMEOUT_MS + SCREEN_RECONNECT_DELAY_MS);
    expect(screen.reload).toHaveBeenCalledWith(true);
    expect(reducedVncScreenUrl(vncUrl)).toBe(vncUrl + "&low_bandwidth=1");
    expect(reducedVncScreenUrl(url)).toBeNull();
    close();
  });

  it("recovers an initial socket failure and clears the timeout once the retried viewer connects", async () => {
    const screen = viewer([200, 204, 200]);
    const close = screen.mount();
    screen.report("failed");
    await vi.advanceTimersByTimeAsync(SCREEN_RECONNECT_DELAY_MS);
    expect(screen.reload).toHaveBeenCalledOnce();
    close();

    const closeRetry = screen.mount();
    screen.report("connected");
    await vi.advanceTimersByTimeAsync(SCREEN_FRAME_LOAD_TIMEOUT_MS);
    expect(screen.onError.mock.calls).toEqual([[null]]);
    expect(screen.reload).toHaveBeenCalledOnce();
    closeRetry();
  });

  it("waits for the proxy to recover a failed initial page and stops on a revoked link", async () => {
    const screen = viewer([503, 403]);
    const close = screen.mount();
    await vi.advanceTimersByTimeAsync(SCREEN_RECONNECT_DELAY_MS);
    expect(screen.fetchPage).toHaveBeenCalledTimes(2);
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.renew).not.toHaveBeenCalled();
    expect(screen.onError).toHaveBeenCalledWith("The screen link expired.");
    close();
  });

  it("requests a fresh screen once when the authorized proxy cannot reach the computer", async () => {
    const screen = viewer([200, ...Array<number>(15).fill(502)]);
    const close = screen.mount();
    screen.report("failed");
    await vi.advanceTimersByTimeAsync(SCREEN_RECONNECT_DELAY_MS + SCREEN_RECONNECT_WAIT_MS);
    expect(screen.renew).toHaveBeenCalledOnce();
    expect(screen.reload).toHaveBeenCalledOnce();
    expect(screen.onError).not.toHaveBeenCalled();
    close();
  });

  it("cancels a pending retry when the viewer closes", async () => {
    const screen = viewer([200]);
    const close = screen.mount();
    screen.report("failed");
    close();
    await vi.advanceTimersByTimeAsync(SCREEN_FRAME_LOAD_TIMEOUT_MS);
    expect(screen.fetchPage).toHaveBeenCalledOnce();
    expect(screen.fetchPage.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(screen.reload).not.toHaveBeenCalled();
    expect(screen.onError).not.toHaveBeenCalled();
  });
});

describe("giving a reconnected screen the keyboard back", () => {
  const frame = { name: "frame" } as unknown as Element;
  const body = { name: "body" } as unknown as Element;
  const chatBox = { name: "chat box" } as unknown as Element;

  it("refocuses once, when the screen had the keyboard and nothing else took it", () => {
    const refocus = createScreenRefocus();
    refocus.dropped(true);
    expect(refocus.connected(body, frame, body)).toBe(true);
    expect(refocus.connected(body, frame, body)).toBe(false);
    refocus.dropped(true);
    expect(refocus.connected(null, frame, body)).toBe(true);
  });

  it("leaves the keyboard where the user put it during the wait", () => {
    const refocus = createScreenRefocus();
    refocus.dropped(true);
    expect(refocus.connected(chatBox, frame, body)).toBe(false);
    refocus.dropped(true);
    refocus.forget();
    expect(refocus.connected(body, frame, body)).toBe(false);
  });

  it("doesn't refocus a screen that didn't have the keyboard, or that a page says connected", () => {
    const refocus = createScreenRefocus();
    expect(refocus.connected(body, frame, body)).toBe(false);
    refocus.dropped(false);
    expect(refocus.connected(body, frame, body)).toBe(false);
  });
});
