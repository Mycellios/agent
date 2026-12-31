export const ICON_CACHE = "mycellios-notification-icons-v1";
export const MAX_ICONS = 128;
export type NotificationIdentity = {
  accountId: string;
  spaceId: string;
  botId: string;
  avatarVersion?: string;
};

export function iconKey(scope: string, identity: NotificationIdentity) {
  const { accountId, spaceId, botId, avatarVersion } = identity;
  if (
    ![accountId, spaceId, botId].every(
      (id) => typeof id === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(id),
    ) ||
    typeof avatarVersion !== "string" ||
    !/^[a-f0-9]{64}$/.test(avatarVersion)
  )
    return;
  return new URL(`__notification_icon/${accountId}/${spaceId}/${botId}/${avatarVersion}`, scope)
    .href;
}

export function isNotificationPng(value: string) {
  return (
    value.length <= 65536 &&
    /^data:image\/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABg[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

export async function readNotificationIcon(
  storage: CacheStorage,
  scope: string,
  payload: NotificationIdentity & { preview?: boolean; groupId?: string; suggestion?: boolean },
) {
  if (payload.preview !== true || payload.groupId || payload.suggestion) return;
  const key = iconKey(scope, payload);
  if (!key) return;
  try {
    const response = await (await storage.open(ICON_CACHE)).match(key);
    const png = await response?.text();
    if (png && isNotificationPng(png)) return png;
  } catch {
    /* Cache eviction must not suppress a notice. */
  }
}
