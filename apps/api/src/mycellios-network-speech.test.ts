import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { renderNetworkSpeech } from "./mycellios-network-speech.js";

const text = "Hola, esta es una prueba.";

function audio(rate = 24_000) {
  const wav = Buffer.alloc(48);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(40, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(4, 40);
  return wav;
}

function speech(wav: Buffer, sha256 = createHash("sha256").update(wav).digest("hex"), voice = "ef_dora") {
  const rate = wav.readUInt32LE(24);
  return {
    choices: [{
      finish_reason: "stop",
      message: { content: JSON.stringify({
        schema: "mycellios-speech/1",
        text,
        language: "es",
        voice,
        speed: 1,
        audio: { format: "wav", sample_rate: rate, duration_seconds: 4 / (rate * 2), sha256, data: wav.toString("base64") },
      }) },
    }],
  };
}

it("uses Ximena for the opted-in account when the coordinator offers ZONOS", async () => {
  const wav = audio(44_100);
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ model: "mycellios-zonos3-mini-es" }))
    .mockResolvedValueOnce(Response.json(speech(wav, undefined, "ef_ximena")));
  const input = { text, language: "es", workerIdentityIds: ["qualified-speech-device"], preferZonos: true } as const;
  await expect(renderNetworkSpeech("test-key", input, fetcher)).resolves.toEqual({ bytes: wav, mimeType: "audio/wav" });
  expect(String(fetcher.mock.calls[0]![0])).toBe("https://www.mycellios.com/public/v1/spanish-speech-model");
  expect(fetcher.mock.calls[0]![1]?.headers).toBeUndefined();
  expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toMatchObject({
    model: "mycellios-zonos3-mini-es", voice: "ef_ximena", language: "es", max_tokens: 1,
  });
});

it("chooses Kokoro before submission if the ZONOS replica is unavailable", async () => {
  const wav = audio();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json(speech(wav)));
  await expect(renderNetworkSpeech("test-key", {
    text, language: "es", workerIdentityIds: ["qualified-speech-device"], preferZonos: true,
  }, fetcher)).resolves.toEqual({ bytes: wav, mimeType: "audio/wav" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(fetcher.mock.calls[1]![1]?.body))).toMatchObject({ model: "mycellios-kokoro-es", voice: "ef_dora" });
});

it("does not replay a ZONOS clip through Kokoro after its funded request", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ model: "mycellios-zonos3-mini-es" }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  await expect(renderNetworkSpeech("test-key", {
    text, language: "es", workerIdentityIds: ["qualified-speech-device"], preferZonos: true,
  }, fetcher)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it("uses the canonical network endpoint, explicit credit funding and verified WAV audio", async () => {
  const wav = audio();
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(speech(wav)));
  await expect(renderNetworkSpeech("test-key", { text, language: "es", workerIdentityIds: ["qualified-speech-device"] }, fetcher))
    .resolves.toEqual({ bytes: wav, mimeType: "audio/wav" });
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe("https://www.mycellios.com/v1/chat/completions");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("x-mycellios-funding")).toBe("contribution-credits");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: "mycellios-kokoro-es",
    messages: [{ role: "user", content: text }],
    language: "es",
    voice: "ef_dora",
    stream: false,
  });
  expect(JSON.parse(String(init?.body))).not.toHaveProperty("privacy");
});

it("requests billed Kokoro with the Spanish voice and an account spending limit", async () => {
  const wav = audio();
  const fetcher = vi.fn<typeof fetch>(async () => Response.json(speech(wav)));
  await expect(renderNetworkSpeech("test-key", { text, language: "es", managedKokoro: true }, fetcher))
    .resolves.toEqual({ bytes: wav, mimeType: "audio/wav" });
  expect(fetcher).toHaveBeenCalledOnce();
  const [, init] = fetcher.mock.calls[0]!;
  const headers = new Headers(init?.headers);
  expect(headers.get("x-mycellios-funding")).toBe("contribution-credits");
  expect(headers.get("idempotency-key")).toMatch(/^[a-f0-9-]{36}$/);
  expect(headers.get("x-mycellios-max-credit-microunits")).toBe("4000");
  expect(JSON.parse(String(init?.body))).toMatchObject({
    model: "mycellios/managed/antseed/mycellios-kokoro-es", language: "es", voice: "ef_dora",
    speed: 1, max_tokens: 1, stream: false,
  });
});

it("does not resubmit a paid clip awaiting settlement", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ status: "pending_reconciliation" }, {status:202}));
  await expect(renderNetworkSpeech("test-key", { text, language: "es", managedKokoro: true }, fetcher))
    .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it("uses qualified native Kokoro if the managed offer is absent before submission", async () => {
  const wav = audio();
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ error: { code: "managed_model_unavailable" } }, { status: 400 }))
    .mockResolvedValueOnce(Response.json(speech(wav)));
  await expect(renderNetworkSpeech("test-key", {
    text, language: "es", managedKokoro: true, workerIdentityIds: ["qualified-speech-device"],
  }, fetcher)).resolves.toEqual({ bytes: wav, mimeType: "audio/wav" });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const [, native] = fetcher.mock.calls[1]!;
  expect(JSON.parse(String(native?.body))).toMatchObject({ model: "mycellios-kokoro-es", voice: "ef_dora" });
  expect(new Headers(native?.headers).get("x-mycellios-funding")).toBe("contribution-credits");
  expect(new Headers(native?.headers).has("idempotency-key")).toBe(false);
});

it.each([
  { code: "managed_model_unavailable", status: 400, identities: [] },
  { code: "managed_request_failed", status: 400, identities: ["qualified-speech-device"] },
  { code: "managed_model_unavailable", status: 503, identities: ["qualified-speech-device"] },
])("does not repeat a managed speech request without a known refusal and native placement: %j", async ({ code, status, identities }) => {
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: { code } }, { status }));
  await expect(renderNetworkSpeech("test-key", {
    text, language: "es", managedKokoro: true, workerIdentityIds: identities,
  }, fetcher)).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
  expect(fetcher).toHaveBeenCalledOnce();
});

it.each([{ workerIdentityIds: undefined }, { workerIdentityIds: [] }, { workerIdentityIds: ["unsafe/identity"] }, { workerIdentityIds: [""] }])("refuses unconfigured placement before any inference or credit reservation: %j", async ({ workerIdentityIds }) => {
  const fetcher = vi.fn<typeof fetch>();
  await expect(renderNetworkSpeech("test-key", { text, language: "es", workerIdentityIds }, fetcher))
    .rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE", data: { voiceCode: "NETWORK_VOICE_UNAVAILABLE" } });
  expect(fetcher).not.toHaveBeenCalled();
});

it("does not retry another worker when the network is unavailable", async () => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response("unavailable", {status:503}));
  await expect(renderNetworkSpeech("test-key", {text,language:"es",workerIdentityIds:["qualified-speech-device"]},fetcher))
    .rejects.toMatchObject({code:"SERVICE_UNAVAILABLE"});
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(String(fetcher.mock.calls[0]![1]?.body))).not.toHaveProperty("privacy");
});

it("rejects invalid speech bytes and reports insufficient credits without retrying", async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(speech(audio(), "0".repeat(64))))
    .mockResolvedValueOnce(new Response("provider details", { status: 402 }));
  await expect(renderNetworkSpeech("test-key", { text, language: "es", workerIdentityIds: ["qualified-speech-device"] }, fetcher))
    .rejects.toMatchObject({ code: "BAD_GATEWAY" });
  await expect(renderNetworkSpeech("test-key", { text, language: "es", workerIdentityIds: ["qualified-speech-device"] }, fetcher))
    .rejects.toMatchObject({ code: "PAYMENT_REQUIRED" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  [401, "FORBIDDEN", "NETWORK_VOICE_KEY_REJECTED"],
  [403, "FORBIDDEN", "NETWORK_VOICE_ACCESS_DENIED"],
  [402, "PAYMENT_REQUIRED", "NETWORK_VOICE_CREDITS"],
  [429, "TOO_MANY_REQUESTS", "NETWORK_VOICE_BUSY"],
  [503, "SERVICE_UNAVAILABLE", "NETWORK_VOICE_UNAVAILABLE"],
])("classifies HTTP %i without disclosing the upstream body or repeating the charge", async (status, code, voiceCode) => {
  const fetcher = vi.fn<typeof fetch>(async () => new Response("private-provider-body token=do-not-expose", { status: Number(status) }));
  const failure = await renderNetworkSpeech("private-key", { text, language: "es", workerIdentityIds: ["qualified-speech-device"] }, fetcher).catch(error => error);
  expect(failure).toMatchObject({ code, data: { voiceCode } });
  expect(failure.message).not.toMatch(/private|token=/);
  expect(fetcher).toHaveBeenCalledOnce();
});
