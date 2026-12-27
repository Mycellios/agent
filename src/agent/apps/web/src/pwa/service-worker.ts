import { notificationTarget } from "./notification-target.js";
import { isShareTargetRequest, storeSharedForm } from "./share-target.js";

export const SKIP_WAITING = "rakazo:skip-waiting";
export const CACHE_PREFIX = "rakazo-shell-";

// Live data, auth callbacks and the screen proxy always go straight to the server.
const BYPASS_PREFIXES = ["/api", "/rpc", "/novnc", "/.well-known", "/health"];
const ACTIVATION_TIMEOUT_MS = 3_000;
const BUILD_ID = /^\d{14}$/;

type ExtendableEvent = { waitUntil(promise: Promise<unknown>): void };
type FetchEvent = ExtendableEvent & {
  request: Request;
  respondWith(response: Promise<Response>): void;
};
type MessageEvent = ExtendableEvent & { data: unknown };
type NotificationClickEvent = ExtendableEvent & { notification: Pick<Notification, "data" | "close"> };
type NotificationClient = {
  url: string;
  focus(): Promise<unknown>;
  navigate?(url: string): Promise<NotificationClient | null>;
};

export type ServiceWorkerScope = {
  location: { origin: string };
  caches: CacheStorage;
  clients: {
    matchAll(options: { type: "window"; includeUncontrolled?: boolean }): Promise<readonly NotificationClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  registration: {
    waiting: Pick<ServiceWorker, "postMessage" | "addEventListener" | "removeEventListener"> | null;
  };
  skipWaiting(): Promise<void>;
  fetch(request: Request): Promise<Response>;
  addEventListener(type: "install" | "activate", listener: (event: ExtendableEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEvent) => void): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "notificationclick", listener: (event: NotificationClickEvent) => void): void;
};

export function bypassesServiceWorker(pathname: string): boolean {
  return BYPASS_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Precaches the app shell, serves hashed assets cache-first and falls back to
 * the cached shell for navigations while offline. A new version waits until
 * the next navigation of the last open window, then takes over by reloading
 * that navigation. The previous shell stays cached for tabs still using it.
 */
export function installServiceWorker(
  scope: ServiceWorkerScope,
  precache: readonly string[],
  cacheName: string,
  boundPushAccount?: () => Promise<string | undefined>,
): void {
  const precached = new Set(precache);
  const shellPath = precache.find((path) => path.endsWith("/")) ?? "/";
  const prefix = shellPath.replace(/\/$/, "");
  const ownCachePrefix = `${CACHE_PREFIX}${prefix ? `${prefix.slice(1)}-` : ""}`;

  scope.addEventListener("install", (event) => {
    event.waitUntil(
      scope.caches
        .open(cacheName)
        .then((cache) =>
          cache.addAll(
            precache.map(
              (url) => new Request(new URL(url, scope.location.origin), { cache: "no-cache" }),
            ),
          ),
        ),
    );
  });

  scope.addEventListener("activate", (event) => {
    event.waitUntil(
      scope.caches.keys().then((names) => {
        // Keep the newest previous shell for tabs still running its bundle. Names end in the build
        // id, which sorts oldest first; older workers named caches by a content hash instead, so
        // one of those is kept only when no build-named cache exists.
        const previous = names.filter(
          (name) => name.startsWith(ownCachePrefix) && name !== cacheName,
        );
        const byBuild = previous
          .filter((name) => BUILD_ID.test(name.slice(ownCachePrefix.length)))
          .sort();
        const keep = byBuild.at(-1) ?? previous.at(-1);
        return Promise.all(
          previous.filter((name) => name !== keep).map((name) => scope.caches.delete(name)),
        );
      }),
    );
  });

  scope.addEventListener("message", (event) => {
    if (event.data === SKIP_WAITING) event.waitUntil(scope.skipWaiting());
  });

  scope.addEventListener("notificationclick", (event) => {
    event.notification.close();
    const url = notificationTarget(event.notification.data?.url, scope.location.origin, prefix);
    if (!url) return;
    event.waitUntil((async () => {
      const account = event.notification.data?.pushAccountId;
      if (account && account !== await boundPushAccount?.()) return;
      const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
      const existing = windows.find((client) => client.url === url);
      if (existing) {
        await existing.focus();
        return;
      }
      const target = new URL(url);
      if (account && target.searchParams.has("look")) {
        const sameChat = windows.find((client) => {
          const current = new URL(client.url);
          const space = current.searchParams.get("noticeSpace");
          return current.origin === target.origin && current.pathname === target.pathname &&
            (!space || space === target.searchParams.get("noticeSpace")) &&
            !current.searchParams.has("view") && !current.searchParams.has("draft") &&
            current.searchParams.get("task") === target.searchParams.get("task");
        });
        const navigated = await sameChat?.navigate?.(url).catch(() => null);
        if (navigated) {
          await navigated.focus();
          return;
        }
      }
      await scope.clients.openWindow(url);
    })());
  });

  scope.addEventListener("fetch", (event) => {
    const { request } = event;
    if (isShareTargetRequest(request, scope.location.origin, prefix)) {
      event.respondWith(storeSharedForm(scope.caches, request, scope.location.origin, prefix));
      return;
    }
    if (request.method !== "GET") return;
    const url = new URL(request.url);
    if (
      url.origin !== scope.location.origin ||
      bypassesServiceWorker(url.pathname.slice(prefix.length))
    )
      return;
    if (prefix && !url.pathname.startsWith(`${prefix}/`)) return;
    if (request.mode === "navigate") {
      event.respondWith(navigate(request));
    } else if (precached.has(url.pathname) || url.pathname.startsWith(`${prefix}/assets/`)) {
      event.respondWith(cacheFirst(event, url.pathname));
    }
  });

  async function navigate(request: Request): Promise<Response> {
    if (await activateWaitingWorker()) {
      return new Response("", { headers: { Refresh: "0" } });
    }
    try {
      return await scope.fetch(request);
    } catch (error) {
      const shell = await (await scope.caches.open(cacheName)).match(shellPath);
      if (shell) return shell;
      throw error;
    }
  }

  async function activateWaitingWorker(): Promise<boolean> {
    const waiting = scope.registration.waiting;
    if (!waiting) return false;
    if ((await scope.clients.matchAll({ type: "window" })).length > 1) return false;
    return new Promise((resolve) => {
      const changed = () => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        waiting.removeEventListener("statechange", changed);
        resolve(false);
      }, ACTIVATION_TIMEOUT_MS);
      waiting.addEventListener("statechange", changed, { once: true });
      waiting.postMessage(SKIP_WAITING);
    });
  }

  async function cacheFirst(event: FetchEvent, pathname: string): Promise<Response> {
    const cache = await scope.caches.open(cacheName);
    const cached = await cache.match(event.request);
    if (cached) return cached;
    for (const name of await scope.caches.keys()) {
      if (!name.startsWith(ownCachePrefix) || name === cacheName) continue;
      const previous = await (await scope.caches.open(name)).match(event.request);
      if (previous) return previous;
    }
    const response = await scope.fetch(event.request);
    // A missing chunk can come back as the SPA's HTML; never store that as an asset.
    const html = response.headers.get("content-type")?.includes("text/html") ?? false;
    if (response.ok && !html && pathname.startsWith(`${prefix}/assets/`)) {
      event.waitUntil(cache.put(event.request, response.clone()).catch(() => undefined));
    }
    return response;
  }
}
