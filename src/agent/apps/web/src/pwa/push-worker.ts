/// <reference lib="webworker" />
import { ICON_CACHE, iconKey, isNotificationPng, MAX_ICONS, readNotificationIcon } from "./notification-icons.js";
// Preserve validation for legacy messages. Their approximate artwork isn't an identity.
const NOTIFICATION_AVATARS = new Set([
  "mushroom", "sprout", "branch", "node", "spore", "colony",
  "hypha", "nexus", "bridge", "loop", "crest", "weave",
]);

const NOTICE_COPY = {
  en: {
    completion: ["Reply ready", "Open the chat to read the reply."],
    failure: ["Task interrupted", "Open the chat to see what happened."],
    help: ["Your Mico needs an answer", "Open the chat to reply."],
    takeover: ["Your Mico needs your help", "Open the chat to continue."],
  },
  es: {
    completion: ["Respuesta lista", "Abre el chat para leerla."],
    failure: ["Tarea interrumpida", "Abre el chat para ver qué ha pasado."],
    help: ["Tu Mico espera una respuesta", "Abre el chat para responder."],
    takeover: ["Tu Mico necesita tu ayuda", "Abre el chat para continuar."],
  },
} as const;

/**
 * Kinds that ride beside `failure` (refined failures and pc_away); older servers never send them
 * and older workers ignore the field.
 */
const DETAIL_COPY = {
  en: {
    not_started: ["Could not start", "A message or routine could not start. Open the chat for details."],
    helper_failed: ["Part of the work failed", "A helper or teammate could not finish. Open the chat for details."],
    usage_limit: ["Usage limit reached", "Your Mico stopped at a usage limit. Open the chat for details."],
    sign_in: ["Provider sign-in needed", "Your Mico needs you to sign in to its provider again or reconnect it."],
    pc_away: ["Work is waiting for a PC", "One of your PCs has been away and work is waiting for it. Open Mycellios to see it."],
  },
  es: {
    not_started: ["No se pudo empezar", "Un mensaje o una rutina no pudo empezar. Abre el chat para ver por qué."],
    helper_failed: ["Falló una parte del trabajo", "Un ayudante o un compañero no pudo terminar. Abre el chat para ver qué ha pasado."],
    usage_limit: ["Límite de uso alcanzado", "Tu Mico se ha detenido por un límite de uso. Abre el chat para ver los detalles."],
    sign_in: ["Hay que conectar el proveedor", "Tu Mico necesita que vuelvas a iniciar sesión en su proveedor o lo conectes de nuevo."],
    pc_away: ["Hay trabajo esperando a un PC", "Uno de tus PCs lleva tiempo apagado y hay trabajo esperándolo. Abre Mycellios para verlo."],
  },
} as const;

/** Independent of the shell cache/update protocol. No remote URL is accepted from a push. */
type PushPayload = {
  version: 1;
  id: string;
  accountId: string;
  title: string;
  body: string;
  kind?: keyof typeof NOTICE_COPY.en;
  /** A refined failure kind; an unknown one falls back to the kind's copy. */
  detail?: keyof typeof DETAIL_COPY.en;
  suggestion?: boolean;
  silent?: boolean;
  reminderCount?: number;
  preview?: boolean;
  avatar?: string;
  avatarArt?: string;
  avatarVersion?: string;
  botId: string;
  threadId: string;
  spaceId: string;
  groupId?: string;
  taskThreadId?: string;
  lookRunId?: string;
  tag: string;
  expiresAt: number;
};
const ID = /^[A-Za-z0-9_-]{1,160}$/;
export function parsePushPayload(value: unknown, now = Date.now()): PushPayload | null {
  if (!value || typeof value !== "object") return null;
  const p = { ...value } as PushPayload;
  // Already queued payloads retain their privacy/identity checks and use new art.
  const legacy: Readonly<Record<string, string>> = {
    fox: "sprout", hedgehog: "crest", frog: "nexus", moth: "branch", snail: "loop",
    owl: "spore", turtle: "colony", axolotl: "node", crab: "hypha", fish: "spore",
    octopus: "weave", raven: "bridge", hare: "sprout", otter: "colony",
  };
  if (p.avatar && Object.hasOwn(legacy, p.avatar)) p.avatar = legacy[p.avatar];
  if (p.avatarArt && Object.hasOwn(legacy, p.avatarArt)) p.avatarArt = legacy[p.avatarArt];
  // A newer server may refine kinds this worker does not know yet; it keeps the base copy.
  if (p.detail !== undefined && (typeof p.detail !== "string" || !Object.hasOwn(DETAIL_COPY.en, p.detail))) delete p.detail;
  if (
    p.version !== 1 ||
    (p.suggestion !== undefined && (p.suggestion !== true || p.kind !== "completion" || p.groupId !== undefined || p.taskThreadId !== undefined)) ||
    ![p.accountId, p.botId, p.threadId, p.spaceId].every(
      (v) => typeof v === "string" && ID.test(v),
    ) ||
    [p.groupId, p.taskThreadId].some((id) => id !== undefined && (typeof id !== "string" || !ID.test(id))) ||
    (p.lookRunId !== undefined && (typeof p.lookRunId !== "string" || !ID.test(p.lookRunId) ||
      p.kind !== "completion" || p.groupId !== undefined || p.suggestion === true)) ||
    typeof p.id !== "string" ||
    p.id.length > 400 ||
    typeof p.title !== "string" ||
    p.title.length > 100 ||
    typeof p.body !== "string" ||
    p.body.length > 200 ||
    (p.kind !== undefined && (typeof p.kind !== "string" || !Object.hasOwn(NOTICE_COPY.en, p.kind))) ||
    (p.preview !== undefined && typeof p.preview !== "boolean") ||
    [p.avatar, p.avatarArt].some((art) => art !== undefined && !NOTIFICATION_AVATARS.has(art)) ||
    p.tag !== `mycellios:${p.threadId}` ||
    !Number.isFinite(p.expiresAt) ||
    p.expiresAt <= now ||
    p.expiresAt > now + 360_000
  )
    return null;
  return p;
}

export function pushNotification(p: PushPayload, scopeUrl: string, language: string) {
  const spanish = /^es(?:-|$)/i.test(language);
  const copy = p.detail
    ? DETAIL_COPY[spanish ? "es" : "en"][p.detail]
    : NOTICE_COPY[spanish ? "es" : "en"][p.kind ?? "completion"];
  const count = spanish && p.preview && p.kind === "help" ? p.reminderCount : undefined;
  const reminder = count && Number.isInteger(count) && count > 0 && count <= 1000
    ? count === 1 ? "Tienes una solicitud pendiente." : `Tienes ${count} solicitudes pendientes.`
    : undefined;
  return {
    title: p.suggestion ? "Mycellios" : copy && !p.preview ? copy[0] : p.title,
    options: {
      body: reminder ?? (p.suggestion ? (spanish ? "Tienes una sugerencia privada." : "You have a private suggestion.") : copy ? (p.preview && p.body.trim() ? p.body : copy[1]) : p.body),
      tag: p.tag,
      badge: new URL("mycellios/notification-badge.png", scopeUrl).href,
      icon: new URL("mycellios/app-icon-v2-192.png", scopeUrl).href,
      actions: [{ action: "open-chat", title: p.suggestion ? (spanish ? "Abrir" : "Open") : spanish ? "Abrir chat" : "Open chat" }],
      // noticeId lets an answer on another device close exactly this notice.
      data: { url: pushChatUrl(p, scopeUrl), pushAccountId: p.accountId, botId: p.botId, noticeId: p.id },
    },
  };
}
export function pushChatUrl(
  p: Pick<PushPayload, "botId" | "groupId" | "spaceId" | "taskThreadId" | "suggestion" | "lookRunId">,
  scopeUrl: string,
) {
  const url = new URL(
    p.suggestion ? "app" : p.groupId ? `app/g/${encodeURIComponent(p.groupId)}` : `app/${encodeURIComponent(p.botId)}`,
    scopeUrl,
  );
  url.searchParams.set("noticeSpace", p.spaceId);
  if (p.suggestion) {
    url.searchParams.set("settings", "proactivity");
    url.searchParams.set("space", p.spaceId);
    url.searchParams.set("followUps", "list");
  }
  if (!p.groupId && p.taskThreadId) url.searchParams.set("task", p.taskThreadId);
  if (p.lookRunId) url.searchParams.set("look", p.lookRunId);
  return url.href;
}

/** A request answered on another device: close its notice without showing anything. */
type DismissPayload = { version: 2; type: "dismiss"; id: string; accountId: string; notice: string; threadId: string; expiresAt: number };
export function parseDismissPayload(value: unknown, now = Date.now()): DismissPayload | null {
  if (!value || typeof value !== "object") return null;
  const p = value as DismissPayload;
  return p.version === 2 && p.type === "dismiss" && [p.accountId, p.threadId].every((v) => typeof v === "string" && ID.test(v)) &&
    typeof p.notice === "string" && p.notice.length > 0 && p.notice.length <= 400 && typeof p.id === "string" && p.id.length <= 420 &&
    Number.isFinite(p.expiresAt) && p.expiresAt > now && p.expiresAt <= now + 360_000 ? p : null;
}

type DeviceNotificationPreferences = { enabled?: boolean; preview?: boolean; sound?: boolean; mutedUntil?: number; attentionOnly?: boolean };
/** Device privacy and pause survive a closed PWA; the account's server policy stays authoritative. */
export function devicePushNotification(p: Parameters<typeof pushNotification>[0], scopeUrl: string, language: string,
  preferences: DeviceNotificationPreferences = {}, now = Date.now()) {
  if (preferences.enabled === false || typeof preferences.mutedUntil === "number" && preferences.mutedUntil > now ||
    preferences.attentionOnly && (!p.kind || p.kind === "completion")) return null;
  const notice = pushNotification({ ...p, preview: p.preview === true && preferences.preview !== false }, scopeUrl, language);
  return { ...notice, options: { ...notice.options, silent: preferences.sound === false || (p.kind === "completion" && p.silent === true) } };
}

export function installPushWorker(scope: ServiceWorkerGlobalScope) {
  // Durable and origin-local: reject in-flight messages for a signed-out or switched account.
  const bindingCache = "mycellios-push-binding-v1";
  const bindingUrl = new URL("__push_binding", scope.registration.scope).href;
  const preferencesUrl = new URL("__push_device_preferences", scope.registration.scope).href;
  const getPreferences = async () => {
    const saved = await (await scope.caches.open(bindingCache)).match(preferencesUrl);
    try { return saved ? await saved.json() as { accountId: string; preferences: DeviceNotificationPreferences } : null; } catch { return null; }
  };
  const getAccount = async () =>
    (await (await scope.caches.open(bindingCache)).match(bindingUrl))?.text();
  // Serialize account changes, icon writes and deliveries, including sign-out during a cache read.
  let pending = Promise.resolve();
  scope.addEventListener("message", (event) => {
    const data = event.data;
    if (!data || (data.type !== "mycellios:push-binding" && data.type !== "mycellios:push-icon")) return;
    const source = event.source;
    if (
      !source ||
      !("url" in source) ||
      new URL(source.url).origin !== scope.location.origin ||
      !source.url.startsWith(scope.registration.scope)
    )
      return;
    const update = pending.then(async () => {
      if (data.type === "mycellios:push-icon") {
        const key = iconKey(scope.registration.scope, data);
        if (!key || typeof data.png !== "string" || !isNotificationPng(data.png) ||
            await getAccount() !== data.accountId) return;
        const device = await getPreferences();
        if (!device || device.accountId !== data.accountId || !device.preferences.preview || !device.preferences.enabled) return;
        const icons = await scope.caches.open(ICON_CACHE);
        await icons.put(key, new Response(data.png));
        const entries = await icons.keys();
        for (const entry of entries.slice(0, Math.max(0, entries.length - MAX_ICONS))) await icons.delete(entry);
        return;
      }
      const cache = await scope.caches.open(bindingCache);
      const previous = await getAccount();
      const oldPreferences = await getPreferences();
      if (typeof data.accountId === "string" && ID.test(data.accountId)) {
        await cache.put(bindingUrl, new Response(data.accountId));
        if (data.preferences && typeof data.preferences === "object") {
          const input = data.preferences;
          const preferences: DeviceNotificationPreferences = { enabled: input.enabled !== false, preview: input.preview !== false, sound: input.sound !== false,
            attentionOnly: input.attentionOnly === true, mutedUntil: typeof input.mutedUntil === "number" && Number.isFinite(input.mutedUntil) ? input.mutedUntil : 0 };
          await cache.put(preferencesUrl, Response.json({ accountId: data.accountId, preferences }));
        } else if (previous !== data.accountId) await cache.delete(preferencesUrl);
      } else {
        await cache.delete(bindingUrl);
        await cache.delete(preferencesUrl);
      }
      if (!data.accountId || previous !== data.accountId || data.preferences?.preview === false || data.preferences?.enabled === false)
        await scope.caches.delete(ICON_CACHE).catch(() => false);
      event.ports[0]?.postMessage("bound");
      if (previous !== data.accountId || data.preferences?.enabled === false ||
        data.preferences?.preview === false && oldPreferences?.preferences.preview !== false)
        for (const notice of await scope.registration.getNotifications()) notice.close();
      if (typeof data.botId === "string" && ID.test(data.botId)) {
        for (const notice of await scope.registration.getNotifications()) {
          if (notice.data?.botId === data.botId) notice.close();
        }
      }
      if (typeof data.threadId === "string" && ID.test(data.threadId)) {
        for (const notice of await scope.registration.getNotifications({
          tag: `mycellios:${data.threadId}`,
        }))
          notice.close();
      }
    });
    pending = update.catch(() => undefined);
    event.waitUntil(update);
  });
  const pushReceiptUrl = (path: string) => new URL(`__push_receipt/${path}`, scope.registration.scope).href;
  const closedRequestKey = (accountId: string, notice: string) =>
    pushReceiptUrl(`closed/${encodeURIComponent(accountId)}/${encodeURIComponent(notice)}`);
  const pruneReceipts = async (receipts: Cache) => {
    for (const receipt of await receipts.keys()) {
      const expiry = Number(await (await receipts.match(receipt))?.text());
      if (expiry < Date.now()) await receipts.delete(receipt);
    }
  };
  scope.addEventListener("push", (event) => {
    const delivery = pending.then(async () => {
      let value: unknown;
      try {
        value = event.data?.json();
      } catch {
        return;
      }
      const dismissal = parseDismissPayload(value);
      if (dismissal) {
        if ((await getAccount()) !== dismissal.accountId) return;
        // A provider can deliver the close before the original alert, including across restarts.
        const receipts = await scope.caches.open("mycellios-push-receipts-v1");
        await receipts.put(closedRequestKey(dismissal.accountId, dismissal.notice),
          new Response(String(dismissal.expiresAt)));
        for (const notice of await scope.registration.getNotifications({ tag: `mycellios:${dismissal.threadId}` })) {
          if (notice.data?.noticeId === dismissal.notice) notice.close();
        }
        await pruneReceipts(receipts);
        return;
      }
      const p = parsePushPayload(value);
      if (!p || (await getAccount()) !== p.accountId) return;
      // Serial SW events use a persistent receipt; a restart cannot replay a delivered event.
      const receipts = await scope.caches.open("mycellios-push-receipts-v1");
      const key = pushReceiptUrl(encodeURIComponent(p.id));
      if (await receipts.match(key)) return;
      const closed = await receipts.match(closedRequestKey(p.accountId, p.id));
      if (closed && Number(await closed.text()) > Date.now()) return;
      // Foreground suppression happens in the server presence hold before transport.
      const device = await getPreferences();
      const notice = devicePushNotification(p, scope.registration.scope, scope.navigator.language,
        device?.accountId === p.accountId ? device.preferences : undefined);
      if (!notice) return;
      if (device?.accountId === p.accountId && device.preferences.preview === true) {
        const icon = await readNotificationIcon(scope.caches, scope.registration.scope, p);
        if (icon) notice.options.icon = icon;
      }
      if ((await getAccount()) !== p.accountId) return;
      await scope.registration.showNotification(notice.title, notice.options);
      await receipts.put(key, new Response(String(p.expiresAt)));
      await pruneReceipts(receipts);
    });
    pending = delivery.catch(() => undefined);
    event.waitUntil(delivery);
  });
  return getAccount;
}
