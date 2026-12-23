import { once } from "node:events";
import { createServer } from "node:http";
import type { AgentRuntimeEvent, AgentToolExecutionObserver } from "@mycellios/adapter-kit";
import { expect, it } from "vitest";
import { PiAgentRuntime } from "./pi-runtime.js";

type FakeToolCall = { index: number; id: string; name: string; args: Record<string, unknown> };

function toolCall(call: FakeToolCall) {
  return {
    index: call.index,
    id: call.id,
    type: "function",
    function: { name: call.name, arguments: JSON.stringify(call.args) },
  };
}

async function runFakeModelBatch(input: {
  batch: FakeToolCall[];
  tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown> }>;
  executeTool: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
}): Promise<{ events: AgentRuntimeEvent[]; calls: number }> {
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    calls += 1;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const body =
      calls === 1
        ? chunk(
            { role: "assistant", tool_calls: input.batch.map(toolCall) },
            "tool_calls",
          )
        : chunk({ role: "assistant", content: "ok" }, "stop");
    response.end(`${body}data: [DONE]\n\n`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture endpoint unavailable");
  const events: AgentRuntimeEvent[] = [];
  try {
    for await (const event of new PiAgentRuntime().run(
      {
        botId: "fixture-bot",
        threadId: "fixture-thread",
        runId: "fixture-run",
        prompt: "Use the tools.",
        instructions: "Fixture",
        history: [],
        tools: input.tools,
        executeTool: async (name, args) => input.executeTool(name, args as Record<string, unknown>),
        model: {
          provider: "openai-compatible",
          id: "fixture",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          allowPrivateEndpoint: true,
        },
      },
      { signal: AbortSignal.timeout(15_000) },
    )) {
      events.push(event);
    }
    return { events, calls };
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
}

const takeoverAndShellTools = [
  {
    name: "request_takeover",
    description: "Ask the user to take over the screen",
    inputSchema: {
      type: "object",
      properties: { reason: { type: "string" } },
      required: ["reason"],
    },
  },
  {
    name: "shell",
    description: "Run a command",
    inputSchema: {
      type: "object",
      properties: { command: { type: "string" } },
      required: ["command"],
    },
  },
];

function chunk(delta: Record<string, unknown>, finishReason: string | null = null) {
  return `data: ${JSON.stringify({
    id: "fixture",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  })}\n\n`;
}

it("marks the reply to a finished shell as a new assistant message", async () => {
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    calls += 1;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const body =
      calls === 1
        ? chunk(
            {
              role: "assistant",
              tool_calls: [
                {
                  index: 0,
                  id: "shell-1",
                  type: "function",
                  function: { name: "shell", arguments: '{"command":"long-job"}' },
                },
              ],
            },
            "tool_calls",
          )
        : calls === 2
          ? chunk({ role: "assistant", content: "Started" }) +
            chunk({ content: " the job." }, "stop")
          : chunk({ role: "assistant", content: "It finished." }, "stop");
    response.end(`${body}data: [DONE]\n\n`);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture endpoint unavailable");
  const executeTool = async (
    _name: string,
    _args: Record<string, unknown>,
    _executionId: string,
    _route: unknown,
    observer?: AgentToolExecutionObserver,
  ) => {
    observer?.onShellStillRunning?.(Promise.resolve({ stdout: "ok", stderr: "", code: 0 }));
    return { stdout: "", stderr: "", code: null, running: true };
  };
  const events: AgentRuntimeEvent[] = [];
  try {
    for await (const event of new PiAgentRuntime().run(
      {
        botId: "fixture-bot",
        threadId: "fixture-thread",
        runId: "fixture-run",
        prompt: "Start the long job.",
        instructions: "Fixture",
        history: [],
        tools: [
          {
            name: "shell",
            description: "Run a command",
            inputSchema: {
              type: "object",
              properties: { command: { type: "string" } },
              required: ["command"],
            },
          },
        ],
        executeTool,
        model: {
          provider: "openai-compatible",
          id: "fixture",
          baseUrl: `http://127.0.0.1:${address.port}/v1`,
          allowPrivateEndpoint: true,
        },
      },
      { signal: AbortSignal.timeout(15_000) },
    )) {
      events.push(event);
    }
    expect(calls).toBe(3);
    expect(
      events.flatMap((event) =>
        event.type === "text" ? [event.text] : event.type === "turn" ? ["<turn>"] : [],
      ),
    ).toEqual(["Started", " the job.", "<turn>", "It finished."]);
  } finally {
    server.close();
    server.closeAllConnections();
    await once(server, "close");
  }
});

it.each([0, 30])(
  "a sibling after a granted request_takeover does not execute (grant latency %ims)",
  async (latency) => {
    const executed: string[] = [];
    const { events } = await runFakeModelBatch({
      batch: [
        { index: 0, id: "takeover-1", name: "request_takeover", args: { reason: "Sign in" } },
        // Harmless dummy: the stub executor records it and never runs it.
        { index: 1, id: "shell-1", name: "shell", args: { command: "echo ok" } },
      ],
      tools: takeoverAndShellTools,
      executeTool: async (name) => {
        executed.push(name);
        if (name === "request_takeover") {
          await new Promise((resolve) => setTimeout(resolve, latency));
        }
        return { ok: true };
      },
    });
    expect(events.some((event) => event.type === "takeover")).toBe(true);
    expect(executed).toEqual(["request_takeover"]);
  },
);

it("a busy request_takeover allows the next tool in the same batch to run", async () => {
  const executed: string[] = [];
  const { events } = await runFakeModelBatch({
    batch: [
      { index: 0, id: "takeover-1", name: "request_takeover", args: { reason: "Sign in" } },
      { index: 1, id: "shell-1", name: "shell", args: { command: "echo ok" } },
    ],
    tools: takeoverAndShellTools,
    executeTool: async (name) => {
      executed.push(name);
      if (name === "request_takeover") {
        return { code: "COMPUTER_BUSY", error: "Desktop busy" };
      }
      return { ok: true };
    },
  });
  expect(events.some((event) => event.type === "takeover")).toBe(false);
  expect(executed).toEqual(["request_takeover", "shell"]);
});

it("unrelated tools in one batch still run concurrently", async () => {
  let releaseSecond!: () => void;
  const secondStarted = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let secondStartedBeforeFirstCompleted = false;
  const executed: string[] = [];
  await runFakeModelBatch({
    batch: [
      { index: 0, id: "shell-1", name: "shell", args: { command: "first" } },
      { index: 1, id: "shell-2", name: "shell", args: { command: "second" } },
    ],
    tools: [takeoverAndShellTools[1]!],
    executeTool: async (_name, args) => {
      executed.push(String(args.command));
      if (args.command === "second") {
        releaseSecond();
        return { ok: true };
      }
      // If the batch were sequential, "second" would never start while this waits.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        secondStartedBeforeFirstCompleted = await Promise.race([
          secondStarted.then(() => true),
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), 3_000); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      return { ok: true };
    },
  });
  expect(executed.sort()).toEqual(["first", "second"]);
  expect(secondStartedBeforeFirstCompleted).toBe(true);
});
