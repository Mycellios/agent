import { type Bot, isBotAvatarValue } from "@mycellios/contracts";
import { useEffect, useMemo, useState } from "react";
import { isNotificationPng, MAX_ICONS } from "../pwa/notification-icons";
import { androidNotificationRequest, isAndroidHost } from "./android-host";
import { desktopBridge } from "./desktop";
import { notificationPreferences, subscribeNotifications } from "./notification-preferences";

type Icon = { color: string; png: string };
const icons = new Map<string, Icon>();
const key = (account: string, space: string, bot: string) => JSON.stringify([account, space, bot]);

export function pageNotificationIcon(account: string, space: string, bot: string, color?: string) {
  const icon = icons.get(key(account, space, bot));
  return icon && (color === undefined || color === icon.color) ? icon.png : undefined;
}

async function avatarFingerprint(color: string) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(color));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function useNotificationIcons(
  accountId: string | undefined,
  spaceId: string | null,
  bots: Bot[],
) {
  const [revision, refresh] = useState(0);
  const roster = useMemo(
    () =>
      JSON.stringify(
        bots
          .filter(
            (bot) =>
              bot.spaceId === spaceId &&
              !bot.archivedAt &&
              bot.color.startsWith("#") &&
              isBotAvatarValue(bot.color),
          )
          .slice(0, MAX_ICONS)
          .map((bot) => [bot.id, bot.color]),
      ),
    [bots, spaceId],
  );
  useEffect(() => {
    if (!accountId || desktopBridge()) return;
    const changed = () => refresh((value) => value + 1);
    const unsubscribe = subscribeNotifications(accountId, changed);
    window.addEventListener("mycellios:notifications-changed", changed);
    navigator.serviceWorker?.addEventListener("controllerchange", changed);
    return () => {
      unsubscribe();
      window.removeEventListener("mycellios:notifications-changed", changed);
      navigator.serviceWorker?.removeEventListener("controllerchange", changed);
    };
  }, [accountId]);
  useEffect(
    () => () => {
      icons.clear();
    },
    [accountId, spaceId],
  );
  useEffect(() => {
    if (!accountId || !spaceId || desktopBridge()) return;
    const prefs = notificationPreferences(accountId);
    if (!prefs.enabled || !prefs.preview) {
      icons.clear();
      return;
    }
    const rows = JSON.parse(roster) as [string, string][];
    const retained = new Map(rows.map(([botId, color]) => [key(accountId, spaceId, botId), color]));
    for (const [id, icon] of icons) if (retained.get(id) !== icon.color) icons.delete(id);
    if (!rows.length) return;
    const android = isAndroidHost();
    if (!android && (typeof Notification === "undefined" || Notification.permission !== "granted"))
      return;
    let stopped = false;
    const sync = async () => {
      const status = android
        ? await androidNotificationRequest("status", { accountId })
        : undefined;
      if (android && (!status?.registered || status.permission !== "granted" || !status.epoch))
        return;
      const worker =
        !android && navigator.serviceWorker
          ? (await navigator.serviceWorker.getRegistration().catch(() => undefined))?.active
          : undefined;
      const { renderNotificationAvatar } = await import("./notification-avatar");
      // Oldest files go first in smaller caches of earlier APKs: send the top of the list last.
      for (const [botId, color] of [...rows].reverse()) {
        if (stopped) return;
        try {
          const png =
            pageNotificationIcon(accountId, spaceId, botId, color) ??
            (await renderNotificationAvatar(botId, color));
          if (!png || !isNotificationPng(png) || stopped) continue;
          icons.set(key(accountId, spaceId, botId), { color, png });
          const avatarVersion = await avatarFingerprint(color);
          if (stopped) return;
          const icon = { accountId, spaceId, botId, avatarVersion, png };
          if (android)
            await androidNotificationRequest("avatar", { ...icon, epoch: status?.epoch });
          else worker?.postMessage({ type: "mycellios:push-icon", ...icon });
        } catch {
          /* A missing sheet or unavailable host leaves the brand icon. */
        }
      }
    };
    void sync().catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [accountId, spaceId, roster, revision]);
}
