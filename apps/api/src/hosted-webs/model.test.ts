import type { AgentRunRequest, AgentRuntime } from "@mycellios/adapter-kit";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  access: { role: "interact", identified: true } as { role: string; identified: boolean },
  home: { userId: "viewer", spaceId: "viewer-home", organizationId: "viewer-org" } as unknown,
  credits: true,
  spent: 0n,
  reserve: null as null | ((...args: unknown[]) => Promise<string>),
  reserved: [] as unknown[][],
  receipts: [] as unknown[][],
}));
vi.mock("./data.js", () => ({
  requireAppCapability: async () => ({ access: state.access, bundle: { capabilities: ["model"] } }),
}));
vi.mock("./viewer-home.js", async (original) => ({
  ...(await original<typeof import("./viewer-home.js")>()),
  hostedWebViewerHome: async () => state.home,
}));
vi.mock("@mycellios/adapters", () => ({
  hasHostedModelCredits: async () => state.credits,
  deploymentModelRole: (_role: string, defaults: { deployment: { provider: string; model: string } }) => ({
    primary: { provider: defaults.deployment.provider, modelId: defaults.deployment.model },
    backups: [],
  }),
}));
vi.mock("@mycellios/db", async (original) => {
  const real = await original<typeof import("@mycellios/db")>();
  return {
    ...real,
    hostedWebModelSpentMicros: async () => state.spent,
    reserveModelCredits: async (...args: unknown[]) => {
      state.reserved.push(args);
      return state.reserve ? state.reserve(...args) : "reservation";
    },
    recordModelCreditReceipt: async (...args: unknown[]) => {
      state.receipts.push(args);
    },
    recordUsage: async () => undefined,
  };
});

const { hostedWebModelService, modelTurns } = await import("./model.js");
const { HostedWebAllowanceError, InsufficientModelCreditsError } = await import("@mycellios/db");

const viewer = { userId: "viewer", spaceId: "owner-space" } as never;
const target = { id: "00000000-0000-4000-8000-000000000001", preview: false };
const db = {
  deploymentSettings: { findUnique: async () => ({ id: "default", modelCreditsEnabled: true }) },
  hostedWeb: { findUnique: async () => ({ modelDailyAllowanceMicros: 1_000_000n }) },
} as never;

/** A runtime that makes one metered call through the observer, like Pi does. */
function runtime(answer = "Four.") {
  const requests: AgentRunRequest[] = [];
  const value: AgentRuntime = {
    describe: () => ({}) as never,
    async *run(request) {
      requests.push(request);
      const observer = request.model.callObserver!;
      const id = await observer.beforeCall({
        callId: "call-1",
        provider: request.model.provider,
        modelId: request.model.id,
        inputTokensEstimate: 10,
        maxOutputTokens: request.model.maxTokens ?? 0,
        maxCostUsd: 0.01,
      });
      yield { type: "text", text: answer };
      await observer.afterCall(id, { inputTokens: 10, outputTokens: 2, costUsd: 0.001 } as never);
      yield { type: "done", text: answer };
    },
  } as AgentRuntime;
  return { runtime: value, requests };
}
const service = (rt = runtime().runtime, available = true) =>
  hostedWebModelService(db, { available, runtime: rt, provider: "mycellios", modelId: "default-model", apiKey: "deploy-key" });

describe("hosted web model (phase 6)", () => {
  beforeEach(() => {
    state.access = { role: "interact", identified: true };
    state.home = { userId: "viewer", spaceId: "viewer-home", organizationId: "viewer-org" };
    state.credits = true;
    state.spent = 0n;
    state.reserve = null;
    state.reserved = [];
    state.receipts = [];
  });

  it("is unavailable with the flag off, for public-only visitors and editor previews", async () => {
    expect((await service(undefined, false).status(viewer, target)).available).toBe(false);
    expect(await service(undefined, false).ask(viewer, { ...target, input: "Hi" })).toMatchObject({
      ok: false,
      error: "unavailable",
    });
    state.access = { role: "view", identified: false };
    expect((await service().status(viewer, target)).available).toBe(false);
    state.access = { role: "edit", identified: true };
    expect((await service().status(viewer, { ...target, preview: true })).available).toBe(false);
    state.access = { role: "owner", identified: true };
    expect((await service().status(viewer, { ...target, preview: true })).available).toBe(true);
    state.credits = false;
    expect((await service().status(viewer, target)).available).toBe(false);
    expect(state.reserved).toHaveLength(0);
  });

  it("asks the default model only and holds the cost in the viewer's own wallet", async () => {
    const { runtime: rt, requests } = runtime();
    const result = await service(rt).ask(viewer, { ...target, input: "What is 2+2?" });
    expect(result).toEqual({ ok: true, result: { text: "Four." } });
    expect(requests[0]!.model).toMatchObject({ provider: "mycellios", id: "default-model", apiKey: "deploy-key" });
    expect(requests[0]!.tools).toEqual([]);
    const [, organizationId, maxCost, attribution, , allowance] = state.reserved[0]!;
    expect(organizationId).toBe("viewer-org");
    expect(maxCost).toBe(0.01);
    expect(attribution).toMatchObject({
      callId: `hweb:${target.id}:viewer:call-1`,
      userId: "viewer",
      spaceId: "viewer-home",
    });
    expect(allowance).toMatchObject({ kind: "hosted-web", siteId: target.id, userId: "viewer", limitMicros: 1_000_000n });
    // The receipt settles the same hold.
    expect(state.receipts.map((receipt) => receipt[1])).toEqual(["reservation"]);
  });

  it("refuses an exhausted allowance before calling the model", async () => {
    const { runtime: rt, requests } = runtime();
    state.spent = 1_000_000n;
    expect(await service(rt).ask(viewer, { ...target, input: "Hi" })).toMatchObject({
      ok: false,
      error: "allowance_exhausted",
    });
    expect(requests).toHaveLength(0);
  });

  it("maps refused holds to allowance_exhausted and insufficient_credits, once", async () => {
    const { runtime: rt, requests } = runtime();
    state.reserve = async () => {
      throw new HostedWebAllowanceError();
    };
    expect(await service(rt).ask(viewer, { ...target, input: "Hi" })).toMatchObject({
      ok: false,
      error: "allowance_exhausted",
    });
    state.reserve = async () => {
      throw new InsufficientModelCreditsError();
    };
    expect(await service(rt).ask(viewer, { ...target, input: "Hi" })).toMatchObject({
      ok: false,
      error: "insufficient_credits",
    });
    // Each ask ran once: nothing is retried after a refusal.
    expect(requests).toHaveLength(2);
  });

  it("rate limits each viewer per app and runs one question at a time", async () => {
    let now = 0;
    let release!: () => void;
    const slow: AgentRuntime = {
      describe: () => ({}) as never,
      async *run() {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        yield { type: "done", text: "ok" };
      },
    } as AgentRuntime;
    const models = hostedWebModelService(db, {
      available: true,
      runtime: slow,
      provider: "mycellios",
      modelId: "default-model",
      now: () => now,
    });
    const first = models.ask(viewer, { ...target, input: "one" });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await models.ask(viewer, { ...target, input: "two" })).toMatchObject({ error: "rate_limited" });
    release();
    expect(await first).toMatchObject({ ok: true });
    const quick = hostedWebModelService(db, {
      available: true,
      runtime: runtime().runtime,
      provider: "mycellios",
      modelId: "default-model",
      now: () => now,
    });
    for (let i = 0; i < 10; i++) expect((await quick.ask(viewer, { ...target, input: "q" })).ok).toBe(true);
    expect(await quick.ask(viewer, { ...target, input: "q" })).toMatchObject({ error: "rate_limited" });
    now = 61_000;
    expect((await quick.ask(viewer, { ...target, input: "q" })).ok).toBe(true);
  });

  it("reports what is left of today's allowance", async () => {
    state.spent = 250_000n;
    expect(await service().status(viewer, target)).toEqual({ available: true, allowanceLeftMicros: 750_000 });
  });

  it("turns page messages into history and a final user prompt", () => {
    expect(modelTurns("Hello")).toEqual({ prompt: "Hello", history: [] });
    expect(
      modelTurns([
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
        { role: "user", content: "Sum" },
      ]),
    ).toEqual({
      prompt: "Sum",
      history: [
        { role: "user", content: "Hi" },
        { role: "assistant", content: "Hello" },
      ],
    });
  });
});
