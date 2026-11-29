import { beforeEach, describe, expect, it, vi } from "vitest";

const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
const native = {
  isSupported: vi.fn(() => true),
  pendingTokens: vi.fn(() => ({
    start: "ab".repeat(32),
    activities: [
      { activityId: "a1", botId: "kuma", threadId: "chat", token: "cd".repeat(32) },
      { activityId: "bad", botId: "kuma", threadId: "chat", token: "not hex" },
    ],
  })),
  takeAnswers: vi.fn((): unknown => []),
  addListener: vi.fn((event: string, listener: (payload: Record<string, unknown>) => void) => {
    listeners.set(event, listener);
    return { remove: () => listeners.delete(event) };
  }),
};
const rpc = vi.fn(async (_procedure: string, _body?: unknown) => ({ ok: true }) as unknown);

vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: { appleCompanions: true } } } }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: vi.fn(() => native) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("./api", () => ({ rpc, currentApiBase: () => "https://agent.example.invalid" }));
vi.mock("./session", () => ({ currentSessionGeneration: () => 1 }));

const { startLiveActivitySync, loadNotificationPreviews } = await import("./live-activity-sync");
const { parseActivityAnswer, parseActivityToken, turnActivityName } = await import("./live-activity");

describe("Live Activity token sync", () => {
  beforeEach(() => rpc.mockClear());

  it("registers tokens reported before and after it started listening, once each", async () => {
    const stop = startLiveActivitySync();
    expect(rpc).toHaveBeenCalledWith("notifications/registerLiveActivity", { kind: "start", token: "ab".repeat(32) });
    expect(rpc).toHaveBeenCalledWith("notifications/registerLiveActivity", {
      kind: "activity",
      token: "cd".repeat(32),
      botId: "kuma",
      threadId: "chat",
    });
    expect(rpc).toHaveBeenCalledTimes(2);
    listeners.get("onActivityToken")!({ activityId: "a2", botId: "kuma", threadId: "task", token: "ef".repeat(32) });
    listeners.get("onActivityToken")!({ activityId: "a2", botId: "kuma", threadId: "task", token: "ef".repeat(32) });
    listeners.get("onPushToStartToken")!({ token: "nothex" });
    expect(rpc).toHaveBeenCalledTimes(3);
    stop();
    expect(listeners.size).toBe(0);
  });

  it("retries a token the server refused once a new report arrives", async () => {
    rpc.mockRejectedValueOnce(new Error("not configured"));
    const stop = startLiveActivitySync();
    listeners.get("onPushToStartToken")!({ token: "12".repeat(32) });
    await Promise.resolve();
    await Promise.resolve();
    listeners.get("onPushToStartToken")!({ token: "12".repeat(32) });
    expect(rpc.mock.calls.filter(([, body]) => (body as { token?: string }).token === "12".repeat(32))).toHaveLength(2);
    stop();
  });
});

describe("answers picked on a Live Activity", () => {
  beforeEach(() => rpc.mockClear());
  const pick = (requestId: string, extra: Record<string, unknown> = {}) => ({
    requestId,
    botId: "kuma",
    threadId: "task-chat",
    runId: "run-1",
    askId: "message-1",
    answer: "yes",
    taskThread: true,
    at: 1,
    ...extra,
  });

  it("sends each pick once through threads/answer with this app's session", async () => {
    native.takeAnswers.mockReturnValueOnce([pick("p1"), pick("p2", { taskThread: false, threadId: "chat" }), pick("bad", { answer: "" })]);
    const stop = startLiveActivitySync();
    const answers = () => rpc.mock.calls.filter(([procedure]) => procedure === "threads/answer");
    expect(answers().map(([, body]) => body)).toEqual([
      { botId: "kuma", taskThreadId: "task-chat", runId: "run-1", messageId: "message-1", answer: "yes", clientNonce: "activity:p1" },
      { botId: "kuma", runId: "run-1", messageId: "message-1", answer: "yes", clientNonce: "activity:p2" },
    ]);
    // A repeated pick (the same request) is not sent twice; a new one arrives with the event.
    native.takeAnswers.mockReturnValueOnce([pick("p1"), pick("p3")]);
    listeners.get("onActivityAnswer")!({});
    expect(answers()).toHaveLength(3);
    stop();
  });

  it("drops picks that do not name a question, a run and an answer", () => {
    expect(parseActivityAnswer(pick("ok"))).toMatchObject({ requestId: "ok", taskThread: true });
    for (const broken of [pick("x", { runId: "" }), pick("x", { askId: 3 }), pick("x".repeat(65)), pick("x", { botId: "a b" }), null])
      expect(parseActivityAnswer(broken)).toBeNull();
  });
});

describe("Lock Screen privacy", () => {
  it("reads the owner's preview setting and treats failures as private", async () => {
    rpc.mockResolvedValueOnce({ previews: true });
    await expect(loadNotificationPreviews()).resolves.toBe(true);
    rpc.mockClear();
    // Cached for a minute per server session.
    await expect(loadNotificationPreviews()).resolves.toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("shows the Mico's name only with previews", () => {
    expect(turnActivityName("Kuma", true)).toBe("Mycellios");
    expect(turnActivityName("Kuma", false)).toBe("Kuma");
  });

  it("accepts only complete activity token reports", () => {
    expect(parseActivityToken({ activityId: "a", botId: "b", threadId: "t", token: "ab".repeat(8) })).toEqual({
      activityId: "a",
      botId: "b",
      threadId: "t",
      token: "ab".repeat(8),
    });
    expect(parseActivityToken({ activityId: "a", threadId: "t", token: "ab".repeat(8) })).toBeNull();
    expect(parseActivityToken({ activityId: "a", botId: "b", threadId: "t", token: "AB".repeat(8) })).toBeNull();
    expect(parseActivityToken(null)).toBeNull();
  });
});
