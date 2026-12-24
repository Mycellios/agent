import type { AdapterContext } from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import { productBrand } from "@mycellios/contracts";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, vi } from "vitest";
import { buildMediaApprovalCard, formatCreditMicrounits, mediaApprovalDetail } from "./media-approval-card.js";
import { generateMediaFromTool } from "./media-generation-tools.js";
import { MycelliosCreditMediaProvider, mycelliosCreditMediaEnabled, ownedMycelliosApiKey } from "./mycellios-media-provider.js";

// The fetch is a local fixture: nothing reaches the canonical service.
const BASE = productBrand.apiBaseUrl;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0u8AAAAASUVORK5CYII=",
  "base64",
);
const run = { id: "run", threadId: "thread", botId: "bot", spaceId: "space", userId: "owner" };
const context: AdapterContext = {
  ...run,
  operationId: "op",
  traceId: "trace",
  signal: new AbortController().signal,
};
const catalog = {
  data: [
    { id: "mycellios/media/img-a", name: "Image A", modality: "image", maximumCreditsMicrounits: 40_000, durations: [] },
    { id: "mycellios/media/img-b", name: "Image B", modality: "image", maximumCreditsMicrounits: 90_000, durations: [] },
    { id: "mycellios/media/vid", name: "Video", modality: "video", maximumCreditsMicrounits: 500_000, durations: [4, 8] },
    { id: "mycellios/media/voice", name: "Voice", modality: "speech", maximumCreditsMicrounits: 1_000, voices: ["a"] },
  ],
};

type Route = (body: unknown, init: RequestInit) => Response | Promise<Response>;
function service(routes: Record<string, Route>) {
  const calls: Array<{ path: string; body: unknown; init: RequestInit }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init = {}) => {
    const url = String(input);
    const path = url.startsWith(`${BASE}/managed/media/`)
      ? url.slice(`${BASE}/managed/media/`.length)
      : url.slice(BASE.length + 1);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, init });
    const route = routes[path];
    if (!route) return new Response(null, { status: 404 });
    return route(body, init);
  });
  const provider = new MycelliosCreditMediaProvider({
    apiKey: "fixture-key",
    fetch,
    pollIntervalMs: 1,
  });
  return { provider, calls, fetch };
}
const quote = (maximumMicrounits: number): Route => () =>
  Response.json({ maximumMicrounits, token: "signed.quote", expiresAt: Date.now() + 60_000 });
const approval = { model: "mycellios/media/img-a", maximumMicrounits: 40_000, idempotencyKey: "mico-media-job-1" };

describe("Credit-funded media provider", () => {
  it("lists only the requested modality from the authenticated catalog, without submitting", async () => {
    const { provider, calls } = service({ models: () => Response.json(catalog) });
    const images = await provider.pricing.catalog("image", context);
    expect(images.map((model) => model.id)).toEqual(["mycellios/media/img-a", "mycellios/media/img-b"]);
    const videos = await provider.pricing.catalog("video", context);
    expect(videos).toEqual([
      { id: "mycellios/media/vid", name: "Video", durations: [4, 8], maximumCreditsMicrounits: 500_000 },
    ]);
    expect(calls.every((call) => call.init.method === "GET")).toBe(true);
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer fixture-key");
  });

  it("never submits when the live quote is above the approved ceiling", async () => {
    const { provider, calls } = service({ quote: quote(40_001) });
    await expect(provider.generateImage({ prompt: "a tree", approval }, context)).rejects.toMatchObject({
      code: "price_changed",
    });
    expect(calls.map((call) => call.path)).toEqual(["quote"]);
  });

  it("refuses an unapproved or unpriced generation without submitting", async () => {
    const { provider, calls } = service({ quote: () => new Response(null, { status: 503 }) });
    await expect(provider.generateImage({ prompt: "a tree" }, context)).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(provider.generateImage({ prompt: "a tree", approval }, context)).rejects.toMatchObject({
      code: "price_unavailable",
    });
    expect(calls.map((call) => call.path)).toEqual(["quote"]);
  });

  it("submits the approved model once under its purchase key and returns the image", async () => {
    const { provider, calls } = service({
      quote: quote(30_000),
      execute: () =>
        Response.json({
          status: "completed",
          response: { images: [{ media_type: "image/png", b64_json: PNG.toString("base64") }] },
        }),
    });
    const output = await provider.generateImage({ prompt: "a tree", approval }, context);
    expect(output.mimeType).toBe("image/png");
    expect(Buffer.from(output.bytes).equals(PNG)).toBe(true);
    const execute = calls.find((call) => call.path === "execute")!;
    expect(new Headers(execute.init.headers).get("idempotency-key")).toBe("mico-media-job-1");
    expect(execute.body).toEqual({
      request: { model: "mycellios/media/img-a", kind: "image", prompt: "a tree" },
      quoteToken: "signed.quote",
    });
  });

  it("reports missing Credits as not submitted and never retries", async () => {
    const { provider, calls } = service({
      quote: quote(30_000),
      execute: () => Response.json({ status: "not_submitted", code: "insufficient_contribution_credits" }),
    });
    await expect(provider.generateImage({ prompt: "a tree", approval }, context)).rejects.toMatchObject({
      code: "insufficient_credits",
    });
    expect(calls.filter((call) => call.path === "execute")).toHaveLength(1);
  });

  it("recovers an uncertain submission only by reading the same purchase status", async () => {
    let statusReads = 0;
    const { provider, calls } = service({
      quote: quote(30_000),
      execute: () => new Response(null, { status: 502 }),
      status: (body) => {
        expect(body).toEqual({ idempotencyKey: "mico-media-job-1" });
        statusReads++;
        return statusReads < 2
          ? Response.json({ status: "running" })
          : Response.json({
              status: "completed",
              response: { images: [{ media_type: "image/png", b64_json: PNG.toString("base64") }] },
            });
      },
    });
    const output = await provider.generateImage({ prompt: "a tree", approval }, context);
    expect(output.mimeType).toBe("image/png");
    expect(calls.filter((call) => call.path === "execute")).toHaveLength(1);
  });

  it("rejects an image whose bytes do not match the declared type", async () => {
    const { provider } = service({
      quote: quote(30_000),
      execute: () =>
        Response.json({
          status: "completed",
          response: { images: [{ media_type: "image/jpeg", b64_json: PNG.toString("base64") }] },
        }),
    });
    await expect(provider.generateImage({ prompt: "a tree", approval }, context)).rejects.toBeInstanceOf(
      MediaGenerationError,
    );
  });

  it("submits the approved video duration and downloads it by purchase key", async () => {
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(12)]);
    const { provider, calls } = service({
      quote: quote(200_000),
      execute: () => new Response(JSON.stringify({ status: "running", requestId: "r" }), { status: 202 }),
      status: () => Response.json({ status: "completed", response: { video: true } }),
      content: () => new Response(mp4, { headers: { "content-type": "video/mp4" } }),
    });
    const videoApproval = {
      model: "mycellios/media/vid",
      duration: 8,
      maximumMicrounits: 200_000,
      idempotencyKey: "mico-media-job-2",
    };
    const job = await provider.generateVideo({ prompt: "waves", approval: videoApproval }, context);
    expect(job).toEqual({ id: "mico-media-job-2", status: "running" });
    expect(calls.find((call) => call.path === "execute")!.body).toMatchObject({
      request: { kind: "video", duration: 8, model: "mycellios/media/vid" },
    });
    const done = await provider.pollVideo(job.id, context);
    expect(done.status).toBe("completed");
    expect(calls.filter((call) => call.path === "execute")).toHaveLength(1);
  });
});

describe("media price card", () => {
  it("quotes the first model and reads the balance, without submitting", async () => {
    const { provider, calls } = service({
      models: () => Response.json(catalog),
      quote: quote(30_000),
      "account/economy": () =>
        Response.json({
          object: "economic_account",
          asset: "MYC_MICROCREDITS",
          balanceMicrounits: 10_000,
          availableMicrounits: 10_000,
          lifetimeMicrounits: 0,
          settledJobs: 0,
        }),
    });
    const card = await buildMediaApprovalCard(provider.pricing, "image", { prompt: " a tree " }, context);
    expect(card).toMatchObject({
      kind: "image",
      prompt: "a tree",
      model: "mycellios/media/img-a",
      quote: { maximumMicrounits: 30_000 },
      availableMicrounits: 10_000,
    });
    expect(calls.some((call) => call.path === "execute")).toBe(false);
    expect(mediaApprovalDetail(card!)).toContain("Not enough Credits: 0.01 available");
  });

  it("shows an unavailable price or balance instead of guessing", async () => {
    const { provider } = service({ models: () => Response.json(catalog) });
    const card = await buildMediaApprovalCard(provider.pricing, "video", { prompt: "waves" }, context);
    expect(card?.duration).toBe(4);
    expect(card?.quote).toBeUndefined();
    expect(card?.availableMicrounits).toBeUndefined();
    expect(mediaApprovalDetail(card!)).toContain("Price: unavailable right now");
  });

  it("offers nothing when the catalog has no model", async () => {
    const { provider } = service({ models: () => Response.json({ data: [] }) });
    expect(await buildMediaApprovalCard(provider.pricing, "image", { prompt: "x" }, context)).toBeNull();
  });

  it("formats Credit microunits exactly", () => {
    expect(formatCreditMicrounits(40_000)).toBe("0.04");
    expect(formatCreditMicrounits(2_500_000)).toBe("2.5");
    expect(formatCreditMicrounits(3_000_000)).toBe("3");
  });
});

describe("Credit-funded media tool", () => {
  function tool(args: Record<string, unknown>) {
    const generateImage = vi.fn().mockResolvedValue({ bytes: PNG, mimeType: "image/png" });
    const provider = {
      id: "mycellios-credits",
      capabilities: { images: true, video: true, offline: false },
      pricing: { catalog: vi.fn(), quote: vi.fn(), availableMicrounits: vi.fn() },
      generateImage,
      generateVideo: vi.fn(),
      pollVideo: vi.fn(),
    };
    const externalEffect = {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({
        id: "job-1",
        status: "media_submitting",
        request: {},
        result: { provider: "mycellios-credits" },
      }),
      updateMany: vi.fn().mockResolvedValue({ count: 1 }),
    };
    const promise = generateMediaFromTool({
      name: "generate_image",
      args,
      executionId: "execution",
      provider,
      prisma: { externalEffect } as unknown as PrismaClient,
      context,
      run,
      attach: vi.fn().mockResolvedValue({
        artifactId: "artifact",
        block: { kind: "image", artifactId: "artifact", name: "generated.png" },
      }),
      publish: vi.fn(),
    });
    return { promise, generateImage, externalEffect };
  }

  it("submits nothing without a price approved on the card", async () => {
    const { promise, generateImage, externalEffect } = tool({ prompt: "a tree" });
    expect(await promise).toEqual({ error: expect.stringContaining("approve its price") });
    expect(externalEffect.create).not.toHaveBeenCalled();
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("runs exactly the approved model and ceiling under the reservation's purchase key", async () => {
    const mediaApproval = { model: "mycellios/media/img-b", maximumMicrounits: 90_000 };
    const { promise, generateImage, externalEffect } = tool({ prompt: "a tree", mediaApproval });
    expect(await promise).toEqual({ status: "completed", artifactId: "artifact" });
    expect(generateImage).toHaveBeenCalledWith(
      {
        prompt: "a tree",
        approval: { ...mediaApproval, idempotencyKey: "mico-media-job-1" },
      },
      context,
    );
    expect(externalEffect.create.mock.calls[0]![0].data.request).toMatchObject({ approval: mediaApproval });
  });

  it("rejects a video approval on an image call", async () => {
    const { promise, generateImage } = tool({
      prompt: "a tree",
      mediaApproval: { model: "mycellios/media/vid", duration: 4, maximumMicrounits: 1 },
    });
    expect(await promise).toEqual({ error: expect.stringContaining("approve its price") });
    expect(generateImage).not.toHaveBeenCalled();
  });

  it("tells the Mico nothing was charged when Credits run short", async () => {
    const { promise, generateImage, externalEffect } = tool({
      prompt: "a tree",
      mediaApproval: { model: "mycellios/media/img-a", maximumMicrounits: 40_000 },
    });
    generateImage.mockRejectedValue(new MediaGenerationError("insufficient_credits"));
    expect(await promise).toEqual({ error: expect.stringContaining("Nothing was submitted or charged") });
    expect(externalEffect.updateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "media_submitting" },
      data: { status: "media_failed" },
    });
  });
});

it("never searches for legacy media keys in a free-only Dev worker", async () => {
  vi.stubEnv("MYCELLIOS_LOCAL_ACCOUNT_ENABLED", "1");
  vi.stubEnv("MYCELLIOS_MEDIA_STUDIO_ENABLED", "true");
  try {
    const findMany = vi.fn().mockResolvedValue([{ secretId: "first" }, { secretId: "legacy" }]);
    const deps = { prisma: { userModelCredential: { findMany } } };
    expect(await ownedMycelliosApiKey(deps as never, "owner")).toBeNull();
    expect(findMany).not.toHaveBeenCalled();
    expect(mycelliosCreditMediaEnabled()).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});
