import type { AgentRunRequest } from "@mycellios/adapter-kit";
import { MAGNITUDE_MOE_ID } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
import { isMagnitudeSplit, MAGNITUDE_SPLIT_ID, splitChatRequest } from "./magnitude-split.js";
import { PiAgentRuntime } from "./pi-runtime.js";

const request: AgentRunRequest = {
  botId: "mico", threadId: "chat", runId: "split", history: [], tools: [],
  instructions: "Brief replies", prompt: "Hola",
  model: {
    provider: "openai-compatible", id: MAGNITUDE_SPLIT_ID, apiKey: "a".repeat(43),
    allowPrivateEndpoint: true, baseUrl: "http://127.0.0.1:31859/v1",
  },
};

describe("split Magnitude chat", () => {
  it("is never a device choice or a generic endpoint", () => {
    expect(isMagnitudeSplit("device", MAGNITUDE_SPLIT_ID)).toBe(false);
    expect(isMagnitudeSplit("openai-compatible", "magnitude-auto")).toBe(false);
    expect(isMagnitudeSplit(request.model.provider, request.model.id)).toBe(true);
    for (const change of [
      { allowPrivateEndpoint: false }, { apiKey: "" }, { headers: { Authorization: "other" } },
      { baseUrl: "http://127.0.0.1:31859/v1?override=true" }, { baseUrl: "https://example.com/v1" },
      { baseUrl: "http://127.0.0.1:31859@other.example/v1" },
    ]) {
      expect(() => splitChatRequest({ ...request, model: { ...request.model, ...change } })).toThrow(/loopback/);
    }
  });

  it("cannot resume an effect, run outside chat or enlarge the configured model limits", () => {
    for (const change of [{ turnCheckpoint: "checkpoint" }, { privateContent: true }, { routineId: "routine" }]) {
      expect(() => splitChatRequest({ ...request, ...change })).toThrow(/direct text/);
    }
    const limited = splitChatRequest({ ...request, model: { ...request.model, maxTokens: 24, contextWindow: 1024 } });
    expect(limited.model).toMatchObject({ maxTokens: 24, contextWindow: 1024 });
  });

  it.each([MAGNITUDE_SPLIT_ID, MAGNITUDE_MOE_ID])("uses authenticated Pi for %s with text only and no alternate model", async (id) => {
    const resolveFallbackModel = vi.fn();
    const executeTool = vi.fn();
    const modelFetch = vi.fn<typeof fetch>(async () => {
      const chunk = { id: "1", model: id, object: "chat.completion.chunk",
        choices: [{ index: 0, delta: { role: "assistant", content: "Hola" }, finish_reason: "stop" }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    const runtime = new PiAgentRuntime({ modelFetch });
    const input = {
      ...request, model: { ...request.model, id, maxTokens: 4096, contextWindow: 32000 },
      tools: [{ name: "read_file", description: "Read", inputSchema: { type: "object" } }],
      executeTool, resolveFallbackModel, fallbackModels: [{ provider: "other", id: "paid" }],
    };
    const scoped = splitChatRequest(input);
    expect(scoped.fallbackModels).toEqual([]);
    expect(scoped.resolveFallbackModel).toBeUndefined();
    expect(scoped.executeTool).toBeUndefined();
    expect(scoped.model).toMatchObject({ contextWindow: 2048, maxTokens: 256 });
    const events = [];
    for await (const event of runtime.run(input)) events.push(event);
    expect(events.at(-1)?.type).toBe("done");
    expect(modelFetch).toHaveBeenCalledTimes(1);
    const [url, init] = modelFetch.mock.calls[0]!;
    expect(String(url)).toBe(request.model.baseUrl + "/chat/completions");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + request.model.apiKey);
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(id);
    expect(body.messages[0].content).toContain("ONE sentence, under 25 words");
    expect(body.messages[0].content).not.toContain("Use a tool");
    expect(body.tools ?? []).toEqual([]);
    expect(body.max_tokens ?? body.max_completion_tokens).toBeLessThanOrEqual(256);
    expect(body.messages.map((message: {role: string}) => message.role)).toEqual(["system", "user"]);
    expect(executeTool).not.toHaveBeenCalled();
    expect(resolveFallbackModel).not.toHaveBeenCalled();
  });
});
