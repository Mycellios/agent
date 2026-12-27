import type { Actor } from "@mycellios/contracts";
import { IsolationError } from "@mycellios/db";
import { ORPCError } from "@orpc/server";
import { describe, expect, it, vi } from "vitest";
import type { VoiceDeps } from "./voice.js";
const credits = vi.hoisted(() => ({
  payer: vi.fn(),
  reserve: vi.fn(),
  release: vi.fn(),
  meter: vi.fn(),
}));
vi.mock("./voice-realtime-credits.js", () => ({
  realtimeCreditsPayer: credits.payer,
  reserveRealtimeCall: credits.reserve,
  releaseRealtimeHold: credits.release,
  meterRealtimeCall: credits.meter,
  hangUpAbandonedRealtimeCalls: vi.fn(),
  insufficientCredits: (error: unknown) => error instanceof Error && error.message === "insufficient",
}));
import {
  createRealtimeCall,
  REALTIME_CALL_TOOLS,
  realtimeCallInstructions,
} from "./voice-realtime.js";

const actor = { userId: "user-1", spaceId: "space-1" } as Actor;
const OFFER = "v=0\r\no=- 1 2 IN IP4 127.0.0.1\r\n";
const ANSWER = "v=0\r\no=- 3 4 IN IP4 127.0.0.1\r\n";
const realtimeCalls = {
  model: "gpt-realtime",
  voice: "marin",
  transcriptionModel: "gpt-4o-mini-transcribe",
};

function deps(options: { enabled?: boolean; bot?: boolean; key?: boolean } = {}) {
  const prisma = {
    bot: {
      findFirst: vi
        .fn()
        .mockResolvedValue(options.bot === false ? null : { id: "bot-1", name: "Ada" }),
      findMany: vi.fn().mockResolvedValue([{ name: "Bruno" }]),
    },
    spaceSettingOverride: { findUnique: vi.fn().mockResolvedValue(null) },
    userVoicePreference: {
      findFirst: vi.fn().mockResolvedValue(
        options.key === false
          ? null
          : {
              isDefault: false,
              voiceId: null,
              credential: {
                id: "cred-1",
                userId: actor.userId,
                provider: "openai",
                secretId: "secret-1",
                createdAt: new Date(0),
                updatedAt: new Date(0),
              },
            },
      ),
    },
    userVoiceCredential: { findFirst: vi.fn().mockResolvedValue(null) },
    secret: { findFirst: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "cipher" }) },
  };
  return {
    prisma,
    secrets: { load: vi.fn().mockReturnValue("sk-openai"), put: vi.fn() },
    env: options.enabled === false ? {} : { realtimeCalls },
  } as unknown as VoiceDeps & { prisma: typeof prisma };
}

const creditsConfig = {
  apiKey: "sk-operator",
  model: "gpt-realtime-mini",
  maxMinutes: 15,
  holdUsd: 1,
  prices: {} as never,
};

describe("realtime calls paid with Credits", () => {
  const withCredits = () => {
    const base = deps({ key: false });
    return { ...base, env: { realtimeCalls: { ...realtimeCalls, credits: creditsConfig } } } as typeof base;
  };
  const hold = { reservationId: "hold-1", callId: "realtime-call:1", organizationId: "org-1" };

  it("holds the Credits, calls on the operator's key with the mini model and meters the call", async () => {
    credits.payer.mockResolvedValue({ organizationId: "org-1" });
    credits.reserve.mockResolvedValue(hold);
    const fetchMock = vi.fn(async () =>
      new Response(ANSWER, { status: 201, headers: { location: "/v1/realtime/calls/rtc_42" } }),
    );
    const answer = await createRealtimeCall(withCredits(), actor, { botId: "bot-1", sdp: OFFER }, fetchMock as unknown as typeof fetch);
    expect(answer).toEqual({ sdp: ANSWER, model: "gpt-realtime-mini", payer: "credits", maxMinutes: 15 });
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-operator");
    expect(JSON.parse(String((init.body as FormData).get("session"))).model).toBe("gpt-realtime-mini");
    expect(credits.meter).toHaveBeenCalledWith(expect.anything(), actor, creditsConfig, hold, "rtc_42");
    expect(credits.release).not.toHaveBeenCalled();
  });

  it("returns the hold when OpenAI refuses the call or gives no call id", async () => {
    credits.payer.mockResolvedValue({ organizationId: "org-1" });
    credits.reserve.mockResolvedValue(hold);
    credits.release.mockClear(); credits.meter.mockClear();
    const refused = vi.fn(async () => new Response("no", { status: 429 }));
    await expect(createRealtimeCall(withCredits(), actor, { botId: "bot-1", sdp: OFFER }, refused as unknown as typeof fetch))
      .rejects.toBeInstanceOf(ORPCError);
    expect(credits.release).toHaveBeenCalledWith(expect.anything(), hold);
    const untracked = vi.fn(async () => new Response(ANSWER, { status: 201 }));
    await expect(createRealtimeCall(withCredits(), actor, { botId: "bot-1", sdp: OFFER }, untracked as unknown as typeof fetch))
      .rejects.toBeInstanceOf(ORPCError);
    expect(credits.release).toHaveBeenCalledTimes(2);
    expect(credits.meter).not.toHaveBeenCalled();
  });

  it("asks for Credits without calling OpenAI when the balance is short", async () => {
    credits.payer.mockResolvedValue({ organizationId: "org-1" });
    credits.reserve.mockRejectedValue(new Error("insufficient"));
    const fetchMock = vi.fn();
    const error = await createRealtimeCall(withCredits(), actor, { botId: "bot-1", sdp: OFFER }, fetchMock as unknown as typeof fetch)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "PAYMENT_REQUIRED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps asking for a key when the account has no Credits", async () => {
    credits.payer.mockResolvedValue(null);
    credits.reserve.mockClear();
    const error = await createRealtimeCall(withCredits(), actor, { botId: "bot-1", sdp: OFFER }, vi.fn() as unknown as typeof fetch)
      .catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "CONFLICT" });
    expect(credits.reserve).not.toHaveBeenCalled();
  });
});

describe("createRealtimeCall", () => {
  it("is unavailable until the operator turns it on", async () => {
    const fetchMock = vi.fn();
    await expect(
      createRealtimeCall(
        deps({ enabled: false }),
        actor,
        { botId: "bot-1", sdp: OFFER },
        fetchMock,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("only calls the person's own Mico", async () => {
    const fetchMock = vi.fn();
    const d = deps({ bot: false });
    await expect(
      createRealtimeCall(d, actor, { botId: "bot-x", sdp: OFFER }, fetchMock),
    ).rejects.toBeInstanceOf(IsolationError);
    expect(d.prisma.bot.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "bot-x", userId: "user-1", spaceId: "space-1", archivedAt: null },
      }),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("needs the person's OpenAI voice key and never another payer", async () => {
    const fetchMock = vi.fn();
    await expect(
      createRealtimeCall(deps({ key: false }), actor, { botId: "bot-1", sdp: OFFER }, fetchMock),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses something that is not a call offer", async () => {
    await expect(
      createRealtimeCall(deps(), actor, { botId: "bot-1", sdp: "hello" }, vi.fn()),
    ).rejects.toBeInstanceOf(ORPCError);
  });

  it.each([true, false])("negotiates silent tool selection only for compatible clients (toolFirst=%s)", async (toolFirst) => {
    const fetchMock = vi.fn(async () => new Response(ANSWER, { status: 201 }));
    const answer = await createRealtimeCall(
      deps(),
      actor,
      { botId: "bot-1", sdp: OFFER, language: "es-ES", toolFirst },
      fetchMock as unknown as typeof fetch,
    );

    expect(answer).toEqual({ sdp: ANSWER, model: "gpt-realtime", payer: "own_key" });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.openai.com/v1/realtime/calls");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer sk-openai");
    const form = init.body as FormData;
    expect(form.get("sdp")).toBe(OFFER);
    const session = JSON.parse(String(form.get("session")));
    expect(session).toMatchObject({
      output_modalities: [toolFirst ? "text" : "audio"],
      tool_choice: toolFirst ? "required" : "auto",
      type: "realtime",
      model: "gpt-realtime",
      audio: {
        input: {
          transcription: {
            model: "gpt-4o-mini-transcribe",
            language: "es",
            prompt: "Ada, Bruno, Mycellios, Mico",
          },
          turn_detection: { type: "semantic_vad", eagerness: "high", interrupt_response: true },
        },
        output: { voice: "marin" },
      },
    });
    expect(session.tools.map((tool: { name: string }) => tool.name)).toEqual([
      "ask_mico",
      "read_conversation",
      "answer_request",
      "end_call",
    ]);
    expect(session.instructions).toContain("Ada");
  });

  it.each([
    [401, "BAD_GATEWAY", /rejected that voice key/],
    [429, "TOO_MANY_REQUESTS", /quota/],
    [500, "BAD_GATEWAY", /could not start/],
  ])("explains a provider refusal (%s) without echoing its body", async (status, code, message) => {
    const fetchMock = vi.fn(async () => new Response("secret details sk-openai", { status }));
    const failure = createRealtimeCall(
      deps(),
      actor,
      { botId: "bot-1", sdp: OFFER },
      fetchMock as unknown as typeof fetch,
    );
    await expect(failure).rejects.toMatchObject({ code });
    await expect(failure).rejects.toThrow(message);
    await expect(failure).rejects.not.toThrow(/secret details/);
  });
});

describe("realtime call contract", () => {
  it("never offers a permanent approval to the voice", () => {
    const answer = REALTIME_CALL_TOOLS.find((tool) => tool.name === "answer_request");
    expect(answer?.parameters.properties.decision.enum).toEqual(["allow", "deny"]);
  });

  it("keeps the speech model as the voice, not the worker", () => {
    const text = realtimeCallInstructions({ micoName: "Ada" });
    expect(text).toContain("ask_mico");
    for (const direct of [true, false]) {
      const prompt = realtimeCallInstructions({ micoName: "Ada", direct });
      expect(prompt).toContain("complete list");
      expect(prompt).toContain("every verified item");
      expect(prompt).toContain("while earlier work runs");
      expect(prompt).not.toContain("no lists");
      expect(prompt).toContain("check results of earlier orders");
      expect(prompt).toContain("explicit confirmation in a new turn");
      expect(prompt).toContain("each needs separate approval");
      expect(prompt).toContain("exact quoted request verbatim");
      expect(prompt).toContain("only after playback ends");
      expect(prompt).toContain("on-screen review is required");
    }
    expect(text).toMatch(/Never invent results/);
    expect(text).toMatch(/only be given on screen/);
  });
});

it.each([true, false])("advertises hosted Qwen capacity with its existing Credits payer (Omni %s)", async omni => {
  const { realtimeCallStatus } = await import("./voice-realtime.js");
  const base = deps();
  const config = { ...realtimeCalls, walletSecret: "fixture", ...(omni ? { omniKey: "fixture" } : { qwenKey: "fixture" }) };
  await expect(realtimeCallStatus({ ...base, env: { realtimeCalls: config } } as VoiceDeps, actor))
    .resolves.toMatchObject({ enabled: true, payer: "credits", maxMinutes: 30, qwen: true });
});
