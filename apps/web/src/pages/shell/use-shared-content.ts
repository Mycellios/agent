import { useLingui } from "@lingui/react/macro";
import { toast } from "@mycellios/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SetURLSearchParams } from "react-router-dom";
import { takeAndroidShare } from "../../lib/android-share";
import { appBasePath } from "../../lib/app-path";
import { hasSharedContent, type SharedContent } from "../../lib/shared-content";
import { takeSharedContent } from "../../pwa/share-target";

const SHARE_TOAST = "shared-content";

/**
 * Picks up content from the phone's share sheet: `?share=<id>` from the installed PWA's
 * service worker, or the Android host's `mycellios:share` offer. Each share is read once.
 */
export function useSharedContent(searchParams: URLSearchParams, setSearchParams: SetURLSearchParams) {
  const { t } = useLingui();
  const [content, setContent] = useState<SharedContent | null>(null);
  const alive = useRef(true);
  const handled = useRef(new Set<string>());
  const messages = useRef<{ failed: string; unreadable: (names: string) => string }>({ failed: "", unreadable: () => "" });
  messages.current = {
    failed: t`Could not open what you shared. Try sharing it again.`,
    unreadable: (names: string) => t`Could not read ${names}.`,
  };
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);

  const receive = useCallback((next: SharedContent | null) => {
    if (!alive.current) return;
    if (!next || !hasSharedContent(next)) { toast.error(messages.current.failed, { id: SHARE_TOAST }); return; }
    setContent(next);
  }, []);

  const latest = useRef({ searchParams, setSearchParams });
  latest.current = { searchParams, setSearchParams };
  const shareId = searchParams.get("share");
  useEffect(() => {
    if (!shareId || handled.current.has(shareId)) return;
    handled.current.add(shareId);
    // Drop the one-time id after the bare /app redirect has settled, so the cleanup never
    // navigates back from the reopened chat.
    window.setTimeout(() => {
      const { searchParams: current, setSearchParams: set } = latest.current;
      if (!alive.current || current.get("share") !== shareId) return;
      const next = new URLSearchParams(current);
      next.delete("share");
      set(next, { replace: true });
    }, 0);
    if (shareId === "rejected") { receive(null); return; }
    const base = appBasePath();
    void takeSharedContent(shareId, window.location.origin, base === "/" ? "" : base).then(receive);
  }, [shareId, receive]);

  useEffect(() => {
    const take = () => {
      void takeAndroidShare().then((result) => {
        if (!result) return;
        if (result.failed.length && alive.current) {
          toast.error(messages.current.unreadable(result.failed.join(", ")), { id: `${SHARE_TOAST}-files` });
        }
        receive(result.content);
      }, () => receive(null));
    };
    window.addEventListener("mycellios:share", take);
    take();
    return () => window.removeEventListener("mycellios:share", take);
  }, [receive]);

  const clear = useCallback(() => setContent(null), []);
  return { content, clear };
}
