import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import type { AgentRunModel, ModelCallObserver } from "@mycellios/adapter-kit";
import { afterEach, describe, expect, it, vi } from "vitest";
import { desktopModelCatalog } from "../../../packages/adapters/src/desktop-model-stream.js";
import { HostedModelCreditsRequiredError } from "../../../packages/adapters/src/model-credit-observer.js";
import { createPrivateCredits } from "../../desktop/src/private-micos/credits.js";
import {
  createPrivateModelService,
  creditsCatalog,
  PRIVATE_MODEL_CALLS_PER_MINUTE,
  PRIVATE_MODEL_MAX_OUTPUT_TOKENS,
  type PrivateModelDeps,
  type PrivateModelOpen,
  privateModelCallId,
} from "./desktop-private-model.js";
import { mountDesktopRelay } from "./desktop-relay.js";

const owner = { userId: "test-user", spaceId: "test-space", email: "qa@mycellios.invalid", isDeploymentOwner: false };
const headers = { "x-mycellios-desktop": "1", "x-test-auth": "yes", "content-type": "application/json" };
const MODEL = { id: "paid-model", label: "Paid model", descriptor: { id: "paid-model", api: "openai-completions", provider: "openrouter", maxTokens: 8_000, cost: { input: 1, output: 2 } } };
const context = { systemPrompt: "Private instructions", messages: [{ role: "user", content: "a private question", timestamp: 1 }] };
const final = { role: "assistant", content: [{ type: "text", text: "answer" }], stopReason: "stop", usage: { input: 3, output: 1 } };

let close = () => {};
afterEach(() => close());

function setup(overrides: Partial<PrivateModelDeps> = {}) {
  const seen = new Set<string>();
  const holds: Array<Parameters<ModelCallObserver["beforeCall"]>[0]> = [];
  const receipts: string[] = [];
  const observer: ModelCallObserver = {
    beforeCall: async (call) => {
      holds.push(call);
      seen.add(call.callId!);
      return call.callId!;
    },
    afterCall: async (id) => void receipts.push(id),
  };
  const opened: Array<{ config: AgentRunModel; maxTokens: number; context: unknown }> = [];
  // Stands in for the hosted Credits stream: it holds before the model and settles after it.
  const open = vi.fn<PrivateModelOpen>(async (config, given, maxTokens) => {
    opened.push({ config, maxTokens, context: given });
    const reservation = await config.callObserver!.beforeCall({ provider: config.provider, modelId: config.id, inputTokensEstimate: 10, maxOutputTokens: maxTokens, maxCostUsd: 0.01 });
    let step = 0;
    return {
      read: async () => {
        step += 1;
        if (step === 1) return { events: [{ type: "text_delta", contentIndex: 0, delta: "answer" }], done: false as const };
        await config.callObserver!.afterCall(reservation, null);
        return { events: [], done: true as const, result: final };
      },
      cancel: async () => undefined,
    };
  });
  const deps: PrivateModelDeps = {
    deployment: () => ({ provider: "openrouter", key: "deployment-key" }),
    observer: async () => observer,
    callSeen: async (id) => seen.has(id),
    catalog: () => [MODEL],
    open,
    contentCaptured: () => false,
    ...overrides,
  };
  const service = createPrivateModelService(deps);
  const app = new Hono();
  close = mountDesktopRelay(app, {
    enabled: true,
    secret: "test-purpose-secret",
    authenticate: async (request) => request.headers.get("x-test-auth") === "yes" ? { actor: owner, sessionId: "test-session" } : null,
    ownsBot: async () => false,
    privateModel: service,
  });
  const post = (body: unknown, extra: Record<string, string> = {}) =>
    app.request("/api/desktop-relay/private-model", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  const call = (input: Record<string, unknown> = {}) => post({ op: "call", callId: randomUUID(), model: MODEL.id, context, ...input });
  return { app, service, post, call, holds, receipts, opened, open, seen };
}

const lines = async (response: Response) => (await response.text()).trim().split("\n").map((line) => JSON.parse(line));

describe("Private Mico Credit model calls", () => {
  it("lists the account's Credits models and advertises the endpoint", async () => {
    const f = setup();
    const response = await f.post({ op: "models" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ privateModel: 1, available: true, models: [MODEL] });
  });

  it("streams one held, settled call and writes nothing but the Credit entry", async () => {
    const f = setup();
    const callId = randomUUID();
    const response = await f.call({ callId, maxTokens: 999_999 });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/x-ndjson");
    const batches = await lines(response);
    expect(batches.at(-1)).toEqual({ events: [], done: true, result: final });
    expect(batches[0].events[0].delta).toBe("answer");
    // The hold is the account's alone: no run, thread or Mico names it.
    expect(f.holds).toEqual([expect.objectContaining({ callId: privateModelCallId(owner.userId, callId), runId: undefined })]);
    expect(f.receipts).toEqual([privateModelCallId(owner.userId, callId)]);
    // Output capped by the model and by this route.
    expect(f.opened[0]!.maxTokens).toBe(Math.min(8_000, PRIVATE_MODEL_MAX_OUTPUT_TOKENS));
    expect(f.opened[0]!.config).toMatchObject({ provider: "openrouter", id: "paid-model", apiKey: "deployment-key" });
    expect(f.opened[0]!.context).toEqual(context);
  });

  it("refuses a repeated call id instead of running an uncertain paid request again", async () => {
    const f = setup();
    const callId = randomUUID();
    await (await f.call({ callId })).text();
    const repeated = await f.call({ callId });
    expect(repeated.status).toBe(409);
    expect(await repeated.json()).toMatchObject({ code: "private_model_repeated" });
    expect(f.open).toHaveBeenCalledTimes(1);
    // The same id from another account is a different call.
    expect(privateModelCallId("other-user", callId)).not.toBe(privateModelCallId(owner.userId, callId));
  });

  it("refuses unfunded accounts, unknown models, captured content and malformed input before any call", async () => {
    const unfunded = setup({ observer: async () => { throw new HostedModelCreditsRequiredError("credits required"); } });
    expect(await (await unfunded.post({ op: "models" })).json()).toEqual({ privateModel: 1, available: false, reason: "credits_required", models: [] });
    expect((await unfunded.call()).status).toBe(402);
    expect(unfunded.open).not.toHaveBeenCalled();

    const off = setup({ deployment: () => null });
    expect((await off.call()).status).toBe(404);

    const f = setup();
    expect((await f.call({ model: "free-elsewhere" })).status).toBe(400);
    const bad = await f.call({ context: { messages: [{ role: "system", content: "my secret plan" }] } });
    expect(bad.status).toBe(400);
    expect(await bad.text()).not.toContain("my secret plan");
    expect((await f.post({ op: "call", callId: "not-a-uuid", model: MODEL.id, context })).status).toBe(400);

    const captured = setup({ contentCaptured: () => true });
    expect((await captured.call()).status).toBe(503);
    expect(f.open).not.toHaveBeenCalled();
    expect(captured.open).not.toHaveBeenCalled();
  });

  it("answers only the native client with a session, and limits calls per account", async () => {
    const f = setup();
    expect((await f.post({ op: "models" }, { "x-test-auth": "no" })).status).toBe(401);
    expect((await f.post({ op: "models" }, { "x-mycellios-desktop": "0" })).status).toBe(403);
    expect((await f.post({ op: "models" }, { origin: "https://example.invalid" })).status).toBe(403);
    for (let index = 0; index < PRIVATE_MODEL_CALLS_PER_MINUTE; index += 1) await (await f.call()).text();
    const limited = await f.call();
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("10");
  });

  it("ends a failed stream with a failure line, never a second attempt", async () => {
    const f = setup({
      open: async () => ({ read: async () => { throw new Error("upstream reset"); }, cancel: async () => undefined }),
    });
    const response = await f.call();
    expect(await lines(response)).toEqual([{ failed: true }]);
  });

  it("serves a Private Mico's model call end to end from the Desktop client to the stream", async () => {
    const f = setup();
    const credits = createPrivateCredits({
      post: async (body, signal) => f.app.request("/api/desktop-relay/private-model", {
        method: "POST", headers, body: JSON.stringify(body), ...(signal ? { signal } : {}),
      }),
    });
    await expect(credits.models()).resolves.toEqual([{ id: MODEL.id, label: MODEL.label }]);
    const access = await credits.model(MODEL.id);
    const stream = desktopModelCatalog({} as never, access.model).streamSimple({} as never, context as never, {});
    const events: unknown[] = [];
    for await (const event of stream) events.push(event);
    expect(events).toEqual([{ type: "text_delta", contentIndex: 0, delta: "answer" }]);
    expect(await stream.result()).toMatchObject(final);
    expect(f.holds).toHaveLength(1);
    expect(f.receipts).toHaveLength(1);
    expect(f.opened[0]!.context).toEqual(context);
  });

  it("offers only priced catalog models of the Credits provider, with public fields only", () => {
    const entries = creditsCatalog("openrouter");
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry.descriptor).toMatchObject({ provider: "openrouter", baseUrl: "https://account-model.invalid" });
      const cost = entry.descriptor.cost as { input: number; output: number };
      expect(cost.input > 0 || cost.output > 0).toBe(true);
      expect(Object.keys(entry.descriptor).some((key) => /key|header/i.test(key))).toBe(false);
    }
  });

  it("is absent on a server without the service, as on an older one", async () => {
    const app = new Hono();
    close = mountDesktopRelay(app, {
      enabled: true,
      secret: "test-purpose-secret",
      authenticate: async () => ({ actor: owner, sessionId: "test-session" }),
      ownsBot: async () => false,
    });
    const response = await app.request("/api/desktop-relay/private-model", { method: "POST", headers, body: JSON.stringify({ op: "models" }) });
    expect(response.status).toBe(404);
  });
});
