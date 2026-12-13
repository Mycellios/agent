import { describe, expect, it, vi } from "vitest";
import { CREDITS_MODEL_UNAVAILABLE, CREDITS_REQUIRED, CREDITS_UNAVAILABLE, CREDITS_UNCERTAIN, createPrivateCredits } from "./credits.js";

const descriptor = { id: "paid-model", provider: "openrouter", api: "openai-completions", maxTokens: 8_000, cost: { input: 1, output: 2 } };
const listing = { privateModel: 1, available: true, models: [{ id: "paid-model", label: "Paid model", descriptor }] };
const ndjson = (...lines: unknown[]) =>
  new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), { headers: { "content-type": "application/x-ndjson" } });

function fixture(answer: (body: Record<string, unknown>, signal?: AbortSignal) => Response | Promise<Response>) {
  const bodies: Array<Record<string, unknown>> = [];
  const post = vi.fn(async (body: unknown, signal?: AbortSignal) => {
    bodies.push(body as Record<string, unknown>);
    return answer(body as Record<string, unknown>, signal);
  });
  return { credits: createPrivateCredits({ post }), post, bodies };
}

describe("Private Mico Credits on Desktop", () => {
  it("keeps the refusal on an older server that has no private model route", async () => {
    const { credits } = fixture(() => new Response(JSON.stringify({ error: "Unavailable" }), { status: 404 }));
    await expect(credits.models()).rejects.toThrow(CREDITS_UNAVAILABLE);
    await expect(credits.model("paid-model")).rejects.toThrow(CREDITS_UNAVAILABLE);
  });

  it("refuses before the turn when the account has no Credits or the model is not offered", async () => {
    const unfunded = fixture(() => Response.json({ privateModel: 1, available: false, reason: "credits_required", models: [] }));
    await expect(unfunded.credits.model("paid-model")).rejects.toThrow(CREDITS_REQUIRED);
    const funded = fixture(() => Response.json(listing));
    await expect(funded.credits.models()).resolves.toEqual([{ id: "paid-model", label: "Paid model" }]);
    await expect(funded.credits.model("other-model")).rejects.toThrow(CREDITS_MODEL_UNAVAILABLE);
    // The listing is read once and reused for a while.
    expect(funded.post).toHaveBeenCalledTimes(1);
  });

  it("sends one call per open with a fresh id and reads the streamed batches", async () => {
    const final = { role: "assistant", content: [{ type: "text", text: "Hi" }], stopReason: "stop" };
    const { credits, bodies } = fixture((body) => body.op === "models"
      ? Response.json(listing)
      : ndjson({ events: [{ type: "text_delta", contentIndex: 0, delta: "Hi" }], done: false }, { events: [], done: true, result: final }));
    const access = await credits.model("paid-model");
    expect(access.model).toMatchObject({ provider: "openrouter", id: "paid-model" });
    expect(access.model.apiKey).toBeUndefined();
    const transport = access.model.desktopTransport!;
    expect(transport.model).toEqual(descriptor);
    const context = { systemPrompt: "Be brief.", messages: [{ role: "user", content: "hello", timestamp: 1 }], tools: [], extra: "dropped" };
    const remote = await transport.open(context, { maxTokens: 512, temperature: 0.2 });
    expect(await remote.read()).toEqual({ events: [{ type: "text_delta", contentIndex: 0, delta: "Hi" }], done: false });
    expect(await remote.read()).toEqual({ events: [], done: true, result: final });
    await transport.open(context, {});
    const calls = bodies.filter((body) => body.op === "call");
    expect(calls[0]).toEqual({
      op: "call", callId: expect.stringMatching(/^[0-9a-f-]{36}$/), model: "paid-model", maxTokens: 512,
      context: { systemPrompt: "Be brief.", messages: context.messages },
    });
    expect(calls[1]!.callId).not.toBe(calls[0]!.callId);
  });

  it("reports a failed stream or a refused call without sending it again", async () => {
    const { credits, post } = fixture((body) => body.op === "models"
      ? Response.json(listing)
      : ndjson({ failed: true }));
    const transport = (await credits.model("paid-model")).model.desktopTransport!;
    const remote = await transport.open({ messages: [] }, {});
    await expect(remote.read()).rejects.toThrow("interrupted");
    expect(post).toHaveBeenCalledTimes(2);
    // The engine may ask again in the same turn; the uncertain call is not repeated.
    await expect(transport.open({ messages: [] }, {})).rejects.toThrow(CREDITS_UNCERTAIN);
    expect(post).toHaveBeenCalledTimes(2);

    const refused = fixture((body) => body.op === "models"
      ? Response.json(listing)
      : Response.json({ error: "This model call was already made. Its result is not sent again.", code: "private_model_repeated" }, { status: 409 }));
    const refusedTransport = (await refused.credits.model("paid-model")).model.desktopTransport!;
    await expect(refusedTransport.open({ messages: [] }, {})).rejects.toThrow("already made");
    expect(refused.post).toHaveBeenCalledTimes(2);
  });

  it("aborts the request when the turn stops before the answer ends", async () => {
    let seen: AbortSignal | undefined;
    const { credits } = fixture((body, signal) => {
      if (body.op === "models") return Response.json(listing);
      seen = signal;
      return new Response(new ReadableStream({ start() { /* never answers */ } }));
    });
    const remote = await (await credits.model("paid-model")).model.desktopTransport!.open({ messages: [] }, {});
    await remote.cancel();
    expect(seen?.aborted).toBe(true);
  });
});
