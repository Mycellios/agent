import type {
  AdapterContext,
  DemoVideoProvider,
  MediaGenerationProvider,
} from "@mycellios/adapter-kit";
import { MediaGenerationError } from "@mycellios/adapter-kit";
import { ATTACHMENT_MAX_BYTES, DEMO_VIDEO_MODEL_ID, productBrand } from "@mycellios/contracts";
import { toolRequiresApproval } from "@mycellios/core";
import type { PrismaClient } from "@mycellios/db";
import { describe, expect, it, type Mock, vi } from "vitest";
import { builtinAgentTools } from "./builtin-tools.js";
import {
  demoVideoRequestFromInput,
  demoVideoToolInputSchema,
  describeDemoVideo,
} from "./demo-video-tool.js";
import { selectBuiltinToolsForRun } from "./executor.js";
import { buildDemoVideoApprovalCard, mediaApprovalDetail } from "./media-approval-card.js";
import { approvedDemoVideoChoice, generateMediaFromTool } from "./media-generation-tools.js";
import {
  MycelliosCreditMediaProvider,
  mycelliosDemoVideoEnabled,
} from "./mycellios-media-provider.js";

const run = { id: "run", threadId: "thread", botId: "bot", spaceId: "space", userId: "owner" };
const context: AdapterContext = {
  ...run,
  operationId: "op",
  traceId: "trace",
  signal: new AbortController().signal,
};
const MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(32)]);
const approval = { model: DEMO_VIDEO_MODEL_ID, maximumMicrounits: 52_000 };
const input = {
  url: "https://app.example.com/",
  title: "Tour",
  scenes: [
    {
      caption: "Welcome to Mico",
      voiceover: "Welcome to Mico",
      motion: true,
      actions: [{ click: "#start" }],
    },
    { url: "/pricing", caption: "Pricing", focus: ".plans", zoom: 2 },
  ],
  voice: true,
  format: "9x16" as const,
};

describe("demo video input mapping", () => {
  it("maps the model's scenes to the service screenplay without storage or third-party loading", () => {
    const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
    expect(request).toMatchObject({
      url: "https://app.example.com/",
      formats: ["9x16"],
      voice: true,
      maxBytes: ATTACHMENT_MAX_BYTES,
    });
    expect(request.screenplay).toEqual({
      title: "Tour",
      voice: { enabled: true, lang: "en", pronounce: { Mico: "Meeko" } },
      scenes: [
        {
          caption: "Welcome to Mico",
          voiceover: "Welcome to Mico",
          motion: true,
          actions: [{ click: "#start" }],
        },
        { url: "/pricing", caption: "Pricing", focus: ".plans", zoom: 2 },
      ],
    });
    expect(JSON.stringify(request)).not.toMatch(/storage|allowThirdParty|quality/);
  });

  it("uses the site name, one 16x9 format and no voice by default", () => {
    const request = demoVideoRequestFromInput(
      demoVideoToolInputSchema.parse({
        url: "https://app.example.com/x",
        scenes: [{ caption: "Hi" }],
      }),
    );
    expect(request).toMatchObject({ formats: ["16x9"], voice: false });
    expect(request.screenplay).toEqual({ title: "app.example.com", scenes: [{ caption: "Hi" }] });
  });

  it.each([
    ["a plain http site", { ...input, url: "http://app.example.com/" }],
    ["credentials in the address", { ...input, url: "https://user:pass@app.example.com/" }],
    ["no scenes", { ...input, scenes: [] }],
    ["too many scenes", { ...input, scenes: Array.from({ length: 17 }, () => ({ caption: "x" })) }],
    ["another site's scene", { ...input, scenes: [{ url: "https://evil.example/" }] }],
    ["a protocol-relative scene", { ...input, scenes: [{ url: "//evil.example/" }] }],
    ["injected storage", { ...input, storage: { token: "x" } }],
    ["third-party loading", { ...input, allowThirdParty: true }],
    ["another format", { ...input, format: "4x3" }],
    ["an unknown action", { ...input, scenes: [{ actions: [{ eval: "alert(1)" }] }] }],
  ])("rejects %s", (_label, value) => {
    expect(demoVideoToolInputSchema.safeParse(value).success).toBe(false);
  });

  it("describes the recording for the price card", () => {
    const text = describeDemoVideo(
      demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input)),
    );
    expect(text).toContain("Record a demo of https://app.example.com/");
    expect(text).toContain("2 scenes · 9x16 · with voiceover");
    expect(text).toContain("2. Pricing");
  });
});

describe("demo video tool exposure and approval", () => {
  const base = {
    graphicalToolsAllowed: false,
    groupId: null,
    trigger: "message",
    semanticMemoryEnabled: false,
    messagingChannelRun: false,
  };
  const names = (extra = {}) =>
    selectBuiltinToolsForRun({ ...base, ...extra }).map((tool) => tool.name);

  it("is declared, always asks and tells the model about English captions, the price card and chat delivery", () => {
    const tool = builtinAgentTools.find((item) => item.name === "make_demo_video");
    expect(tool?.readOnly).toBe(false);
    expect(tool?.description).toMatch(/English/);
    expect(tool?.description).toMatch(/price card/);
    expect(tool?.description).toMatch(/arrives in the chat/);
    expect(toolRequiresApproval("make_demo_video", false)).toBe(true);
  });

  it("is offered only with Credit media and the demo-video flag, never to members or background runs", () => {
    expect(names()).not.toContain("make_demo_video");
    // The generated-video switch alone does not offer it.
    expect(names({ mediaVideoEnabled: true })).not.toContain("make_demo_video");
    expect(names({ mediaDemoVideoEnabled: true })).toContain("make_demo_video");
    expect(names({ trigger: "tickets", mediaDemoVideoEnabled: true })).not.toContain(
      "make_demo_video",
    );
    expect(names({ memberRun: true, mediaDemoVideoEnabled: true })).not.toContain(
      "make_demo_video",
    );
    expect(
      names({ mediaDemoVideoEnabled: true, disabledBuiltinTools: ["make_demo_video"] }),
    ).not.toContain("make_demo_video");
  });

  it("reads the flag only from MYCELLIOS_DEMO_VIDEO_ENABLED=true", () => {
    expect(mycelliosDemoVideoEnabled({})).toBe(false);
    expect(mycelliosDemoVideoEnabled({ MYCELLIOS_DEMO_VIDEO_ENABLED: "1" })).toBe(false);
    expect(mycelliosDemoVideoEnabled({ MYCELLIOS_DEMO_VIDEO_ENABLED: "true" })).toBe(true);
  });

  it("accepts only the demo-video model, with no duration, as an approval", () => {
    expect(approvedDemoVideoChoice({ mediaApproval: approval })).toEqual(approval);
    expect(approvedDemoVideoChoice({})).toBeNull();
    expect(approvedDemoVideoChoice({ mediaApproval: { ...approval, duration: 5 } })).toBeNull();
    expect(
      approvedDemoVideoChoice({ mediaApproval: { ...approval, model: "mycellios/media/vid" } }),
    ).toBeNull();
  });
});

type Demo = { [K in keyof DemoVideoProvider]: Mock<DemoVideoProvider[K]> };
function fakeDemo(over: Partial<DemoVideoProvider> = {}) {
  const demo: Demo = {
    quote: vi.fn<DemoVideoProvider["quote"]>(
      over.quote ?? (async () => ({ maximumMicrounits: 52_000 })),
    ),
    availableMicrounits: vi.fn<DemoVideoProvider["availableMicrounits"]>(
      over.availableMicrounits ?? (async () => 1_000_000),
    ),
    submit: vi.fn<DemoVideoProvider["submit"]>(
      over.submit ?? (async () => ({ id: "mico-media-local-job", status: "queued" })),
    ),
    poll: vi.fn<DemoVideoProvider["poll"]>(
      over.poll ??
        (async () => ({
          id: "mico-media-local-job",
          status: "completed",
          output: { bytes: MP4, mimeType: "video/mp4" },
        })),
    ),
    done: vi.fn<DemoVideoProvider["done"]>(over.done ?? (async () => undefined)),
  };
  const provider: MediaGenerationProvider = {
    id: "mycellios-credits",
    capabilities: { images: true, video: true, offline: false },
    demoVideo: demo,
    generateImage: vi.fn(),
    generateVideo: vi.fn(),
    pollVideo: vi.fn(),
  };
  return { demo, provider };
}
function machine(over: Partial<DemoVideoProvider> = {}) {
  const { demo, provider } = fakeDemo(over);
  const reservation = {
    id: "local-job",
    status: "media_submitting",
    result: { provider: "mycellios-credits" },
  };
  const externalEffect = {
    findFirst: vi.fn().mockResolvedValue(null),
    create: vi.fn().mockResolvedValue(reservation),
    updateMany: vi.fn().mockResolvedValue({ count: 1 }),
  };
  const attach = vi.fn().mockResolvedValue({
    artifactId: "artifact",
    block: { kind: "file", artifactId: "artifact", name: "demo-local-job.mp4" },
  });
  const publish = vi.fn();
  const options = {
    name: "make_demo_video" as const,
    args: { ...input, mediaApproval: approval } as Record<string, unknown>,
    executionId: "execution",
    provider,
    prisma: {
      externalEffect,
      artifact: { findFirst: vi.fn().mockResolvedValue(null) },
    } as unknown as PrismaClient,
    context,
    run,
    attach,
    publish,
  };
  return { options, demo, provider, externalEffect, attach, publish, reservation };
}

describe("demo video price card", () => {
  it("quotes the exact recording and shows what will be recorded", async () => {
    const { demo } = fakeDemo();
    const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
    const card = await buildDemoVideoApprovalCard(demo, request, context);
    expect(demo.quote).toHaveBeenCalledWith(request, context);
    expect(card).toMatchObject({
      kind: "demo_video",
      model: DEMO_VIDEO_MODEL_ID,
      quote: { maximumMicrounits: 52_000 },
      availableMicrounits: 1_000_000,
    });
    const detail = mediaApprovalDetail(card!);
    expect(detail).toContain("Price: up to 0.052 Credits");
    expect(detail).toContain("Record a demo of https://app.example.com/");
    expect(detail).not.toContain("Model:");
  });

  it("offers no card, and so no approval, without a verifiable quote", async () => {
    const { demo } = fakeDemo({ quote: vi.fn().mockRejectedValue(new Error("down")) });
    const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
    expect(await buildDemoVideoApprovalCard(demo, request, context)).toBeNull();
  });

  it("says why a too long recording has no price instead of hiding it as an unavailable price", async () => {
    const refused = new MediaGenerationError("invalid_input");
    refused.message = "The recording would run longer than the 180 second limit.";
    refused.notSubmitted = true;
    const { demo } = fakeDemo({ quote: vi.fn().mockRejectedValue(refused) });
    const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
    await expect(buildDemoVideoApprovalCard(demo, request, context)).rejects.toMatchObject({
      message: expect.stringContaining("180 second"),
    });
  });

  it("shows an unreadable balance as unknown, never zero", async () => {
    const { demo } = fakeDemo({ availableMicrounits: vi.fn().mockResolvedValue(null) });
    const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
    const card = await buildDemoVideoApprovalCard(demo, request, context);
    expect(card?.availableMicrounits).toBeUndefined();
  });
});

describe("demo video job state machine", () => {
  it("never submits without the person's approved price", async () => {
    const { options, demo, externalEffect } = machine();
    const { mediaApproval: _drop, ...args } = options.args;
    expect(await generateMediaFromTool({ ...options, args })).toMatchObject({
      error: expect.stringContaining("approve its price"),
    });
    expect(
      await generateMediaFromTool({
        ...options,
        args: { ...args, mediaApproval: { ...approval, duration: 5 } },
      }),
    ).toHaveProperty("error");
    expect(demo.submit).not.toHaveBeenCalled();
    expect(externalEffect.create).not.toHaveBeenCalled();
  });

  it("is unavailable on a provider without demo video", async () => {
    const { options } = machine();
    const provider = { ...options.provider, demoVideo: undefined } as MediaGenerationProvider;
    expect(await generateMediaFromTool({ ...options, provider })).toEqual({
      error: "Media generation is unavailable.",
    });
  });

  it("rejects invalid recordings before reserving or billing", async () => {
    const { options, demo, externalEffect } = machine();
    for (const args of [
      { ...input, url: "http://app.example.com", mediaApproval: approval },
      { ...input, scenes: [], mediaApproval: approval },
      { ...input, storage: { a: "b" }, mediaApproval: approval },
    ])
      expect(await generateMediaFromTool({ ...options, args })).toMatchObject({
        error: expect.stringContaining("Nothing was submitted or charged"),
      });
    expect(externalEffect.create).not.toHaveBeenCalled();
    expect(demo.submit).not.toHaveBeenCalled();
  });

  it("reserves first, submits once under the stable purchase key and returns a pollable job", async () => {
    const { options, demo, externalEffect, publish } = machine();
    expect(await generateMediaFromTool(options)).toEqual({ jobId: "local-job", status: "queued" });
    expect(externalEffect.create.mock.invocationCallOrder[0]).toBeLessThan(
      demo.submit.mock.invocationCallOrder[0]!,
    );
    expect(externalEffect.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "media_generation_job",
        request: {
          tool: "make_demo_video",
          url: "https://app.example.com/",
          format: "9x16",
          approval,
          executionId: "execution",
        },
      }),
    });
    expect(demo.submit).toHaveBeenCalledTimes(1);
    expect(demo.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "https://app.example.com/",
        formats: ["9x16"],
        maxBytes: ATTACHMENT_MAX_BYTES,
      }),
      { ...approval, idempotencyKey: "mico-media-local-job" },
      context,
    );
    expect(externalEffect.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          status: "media_pending",
          result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
        },
      }),
    );
    expect(publish).not.toHaveBeenCalled();
  });

  it("never lets the model's own mediaApproval stand in for the person's", async () => {
    const { options, demo, externalEffect } = machine();
    // The executor strips it; even if it reached here with the wrong model it is refused.
    const args = {
      ...input,
      mediaApproval: { model: "mycellios/media/vid", maximumMicrounits: 1 },
    };
    expect(await generateMediaFromTool({ ...options, args })).toHaveProperty("error");
    expect(demo.submit).not.toHaveBeenCalled();
    expect(externalEffect.create).not.toHaveBeenCalled();
  });

  it("polls a saved job by id alone and attaches the finished MP4 once", async () => {
    const { options, demo, externalEffect, attach, publish, reservation } = machine();
    const saved = {
      ...reservation,
      status: "media_pending",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    };
    externalEffect.findFirst.mockResolvedValue(saved);
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      status: "completed",
      artifactId: "artifact",
    });
    expect(demo.poll).toHaveBeenCalledWith("mico-media-local-job", context);
    expect(demo.submit).not.toHaveBeenCalled();
    expect(attach).toHaveBeenCalledWith(
      expect.objectContaining({ mimeType: "video/mp4" }),
      "demo-local-job.mp4",
      expect.objectContaining({ id: "local-job" }),
    );
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("reports a failed recording and a running one without attaching", async () => {
    const { options, demo, externalEffect, publish, reservation } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_pending",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    });
    demo.poll.mockResolvedValueOnce({ id: "mico-media-local-job", status: "running" });
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      jobId: "local-job",
      status: "running",
    });
    demo.poll.mockResolvedValueOnce({ id: "mico-media-local-job", status: "failed" });
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      jobId: "local-job",
      status: "failed",
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it("polls only with a job id alone, and only jobs this tool submitted", async () => {
    const { options, demo, externalEffect, reservation } = machine();
    expect(
      await generateMediaFromTool({
        ...options,
        args: { jobId: "local-job", url: "https://app.example.com/" },
      }),
    ).toHaveProperty("error");
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_pending",
      request: { tool: "generate_video" },
      result: { provider: "mycellios-credits", jobId: "x" },
    });
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      error: "Video job is unavailable.",
    });
    expect(demo.poll).not.toHaveBeenCalled();
  });

  it("marks a refused recording failed with the recorder's reason, and never charges or retries", async () => {
    const error = new MediaGenerationError("invalid_input");
    error.message =
      "The recorder refused this recording: the address is not a public site. Nothing was submitted or charged.";
    error.notSubmitted = true;
    const { options, externalEffect } = machine({ submit: vi.fn().mockRejectedValue(error) });
    expect(await generateMediaFromTool(options)).toEqual({ error: error.message });
    expect(externalEffect.updateMany).toHaveBeenCalledWith({
      where: { id: "local-job", status: "media_submitting" },
      data: { status: "media_failed" },
    });
  });

  it("keeps an uncertain submission pending and does not submit again", async () => {
    const { options, demo, externalEffect, reservation } = machine({
      submit: vi.fn().mockRejectedValue(new Error("socket closed")),
    });
    expect(await generateMediaFromTool(options)).toMatchObject({
      error: expect.stringContaining("do not retry automatically"),
    });
    // The replayed execution finds the reservation and never submits a second time.
    externalEffect.findFirst.mockResolvedValue(reservation);
    expect(await generateMediaFromTool(options)).toMatchObject({
      error: expect.stringContaining("already attempted"),
    });
    expect(demo.submit).toHaveBeenCalledTimes(1);
  });

  it("saves the purchase key as the job id before submitting, so a crash never orphans the recording", async () => {
    const { options, demo, externalEffect } = machine();
    expect(await generateMediaFromTool(options)).toEqual({ jobId: "local-job", status: "queued" });
    const saveCall = externalEffect.updateMany.mock.calls.findIndex(
      ([call]) => (call as { data: { result?: { jobId?: string } } }).data.result?.jobId,
    );
    expect(externalEffect.updateMany.mock.calls[saveCall]![0]).toEqual({
      where: { id: "local-job", result: { equals: { provider: "mycellios-credits" } } },
      data: { result: { provider: "mycellios-credits", jobId: "mico-media-local-job" } },
    });
    expect(externalEffect.updateMany.mock.invocationCallOrder[saveCall]).toBeLessThan(
      demo.submit.mock.invocationCallOrder[0]!,
    );
  });

  it("after a crash during submit, a retry of the same call returns the job to poll and never submits again", async () => {
    const crash = new Error("agent restarted");
    const { options, demo, externalEffect, reservation } = machine({
      submit: vi.fn().mockRejectedValue(crash),
    });
    const prior = {
      ...reservation,
      status: "media_submitting",
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    };
    externalEffect.findFirst.mockResolvedValue(prior);
    expect(await generateMediaFromTool({ ...options, recoverOnly: true })).toEqual({
      jobId: "local-job",
      status: "queued",
    });
    expect(await generateMediaFromTool(options)).toEqual({ jobId: "local-job", status: "queued" });
    expect(demo.submit).not.toHaveBeenCalled();
    expect(externalEffect.create).not.toHaveBeenCalled();
  });

  it("polls a recording whose submitting call died by its saved key, without resubmitting", async () => {
    const { options, demo, externalEffect, reservation } = machine();
    const saved = {
      ...reservation,
      status: "media_submitting",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
      updatedAt: new Date(Date.now() - 10 * 60_000),
    };
    externalEffect.findFirst.mockResolvedValue(saved);
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      status: "completed",
      artifactId: "artifact",
    });
    expect(demo.poll).toHaveBeenCalledWith("mico-media-local-job", context);
    expect(demo.submit).not.toHaveBeenCalled();
    expect(externalEffect.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            { status: "media_submitting", updatedAt: { lt: expect.any(Date) } },
          ]),
        }),
      }),
    );
  });

  it("closes a busy or unavailable recorder as not submitted, with a clear message to the model", async () => {
    for (const code of ["rate_limit", "provider_failure"] as const) {
      const error = new MediaGenerationError(code);
      error.message = "The recorder is busy right now. Nothing was submitted or charged.";
      error.notSubmitted = true;
      const { options, externalEffect } = machine({ submit: vi.fn().mockRejectedValue(error) });
      expect(await generateMediaFromTool(options)).toEqual({ error: error.message });
      expect(externalEffect.updateMany).toHaveBeenCalledWith({
        where: { id: "local-job", status: "media_submitting" },
        data: { status: "media_failed" },
      });
    }
  });

  it("hands the finished recording back to the recorder only after the artifact is attached", async () => {
    const { options, demo, externalEffect, reservation, attach } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_pending",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    });
    demo.done.mockRejectedValueOnce(new Error("recorder down"));
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toEqual({
      status: "completed",
      artifactId: "artifact",
    });
    expect(demo.done).toHaveBeenCalledTimes(1);
    expect(demo.done).toHaveBeenCalledWith("mico-media-local-job", context);
    expect(attach.mock.invocationCallOrder[0]).toBeLessThan(demo.done.mock.invocationCallOrder[0]!);
  });

  it("after an attach failure, the paid recording is pollable again at once", async () => {
    const { options, externalEffect, reservation, attach } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_pending",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    });
    attach.mockRejectedValueOnce(new Error("disk full"));
    expect(await generateMediaFromTool({ ...options, args: { jobId: "local-job" } })).toHaveProperty("error");
    expect(externalEffect.updateMany).toHaveBeenCalledWith({
      where: { id: "local-job", status: "media_polling" },
      data: { status: "media_pending" },
    });
  });

  it("does not hand anything back while the recording is still running or after an attach failure", async () => {
    const { options, demo, externalEffect, reservation, attach } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_pending",
      request: { tool: "make_demo_video" },
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    });
    demo.poll.mockResolvedValueOnce({ id: "mico-media-local-job", status: "running" });
    await generateMediaFromTool({ ...options, args: { jobId: "local-job" } });
    attach.mockRejectedValueOnce(new Error("disk full"));
    await generateMediaFromTool({ ...options, args: { jobId: "local-job" } });
    expect(demo.done).not.toHaveBeenCalled();
  });

  it("repeats a lost hand-back when an already attached recording is looked at again", async () => {
    const { options, demo, externalEffect, reservation } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_polling",
      request: { tool: "make_demo_video" },
      result: {
        provider: "mycellios-credits",
        jobId: "mico-media-local-job",
        artifactId: "artifact",
      },
    });
    (options.prisma as unknown as { artifact: { findFirst: Mock } }).artifact.findFirst.mockResolvedValue({
      id: "artifact",
      name: "demo.mp4",
      mimeType: "video/mp4",
      size: 10,
    });
    await generateMediaFromTool({ ...options, args: { jobId: "local-job" } }).catch(() => undefined);
    expect(demo.done).toHaveBeenCalledWith("mico-media-local-job", context);
  });

  it("after a crash, the recovered job is pollable at once, and a late submit answer cannot overwrite a later state", async () => {
    const { options, demo, externalEffect, reservation } = machine();
    externalEffect.findFirst.mockResolvedValue({
      ...reservation,
      status: "media_submitting",
      result: { provider: "mycellios-credits", jobId: "mico-media-local-job" },
    });
    expect(await generateMediaFromTool({ ...options, recoverOnly: true })).toEqual({
      jobId: "local-job",
      status: "queued",
    });
    expect(externalEffect.updateMany).toHaveBeenCalledWith({
      where: { id: "local-job", status: "media_submitting" },
      data: { status: "media_pending" },
    });
    expect(demo.submit).not.toHaveBeenCalled();
  });

  it("writes the submission answer only while the effect is still submitting", async () => {
    const { options, externalEffect } = machine();
    await generateMediaFromTool(options);
    const answer = externalEffect.updateMany.mock.calls.find(
      ([call]) =>
        (call as { data: { status?: string } }).data.status === "media_pending",
    )![0] as { where: { status: unknown } };
    expect(answer.where.status).toBe("media_submitting");
  });

  it("never reserves or submits in recovery-only mode", async () => {
    const { options, demo, externalEffect } = machine();
    expect(await generateMediaFromTool({ ...options, recoverOnly: true })).toBeUndefined();
    expect(demo.submit).not.toHaveBeenCalled();
    expect(externalEffect.create).not.toHaveBeenCalled();
  });
});

describe("demo video through the Credit media service client", () => {
  const BASE = productBrand.apiBaseUrl;
  type Route = (body: unknown, init: RequestInit) => Response | Promise<Response>;
  function service(routes: Record<string, Route>) {
    const calls: Array<{ path: string; body: unknown; init: RequestInit }> = [];
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init = {}) => {
      const path = String(url).slice(`${BASE}/managed/`.length);
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ path, body, init });
      const route = routes[path];
      return route ? route(body, init) : new Response(null, { status: 404 });
    });
    const provider = new MycelliosCreditMediaProvider({
      apiKey: "fixture-key",
      fetch,
      pollIntervalMs: 1,
      demoVideo: true,
    });
    return { provider, demo: provider.demoVideo!, calls };
  }
  const quote =
    (maximumMicrounits: number): Route =>
    () =>
      Response.json({ maximumMicrounits, token: "signed.quote", expiresAt: Date.now() + 60_000 });
  const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
  const key = "mico-media-local-job";

  it("offers demo video only when enabled", () => {
    expect(new MycelliosCreditMediaProvider({ apiKey: "k" }).demoVideo).toBeUndefined();
    expect(service({}).demo).toBeDefined();
  });

  it("quotes the exact request without submitting", async () => {
    const { demo, calls } = service({ "demo-video/quote": quote(52_000) });
    expect(await demo.quote(request, context)).toEqual({ maximumMicrounits: 52_000 });
    expect(calls.map((call) => call.path)).toEqual(["demo-video/quote"]);
    expect(calls[0]!.body).toEqual({
      model: DEMO_VIDEO_MODEL_ID,
      url: "https://app.example.com/",
      screenplay: request.screenplay,
      formats: ["9x16"],
      voice: true,
      maxBytes: ATTACHMENT_MAX_BYTES,
    });
    expect(new Headers(calls[0]!.init.headers).get("authorization")).toBe("Bearer fixture-key");
  });

  it("never submits when the live quote rose above the approval", async () => {
    const { demo, calls } = service({ "demo-video/quote": quote(52_001) });
    await expect(
      demo.submit(request, { ...approval, idempotencyKey: key }, context),
    ).rejects.toMatchObject({
      code: "price_changed",
    });
    expect(calls.map((call) => call.path)).toEqual(["demo-video/quote"]);
  });

  it("submits once with the purchase key and returns a pollable job", async () => {
    const { demo, calls } = service({
      "demo-video/quote": quote(52_000),
      "demo-video/execute": () =>
        Response.json({ status: "pending_reconciliation", requestId: "u" }, { status: 202 }),
    });
    expect(await demo.submit(request, { ...approval, idempotencyKey: key }, context)).toEqual({
      id: key,
      status: "queued",
    });
    const execute = calls.find((call) => call.path === "demo-video/execute")!;
    expect(new Headers(execute.init.headers).get("idempotency-key")).toBe(key);
    expect((execute.body as { quoteToken: string }).quoteToken).toBe("signed.quote");
  });

  it("treats a lost answer as uncertain and recovers only through status", async () => {
    const { demo, calls } = service({
      "demo-video/quote": quote(52_000),
      "demo-video/execute": () => new Response(null, { status: 502 }),
    });
    expect(await demo.submit(request, { ...approval, idempotencyKey: key }, context)).toEqual({
      id: key,
      status: "queued",
    });
    expect(calls.filter((call) => call.path === "demo-video/execute")).toHaveLength(1);
  });

  it("maps a refusal to nothing charged, with the recorder's reason, and a missing balance to Credits", async () => {
    const refused = service({
      "demo-video/quote": quote(52_000),
      "demo-video/execute": () =>
        Response.json({
          status: "not_submitted",
          code: "demo_video_rejected",
          message: "the address is not a public site",
        }),
    });
    await expect(
      refused.demo.submit(request, { ...approval, idempotencyKey: key }, context),
    ).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("the address is not a public site"),
    });
    const poor = service({
      "demo-video/quote": quote(52_000),
      "demo-video/execute": () =>
        Response.json({ status: "not_submitted", code: "insufficient_contribution_credits" }),
    });
    await expect(
      poor.demo.submit(request, { ...approval, idempotencyKey: key }, context),
    ).rejects.toMatchObject({
      code: "insufficient_credits",
    });
  });

  it("polls status, then downloads the MP4 only after settlement and checks its signature", async () => {
    let status: Record<string, unknown> = { status: "running" };
    const { demo, calls } = service({
      "demo-video/status": () => Response.json(status),
      "demo-video/content": () => new Response(MP4, { headers: { "content-type": "video/mp4" } }),
    });
    expect(await demo.poll(key, context)).toEqual({ id: key, status: "running" });
    expect(calls.some((call) => call.path === "demo-video/content")).toBe(false);
    status = { status: "failed", code: "demo_video_failed" };
    expect(await demo.poll(key, context)).toEqual({ id: key, status: "failed" });
    status = { status: "completed", response: { video: true } };
    const done = await demo.poll(key, context);
    expect(done).toMatchObject({ status: "completed", output: { mimeType: "video/mp4" } });
    expect(calls.at(-1)!.body).toEqual({ idempotencyKey: key });
  });

  it("refuses a result that is not an MP4 and a purchase the service does not know", async () => {
    const fake = service({
      "demo-video/status": () => Response.json({ status: "completed", response: { video: true } }),
      "demo-video/content": () =>
        new Response(Buffer.alloc(64), { headers: { "content-type": "video/mp4" } }),
    });
    await expect(fake.demo.poll(key, context)).rejects.toMatchObject({ code: "provider_failure" });
    const unknown = service({ "demo-video/status": () => new Response(null, { status: 404 }) });
    expect(await unknown.demo.poll(key, context)).toEqual({ id: key, status: "failed" });
  });
});

describe("demo video refusals through the service client", () => {
  const BASE = productBrand.apiBaseUrl;
  const key = "mico-media-local-job";
  const request = demoVideoRequestFromInput(demoVideoToolInputSchema.parse(input));
  function provider(execute: () => Response, quoteResponse?: () => Response) {
    const fetch = vi.fn<typeof globalThis.fetch>(async (url) => {
      const path = String(url).slice(`${BASE}/managed/`.length);
      if (path === "demo-video/quote")
        return (
          quoteResponse?.() ??
          Response.json({ maximumMicrounits: 52_000, token: "signed.quote", expiresAt: Date.now() + 60_000 })
        );
      if (path === "demo-video/execute") return execute();
      return new Response(null, { status: 404 });
    });
    return new MycelliosCreditMediaProvider({ apiKey: "k", fetch, demoVideo: true }).demoVideo!;
  }
  const submit = (demo: DemoVideoProvider) =>
    demo.submit(request, { ...approval, idempotencyKey: key }, context);

  it("maps a busy recorder to a rate limit that was never submitted", async () => {
    const error = (await submit(
      provider(() => Response.json({ status: "not_submitted", code: "demo_video_busy" })),
    ).catch((caught) => caught)) as MediaGenerationError;
    expect(error).toMatchObject({ code: "rate_limit", notSubmitted: true });
    expect(error.message).toMatch(/busy/);
    expect(error.message).toMatch(/try again later/);
  });

  it("maps an operator-side refusal to a generic unavailable error without upstream text", async () => {
    const error = (await submit(
      provider(() =>
        Response.json({
          status: "not_submitted",
          code: "demo_video_unavailable",
          message: "missing or invalid token",
        }),
      ),
    ).catch((caught) => caught)) as MediaGenerationError;
    expect(error).toMatchObject({ code: "provider_failure", notSubmitted: true });
    expect(error.message).not.toMatch(/token|invalid/);
  });

  it("tells the model a too long recording was refused at the quote, not that no price exists", async () => {
    const demo = provider(
      () => new Response(null, { status: 500 }),
      () => Response.json({ error: { code: "demo_video_too_long" } }, { status: 422 }),
    );
    await expect(demo.quote(request, context)).rejects.toMatchObject({
      code: "invalid_input",
      message: expect.stringContaining("180 second"),
    });
  });
});

describe("demo video hand-back through the service client", () => {
  it("tells the coordinator the result is stored, and never fails when it cannot", async () => {
    const BASE = productBrand.apiBaseUrl;
    const calls: Array<{ path: string; body: unknown }> = [];
    let status = 200;
    const fetch = vi.fn<typeof globalThis.fetch>(async (url, init = {}) => {
      calls.push({
        path: String(url).slice(`${BASE}/managed/`.length),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (status === 0) throw new TypeError("offline");
      return new Response(null, { status });
    });
    const demo = new MycelliosCreditMediaProvider({ apiKey: "k", fetch, demoVideo: true }).demoVideo!;
    await demo.done("mico-media-local-job", context);
    expect(calls).toEqual([{ path: "demo-video/done", body: { idempotencyKey: "mico-media-local-job" } }]);
    status = 404;
    await expect(demo.done("mico-media-local-job", context)).resolves.toBeUndefined();
    status = 0;
    await expect(demo.done("mico-media-local-job", context)).resolves.toBeUndefined();
  });
});

describe("demo video site and path limits", () => {
  const parse = (value: unknown) => demoVideoToolInputSchema.safeParse(value).success;
  const scenes = [{ caption: "Hi" }];
  it("accepts only same-origin paths as scene urls", () => {
    for (const url of ["/", "/pricing", "/a/b?x=1#y"])
      expect(parse({ url: "https://app.example.com/", scenes: [{ url }] }), url).toBe(true);
    for (const url of ["https://evil.example/", "//evil.example/x", "pricing", "/a b", "/a\\b"])
      expect(parse({ url: "https://app.example.com/", scenes: [{ url }] }), url).toBe(false);
  });

  it("rejects explicit ports, localhost and non-public IP literals as the recorded site", () => {
    for (const url of [
      "https://app.example.com/",
      "https://app.example.com:443/",
      "https://93.184.216.34/",
      "https://[2606:4700::1111]/",
    ])
      expect(parse({ url, scenes }), url).toBe(true);
    for (const url of [
      "https://app.example.com:8443/",
      "https://app.example.com:80/",
      "http://app.example.com/",
      "https://localhost/",
      "https://app.localhost/",
      "https://127.0.0.1/",
      "https://10.1.2.3/",
      "https://172.16.0.1/",
      "https://192.168.1.1/",
      "https://169.254.169.254/",
      "https://100.64.0.1/",
      "https://0.0.0.0/",
      "https://2130706433/",
      "https://[::1]/",
      "https://[fe80::1]/",
      "https://[fd00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[2001:db8::1]/",
      "https://metadata.google.internal/",
      "https://192.88.99.1/",
      "https://[3fff::1]/",
      "https://u:p@app.example.com/",
    ])
      expect(parse({ url, scenes }), url).toBe(false);
  });
});
