import { RPCHandler } from "@orpc/server/fetch";
import { describe, expect, it, vi } from "vitest";
import { createRouter, type RouterDeps } from "./router.js";

vi.mock("./thread-target.js", async (original) => ({
  ...(await original<object>()),
  resolveThreadTarget: async () => ({ kind: "bot", botId: "mico", threadId: "main" }),
}));
vi.mock("./taught-skills.js", async (original) => ({
  ...(await original<object>()),
  assertTeachingSendAllowed: async () => {},
}));

describe("threads.followUp acceptance", () => {
  it.each([
    { taskId: "task", steering: null, expected: { ok: true, runId: "new" }, voice: true },
    { taskId: null, steering: "link", expected: { ok: true, steeringId: "link" }, voice: true },
    { taskId: null, steering: null, expected: { ok: true }, voice: true },
    { taskId: null, steering: "link", expected: { ok: true }, voice: false },
  ])(
    "returns only the known voice binding ($taskId, $steering, $voice)",
    async ({ taskId, steering, expected, voice }) => {
      const clientNonce = voice ? "call:one:two" : "typed";
      const actor = {
        userId: "user",
        spaceId: "space",
        email: "test@example.test",
        isDeploymentOwner: false,
      };
      const sendUserMessage = vi.fn(async () => ({
        taskId,
        runId: taskId ? "new" : "holder",
        steeringId: steering,
        messageId: "message",
        seq: 1,
      }));
      const enqueue = vi.fn(async () => {});
      const handler = new RPCHandler(
        createRouter({
          prisma: {},
          events: { sendUserMessage },
          jobs: { enqueue },
          env: { webOrigin: "http://127.0.0.1", sandboxProvider: "fake", agentRuntime: "scripted" },
        } as unknown as RouterDeps),
      );
      const { response } = await handler.handle(
        new Request("http://127.0.0.1/rpc/threads/followUp", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: { botId: "mico", text: "otra cosa", clientNonce } }),
        }),
        { prefix: "/rpc", context: { actor } },
      );
      expect(response.status).toBe(200);
      expect((await response.json()).json).toEqual(expected);
      expect(sendUserMessage).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          trigger: "follow_up",
          botId: "mico",
          threadId: "main",
          userId: "user",
          clientNonce,
        }),
      );
      expect(enqueue).toHaveBeenCalledTimes(taskId ? 1 : 0);
    },
  );
});
