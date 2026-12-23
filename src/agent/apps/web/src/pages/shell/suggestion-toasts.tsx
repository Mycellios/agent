import { useEffect, useRef } from "react";
import { useLingui } from "@lingui/react/macro";
import { toast } from "@mycellios/ui-web";
import {
  notificationPreferences,
  subscribeNotifications,
} from "../../lib/notification-preferences";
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
    bots.filter((b) => b.unread).map((b) => [b.spaceId, b.unreadCount]),
  );
  const shown = useRef(new Set<string>());
  useEffect(() => {
    const clear = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (shown.current.delete(id)) toast.dismiss(id);
    };
    window.addEventListener("mycellios:follow-up-read", clear);
    return () => {
      window.removeEventListener("mycellios:follow-up-read", clear);
      for (const id of shown.current) toast.dismiss(id);
      shown.current.clear();
    };
  }, [userId]);
  useEffect(() => {
    const spaces = new Set(
      (JSON.parse(unread) as [string, number | null][]).map(([space]) => space),
    );
    if (!spaces.size) return;
    let disposed = false;
    const allowed = () => {
      const prefs = notificationPreferences(userId);
      return (
        !disposed &&
        document.visibilityState === "visible" &&
        document.hasFocus() &&
        prefs.enabled &&
        !prefs.attentionOnly &&
        prefs.mutedUntil <= Date.now()
      );
    };
    const check = () => {
      if (!allowed()) return;
      for (const space of spaces) {
        void rpcForSpace(space)
          .preferences.followUpNotice({ action: "show" })
          .then((result) => {
            if (!result || !allowed() || shown.current.has(result.id)) return;
            const id = result.id;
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
    check();
    // Recheck if the unread counter is already saturated or a mute expires.
    const timer = window.setInterval(check, 30000);
    window.addEventListener("focus", check);
    const unsubscribe = subscribeNotifications(userId, check);
    return () => {
      disposed = true;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [userId, unread]);
  return null;
}
