import type { Api, Context, Model, Models } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai";
import { openAICodexResponsesApi } from "@earendil-works/pi-ai/api/openai-codex-responses.lazy";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { describe, expect, it, vi } from "vitest";
import { withLeadingCodexInstructions } from "./codex-leading-instructions.js";
import { desktopModelAccess } from "./desktop-model-access.js";
import * as runtime from "./pi-runtime.js";
import { observedPiStream } from "./pi-usage.js";

const user = { role: "user", content: [{ type: "input_text", text: "hello" }] };
const payload = () => ({
  model: "m",
  instructions: "Be brief.",
  input: [user],
  tools: [{ name: "a" }],
});

describe("withLeadingCodexInstructions", () => {
  it.each(["gpt-6.2-sol", "gpt-6.3-astra", "gpt-6.10-sol", "gpt-7", "gpt-7-luna"])(
    "sends the instructions first for %s",
    (id) => {
      const before = payload();
      expect(withLeadingCodexInstructions(before, id)).toEqual({
        model: "m",
        input: [{ role: "developer", content: "Be brief." }, user],
        tools: [{ name: "a" }],
      });
      expect(before).toEqual(payload());
    },
  );

  it.each(["gpt-6-luna", "gpt-6.1-sol", "gpt-5.6-luna", "gpt-60x", "codex-auto-review"])(
    "leaves %s alone",
    (id) => expect(withLeadingCodexInstructions(payload(), id)).toBeUndefined(),
  );

  it.each([undefined, null, "x", {}, { instructions: "", input: [] }, { instructions: "a" }])(
    "ignores a request without instructions and input: %j",
    (value) => expect(withLeadingCodexInstructions(value, "gpt-6.3-astra")).toBeUndefined(),
  );
});

/** The body that Pi's own Codex transport would send, stopped before any network use. */
async function sentBody(id: string, context: Context, privateContent = false) {
  const base = builtinModels()
    .getProvider("openai-codex")!
    .getModels()
    .find((model) => model.id === "gpt-6.1-sol")!;
  // Pi's own transport, without the sign-in that the full model list requires.
  const models = openAICodexResponsesApi() as unknown as Models;
  const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
  let body: Record<string, unknown> | undefined;
  const stream = observedPiStream(
    models,
    { ...base, id } as Model<Api>,
    normalizeContext(context),
    {
      apiKey: `e30.${Buffer.from(JSON.stringify(claims)).toString("base64")}.fixture`,
      sessionId: "fixture",
      transport: "sse",
      maxRetries: 0,
      fetch: async (_url, init) => {
        const raw = init?.body;
        const zlib = await import("node:zlib");
        const text =
          typeof raw === "string" ? raw : zlib.zstdDecompressSync(raw as Uint8Array).toString();
        body = JSON.parse(text) as Record<string, unknown>;
        return new Response("{}", { status: 400 });
      },
    },
    () => undefined,
    undefined,
    undefined,
    { privateContent },
  );
  for await (const _event of stream) {
    /* consume */
  }
  return body!;
}

describe("Codex request through Pi", () => {
  const first: Context = {
    systemPrompt: "Long fixed instructions.",
    messages: [{ role: "user", content: "one", timestamp: 1 }],
  };
  const second: Context = {
    ...first,
    messages: [...first.messages, { role: "user", content: "two", timestamp: 2 }],
  };

  it("keeps the instructions inside the prefix that the next call repeats", async () => {
    const [a, b] = [
      await sentBody("gpt-6.3-astra", first),
      await sentBody("gpt-6.3-astra", second),
    ];
    const [inputA, inputB] = [a.input as unknown[], b.input as unknown[]];
    expect(a).not.toHaveProperty("instructions");
    expect(inputA[0]).toEqual({ role: "developer", content: "Long fixed instructions." });
    expect(JSON.stringify(inputA).split("Long fixed instructions.")).toHaveLength(2);
    expect(inputB.slice(0, inputA.length)).toEqual(inputA);
    expect(inputB.length).toBeGreaterThan(inputA.length);
  });

  it("does not change earlier models or private turns, which never use the cache", async () => {
    expect(await sentBody("gpt-6-luna", first)).toHaveProperty(
      "instructions",
      "Long fixed instructions.",
    );
    expect(await sentBody("gpt-6.3-astra", first, true)).toHaveProperty(
      "instructions",
      "Long fixed instructions.",
    );
  });
});

it.each([
  ["ordinary", false, undefined, false],
  ["private content", true, undefined, true],
  ["private bridge", false, "private", true],
] as const)(
  "respects Desktop privacy for %s",
  async (_, privateContent, mode, keepInstructions) => {
    const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
    const config = {
      provider: "openai-codex",
      id: "gpt-6.1-sol",
      oauth: {
        credential: {
          type: "oauth" as const,
          access: `e30.${Buffer.from(JSON.stringify(claims)).toString("base64")}.fixture`,
          refresh: "fixture",
          expires: Date.now() + 3600000,
        },
      },
    };
    const target = runtime.resolveRuntimeModel(config);
    const id = "gpt-6.3-astra";
    const resolve = vi.spyOn(runtime, "resolveRuntimeModel").mockReturnValue({
      ...target,
      modelId: id,
      model: { ...target.model!, id },
    });
    let body: Record<string, unknown> | undefined;
    vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
      const raw = init.body;
      const zlib = await import("node:zlib");
      body = JSON.parse(
        typeof raw === "string" ? raw : zlib.zstdDecompressSync(raw as Uint8Array).toString(),
      );
      return new Response("{}", { status: 400 });
    });
    try {
      const transport = desktopModelAccess(
        { ...config, id },
        new AbortController().signal,
        new Set(),
        {
          runId: "run",
          userId: "owner",
          operationKind: "answer",
          push: () => undefined,
          onUsage: undefined,
          privateContent,
        },
        mode,
      ).desktopTransport!;
      const stream = await transport.open(
        {
          systemPrompt: "Keep this intact.",
          messages: [{ role: "user", content: "hello", timestamp: 1 }],
        },
        { transport: "sse", maxRetries: 0, sessionId: "fixture" },
      );
      try {
        while (!(await stream.read()).done) {
          /* consume */
        }
      } finally {
        await stream.cancel();
      }
      expect(body).toBeDefined();
      if (keepInstructions) {
        expect(body).toHaveProperty("instructions", "Keep this intact.");
        expect(body).not.toHaveProperty("prompt_cache_key");
      } else {
        expect(body?.input).toMatchObject([
          { role: "developer", content: "Keep this intact." },
          { role: "user" },
        ]);
      }
    } finally {
      vi.unstubAllGlobals();
      resolve.mockRestore();
    }
  },
);
