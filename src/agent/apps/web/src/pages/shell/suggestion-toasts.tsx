import { resumeFollowUpSync } from "../../lib/follow-up-origins";
import { useEffect, useRef } from "react";
import { useLingui } from "@lingui/react/macro";
import { toast } from "@mycellios/ui-web";
import {
  notificationPreferences,
  subscribeNotifications,
} from "../../lib/notification-preferences";
import { hasFocusedNotificationTab, showSystemNotification } from "../../lib/browser-notifications";
import { desktopBridge } from "../../lib/desktop";
import { rpcForSpace } from "../../lib/rpc";

export function SuggestionToasts({
  userId,
  bots,
  open,
}: {
  userId: string;
  bots: { spaceId: string; unread: boolean; unreadCount?: number }[];
  open: (spaceId: string) => void;
}) {
  const { t } = useLingui();
  const openList = useRef(open);
  openList.current = open;
  const unread = JSON.stringify(
    bots.map((b) => [b.spaceId, b.unread, b.unreadCount]),
  );
  const spaceId = bots[0]?.spaceId;
  useEffect(() => {
    if (!userId || !spaceId) return;
    const controller = new AbortController();
    let running = false;
    const sync = () => {
      if (running || controller.signal.aborted) return;
      running = true;
      const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]);
      void resumeFollowUpSync(rpcForSpace(spaceId),userId,signal).then(changed => {
        if (changed && !signal.aborted) window.dispatchEvent(new Event("mycellios:follow-up-profile"));
      }).catch(()=>undefined).finally(() => { running = false; });
    };
    sync();
    window.addEventListener("online",sync);
    window.addEventListener("focus",sync);
    return () => {
      controller.abort();
      window.removeEventListener("online",sync);
      window.removeEventListener("focus",sync);
    };
  },[spaceId,userId]);
  const shown = useRef(new Set<string>());
  const native = useRef(new Set<string>());
  useEffect(() => {
    const clear = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      native.current.delete(id);
      if (shown.current.delete(id)) toast.dismiss(id);
    };
    window.addEventListener("mycellios:follow-up-read", clear);
    return () => {
      window.removeEventListener("mycellios:follow-up-read", clear);
      for (const id of shown.current) toast.dismiss(id);
      shown.current.clear();
      native.current.clear();
    };
  }, [userId]);
  useEffect(() => {
    const rows = JSON.parse(unread) as [string, boolean, number | null][];
    if (!rows.length) return;
    let disposed = false;
    const focused = () => document.visibilityState === "visible" && document.hasFocus();
    const allowed = () => {
      const prefs = notificationPreferences(userId);
      return !disposed && prefs.enabled && !prefs.attentionOnly && prefs.mutedUntil <= Date.now() &&
        (focused() || (desktopBridge()?.notifications && typeof Notification !== "undefined" &&
          Notification.permission === "granted" && !hasFocusedNotificationTab(userId)));
    };
    const check = async () => {
      if (!allowed()) return;
      // Hidden Desktop windows suspend roster refreshes. The server verifies
      // the current unread message and arbitrates this claim with delayed push.
      const hidden = document.visibilityState !== "visible";
      const spaces = new Set(rows.filter(([, unread]) => hidden || unread).map(([space]) => space));
      if (!spaces.size) return;
      if (!focused()) {
        const status = await desktopBridge()?.notifications?.status().catch(() => null);
        if (!status?.supported || !allowed()) return;
      }
      for (const space of spaces) {
        void rpcForSpace(space)
          .preferences.followUpNotice({ action: "show" })
          .then((result) => {
            if (!result || !allowed() || shown.current.has(result.id) || native.current.has(result.id)) return;
            const id = result.id;
            if (!focused()) {
              const query = new URLSearchParams({ noticeSpace: space, settings: "proactivity", space, followUps: "list" });
              native.current.add(id);
              if (native.current.size > 50) native.current.delete(native.current.values().next().value!);
              return showSystemNotification("Mycellios", t`You have a private suggestion.`,
                `mycellios:${userId}:suggestion:${id}`, "/app?" + query, notificationPreferences(userId).sound);
            }
            shown.current.add(id);
            toast.info(t`You have a private suggestion.`, {
              id,
              duration: 12000,
              onAutoClose: () => shown.current.delete(id),
              onDismiss: () => shown.current.delete(id),
              action: {
                label: t`Open`,
                onClick: () => openList.current(space),
              },
            });
          })
          .catch(() => undefined);
      }
    };
    void check();
    // Recheck if the unread counter is already saturated or a mute expires.
    const timer = window.setInterval(check, 30000);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    const unsubscribe = subscribeNotifications(userId, check);
    return () => {
      disposed = true;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [userId, unread]);
  return null;
}
