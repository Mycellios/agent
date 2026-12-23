import type { ConnectorTool } from "@mycellios/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fakeAgentState = vi.hoisted(() => ({
  result: undefined as unknown,
  systemPrompt: "",
  toolName: "computer_observe",
}));

vi.mock("@earendil-works/pi-agent-core", () => ({
  Agent: class {
    state = { errorMessage: undefined, messages: [] };
    private readonly tool: {
      execute: (toolCallId: string, params: unknown) => Promise<unknown>;
    };

    constructor(options: {
      initialState: {
        systemPrompt: string;
        tools: Array<{
          name: string;
          execute: (toolCallId: string, params: unknown) => Promise<unknown>;
        }>;
      };
    }) {
      fakeAgentState.systemPrompt = options.initialState.systemPrompt;
      const tool = options.initialState.tools.find(
        (candidate) => candidate.name === fakeAgentState.toolName,
      );
      if (!tool) throw new Error(`${fakeAgentState.toolName} was not exposed`);
      this.tool = tool;
    }

    subscribe(_listener: unknown) {}

    async prompt() {
      const args = fakeAgentState.toolName === "request_takeover" ? { reason: "Sign in on the screen." } : {};
      fakeAgentState.result = await this.tool.execute("observe-1", args);
    }

    async waitForIdle() {}

    abort() {}
  },
}));

vi.mock("@earendil-works/pi-ai/providers/all", () => ({
  builtinModels: () => ({
    getModel: (_provider: string, modelId: string) =>
      modelId === "computer-test-model"
        ? { provider: "test", id: modelId, contextWindow: 32768, maxTokens: 4096, input: ["text", "image"] }
        : undefined,
    streamSimple: () => {
      throw new Error("the fake agent must not call a provider");
    },
  }),
}));

vi.mock("./pi-local-provider.js", () => ({
  registerLocalProvider: (models: unknown) => models,
}));

vi.mock("./pi-openai-compatible-provider.js", () => ({
  OPENAI_COMPATIBLE_PROVIDER_ID: "openai-compatible",
  registerOpenAiCompatibleCatalog: (models: unknown) => models,
  registerOpenAiCompatibleRuntime: (models: unknown) => models,
}));

import { COMPUTER_SCREEN_UNAVAILABLE } from "./computer-screens.js";
import { PiAgentRuntime } from "./pi-runtime.js";

const computerObserve: ConnectorTool = {
  name: "computer_observe",
  description: "Observe the computer",
  inputSchema: { type: "object", properties: {} },
};

describe("Pi computer tool dispatch", () => {
  beforeEach(() => {
    fakeAgentState.result = undefined;
    fakeAgentState.systemPrompt = "";
    fakeAgentState.toolName = "computer_observe";
  });

  it.each([true, false])("asks the executor before Pi pauses for takeover (busy: %s)", async busy => {
    fakeAgentState.toolName = "request_takeover";
    const executeTool = vi.fn(async () => busy ? { code: "COMPUTER_BUSY", error: "Desktop busy" } : { ok: true });
    const events = [];
    for await (const event of new PiAgentRuntime().run({
      botId: "bot", threadId: "thread", runId: "takeover", prompt: "Sign in",
      instructions: "Use authorized tools.",
      history: [], tools: [{ ...computerObserve, name: "request_takeover" }],
      model: { provider: "test", id: "computer-test-model" }, executeTool,
    }, {
      spaceId: "workspace", userId: "user", signal: new AbortController().signal,
    })) events.push(event);
    expect(executeTool).toHaveBeenCalledTimes(1);
    expect(events.filter(event => event.type === "takeover")).toEqual(busy ? [] : [
      { type: "takeover", reason: "Sign in on the screen." },
    ]);
    if (busy) {
      expect(fakeAgentState.result).toMatchObject({ details: { code: "COMPUTER_BUSY" } });
      expect(fakeAgentState.result).not.toHaveProperty("terminate", true);
      expect(events.at(-1)?.type).toBe("done");
    }
  });

  it("forwards screenshots as image content for any Pi model provider", async () => {
    const runtime = new PiAgentRuntime();
    for await (const _event of runtime.run(
      {
        botId: "bot",
        threadId: "thread",
        runId: "run",
        prompt: "look at the screen",
        instructions: "Follow the user's instructions.",
        history: [],
        tools: [computerObserve],
        model: { provider: "test", id: "computer-test-model" },
        executeTool: async () => ({
          kind: "agent_tool_result",
          content: [
            { type: "text", text: "computer observed" },
            { type: "image", data: "iVBORw0KGgo=", mimeType: "image/png" },
          ],
          details: { frameId: "frame-1" },
        }),
      },
      {
        operationId: "computer-test",
        traceId: "computer-test",
        spaceId: "workspace",
        userId: "user",
        signal: new AbortController().signal,
      },
    )) {
      // Exhaust the runtime so the fake agent executes the tool.
    }

    expect(fakeAgentState.result).toMatchObject({
      content: [{ type: "text" }, { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }],
    });
    expect(fakeAgentState.systemPrompt).toContain("Follow the user's instructions.");
    expect(fakeAgentState.systemPrompt).toContain("not new user authorization");
  });

  it("keeps the run alive when a graphical tool returns an error object", async () => {
    const runtime = new PiAgentRuntime();
    const events: Array<{ type: string; text?: string }> = [];
    for await (const event of runtime.run(
      {
        botId: "bot",
        threadId: "thread",
        runId: "run-screen-error",
        prompt: "look at the screen",
        instructions: "Follow the user's instructions.",
        history: [],
        tools: [computerObserve],
        model: { provider: "test", id: "computer-test-model" },
        executeTool: async () => ({ error: COMPUTER_SCREEN_UNAVAILABLE }),
      },
      {
        operationId: "computer-test",
        traceId: "computer-test",
        spaceId: "workspace",
        userId: "user",
        signal: new AbortController().signal,
      },
    )) {
      events.push(event);
    }

    expect(fakeAgentState.result).toMatchObject({
      content: [{ type: "text" }],
      details: { error: expect.stringMatching(/temporarily busy/) },
    });
    expect(events.some((event) => event.text?.includes("I hit a problem"))).toBe(false);
    expect(events.at(-1)?.type).toBe("done");
  });
});
