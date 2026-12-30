import { describe, expect, it, vi } from "vitest";
import {
  NOTIFICATION_KINDS,
  NOTIFICATIONS_PAUSED_UNTIL_RESUMED,
  NotificationSettingsSchema,
  notificationAllowed,
  validNotificationPause,
  WebPushSubscriptionSchema,
} from "@mycellios/contracts";
import {
  notificationAvatarVersion,
  notificationChannels,
  privateNotification,
  silentPushAllowed,
  validatePushEndpoint,
  webPushConfig,
} from "./web-push.js";
import type { WebPushService } from "./web-push.js";
import type {
  AdapterContext,
  NotificationMessage,
  NotificationProvider,
} from "@mycellios/adapter-kit";
import webpush from "web-push";

const message: NotificationMessage = {
  kind: "completion",
  title: "A private project",
  body: "Confidential content",
  botId: "bot",
  threadId: "thread",
};
describe("notification policy and privacy", () => {
  it("defaults to important updates without content previews", () => {
    const settings = NotificationSettingsSchema.parse({});
    expect(settings).toEqual({ level: "all", previews: false, mutedUntil: null, bots: {}, taskReplies: true });
    expect(notificationAllowed(settings, "bot", "completion")).toBe(true);
    expect(privateNotification(message, false)).toEqual({
      title: "Mycellios",
      body: expect.not.stringContaining("Confidential"),
    });
  });
  it.each(["help", "takeover", "usage_limit", "sign_in", "pc_away"] as const)("needs-me includes %s", (kind) => {
    expect(
      notificationAllowed(NotificationSettingsSchema.parse({ level: "needs_me" }), "bot", kind),
    ).toBe(true);
  });
  it.each(["completion", "failure", "not_started", "helper_failed"] as const)("needs-me keeps %s quiet", (kind) => {
    expect(notificationAllowed(NotificationSettingsSchema.parse({ level: "needs_me" }), "bot", kind)).toBe(false);
  });
  it("honors per-Mico overrides, but never bypasses master off or pause", () => {
    const settings = NotificationSettingsSchema.parse({
      level: "needs_me",
      bots: { bot: "all", quiet: "off" },
    });
    expect(notificationAllowed(settings, "other", "completion")).toBe(false);
    expect(notificationAllowed(settings, "bot", "completion")).toBe(true);
    expect(notificationAllowed(settings, "quiet", "help")).toBe(false);
    expect(notificationAllowed({ ...settings, level: "off" }, "bot", "help")).toBe(false);
    expect(
      notificationAllowed(
        { ...settings, mutedUntil: new Date(2000).toISOString() },
        "bot",
        "help",
        1000,
      ),
    ).toBe(false);
    expect(
      notificationAllowed(
        { ...settings, mutedUntil: new Date(2000).toISOString() },
        "bot",
        "help",
        2001,
      ),
    ).toBe(true);
  });
  it("redacts credentials even in opt-in previews, and bounds the payload", () => {
    const value = privateNotification(
      {
        ...message,
        body: "token=secret-value Bearer secret-auth sk-secretkey " + "a".repeat(1000),
      },
      true,
    );
    expect(value.body).not.toMatch(/secret-value|secret-auth|sk-secretkey/);
    expect(value.body.length).toBeLessThanOrEqual(200);
  });
  it.each(NOTIFICATION_KINDS)("hidden previews of %s name neither the Mico nor the text", (kind) => {
    const value = privateNotification({ ...message, kind, title: "Research", body: "Confidential content" }, false);
    expect(value.title).toBe("Mycellios");
    expect(value.body).not.toMatch(/Research|Confidential/);
    expect(value.body.length).toBeGreaterThan(0);
  });
  it("lets the task-replies switch silence task conversations but never their requests", () => {
    const off = NotificationSettingsSchema.parse({ taskReplies: false });
    const task = { taskConversation: true };
    for (const kind of ["completion", "failure", "not_started", "helper_failed"] as const) {
      expect(notificationAllowed(off, "bot", kind, Date.now(), task)).toBe(false);
      expect(notificationAllowed(off, "bot", kind)).toBe(true);
      expect(notificationAllowed(NotificationSettingsSchema.parse({}), "bot", kind, Date.now(), task)).toBe(true);
    }
    for (const kind of ["help", "takeover", "usage_limit", "sign_in"] as const)
      expect(notificationAllowed(off, "bot", kind, Date.now(), task)).toBe(true);
  });
  it("accepts pauses up to seven days or until turned back on", () => {
    const now = Date.UTC(2026, 10, 22);
    expect(validNotificationPause(new Date(now + 86_400_000).toISOString(), now)).toBe(true);
    expect(validNotificationPause(new Date(now + 8 * 86_400_000).toISOString(), now)).toBe(false);
    expect(validNotificationPause(NOTIFICATIONS_PAUSED_UNTIL_RESUMED, now)).toBe(true);
    expect(notificationAllowed(NotificationSettingsSchema.parse({ mutedUntil: NOTIFICATIONS_PAUSED_UNTIL_RESUMED }), "bot", "help", now)).toBe(false);
  });
  it("never sends a silent close to Apple push", () => {
    expect(silentPushAllowed("https://web.push.apple.com/device")).toBe(false);
    expect(silentPushAllowed("https://fcm.googleapis.com/fcm/send/device")).toBe(true);
  });
  it("requires valid subscription key sizes", () => {
    expect(
      WebPushSubscriptionSchema.safeParse({
        endpoint: "https://fcm.googleapis.com/fcm/send/test",
        keys: { p256dh: "a", auth: "b" },
      }).success,
    ).toBe(false);
  });
});
describe("vendor transport boundary", () => {
  it("uses encrypted Web Push transport with VAPID, without sending the payload in plaintext", () => {
    const keys = webpush.generateVAPIDKeys();
    const request = webpush.generateRequestDetails(
      {
        endpoint: "https://fcm.googleapis.com/fcm/send/test",
        keys: { p256dh: keys.publicKey, auth: Buffer.alloc(16).toString("base64url") },
      },
      "private fixture message",
      {
        vapidDetails: { ...keys, subject: "mailto:fixture@example.invalid" },
        TTL: 300,
        contentEncoding: "aes128gcm",
      },
    );
    expect(request.headers["Content-Encoding"]).toBe("aes128gcm");
    expect(request.headers.Authorization).toMatch(/^vapid /);
    expect(request.body?.toString()).not.toContain("private fixture message");
  });
  it.each([
    "https://fcm.googleapis.com/fcm/send/test",
    "https://updates.push.services.mozilla.com/wpush/v2/test",
    "https://web.push.apple.com/test",
    "https://wns.notify.windows.com/test",
  ])("accepts %s", (endpoint) => expect(validatePushEndpoint(endpoint)).toBe(endpoint));
  it.each([
    "http://fcm.googleapis.com/test",
    "https://127.0.0.1/test",
    "https://fcm.googleapis.com.evil.example/test",
    "https://evilnotify.windows.com/test",
    "https://fcm.googleapis.com:444/test",
    "https://user:secret@fcm.googleapis.com/test",
    "https://web.push.apple.com/test#token",
  ])("rejects %s", (endpoint) => expect(() => validatePushEndpoint(endpoint)).toThrow());
  it("never silently creates new VAPID identities at boot", () => {
    expect(webPushConfig({})).toBeUndefined();
    expect(() =>
      webPushConfig({
        WEB_PUSH_VAPID_PUBLIC_KEY: "bad",
        WEB_PUSH_VAPID_PRIVATE_KEY: "bad",
        WEB_PUSH_SUBJECT: "mailto:test@example.invalid",
      }),
    ).toThrow();
  });
});
describe("native compatibility", () => {
  const context = { userId: "user", spaceId: "space" } as AdapterContext;
  const native = () =>
    ({ send: vi.fn(async () => undefined), describe: vi.fn() }) as unknown as NotificationProvider;
  it("forwards only approved non-photo versions to native push", async () => {
    const version = notificationAvatarVersion("#123456::shape_1001");
    expect(version).toMatch(/^[a-f0-9]{64}$/);
    expect(notificationAvatarVersion("#123456::shape_1002")).not.toBe(version);
    expect(notificationAvatarVersion("data:image/png;base64,AAAA")).toBeUndefined();
    expect(notificationAvatarVersion("https://example.org/avatar")).toBeUndefined();
    for (const previews of [true, false]) {
      const existing = native();
      const web = {
        settings: async () => NotificationSettingsSchema.parse({ previews }),
        nativeAvatarVersion: async () => version,
        enqueue: async () => 0,
      } as unknown as WebPushService;
      await notificationChannels(existing, web).send({ ...message, avatarVersion: "untrusted" }, context);
      expect(existing.send).toHaveBeenCalledWith(expect.objectContaining({ avatarVersion: previews ? version : undefined }), context);
    }
  });
  it("a broken new channel cannot prevent native delivery", async () => {
    const existing = native();
    const web = {
      settings: async () => NotificationSettingsSchema.parse({}),
      enqueue: vi.fn(async () => {
        throw new Error("offline");
      }),
    } as unknown as WebPushService;
    await notificationChannels(existing, web).send(message, context);
    expect(existing.send).toHaveBeenCalledOnce();
  });
  it("names the waiting request for every channel and records it once a channel accepts", async () => {
    const existing = { ...native(), deliver: vi.fn(async () => "delivered" as const), dismiss: vi.fn(async () => undefined) } as unknown as NotificationProvider;
    const web = {
      settings: async () => NotificationSettingsSchema.parse({}),
      enqueue: vi.fn(async () => 0),
      requestEvent: vi.fn(async () => "event-ask"),
      recordRequest: vi.fn(async () => undefined),
      useNativeDismiss: vi.fn(),
    } as unknown as WebPushService;
    const help = { ...message, kind: "help" as const };
    await notificationChannels(existing, web).send(help, { ...context, runId: "run" });
    expect(existing.deliver).toHaveBeenCalledWith(expect.objectContaining({ requestId: "event-ask", title: "Mycellios" }), expect.anything());
    expect(web.recordRequest).toHaveBeenCalledWith(expect.objectContaining({ requestId: "event-ask" }), expect.anything());
    expect(web.useNativeDismiss).toHaveBeenCalledOnce();
  });
  it("closes a notice without a request row on native devices and in browsers", async () => {
    const existing = { ...native(), dismiss: vi.fn(async () => undefined) } as unknown as NotificationProvider;
    const web = { closeNotice: vi.fn(async () => undefined), useNativeDismiss: vi.fn() } as unknown as WebPushService;
    const close = { userId: "user", spaceId: "space", botId: "bot", threadId: "thread", requestId: "pcaway-1" };
    await notificationChannels(existing, web).dismiss!(close);
    expect(existing.dismiss).toHaveBeenCalledWith(close);
    expect(web.closeNotice).toHaveBeenCalledWith(close);
    vi.mocked(web.closeNotice).mockRejectedValueOnce(new Error("offline"));
    await expect(notificationChannels(existing, web).dismiss!(close)).rejects.toThrow("dismissal unavailable");
    expect(existing.dismiss).toHaveBeenCalledTimes(2);
  });
  it("account-wide off also silences native mobile delivery", async () => {
    const existing = native();
    const web = {
      settings: async () => NotificationSettingsSchema.parse({ level: "off" }),
      enqueue: vi.fn(async () => 0),
    } as unknown as WebPushService;
    await notificationChannels(existing, web).send(message, context);
    expect(existing.send).not.toHaveBeenCalled();
    expect(web.enqueue).toHaveBeenCalledOnce();
  });
});
