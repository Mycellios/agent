import { expect, it, vi } from "vitest";
import { devicePushNotification, installPushWorker, parsePushPayload } from "./push-worker";
const payload = () => parsePushPayload({ version: 1, id: "event", accountId: "owner", botId: "mico", threadId: "thread", spaceId: "space",
  title: "Private Mico", body: "Secret reply", kind: "completion", preview: true, tag: "mycellios:thread", expiresAt: Date.now() + 60_000 })!;
it("keeps device privacy, silence and pause authoritative over a preview-enabled push", () => {
  const p = payload();
  const silent = { ...p, silent: true };
  expect(devicePushNotification(silent, "https://mycellios.test/", "es")?.options.silent).toBe(true);
  for (const kind of ["failure", "help", "takeover"] as const)
    expect(devicePushNotification({ ...silent, kind }, "https://mycellios.test/", "es")?.options.silent).toBe(false);
  const notice = devicePushNotification(p, "https://mycellios.test/", "es", { preview: false, sound: false });
  expect(notice?.title).not.toContain("Private Mico"); expect(notice?.options.body).not.toContain("Secret reply");
  expect(notice?.options.silent).toBe(true);
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { enabled: false })).toBeNull();
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { mutedUntil: 2000 }, 1000)).toBeNull();
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { mutedUntil: 2000 }, 2000)).not.toBeNull();
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { attentionOnly: true })).toBeNull();
  expect(devicePushNotification({ ...p, kind: "help" }, "https://mycellios.test/", "es", { attentionOnly: true })).not.toBeNull();
  expect(devicePushNotification({ ...p, preview: false }, "https://mycellios.test/", "es", { preview: true })?.options.body).not.toContain("Secret reply");
});
it("hides legacy queued payloads without event-kind metadata", () => {
  const p = { ...payload(), kind: undefined };
  const notice = devicePushNotification(p, "https://mycellios.test/", "es", { preview: false });
  expect(notice?.title).not.toContain("Private Mico"); expect(notice?.options.body).not.toContain("Secret reply");
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { attentionOnly: true })).toBeNull();
});
it("persists device preferences across worker restarts and clears them on sign-out", async () => {
  const caches = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, (event: any) => void>();
  const shown = vi.fn(async () => {}), close = vi.fn();
  const scope = { registration: { scope: "https://mycellios.test/", showNotification: shown, getNotifications: async () => [{ close }] },
    navigator: { language: "en" }, location: { origin: "https://mycellios.test" },
    addEventListener: (name: string, fn: any) => listeners.set(name, fn),
    caches: { delete: async (name: string) => caches.delete(name), open: async (name: string) => {
      const rows = caches.get(name) ?? new Map<string, Response>(); caches.set(name, rows);
      return { match: async (key: string) => rows.get(key)?.clone(), put: async (key: string, value: Response) => { rows.set(key, value.clone()); },
        delete: async (key: string) => rows.delete(key), keys: async () => [...rows.keys()] };
    } } };
  const dispatch = async (name: string, input: object) => { let work: Promise<void> = Promise.resolve(); listeners.get(name)!({ ...input, waitUntil: (promise: Promise<void>) => { work = promise; } }); await work; };
  installPushWorker(scope as unknown as ServiceWorkerGlobalScope);
  await dispatch("message", { data: { type: "mycellios:push-binding", accountId: "owner", preferences: { preview: false, sound: false } }, source: { url: "https://mycellios.test/app" }, ports: [] });
  installPushWorker(scope as unknown as ServiceWorkerGlobalScope);
  await dispatch("push", { data: { json: payload } });
  expect(shown).toHaveBeenCalledOnce(); expect(shown.mock.calls[0]).toEqual([expect.not.stringContaining("Private Mico"), expect.objectContaining({ silent: true, body: expect.not.stringContaining("Secret reply") })]);
  const source = { url: "https://mycellios.test/app" };
  await dispatch("message", { source, ports: [], data: { type: "mycellios:push-binding", accountId: "owner", preferences: { preview: true } } });
  const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAGAAAABgAAAA";
  const avatarVersion = "a".repeat(64);
  await dispatch("message", { source, data: { ...payload(), type: "mycellios:push-icon", avatarVersion, png } });
  installPushWorker(scope as unknown as ServiceWorkerGlobalScope);
  await dispatch("push", { data: { json: () => ({ ...payload(), id: "valid", avatarVersion }) } });
  expect(shown).toHaveBeenLastCalledWith("Private Mico", expect.objectContaining({ icon: png }));
  for (const change of [{ spaceId: "other" }, { botId: "other" }, { avatarVersion: "b".repeat(64) },
    { avatarVersion: "../path" }, { groupId: "group" }, { preview: false }, { suggestion: true }]) {
    await dispatch("push", { data: { json: () => ({ ...payload(), id: JSON.stringify(change), avatarVersion, ...change }) } });
    expect(shown).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({ icon: "https://mycellios.test/mycellios/app-icon-v2-192.png" }));
  }
  shown.mockClear();
  await dispatch("message", { data: { type: "mycellios:push-binding", accountId: null }, source: { url: "https://mycellios.test/app" }, ports: [] });
  await dispatch("push", { data: { json: () => ({ ...payload(), id: "next" }) } });
  expect(shown).not.toHaveBeenCalled(); expect(close).toHaveBeenCalled();
  expect(caches.has("mycellios-notification-icons-v1")).toBe(false);
});
it("keeps an indefinite device pause in force", () => {
  expect(devicePushNotification(payload(), "https://mycellios.test/", "en", { mutedUntil: Date.parse("9999-12-31T23:59:59.999Z") })).toBeNull();
});
it("closes only the answered request's notice when another device answers it", async () => {
  const listeners = new Map<string, (event: any) => void>();
  const answered = { data: { noticeId: "event-ask" }, close: vi.fn() };
  const newer = { data: { noticeId: "event-done" }, close: vi.fn() };
  const shown = vi.fn(async () => {});
  const getNotifications = vi.fn(async () => [answered, newer]);
  const rows = new Map<string, Response>();
  const scope = { registration: { scope: "https://mycellios.test/", showNotification: shown, getNotifications },
    navigator: { language: "en" }, location: { origin: "https://mycellios.test" },
    addEventListener: (name: string, fn: any) => listeners.set(name, fn),
    caches: { delete: async () => false, open: async () => ({ match: async (key: string) => rows.get(key)?.clone(), put: async (key: string, value: Response) => { rows.set(key, value.clone()); },
      delete: async (key: string) => rows.delete(key), keys: async () => [...rows.keys()] }) } };
  const dispatch = async (name: string, input: object) => { let work: Promise<void> = Promise.resolve(); listeners.get(name)!({ ...input, waitUntil: (promise: Promise<void>) => { work = promise; } }); await work; };
  installPushWorker(scope as unknown as ServiceWorkerGlobalScope);
  await dispatch("message", { data: { type: "mycellios:push-binding", accountId: "owner" }, source: { url: "https://mycellios.test/app" }, ports: [] });
  // Binding a new account clears older notices; only the close below matters here.
  answered.close.mockClear(); newer.close.mockClear();
  const close = { version: 2, type: "dismiss", id: "dismiss:event-ask", accountId: "owner", notice: "event-ask", threadId: "thread", expiresAt: Date.now() + 60_000 };
  await dispatch("push", { data: { json: () => ({ ...close, accountId: "someone-else" }) } });
  expect(answered.close).not.toHaveBeenCalled();
  await dispatch("push", { data: { json: () => close } });
  expect(getNotifications).toHaveBeenLastCalledWith({ tag: "mycellios:thread" });
  expect(answered.close).toHaveBeenCalledOnce(); expect(newer.close).not.toHaveBeenCalled(); expect(shown).not.toHaveBeenCalled();
  // The answer can overtake the original notice in the transport, even across restarts.
  installPushWorker(scope as unknown as ServiceWorkerGlobalScope);
  await dispatch("push", { data: { json: () => ({ ...payload(), id: "event-ask", kind: "help" }) } });
  expect(shown).not.toHaveBeenCalled();
  await dispatch("push", { data: { json: () => ({ ...payload(), id: "event-new", kind: "help" }) } });
  expect(shown).toHaveBeenCalledOnce();
});

it("localizes grouped reminders without leaking the count through hidden previews", () => {
  const p = { ...payload(), id: "remind:event", reminderCount: 2, kind: "help" as const, body: "2 requests are still waiting for your answer." };
  expect(devicePushNotification(p, "https://mycellios.test/", "es")?.options.body).toBe("Tienes 2 solicitudes pendientes.");
  expect(devicePushNotification(p, "https://mycellios.test/", "es", { preview: false })?.options.body).not.toContain("2");
});
