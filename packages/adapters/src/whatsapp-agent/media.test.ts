import { describe, expect, it, vi } from "vitest";
import { WhatsAppAgentEmulator } from "../whatsapp-agent-emulator.js";
import { WhatsAppAgentApi } from "./api.js";
import {
  WHATSAPP_AGENT_FILE_MAX_BYTES,
  WHATSAPP_AGENT_IMAGE_MAX_BYTES,
  whatsappAgentExtension,
  whatsappAgentMaxBytes,
  whatsappAgentMediaKind,
} from "./media.js";

describe("outbound media kinds", () => {
  it("sends jpeg/png as images, mp4/3gp as video, audio as audio, the rest as documents", () => {
    expect(whatsappAgentMediaKind("image/jpeg")).toBe("image");
    expect(whatsappAgentMediaKind("image/png; charset=x")).toBe("image");
    expect(whatsappAgentMediaKind("image/webp")).toBe("document");
    expect(whatsappAgentMediaKind("image/gif")).toBe("document");
    expect(whatsappAgentMediaKind("video/mp4")).toBe("video");
    expect(whatsappAgentMediaKind("video/quicktime")).toBe("document");
    expect(whatsappAgentMediaKind("audio/ogg")).toBe("audio");
    expect(whatsappAgentMediaKind("application/pdf")).toBe("document");
  });

  it("limits images to 5 MB and other files to 16 MB", () => {
    expect(whatsappAgentMaxBytes("image")).toBe(WHATSAPP_AGENT_IMAGE_MAX_BYTES);
    expect(WHATSAPP_AGENT_IMAGE_MAX_BYTES).toBe(5 * 1024 * 1024);
    for (const kind of ["video", "audio", "document"] as const)
      expect(whatsappAgentMaxBytes(kind)).toBe(WHATSAPP_AGENT_FILE_MAX_BYTES);
    expect(WHATSAPP_AGENT_FILE_MAX_BYTES).toBe(16 * 1024 * 1024);
  });

  it("picks an extension from the MIME type", () => {
    expect(whatsappAgentExtension("audio/ogg; codecs=opus")).toBe("ogg");
    expect(whatsappAgentExtension("IMAGE/JPEG")).toBe("jpg");
    expect(whatsappAgentExtension("application/x-unknown")).toBe("bin");
    expect(whatsappAgentExtension(undefined)).toBe("bin");
  });
});

describe("receiving media", () => {
  function setup() {
    const emulator = new WhatsAppAgentEmulator();
    const fetcher = vi.fn(emulator.fetch);
    return { emulator, fetcher, api: new WhatsAppAgentApi(emulator.apiKey, fetcher) };
  }
  const received = (emulator: WhatsAppAgentEmulator, size: number, reportedSize?: number) => {
    emulator.receive({
      media: {
        type: "image",
        data: new Uint8Array(size).fill(7),
        mimeType: "image/png",
        ...(reportedSize === undefined ? {} : { reportedSize }),
      },
    });
    return "media-1";
  };

  it("fetches the file through its media record with the key", async () => {
    const { emulator, fetcher, api } = setup();
    const id = received(emulator, 10);
    const bytes = await api.media(id, 1_000);
    expect(bytes).toHaveLength(10);
    const urls = fetcher.mock.calls.map(([url]) => String(url));
    expect(urls).toEqual([
      "https://api.whatsapp.com/agent/v1/media/media-1",
      "https://api.whatsapp.com/emulator/files/media-1",
    ]);
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${emulator.apiKey}`);
      expect(init?.redirect).toBe("error");
    }
  });

  it("refuses a file the service reports as too large without downloading it", async () => {
    const { emulator, fetcher, api } = setup();
    const id = received(emulator, 10, 5_000);
    await expect(api.media(id, 1_000)).rejects.toThrow("too large");
    expect(fetcher.mock.calls.map(([url]) => String(url))).toHaveLength(1);
  });

  it("cuts off a download that is larger than it reported", async () => {
    const { emulator, api } = setup();
    const id = received(emulator, 5_000, 10);
    await expect(api.media(id, 1_000)).rejects.toThrow("too large");
  });

  it("never sends the key to an untrusted host", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response("x"));
    const api = new WhatsAppAgentApi("k".repeat(20), fetcher);
    await expect(api.download("https://evil.example.test/file", 100)).rejects.toThrow(
      "not trusted",
    );
    await expect(api.download("http://scontent.fbcdn.net/file", 100)).rejects.toThrow(
      "not trusted",
    );
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("surfaces a missing media record as an API error without the key", async () => {
    const { api, emulator } = setup();
    const error = (await api.media("nope", 10).catch((reason: unknown) => reason)) as Error;
    expect(error.message).toBe("WhatsApp agent media failed (404, code 100)");
    expect(error.message).not.toContain(emulator.apiKey);
  });
});
