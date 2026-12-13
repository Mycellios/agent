import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { LiveActivityForbiddenError, LiveActivitySessionEndedError, LiveActivityUnavailableError } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { createRouter } from "./router.js";
import type { RouterDeps } from "./router.js";

function fixture(
  actor: Actor | null = {
    userId: "owner",
    spaceId: "space",
    email: "owner@example.invalid",
    isDeploymentOwner: false,
  },
  sessionId: string | undefined = "owned-session",
  androidConfigured = true,
  liveActivities: unknown = {
    configured: true,
    register: vi.fn(async () => undefined),
    unregister: vi.fn(async () => undefined),
  },
) {
  const webPush = {
    config: { publicKey: "public" },
    status: vi.fn(async () => ({
      configured: true,
      publicKey: "public",
      registered: false,
      settings: { level: "all", previews: false, mutedUntil: null, bots: {} },
      bots: [],
    })),
    register: vi.fn(async () => undefined),
    unregister: vi.fn(async () => undefined),
    presence: vi.fn(async () => undefined),
    settings: vi.fn(async () => ({ level: "all", previews: false, mutedUntil: null, bots: {} })),
    saveSettings: vi.fn(async (userId, input) => input),
  };
  const deps = {
    prisma: {},
    dataDir: "/notification-fixture",
    secrets: {},
    webPush,
    androidPushConfigured: androidConfigured,
    androidPushProjectId: "mycellios-test",
    pushTokens: { save: vi.fn(async () => undefined) },
    liveActivities: liveActivities ?? undefined,
    env: {
      defaultProvider: "fake",
      defaultModel: "fake-model",
      webOrigin: "http://127.0.0.1",
      screenProxySecret: "fixture",
      sandboxProvider: "fake",
    },
  } as unknown as RouterDeps;
  const client = createRouterClient(createRouter(deps), { context: { actor, sessionId } as never });
  return {
    client,
    webPush,
    pushTokens: deps.pushTokens,
    liveActivities: liveActivities as { register: ReturnType<typeof vi.fn>; unregister: ReturnType<typeof vi.fn> },
  };
}
describe("notification account RPC", () => {
  it("binds FCM enrollment to the current account, session and Firebase project", async () => {
    const f = fixture();
    const input = { token: "android-device-token-for-fixture", expectedUserId: "owner", projectId: "mycellios-test" };
    await expect(f.client.notifications.registerAndroidPush({ ...input, expectedUserId: "other" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(f.client.notifications.registerAndroidPush({ ...input, projectId: "different-project" })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    expect(f.pushTokens.save).not.toHaveBeenCalled();
    await expect(f.client.notifications.registerAndroidPush(input)).resolves.toEqual({ ok: true });
    expect(f.pushTokens.save).toHaveBeenCalledWith("owner", input.token, "owned-session", "fcm");
    const disabled = fixture(undefined, "owned-session", false);
    await expect(disabled.client.notifications.registerAndroidPush(input)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(fixture(null).client.notifications.androidStatus()).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
  it("rejects subscription enrollment after an account switch", async () => {
    const f = fixture();
    await expect(f.client.notifications.webRegister({ clientId: randomUUID(), expectedUserId: "previous-owner",
      subscription: { endpoint: "https://fcm.googleapis.com/fcm/send/fixture", keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) } },
    })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(f.webPush.register).not.toHaveBeenCalled();
  });
  it("reports an unsupported browser endpoint as a bad request without registering it", async () => {
    const f = fixture();
    await expect(f.client.notifications.webRegister({
      clientId: randomUUID(),
      subscription: {
        endpoint: "https://push.example.invalid/subscription",
        keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
      },
    })).rejects.toMatchObject({ code: "BAD_REQUEST", status: 400 });
    expect(f.webPush.register).not.toHaveBeenCalled();
  });

  it("does not expose notification state without authentication", async () => {
    const f = fixture(null);
    await expect(
      f.client.notifications.webStatus({ clientId: randomUUID() }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.webPush.status).not.toHaveBeenCalled();
  });
  it("binds registration to the authenticated account and session, never renderer owner IDs", async () => {
    const f = fixture(),
      clientId = randomUUID(),
      subscription = {
        endpoint: "https://fcm.googleapis.com/test",
        keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
      };
    await f.client.notifications.webRegister({ clientId, subscription });
    expect(f.webPush.register).toHaveBeenCalledWith(
      "owner",
      "owned-session",
      clientId,
      subscription,
    );
    await f.client.notifications.webPresence({ clientId, focused: true });
    expect(f.webPush.presence).toHaveBeenCalledWith("owner", "owned-session", clientId, true);
  });
  it("refuses registration without an authenticated session", async () => {
    const f = fixture(undefined, undefined); // override the default below with a genuinely absent session
    const client = createRouterClient(
      createRouter({
        prisma: {},
        dataDir: "/fixture",
        secrets: {},
        webPush: f.webPush,
      } as unknown as RouterDeps),
      {
        context: {
          actor: { userId: "owner", spaceId: "space", email: "owner@example.invalid" },
        } as never,
      },
    );
    await expect(
      client.notifications.webRegister({
        clientId: randomUUID(),
        subscription: {
          endpoint: "https://fcm.googleapis.com/test",
          keys: { p256dh: "A".repeat(87), auth: "A".repeat(22) },
        },
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect(f.webPush.register).not.toHaveBeenCalled();
  });
  it("applies preference changes only to the signed-in account", async () => {
    const f = fixture(),
      settings = { level: "off" as const, previews: false, mutedUntil: null, bots: {}, taskReplies: false };
    await f.client.notifications.saveSettings(settings);
    expect(f.webPush.saveSettings).toHaveBeenCalledWith("owner", settings);
    // An older client without the task-replies field keeps today's behavior.
    await f.client.notifications.saveSettings({ level: "all", previews: false, mutedUntil: null, bots: {} } as never);
    expect(f.webPush.saveSettings).toHaveBeenLastCalledWith("owner", expect.objectContaining({ taskReplies: true }));
  });

  describe("Live Activity tokens", () => {
    const token = "ab".repeat(32);
    it("binds an activity token to the signed-in account and session", async () => {
      const f = fixture();
      const input = { kind: "activity" as const, token, botId: "bot", threadId: "thread" };
      await expect(f.client.notifications.registerLiveActivity(input)).resolves.toEqual({ ok: true });
      expect(f.liveActivities.register).toHaveBeenCalledWith("owner", "owned-session", input);
      await f.client.notifications.registerLiveActivity({ kind: "start", token });
      expect(f.liveActivities.register).toHaveBeenLastCalledWith("owner", "owned-session", { kind: "start", token });
      await f.client.notifications.unregisterLiveActivity({ kind: "start" });
      expect(f.liveActivities.unregister).toHaveBeenCalledWith("owner", "owned-session", { kind: "start" });
    });
    it("rejects malformed tokens before they reach storage", async () => {
      const f = fixture();
      for (const bad of ["not-hex-token-value", "ab", `${token}
session`])
        await expect(f.client.notifications.registerLiveActivity({ kind: "start", token: bad })).rejects.toMatchObject({ code: "BAD_REQUEST" });
      expect(f.liveActivities.register).not.toHaveBeenCalled();
    });
    it("is unavailable without the build flag, an APNs key or its tables", async () => {
      await expect(
        fixture(undefined, "owned-session", true, null).client.notifications.registerLiveActivity({ kind: "start", token }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      await expect(
        fixture(undefined, "owned-session", true, { configured: false, register: vi.fn() }).client.notifications.registerLiveActivity({ kind: "start", token }),
      ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      const missing = fixture(undefined, "owned-session", true, {
        configured: true,
        register: vi.fn(async () => { throw new LiveActivityUnavailableError(); }),
      });
      await expect(missing.client.notifications.registerLiveActivity({ kind: "start", token })).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      // Unregistering stays harmless on servers without the feature.
      await expect(fixture(undefined, "owned-session", true, null).client.notifications.unregisterLiveActivity({})).resolves.toEqual({ ok: true });
    });
    it("maps an ended session and a foreign conversation without revealing which", async () => {
      const ended = fixture(undefined, "owned-session", true, {
        configured: true,
        register: vi.fn(async () => { throw new LiveActivitySessionEndedError(); }),
      });
      await expect(ended.client.notifications.registerLiveActivity({ kind: "start", token })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
      const foreign = fixture(undefined, "owned-session", true, {
        configured: true,
        register: vi.fn(async () => { throw new LiveActivityForbiddenError(); }),
      });
      await expect(
        foreign.client.notifications.registerLiveActivity({ kind: "activity", token, botId: "other-bot", threadId: "other-thread" }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    });
  });
});
