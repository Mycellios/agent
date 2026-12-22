import { tmpdir } from "node:os";
import type { AdapterContext, AgentRunModel, AgentRunRequest, AgentRuntime, AgentRuntimeEvent } from "@mycellios/adapter-kit";
import { getLogger } from "@mycellios/logging";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DesktopAgentRpc } from "./desktop-agent-rpc.js";
import type { AgentRpcMessage } from "./desktop-agent-rpc.js";
import { DesktopAgentRuntime } from "./desktop-agent-runtime.js";
import { desktopModelAccess } from "./desktop-model-access.js";
import { desktopModelCatalog } from "./desktop-model-stream.js";
import { startHostComputerServer } from "./host-computer-server.js";
import { PiAgentRuntime } from "./pi-runtime.js";

const EXPIRED = "Your authentication token has expired. Please try refreshing it.";
const MODEL = "gpt-5.5";
const token = (name: string) => [
  "header",
  Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "account" }, name })).toString("base64"),
  `signature-${name}`,
].join(".");
const OLD = token("old"), NEW = token("new");
const REFRESH = "refresh-secret";
const credential = { type: "oauth" as const, access: OLD, refresh: REFRESH, expires: Date.now() + 3_600_000 };

const rejection = () => Response.json({ error: { code: "token_expired", message: EXPIRED } }, { status: 401 });
const sse = (...events: object[]) => new Response(
  events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  { status: 200, headers: { "content-type": "text/event-stream" } },
);
const failed = { type: "response.failed", response: { status: "failed", error: { code: "token_expired", message: EXPIRED } } };
const item = { type: "message", id: "msg_1", role: "assistant", content: [] as object[] };
const opening = [
  { type: "response.output_item.added", output_index: 0, item },
  { type: "response.content_part.added", output_index: 0, item_id: "msg_1", content_index: 0, part: { type: "output_text", text: "" } },
  { type: "response.output_text.delta", output_index: 0, item_id: "msg_1", content_index: 0, delta: "Recovered." },
];
const answer = () => sse(...opening,
  { type: "response.output_item.done", output_index: 0, item: { ...item, content: [{ type: "output_text", text: "Recovered." }] } },
  { type: "response.completed", response: { id: "resp_1", status: "completed", usage: { input_tokens: 7, output_tokens: 2, total_tokens: 9 } } },
);

/** The provider at its real HTTP edge; every other address keeps its real transport. */
const provider = vi.fn<(access: string, init: RequestInit) => Response | Promise<Response>>();
const sent = () => provider.mock.calls.map(([access]) => access === OLD ? "old" : access === NEW ? "new" : "unknown");
beforeEach(() => {
  provider.mockReset();
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", (async (input, init) => {
    if (!String(input instanceof Request ? input.url : input).startsWith("https://chatgpt.com/")) return real(input, init);
    return provider(new Headers(init?.headers).get("authorization")!.replace("Bearer ", ""), init!);
  }) as typeof fetch);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

type Renew = NonNullable<NonNullable<AgentRunRequest["model"]["oauth"]>["renew"]>;
const renewed = () => vi.fn<Renew>(async () => ({ ...credential, access: NEW }));
const context = { messages: [{ role: "user", content: "hello", timestamp: 1 }] };

/** Opens the access as the PC does: only what crosses `wire` is available to it. */
function desktop(renew: Renew | undefined, extra: {
  mode?: "local-tool" | "private"; privateContent?: boolean; callObserver?: AgentRunRequest["model"]["callObserver"]; signal?: AbortSignal;
} = {}) {
  const wire: AgentRpcMessage[] = [], accounted: string[] = [], pushed: AgentRuntimeEvent[] = [];
  const cleanup = new Set<() => void>();
  const access = desktopModelAccess(
    { provider: "openai-codex", id: MODEL, oauth: { credential, renew }, callObserver: extra.callObserver },
    extra.signal ?? new AbortController().signal, cleanup,
    { runId: "run", userId: "owner", operationKind: "answer", push: (event) => pushed.push(event),
      onUsage: async (event) => { accounted.push(event.callId!); }, privateContent: extra.privateContent },
    extra.mode,
  );
  const pc: DesktopAgentRpc = new DesktopAgentRpc((message) => { wire.push(message); void cloud.accept(message); });
  const cloud: DesktopAgentRpc = new DesktopAgentRpc((message) => { wire.push(message); void pc.accept(message); });
  const encoded = cloud.encode(access);
  const received = pc.decode(encoded) as typeof access;
  const remote = received.desktopTransport!;
  type Accept = Parameters<typeof remote.open>[2];
  const open = (options: Record<string, unknown> = {}, accept?: Accept) => remote.open(context, { maxRetries: 0, ...options }, accept);
  const call = async (options?: Record<string, unknown>, accept?: Accept) => {
    const stream = await open(options, accept);
    const events: { type: string; delta?: string }[] = [];
    for (;;) {
      const batch = await stream.read();
      events.push(...batch.events as typeof events);
      if (batch.done) return { events, result: batch.result as { stopReason: string; errorMessage?: string; content: { text?: string }[] } };
    }
  };
  /** The PC's own model client: it asks for the first batch and offers a push sink. */
  const turn = async (signal?: AbortSignal) => {
    const stream = desktopModelCatalog({} as never, received).streamSimple({} as never, context as never, { maxRetries: 0, signal });
    const events: { type: string; delta?: string }[] = [];
    for await (const event of stream) events.push(event as typeof events[number]);
    return { events, result: await stream.result() };
  };
  const seen = () => JSON.stringify([encoded, wire]);
  return { open, call, turn, seen, accounted, pushed, cleanup };
}
const expectNoSecrets = (text: string) => {
  for (const secret of [OLD, NEW, REFRESH, "signature-"]) expect(text).not.toContain(secret);
};

describe("a Codex session that expires during a Desktop turn", () => {
  it("renews on the server and answers the same call, keeping the credential off the PC", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const renew = renewed(), pc = desktop(renew);
    const { events, result } = await pc.call();
    expect(sent()).toEqual(["old", "new"]);
    expect(renew).toHaveBeenCalledOnce();
    expect(renew).toHaveBeenCalledWith(OLD, expect.any(AbortSignal));
    expect(events.map((event) => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    expect(result).toMatchObject({ stopReason: "stop", content: [{ text: "Recovered." }] });
    // The next call of the turn starts with the renewed session.
    await pc.call();
    expect(sent()).toEqual(["old", "new", "new"]);
    expect(renew).toHaveBeenCalledOnce();
    expectNoSecrets(pc.seen());
    expect(pc.cleanup.size).toBe(0);
  });

  it("opens the stream once for the PC when the rejection arrives after the stream started", async () => {
    provider.mockImplementation((access) => access === OLD ? sse(failed) : answer());
    const { events } = await desktop(renewed()).call();
    expect(sent()).toEqual(["old", "new"]);
    expect(events.map((event) => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
  });

  it("reserves, settles and records each request on its own", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const steps: string[] = [];
    let calls = 0;
    const pc = desktop(renewed(), { callObserver: {
      beforeCall: async () => { steps.push(`reserve ${++calls}`); return String(calls); },
      afterCall: async (id, usage) => { steps.push(`settle ${id} ${usage?.outputTokens}`); },
    } });
    await pc.call();
    expect(steps).toEqual(["reserve 1", expect.stringMatching(/^settle 1 /), "reserve 2", "settle 2 2"]);
    expect(new Set(pc.accounted).size).toBe(2);
    expect(pc.pushed).toHaveLength(2);
    expect(pc.pushed[1]).toMatchObject({ type: "usage", accounted: true, inputTokens: 7, outputTokens: 2 });
  });

  it("stops after one renewal when the renewed session is rejected too", async () => {
    provider.mockImplementation(rejection);
    const renew = renewed(), pc = desktop(renew);
    const { events, result } = await pc.call();
    expect(sent()).toEqual(["old", "new"]);
    expect(renew).toHaveBeenCalledOnce();
    expect(events.map((event) => event.type)).toEqual(["error"]);
    expect(result).toMatchObject({ stopReason: "error", errorMessage: expect.stringContaining(EXPIRED) });
    expectNoSecrets(pc.seen());
  });

  it.each([
    ["fails", async () => { throw new Error(`refresh failed for ${REFRESH}`); }],
    ["has nothing newer", async () => undefined],
  ])("reports the provider's rejection when the renewal %s", async (_name, outcome) => {
    provider.mockImplementation(rejection);
    const warn = vi.spyOn(getLogger(), "warn");
    const pc = desktop(vi.fn<Renew>(outcome));
    const { result } = await pc.call();
    expect(sent()).toEqual(["old"]);
    expect(result.errorMessage).toContain(EXPIRED);
    expect(warn.mock.calls.filter(([name]) => name === "model.credential.renewal_failed"))
      .toHaveLength(_name === "fails" ? 1 : 0);
    expectNoSecrets(pc.seen() + JSON.stringify(warn.mock.calls));
  });

  it.each([
    ["reply text", opening],
    ["thinking", [{ type: "response.output_item.added", output_index: 0, item: { type: "reasoning", id: "rs_1", summary: [] } }]],
    ["a tool call", [{ type: "response.output_item.added", output_index: 0,
      item: { type: "function_call", id: "fc_1", call_id: "call_1", name: "shell", arguments: "" } }]],
  ])("does not repeat the call once the PC received %s", async (_name, events) => {
    provider.mockImplementation(() => sse(...events, failed));
    const renew = renewed();
    const { result } = await desktop(renew).call();
    expect(result.errorMessage).toContain(EXPIRED);
    expect(sent()).toEqual(["old"]);
    expect(renew).not.toHaveBeenCalled();
  });

  it.each([
    ["a local tool", { mode: "local-tool" as const }],
    ["a Private Mico", { mode: "private" as const }],
    ["a turn with private content", { privateContent: true }],
  ])("makes a single request for %s", async (_name, extra) => {
    provider.mockImplementation(rejection);
    const renew = renewed();
    const { result } = await desktop(renew, extra).call();
    expect(result.errorMessage).toContain(EXPIRED);
    expect(sent()).toEqual(["old"]);
    expect(renew).not.toHaveBeenCalled();
  });

  it("does not renew for another provider error or an error raised before the request", async () => {
    provider.mockImplementation(() => Response.json({ error: { message: "Forbidden" } }, { status: 403 }));
    const renew = renewed();
    expect((await desktop(renew).call()).result.errorMessage).toContain("Forbidden");
    expect(sent()).toEqual(["old"]);
    const refused = desktop(renew, { callObserver: {
      beforeCall: async () => { throw new Error(EXPIRED); }, afterCall: async () => undefined,
    } });
    expect((await refused.call()).result.stopReason).toBe("error");
    expect(sent()).toEqual(["old"]);
    expect(renew).not.toHaveBeenCalled();
  });

  it.each(["the PC cancels", "the run stops"])("sends nothing more when %s during the renewal", async (who) => {
    provider.mockImplementation(rejection);
    const run = new AbortController();
    let finish!: () => void, asked!: () => void;
    const renewing = new Promise<void>((resolve) => { asked = resolve; });
    const pc = desktop(async () => {
      asked();
      await new Promise<void>((resolve) => { finish = resolve; });
      return { ...credential, access: NEW };
    }, { signal: run.signal });
    const stream = await pc.open();
    const read = expect(stream.read()).rejects.toThrow();
    await renewing;
    // Stop returns at once: the provider's answer is still stored by the renewal itself.
    if (who === "the PC cancels") await stream.cancel(); else run.abort();
    await read;
    finish();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(sent()).toEqual(["old"]);
  });

  /** A renewal that waits for `finish`; `asked` resolves once it started. */
  const heldRenewal = () => {
    let finish!: () => void, begin!: () => void;
    const asked = new Promise<void>((resolve) => { begin = resolve; });
    const held = new Promise<void>((resolve) => { finish = resolve; });
    const renew = vi.fn<Renew>(async () => { begin(); await held; return { ...credential, access: NEW }; });
    return { renew, asked, finish };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 25));

  it("sends nothing more when the PC's own client stops during the renewal", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const { renew, asked, finish } = heldRenewal();
    const stop = new AbortController(), pc = desktop(renew);
    const turn = pc.turn(stop.signal);
    await asked;
    stop.abort();
    await settle();
    finish();
    const { result } = await turn;
    await settle();
    expect(sent()).toEqual(["old"]);
    expect(result.stopReason).toBe("aborted");
    expect(renew).toHaveBeenCalledOnce();
    expect(pc.accounted).toHaveLength(1);
    expect(pc.cleanup.size).toBe(0);
    expectNoSecrets(pc.seen());
  });

  it("neither renews nor repeats when the PC's own client stops before the rejection", async () => {
    let reject!: () => void, begin!: () => void;
    const asked = new Promise<void>((resolve) => { begin = resolve; });
    provider.mockImplementation(async () => {
      begin();
      await new Promise<void>((resolve) => { reject = resolve; });
      return rejection();
    });
    const renew = renewed(), stop = new AbortController(), pc = desktop(renew);
    const turn = pc.turn(stop.signal);
    await asked;
    stop.abort();
    await settle();
    reject();
    expect((await turn).result.stopReason).toBe("aborted");
    await settle();
    expect(sent()).toEqual(["old"]);
    expect(renew).not.toHaveBeenCalled();
    expect(pc.cleanup.size).toBe(0);
  });

  it("pushes the renewed answer to the PC's own client in order and releases the call", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const pc = desktop(renewed());
    const { events, result } = await pc.turn();
    expect(sent()).toEqual(["old", "new"]);
    expect(events.map((event) => event.type)).toEqual(["start", "text_start", "text_delta", "text_end", "done"]);
    expect(result).toMatchObject({ stopReason: "stop", content: [{ text: "Recovered." }] });
    expect(pc.accounted).toHaveLength(2);
    expect(pc.cleanup.size).toBe(0);
    expectNoSecrets(pc.seen());
  });

  it("numbers every batch from 1 for a PC with a push sink", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const batches: [number, { done?: boolean }][] = [];
    const stream = await desktop(renewed()).open({}, { firstBatch: true, push: (seq, batch) => { batches.push([seq, batch as { done?: boolean }]); } });
    expect(stream).toMatchObject({ pushed: true });
    expect(stream.first).toBeUndefined();
    await vi.waitFor(() => expect(batches.at(-1)?.[1].done).toBe(true));
    expect(batches.map(([seq]) => seq)).toEqual(batches.map((_batch, index) => index + 1));
    await settle();
    expect(batches.filter(([, batch]) => batch.done)).toHaveLength(1);
  });

  it("lets a PC without a push sink cancel during the renewal, and read the answer otherwise", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const { renew, asked, finish } = heldRenewal();
    const stream = await desktop(renew).open({}, { firstBatch: true });
    expect(stream.first).toBeUndefined();
    const read = expect(stream.read()).rejects.toThrow();
    await asked;
    await stream.cancel();
    await read;
    finish();
    await settle();
    expect(sent()).toEqual(["old"]);
    expect((await desktop(renewed()).call({}, { firstBatch: true })).result.stopReason).toBe("stop");
  });

  it("still sends the first batch with the stream when the call cannot be renewed", async () => {
    provider.mockImplementation(() => answer());
    const stream = await desktop(undefined).open({}, { firstBatch: true });
    expect(stream.first?.events.length).toBeGreaterThan(0);
  });

  it("renews once for two calls rejected together", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const renew = renewed(), pc = desktop(renew);
    const replies = await Promise.all([pc.call(), pc.call()]);
    expect(replies.map(({ result }) => result.stopReason)).toEqual(["stop", "stop"]);
    expect(renew).toHaveBeenCalledOnce();
    expect(sent().sort()).toEqual(["new", "new", "old", "old"]);
  });
});

describe("a Desktop run with an expired Codex session", () => {
  const run = async (extra: Partial<AgentRunRequest>, renew: Renew, engine: AgentRuntime = new PiAgentRuntime()) => {
    const secret = "b".repeat(64), wire: string[] = [];
    const host = await startHostComputerServer({ root: tmpdir(), token: secret, hostname: "127.0.0.1", agentRuntime: engine });
    host.setEnabled(true);
    const runtime = new DesktopAgentRuntime({
      fallback: { describe: vi.fn(), abort: vi.fn(), run: vi.fn() },
      select: async () => ({ available: true, preferred: true }),
      transport: (input, ctx) => {
        wire.push(JSON.stringify(input));
        return fetch(`http://127.0.0.1:${host.port}/computer`, { method: "POST", headers: { authorization: `Bearer ${secret}` }, body: JSON.stringify(input), signal: ctx.signal });
      },
    });
    const codex = { provider: "openai-codex", id: MODEL, oauth: { credential, renew } };
    const adapter: AdapterContext = { userId: "owner", spaceId: "space", botId: "mico", runId: "run", traceId: "trace", operationId: "op", signal: new AbortController().signal };
    const events: AgentRuntimeEvent[] = [];
    try {
      const request: AgentRunRequest = { botId: "mico", threadId: "thread", runId: "run", instructions: "Mico", prompt: "hello", history: [], tools: [], model: codex, ...extra };
      for await (const event of runtime.run(request, adapter)) events.push(event);
      return { events, wire: wire.join("\n") };
    } catch (error) {
      return { events, wire: wire.join("\n"), error: error as Error };
    } finally { await host.close(); }
  };

  it("finishes the turn on the PC without the credential reaching it", async () => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const { events, wire, error } = await run({
      fallbackModels: [{ provider: "openrouter", id: "backup" }],
      resolveFallbackModel: async () => { throw new Error("no backup is needed"); },
    }, renewed());
    expect(error).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ type: "done", text: "Recovered." });
    expect(sent()).toEqual(["old", "new"]);
    expectNoSecrets(wire);
  });

  /** A PC engine that makes one call with the turn's model and one with its backup. */
  const twoCalls = (replies: string[]): AgentRuntime => ({
    describe: vi.fn(), abort: vi.fn(),
    async *run(input) {
      for (const model of [input.model, await input.resolveFallbackModel!("openai-codex", MODEL)] as AgentRunModel[]) {
        const stream = await model.desktopTransport!.open(context, { maxRetries: 0 });
        for (;;) {
          const batch = await stream.read();
          if (!batch.done) continue;
          replies.push((batch.result as { stopReason: string }).stopReason);
          break;
        }
      }
      yield { type: "done" };
    },
  });

  it.each([
    ["renews the turn's model and its backup", undefined, ["old", "new", "old", "new"], ["stop", "stop"]],
    ["makes single requests in a private turn", true, ["old", "old"], ["error", "error"]],
  ] as const)("%s", async (_name, privateContent, requests, outcomes) => {
    provider.mockImplementation((access) => access === OLD ? rejection() : answer());
    const renew = renewed(), replies: string[] = [];
    const { error, wire } = await run({
      privateContent,
      resolveFallbackModel: async () => ({ provider: "openai-codex", id: MODEL, oauth: { credential, renew } }),
    }, renew, twoCalls(replies));
    expect(error).toBeUndefined();
    expect(replies).toEqual(outcomes);
    expect(sent()).toEqual(requests);
    expect(renew).toHaveBeenCalledTimes(privateContent ? 0 : 2);
    expectNoSecrets(wire);
  });
});
