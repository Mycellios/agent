import { describe, expect, it, vi } from "vitest";
import { WhatsAppAgentEmulator } from "../whatsapp-agent-emulator.js";
import {
  isMediaUrl,
  parseWhatsAppAgentCursor,
  WHATSAPP_AGENT_ORIGIN,
  WhatsAppAgentApi,
  WhatsAppAgentApiError,
  whatsappAgentSendError,
} from "./api.js";

function setup() {
  const emulator = new WhatsAppAgentEmulator();
  return { emulator, api: new WhatsAppAgentApi(emulator.apiKey, emulator.fetch) };
}

describe("WhatsAppAgentApi updates", () => {
  it("asks for a page with the wait and offset, and reads next_offset", async () => {
    const { emulator, api } = setup();
    emulator.receive({ text: "hello", name: "Ana" });
    emulator.receive({ text: "again" });
    const page = await api.updates({ offset: 1_000, timeoutSeconds: 25 });
    expect(emulator.polls).toEqual([{ offset: 1_000, timeout: 25 }]);
    expect(page.nextOffset).toBe(1_002);
    expect(JSON.stringify(page.body)).toContain("hello");
  });

  it("omits the offset on a probe and treats 204 as an empty page", async () => {
    const { emulator, api } = setup();
    expect(await api.updates({ timeoutSeconds: 0 })).toEqual({ body: null, nextOffset: null });
    expect(emulator.polls).toEqual([{ offset: null, timeout: 0 }]);
  });

  it("sends the key as a bearer token and refuses redirects", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    await new WhatsAppAgentApi("k".repeat(20), fetcher).updates({ timeoutSeconds: 0 });
    const [url, init] = fetcher.mock.calls[0]!;
    expect(String(url)).toMatch(/^https:\/\/api\.whatsapp\.com\/agent\/v1\/updates\?/);
    expect(new Headers(init?.headers).get("authorization")).toBe(`Bearer ${"k".repeat(20)}`);
    expect(init?.redirect).toBe("error");
  });

  it("ignores a next_offset that is not a non-negative integer", async () => {
    const fetcher = async () => Response.json({ entry: [], next_offset: "12" });
    const page = await new WhatsAppAgentApi("k".repeat(20), fetcher).updates({
      timeoutSeconds: 0,
    });
    expect(page.nextOffset).toBeNull();
  });

  it("classifies refused keys, replaced polls and rate limits", async () => {
    const { emulator, api } = setup();
    const failure = async (status: number, code?: number) => {
      emulator.failNext("updates", { status, ...(code ? { code } : {}) });
      return api.updates({ timeoutSeconds: 0 }).catch((error: unknown) => error);
    };
    const unauthorized = (await failure(401)) as WhatsAppAgentApiError;
    expect(unauthorized).toBeInstanceOf(WhatsAppAgentApiError);
    expect(unauthorized.refused).toBe(true);
    expect(((await failure(403, 190)) as WhatsAppAgentApiError).refused).toBe(true);
    expect(((await failure(400, 100)) as WhatsAppAgentApiError).refused).toBe(true);
    expect(((await failure(409)) as WhatsAppAgentApiError).replaced).toBe(true);
    expect(((await failure(500, 1_752_041)) as WhatsAppAgentApiError).replaced).toBe(true);
    const limited = (await failure(429)) as WhatsAppAgentApiError;
    expect(limited.rateLimited).toBe(true);
    expect(limited.refused).toBe(false);
    expect(((await failure(500)) as WhatsAppAgentApiError).refused).toBe(false);
  });

  it("treats 400/100 as a refused key on updates only", async () => {
    const { emulator, api } = setup();
    emulator.failNext("messages", { status: 400, code: 100 });
    const error = (await api
      .sendText(emulator.ownerId, "hi")
      .catch((reason: unknown) => reason)) as WhatsAppAgentApiError;
    expect(error.refused).toBe(false);
  });

  it("never puts the key or a response body in an error", async () => {
    const key = "super-secret-agent-key-1234";
    const fetcher = async () =>
      new Response(JSON.stringify({ error: { message: `bad ${key}`, code: 190 } }), {
        status: 401,
      });
    const error = (await new WhatsAppAgentApi(key, fetcher)
      .updates({ timeoutSeconds: 0 })
      .catch((reason: unknown) => reason)) as Error;
    expect(error.message).not.toContain(key);
    expect(JSON.stringify(error)).not.toContain(key);
    expect(error.message).toBe("WhatsApp agent updates failed (401, code 190)");
  });

  it("reports a transport failure as status 0 without its message", async () => {
    const key = "super-secret-agent-key-1234";
    const fetcher = async (): Promise<Response> => {
      throw new Error(`connect failed for Bearer ${key}`);
    };
    const error = (await new WhatsAppAgentApi(key, fetcher)
      .updates({ timeoutSeconds: 0 })
      .catch((reason: unknown) => reason)) as WhatsAppAgentApiError;
    expect(error.status).toBe(0);
    expect(error.message).not.toContain(key);
  });

  it("refuses an oversized answer", async () => {
    const fetcher = async () => new Response("x".repeat(300 * 1024), { status: 200 });
    await expect(
      new WhatsAppAgentApi("k".repeat(20), fetcher).sendText("user:1", "hi"),
    ).rejects.toThrow("too large");
  });
});

describe("WhatsAppAgentApi sending", () => {
  it("posts text and media with a reply context", async () => {
    const { emulator, api } = setup();
    expect(await api.sendText(emulator.ownerId, "hello", "wamid.IN")).toBe("wamid.OUT1");
    await api.sendMedia(emulator.ownerId, "document", { id: "m1", filename: "a.pdf" });
    expect(emulator.sent).toEqual([
      { to: emulator.ownerId, type: "text", text: "hello", replyTo: "wamid.IN" },
      { to: emulator.ownerId, type: "document", mediaId: "m1", filename: "a.pdf" },
    ]);
  });

  it("marks a message read with the typing indicator", async () => {
    const { emulator, api } = setup();
    await api.markRead("wamid.IN");
    await api.markRead("wamid.TWO", false);
    expect(emulator.statuses).toEqual([
      { messageId: "wamid.IN", typing: true },
      { messageId: "wamid.TWO", typing: false },
    ]);
  });

  it("uploads a file as multipart and returns the media id", async () => {
    const { emulator, api } = setup();
    const id = await api.upload(new Uint8Array([1, 2, 3]), "application/pdf", "doc.pdf");
    expect(emulator.uploads.get(id)).toMatchObject({
      mimeType: "application/pdf",
      name: "doc.pdf",
    });
    expect([...emulator.uploads.get(id)!.data]).toEqual([1, 2, 3]);
  });
});

describe("whatsappAgentSendError", () => {
  const error = (status: number, retryAfterMs: number | null = null) =>
    whatsappAgentSendError(new WhatsAppAgentApiError("send", status, null, retryAfterMs));

  it("fails rejected payloads, wrong recipients and dead keys for good", () => {
    for (const status of [400, 401, 403, 404]) expect(error(status).permanent).toBe(true);
  });

  it("waits a minute (or the service's hint) after a rate limit", () => {
    expect(error(429)).toMatchObject({ permanent: false, retryAfterMs: 60_000 });
    expect(error(429, 90_000).retryAfterMs).toBe(90_000);
  });

  it("retries everything else", () => {
    expect(error(500)).toMatchObject({ permanent: false, retryAfterMs: null });
    expect(whatsappAgentSendError(new Error("boom")).permanent).toBe(false);
  });
});

describe("isMediaUrl", () => {
  it("accepts the API origin and WhatsApp/Meta hosts by exact dotted suffix", () => {
    expect(isMediaUrl(`${WHATSAPP_AGENT_ORIGIN}/agent/v1/x`)).toBe(true);
    expect(isMediaUrl("https://lookaside.fbsbx.com/whatsapp_business/x")).toBe(true);
    expect(isMediaUrl("https://mmg.whatsapp.net/v/t62/x")).toBe(true);
    expect(isMediaUrl("https://scontent.xx.fbcdn.net/x")).toBe(true);
    expect(isMediaUrl("https://facebook.com/x")).toBe(true);
  });

  it("refuses lookalikes, plain http and credentials in the URL", () => {
    expect(isMediaUrl("https://evilfbcdn.net/x")).toBe(false);
    expect(isMediaUrl("https://fbcdn.net.evil.test/x")).toBe(false);
    expect(isMediaUrl("http://scontent.fbcdn.net/x")).toBe(false);
    expect(isMediaUrl("https://user:pw@scontent.fbcdn.net/x")).toBe(false);
    expect(isMediaUrl("not a url")).toBe(false);
    expect(isMediaUrl("https://example.com/x")).toBe(false);
  });

  it("refuses credentials and ports even on the API's own origin and trusted hosts", () => {
    expect(isMediaUrl(`https://user:pw@api.whatsapp.com/agent/v1/x`)).toBe(false);
    expect(isMediaUrl(`https://user@api.whatsapp.com/agent/v1/x`)).toBe(false);
    expect(isMediaUrl("https://api.whatsapp.com:8443/agent/v1/x")).toBe(false);
    expect(isMediaUrl("https://scontent.fbcdn.net:444/x")).toBe(false);
    expect(isMediaUrl("http://api.whatsapp.com/agent/v1/x")).toBe(false);
  });
});

describe("WhatsAppAgentApi media", () => {
  it("looks up only well-formed media ids", async () => {
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ url: "https://x" }));
    const api = new WhatsAppAgentApi("k".repeat(20), fetcher);
    for (const bad of [".", "..", "", "a/b", "a?b", "a b", "../x", "x".repeat(200)])
      await expect(api.mediaInfo(bad)).rejects.toThrow("media id");
    expect(fetcher).not.toHaveBeenCalled();
    await expect(api.mediaInfo("m-1_A")).resolves.toMatchObject({ url: "https://x" });
  });

  it("reports a body that breaks mid-stream as a transport failure", async () => {
    const broken = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(new Error("socket reset with Bearer secret"));
      },
    });
    const fetcher = async () => new Response(broken, { status: 200 });
    const api = new WhatsAppAgentApi("k".repeat(20), fetcher);
    const error = (await api
      .sendText("user:1", "hi")
      .catch((reason: unknown) => reason)) as WhatsAppAgentApiError;
    expect(error).toBeInstanceOf(WhatsAppAgentApiError);
    expect(error.status).toBe(0);
    expect(error.message).not.toContain("secret");
    const download = (await api
      .download("https://api.whatsapp.com/agent/v1/x", 1_000)
      .catch((reason: unknown) => reason)) as WhatsAppAgentApiError;
    expect(download).toBeInstanceOf(WhatsAppAgentApiError);
    expect(download.status).toBe(0);
  });
});

describe("parseWhatsAppAgentCursor", () => {
  it("reads the head marker and safe non-negative integers, and nothing else", () => {
    expect(parseWhatsAppAgentCursor("head")).toEqual({ kind: "head" });
    expect(parseWhatsAppAgentCursor("0")).toEqual({ kind: "offset", offset: 0 });
    expect(parseWhatsAppAgentCursor("1002")).toEqual({ kind: "offset", offset: 1002 });
    for (const bad of [null, "", "-1", "1.5", "1e3", " 7", "abc", "9".repeat(20)])
      expect(parseWhatsAppAgentCursor(bad)).toEqual({ kind: "none" });
  });
});
