import { Trans } from "@lingui/react/macro";
import { type HostedWebCard, hostedWebRoleAtLeast } from "@mycellios/contracts";
import { type RefObject, useEffect, useRef, useState } from "react";
import { appPath } from "../../lib/app-path";
import { useQueryUserId } from "../../lib/query";
import type { createSpaceRpc } from "../../lib/rpc";
import { useAppStorageBridge } from "./app-storage-bridge";
import { useHostedAppConsent } from "./hosted-app-consent";
import { hostedFrameAttributes, publishedWebPath } from "./hosted-web-files";

type WebsClient = Pick<
  ReturnType<typeof createSpaceRpc>["webs"],
  "data" | "files" | "viewer" | "profiles" | "open" | "db" | "connectors" | "model" | "self" | "room" | "assets" | "video"
>;

/** Posted by the document route when a viewer address expired (see apps/api hosted-webs/http.ts). */
export const HOSTED_WEB_VIEW_EXPIRED_MESSAGE = "mycellios:view-expired";
/** Renew the address this long before it expires, so a fresh one is ready for the next load. */
const RENEW_BEFORE_MS = 2 * 60 * 1000;
/** A relative file path inside the app (and its query), never another origin or route. */
export function relativeAppPage(value: unknown): string {
  if (typeof value !== "string" || value.length > 1024) return "";
  const mark = value.indexOf("?");
  const path = mark < 0 ? value : value.slice(0, mark);
  const query = mark < 0 ? undefined : value.slice(mark + 1);
  if (!/^[A-Za-z0-9._~%!$&'()*+,;=:@/-]*$/.test(path) || path.startsWith("/")) return "";
  if (path.split("/").some((part, index, all) => part === "." || part === ".." || (part === "" && index < all.length - 1)))
    return "";
  if (query !== undefined && /[#\s]/.test(query)) return "";
  return query === undefined ? path : `${path}?${query}`;
}

type Opened = { path: string; expiresAt: number };

/**
 * Where the frame loads the app from. Public apps (and servers from before sharing, which send
 * no role) keep their public URL; every other app gets a short-lived address bound to this
 * viewer, which the server checks again for each file. Neither carries a session.
 *
 * A viewer address lasts 30 minutes. A fresh one is requested shortly before that, without
 * touching the frame, so an app in use keeps its state. When the frame then loads a page with
 * the expired address (a link or reload inside the app), the route answers with a page that
 * reports it, and the frame moves to the same page under the fresh address. A report for an
 * address that has not expired yet (the server no longer accepts it) is retried once.
 */
export function useFrameSource(
  site: Pick<HostedWebCard, "id" | "slug" | "role" | "visibility">,
  client: Pick<WebsClient, "open">,
  frame: RefObject<HTMLIFrameElement | null>,
) {
  const shared = site.role !== undefined && site.visibility !== "public";
  const [source, setSource] = useState<{ path: string } | "loading" | "failed">(
    shared ? "loading" : { path: publishedWebPath(site.slug) },
  );
  const latest = useRef(client);
  latest.current = client;
  useEffect(() => {
    if (!shared) {
      setSource({ path: publishedWebPath(site.slug) });
      return;
    }
    let active = true;
    let current: Opened | null = null;
    let fresh: Promise<Opened> | null = null;
    let retried = false;
    let renewTimer: ReturnType<typeof setTimeout> | undefined;
    const request = () =>
      latest.current.open({ id: site.id }).then((opened) => ({
        path: appPath(opened.path),
        expiresAt: Date.parse(opened.expiresAt),
      }));
    const schedule = (opened: Opened) => {
      clearTimeout(renewTimer);
      const wait = Math.max(0, opened.expiresAt - Date.now() - RENEW_BEFORE_MS);
      renewTimer = setTimeout(() => {
        if (!active) return;
        fresh = request();
        // A failed renewal is tried again when the frame reports the expired address.
        fresh.catch(() => {
          fresh = null;
        });
      }, wait);
    };
    const show = (opened: Opened, page = "") => {
      current = opened;
      schedule(opened);
      setSource({ path: opened.path + page });
    };
    request()
      .then((opened) => {
        if (active) show(opened);
      })
      .catch(() => {
        if (active) setSource("failed");
      });
    const onMessage = (event: MessageEvent) => {
      const own = frame.current?.contentWindow;
      if (!own || event.source !== own || !current) return;
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (data?.type !== HOSTED_WEB_VIEW_EXPIRED_MESSAGE) return;
      const page = relativeAppPage(data.path);
      if (current.expiresAt > Date.now()) {
        // Not expired, yet refused: renew once, then give up.
        if (retried) return setSource("failed");
        retried = true;
        fresh = null;
      }
      const renewed = fresh;
      fresh = null;
      // A renewal fetched long ago may have expired too.
      const next = renewed
        ? renewed.then((opened) => (opened.expiresAt - Date.now() > 5_000 ? opened : request()))
        : request();
      next
        .then((opened) => {
          if (active) show(opened, page);
        })
        .catch(() => {
          if (active) setSource("failed");
        });
    };
    window.addEventListener("message", onMessage);
    return () => {
      active = false;
      clearTimeout(renewTimer);
      window.removeEventListener("message", onMessage);
    };
  }, [shared, site.id, site.slug, frame]);
  return source;
}

/**
 * The published revision of one app in its opaque sandbox, with the host capability bridge
 * and its consent prompt. Shared by the Hifa Store page and the chrome-free run route, so
 * both answer exactly the iframe they render and grant only the frozen revision's rights.
 */
export function HostedAppFrame({
  site,
  client,
  className = "hw-site-frame",
}: {
  site: Pick<HostedWebCard, "id" | "slug" | "title" | "revision" | "capabilities" | "role" | "visibility">;
  client: WebsClient;
  className?: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const userId = useQueryUserId();
  const capabilities = site.capabilities ?? [];
  const { consent, dialog } = useHostedAppConsent(site.id, userId, site.title);
  const source = useFrameSource(site, client, frame);
  useAppStorageBridge(
    frame,
    {
      id: site.id,
      preview: false,
      storage: capabilities.includes("storage"),
      files: capabilities.includes("files"),
      downloads: capabilities.includes("downloads"),
      user: capabilities.includes("user"),
      db: capabilities.includes("db"),
      connectors: capabilities.includes("connectors"),
      model: capabilities.includes("model"),
      self: capabilities.includes("self") && site.role !== undefined && hostedWebRoleAtLeast(site.role, "interact"),
      revision: site.revision,
      room: capabilities.includes("room"),
      assets: capabilities.includes("assets"),
      video: capabilities.includes("video"),
    },
    client,
    consent,
  );
  if (source === "failed")
    return (
      <p className={className} role="alert">
        <Trans>The app could not be opened. You may no longer have access to it.</Trans>
      </p>
    );
  return (
    <>
      {/* Mounted from the start so the bridge sees this frame's loads; empty until ready. */}
      <iframe
        ref={frame}
        className={className}
        title={site.title}
        src={source === "loading" ? undefined : source.path}
        {...hostedFrameAttributes(capabilities)}
        referrerPolicy="no-referrer"
      />
      {dialog}
    </>
  );
}
