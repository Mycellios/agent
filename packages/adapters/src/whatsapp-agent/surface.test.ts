import type { AdapterContext } from "@mycellios/adapter-kit";
import { describe, expect, it } from "vitest";
import type { MessagingSendError } from "../chat-sdk-surface.js";
import { WhatsAppAgentEmulator } from "../whatsapp-agent-emulator.js";
import {
  parseWhatsAppAgentCredential,
  serializeWhatsAppAgentCredential,
  WHATSAPP_AGENT_CAPABILITIES,
  WhatsAppAgentSurface,
} from "./surface.js";

const context = {
  operationId: "op",
  traceId: "trace",
  spaceId: "space-1",
  userId: "user-1",
  signal: new AbortController().signal,
} as AdapterContext;

function setup() {
  const emulator = new WhatsAppAgentEmulator();
  const surface = new WhatsAppAgentSurface(
    serializeWhatsAppAgentCredential({ apiKey: emulator.apiKey }),
    { fetch: emulator.fetch },
  );
  return { emulator, surface, thread: `whatsapp-agent:${emulator.ownerId}` };
}
const send = (surface: WhatsAppAgentSurface, threadId: string, body: string, attachment?: never) =>
  surface.sendToThread({ threadId, body, ...(attachment ? { attachment } : {}) }, context);
const failure = async (promise: Promise<unknown>) =>
  (await promise.catch((e: unknown) => e)) as MessagingSendError;

describe("WhatsAppAgentSurface", () => {
  it("is a direct, file-capable, typing-receipt platform without groups", () => {
    expect(WHATSAPP_AGENT_CAPABILITIES).toEqual({
      direct: true,
      groups: false,
      receipt: "typing",
      files: true,
    });
    expect(setup().surface.platforms()).toEqual([
      { provider: "whatsapp-agent", capabilities: WHATSAPP_AGENT_CAPABILITIES },
    ]);
  });

  it("hosts no webhooks", () => {
    expect(setup().surface.handleWebhook()).toBeNull();
  });

  it("round-trips the sealed credential and rejects bad ones", () => {
    const sealed = serializeWhatsAppAgentCredential({ apiKey: "abc" });
    expect(parseWhatsAppAgentCredential(sealed)).toEqual({ apiKey: "abc" });
    for (const bad of ["nope", "{}", '{"v":2,"apiKey":"x"}', '{"v":1,"apiKey":""}'])
      expect(() => parseWhatsAppAgentCredential(bad)).toThrow("Invalid WhatsApp agent credential");
  });

  it("sends text to the owner and returns the message id", async () => {
    const { emulator, surface, thread } = setup();
    expect(await send(surface, thread, "hello")).toEqual({ handle: "wamid.OUT1" });
    expect(emulator.sent).toEqual([{ to: emulator.ownerId, type: "text", text: "hello" }]);
  });

  it("clips an oversized body rather than failing the row forever", async () => {
    const { emulator, surface, thread } = setup();
    await send(surface, thread, "x".repeat(5_000));
    expect(emulator.sent[0]?.text).toHaveLength(4096);
    expect(emulator.sent[0]?.text?.endsWith("…")).toBe(true);
  });

  it("refuses empty bodies and foreign threads for good", async () => {
    const { surface, thread } = setup();
    expect((await failure(send(surface, thread, "   "))).permanent).toBe(true);
    expect((await failure(send(surface, "slack:C1", "hi"))).permanent).toBe(true);
    expect((await failure(send(surface, "whatsapp-agent:bad id", "hi"))).permanent).toBe(true);
  });

  it("uploads an image and sends it with the text as its caption", async () => {
    const { emulator, surface, thread } = setup();
    await surface.sendToThread(
      {
        threadId: thread,
        body: "chart",
        attachment: { name: "c.png", mimeType: "image/png", data: new Uint8Array([1, 2]) },
      },
      context,
    );
    expect(emulator.sent).toEqual([
      { to: emulator.ownerId, type: "image", mediaId: "upload-1", caption: "chart" },
    ]);
    expect(emulator.uploads.get("upload-1")).toMatchObject({
      mimeType: "image/png",
      name: "c.png",
    });
  });

  it("sends a document with its filename and a long text as a separate message", async () => {
    const { emulator, surface, thread } = setup();
    const long = "y".repeat(1_500);
    const result = await surface.sendToThread(
      {
        threadId: thread,
        body: long,
        attachment: { name: "plan.pdf", mimeType: "application/pdf", data: new Uint8Array([1]) },
      },
      context,
    );
    expect(emulator.sent.map((s) => s.type)).toEqual(["document", "text"]);
    expect(emulator.sent[0]).toMatchObject({ filename: "plan.pdf" });
    expect(emulator.sent[0]?.caption).toBeUndefined();
    expect(emulator.sent[1]?.text).toBe(long);
    expect(result.handle).toBe("wamid.OUT2");
  });

  it("keeps a sent file when only the text after it fails, so the queue never resends it", async () => {
    const emulator = new WhatsAppAgentEmulator();
    let posts = 0;
    const fetcher: typeof fetch = (input, init) => {
      if (String(input).endsWith("/messages") && init?.method === "POST" && ++posts === 2)
        return Promise.resolve(new Response("{}", { status: 500 }));
      return emulator.fetch(input, init);
    };
    const surface = new WhatsAppAgentSurface(
      serializeWhatsAppAgentCredential({ apiKey: emulator.apiKey }),
      { fetch: fetcher },
    );
    const result = await surface.sendToThread(
      {
        threadId: `whatsapp-agent:${emulator.ownerId}`,
        body: "y".repeat(1_500),
        attachment: { name: "plan.pdf", mimeType: "application/pdf", data: new Uint8Array([1]) },
      },
      context,
    );
    expect(emulator.sent.map((s) => s.type)).toEqual(["document"]);
    expect(result.handle).toBe("wamid.OUT1");
    expect(posts).toBe(2);
  });

  it("sends audio without a caption, text after it", async () => {
    const { emulator, surface, thread } = setup();
    await surface.sendToThread(
      {
        threadId: thread,
        body: "listen",
        attachment: { name: "a.ogg", mimeType: "audio/ogg", data: new Uint8Array([1]) },
      },
      context,
    );
    expect(emulator.sent.map((s) => [s.type, s.caption])).toEqual([
      ["audio", undefined],
      ["text", undefined],
    ]);
  });

  it("refuses a file over the limit without uploading it", async () => {
    const { emulator, surface, thread } = setup();
    const error = await failure(
      surface.sendToThread(
        {
          threadId: thread,
          body: "",
          attachment: {
            name: "big.png",
            mimeType: "image/png",
            data: new Uint8Array(5 * 1024 * 1024 + 1),
          },
        },
        context,
      ),
    );
    expect(error.permanent).toBe(true);
    expect(emulator.uploads.size).toBe(0);
  });

  it("maps vendor failures to the outbox retry policy", async () => {
    const { emulator, surface, thread } = setup();
    emulator.failNext("messages", { status: 429, retryAfter: 90 });
    const limited = await failure(send(surface, thread, "hi"));
    expect(limited).toMatchObject({ permanent: false, retryAfterMs: 90_000 });
    emulator.failNext("messages", { status: 500 });
    expect(await failure(send(surface, thread, "hi"))).toMatchObject({ permanent: false });
    emulator.failNext("messages", { status: 403, code: 131005 });
    expect((await failure(send(surface, thread, "hi"))).permanent).toBe(true);
    emulator.failNext("media-upload", { status: 400, code: 131009 });
    const upload = await failure(
      surface.sendToThread(
        {
          threadId: thread,
          body: "",
          attachment: { name: "a.pdf", mimeType: "application/pdf", data: new Uint8Array([1]) },
        },
        context,
      ),
    );
    expect(upload.permanent).toBe(true);
  });

  it("opens the owner's thread only for this provider's senders", async () => {
    const { surface } = setup();
    expect(await surface.openDirectThread("whatsapp-agent", "user:15550001111")).toBe(
      "whatsapp-agent:user:15550001111",
    );
    await expect(surface.openDirectThread("slack", "user:1")).rejects.toThrow("Invalid");
    await expect(surface.openDirectThread("whatsapp-agent", "has space")).rejects.toThrow(
      "Invalid",
    );
  });

  it("acknowledges with a read mark and the typing indicator", async () => {
    const { emulator, surface, thread } = setup();
    await surface.acknowledge(thread, "wamid.IN");
    expect(emulator.statuses).toEqual([{ messageId: "wamid.IN", typing: true }]);
  });
});
