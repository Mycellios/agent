import { describe, expect, it, vi } from "vitest";

vi.mock("expo-constants", () => ({ default: { expoConfig: { extra: {} } } }));
vi.mock("expo-modules-core", () => ({ requireOptionalNativeModule: vi.fn(() => null) }));
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));

const { turnActivityState, liveActivitiesAvailable } = await import("./live-activity");
const { parseWatchRequest, pendingWatchAsks, performWatchRequest, startWatchBridge, watchContext } =
  await import("./watch-bridge");
const server = await import("../../../packages/adapters/src/live-activity-push");

describe("turn activity state", () => {
  it("matches the server's push content for every status", () => {
    const startedAt = Date.UTC(2026, 10, 28, 12);
    for (const status of [
      "queued",
      "running",
      "waiting_input",
      "completed",
      "failed",
      "cancelled",
      "unknown",
    ]) {
      for (const privatePreview of [true, false]) {
        const question = {
          askId: "m1",
          runId: "r1",
          taskThread: true,
          actions: [
            { id: "yes", label: "Yes" },
            { id: "no", label: "n".repeat(80) },
          ],
        };
        const phone = turnActivityState({
          status,
          line: "Reading the report",
          startedAt,
          ...question,
          privatePreview,
        });
        const pushed = server.turnActivityState({
          status,
          line: "Reading the report",
          startedAt: new Date(startedAt),
          ...question,
          privatePreview,
        });
        expect(phone).toEqual(pushed);
      }
    }
  });

  it("is unavailable without the build flag", () => {
    expect(liveActivitiesAvailable()).toBe(false);
  });
});

describe("watch requests", () => {
  const offered = watchContext(
    [
      {
        askId: "a1",
        botId: "b1",
        botName: "Researcher",
        runId: "r1",
        messageId: "m1",
        text: "Send the email?",
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
    [{ botId: "b1", name: "Researcher" }],
  );

  it("accepts only an offered action on an offered ask", () => {
    expect(
      parseWatchRequest(
        {
          requestId: "q1",
          kind: "answer",
          botId: "b1",
          runId: "r1",
          messageId: "m1",
          answer: "allow",
        },
        offered,
      ),
    ).toEqual({
      requestId: "q1",
      kind: "answer",
      botId: "b1",
      runId: "r1",
      messageId: "m1",
      answer: "allow",
    });
    expect(
      parseWatchRequest(
        {
          requestId: "q1",
          kind: "answer",
          botId: "b1",
          runId: "r1",
          messageId: "m1",
          answer: "always",
        },
        offered,
      ),
    ).toBeNull();
    expect(
      parseWatchRequest(
        {
          requestId: "q1",
          kind: "answer",
          botId: "b2",
          runId: "r1",
          messageId: "m1",
          answer: "allow",
        },
        offered,
      ),
    ).toBeNull();
  });

  it("sends replies only to listed Micos, trimmed and bounded", () => {
    expect(
      parseWatchRequest(
        { requestId: "q2", kind: "reply", botId: "b1", text: "  ok, go ahead " },
        offered,
      ),
    ).toEqual({ requestId: "q2", kind: "reply", botId: "b1", text: "ok, go ahead" });
    expect(
      parseWatchRequest({ requestId: "q2", kind: "reply", botId: "other", text: "hi" }, offered),
    ).toBeNull();
    expect(
      parseWatchRequest(
        { requestId: "q2", kind: "reply", botId: "b1", text: "x".repeat(2001) },
        offered,
      ),
    ).toBeNull();
    expect(
      parseWatchRequest(
        { requestId: "x".repeat(65), kind: "reply", botId: "b1", text: "hi" },
        offered,
      ),
    ).toBeNull();
    expect(parseWatchRequest({ requestId: "q3", kind: "delete", botId: "b1" }, offered)).toBeNull();
  });

  it("answers through the app's own session with an idempotent nonce", async () => {
    const call = vi.fn().mockResolvedValue({ ok: true });
    await performWatchRequest(
      {
        requestId: "q1",
        kind: "answer",
        botId: "b1",
        runId: "r1",
        messageId: "m1",
        answer: "allow",
      },
      call,
      () => "n",
    );
    expect(call).toHaveBeenCalledWith("threads/answer", {
      botId: "b1",
      runId: "r1",
      messageId: "m1",
      answer: "allow",
      clientNonce: "watch:q1",
    });
    await performWatchRequest(
      { requestId: "q2", kind: "reply", botId: "b1", text: "hi" },
      call,
      () => "n2",
    );
    expect(call).toHaveBeenLastCalledWith("threads/send", {
      botId: "b1",
      clientNonce: "watch:n2",
      text: "hi",
    });
  });

  it("offers only unanswered asks with fixed answers from the open conversation", () => {
    const asks = pendingWatchAsks("b1", "Researcher", [
      {
        id: "m1",
        runId: "r1",
        blocks: [
          {
            kind: "ask",
            text: "Send it?",
            status: "pending",
            actions: [{ id: "allow", label: "Allow once" }],
          },
        ],
      },
      {
        id: "m2",
        runId: "r1",
        blocks: [
          {
            kind: "ask",
            text: "Old",
            status: "answered",
            actions: [{ id: "allow", label: "Allow" }],
          },
        ],
      },
      {
        id: "m3",
        runId: "r1",
        blocks: [
          { kind: "ask", text: "Password?", input: "secret", actions: [{ id: "ok", label: "OK" }] },
        ],
      },
      {
        id: "m4",
        runId: null,
        blocks: [{ kind: "ask", text: "No run", actions: [{ id: "ok", label: "OK" }] }],
      },
      { id: "m5", runId: "r1", blocks: [{ kind: "text", text: "hello" }] },
    ]);
    expect(asks).toEqual([
      {
        askId: "m1",
        botId: "b1",
        botName: "Researcher",
        runId: "r1",
        messageId: "m1",
        text: "Send it?",
        actions: [{ id: "allow", label: "Allow once" }],
      },
    ]);
  });

  it("does nothing without the native module", () => {
    const bridge = startWatchBridge({ read: () => offered, call: vi.fn(), nonce: () => "n" });
    expect(() => {
      bridge.publish();
      bridge.stop();
    }).not.toThrow();
  });

  it("bounds what the watch receives", () => {
    const many = watchContext(
      Array.from({ length: 30 }, (_, index) => ({
        askId: `a${index}`,
        botId: "b",
        botName: "n".repeat(100),
        runId: "r",
        messageId: `m${index}`,
        text: "t".repeat(500),
        actions: [],
      })),
      [],
    );
    expect(many.pending).toHaveLength(20);
    expect(many.pending[0]!.text).toHaveLength(280);
    expect(many.pending[0]!.botName).toHaveLength(60);
  });
});
