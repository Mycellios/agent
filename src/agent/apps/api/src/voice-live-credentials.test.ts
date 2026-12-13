import type { Actor } from "@mycellios/contracts";
import * as db from "@mycellios/db";
import { createRouterClient } from "@orpc/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RouterDeps } from "./router.js";
import { createRouter } from "./router.js";

const actor: Actor = { spaceId: "space-1", userId: "user-1", email: "u@mycellios.test", isDeploymentOwner: true };
const KEY = "AIza-router-secret-key";

function clientFor(env: Record<string, unknown>) {
  const tx = {
    userVoiceCredential: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockResolvedValue({ id: "cred-1", provider: "gemini" }),
      update: vi.fn(),
    },
    secret: { create: vi.fn().mockResolvedValue({ id: "secret-1" }) },
  };
  const prisma = {
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
    userVoiceCredential: { findMany: vi.fn().mockResolvedValue([]), findFirst: vi.fn().mockResolvedValue(null) },
  };
  const secrets = { put: vi.fn().mockResolvedValue({ id: "secret-1", ciphertext: "cipher" }), load: vi.fn() };
  const client = createRouterClient(createRouter({ prisma, secrets, env } as unknown as RouterDeps), {
    context: { actor },
  });
  return { client, prisma, tx, secrets };
}

describe("Gemini live transcription credential through the account router", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("connects without creating a voice preference or changing the default voice", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 200 })));
    const select = vi.spyOn(db, "selectVoicePreference");
    const { client, tx } = clientFor({ liveTranscription: { provider: "gemini", model: "gemini-transcribe-live-1" } });
    const saved = await client.voice.connect({ provider: "gemini", apiKey: KEY });
    expect(saved).toMatchObject({ provider: "gemini", hasKey: true, isDefault: false, voiceId: "" });
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(tx.userVoiceCredential.create).toHaveBeenCalledOnce();
    expect(select).not.toHaveBeenCalled();
  });

  it("refuses to connect while the operator flag is off", async () => {
    const { client, secrets } = clientFor({});
    await expect(client.voice.connect({ provider: "gemini", apiKey: KEY })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    expect(secrets.put).not.toHaveBeenCalled();
  });

  it("rejects setVoice and voices for Gemini", async () => {
    const { client, prisma } = clientFor({ liveTranscription: { provider: "gemini", model: "m" } });
    await expect(client.voice.setVoice({ provider: "gemini", voiceId: "x" })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(client.voice.voices({ provider: "gemini" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("keeps Gemini out of the voice credentials list", async () => {
    vi.spyOn(db, "voicePreferenceTarget").mockResolvedValue({ userId: "user-1", spaceId: "space-1", scope: "account" } as never);
    vi.spyOn(db, "listVoicePreferences").mockResolvedValue([] as never);
    const { client, prisma } = clientFor({ liveTranscription: { provider: "gemini", model: "m" } });
    await expect(client.voice.credentials({})).resolves.toEqual([]);
    expect(prisma.userVoiceCredential.findMany.mock.calls[0]![0].where).toEqual({
      userId: "user-1",
      provider: { notIn: ["gemini"] },
    });
  });
});
