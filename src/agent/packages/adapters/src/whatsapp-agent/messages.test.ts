import { describe, expect, it, vi } from "vitest";
import { whatsappAgentMessages } from "./messages.js";

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const seconds = (offsetMs = 0) => String(Math.floor((NOW + offsetMs) / 1000));
const fetchMedia = vi.fn(async (id: string) => new TextEncoder().encode(`bytes:${id}`));

function page(messages: unknown[], contacts: unknown[] = []) {
  return {
    object: "whatsapp_agent_platform",
    entry: [
      {
        id: "agent",
        changes: [
          { field: "messages", value: { messaging_product: "whatsapp", contacts, messages } },
        ],
      },
    ],
    next_offset: 5,
  };
}
const parse = (messages: unknown[], contacts: unknown[] = []) =>
  whatsappAgentMessages(page(messages, contacts), { workspaceId: "wa-test", fetchMedia, now: NOW });
const text = (id: string, body: string, extra: Record<string, unknown> = {}) => ({
  from: "user:15550001111",
  id,
  timestamp: seconds(),
  type: "text",
  text: { body },
  ...extra,
});

describe("whatsappAgentMessages", () => {
  it("turns text into an unscoped direct message with the sender's profile name", () => {
    const [event] = parse(
      [text("wamid.1", "hello")],
      [{ wa_id: "user:15550001111", profile: { name: "Ana" } }],
    );
    expect(event).toEqual({
      type: "message",
      provider: "whatsapp-agent",
      handle: "wamid.1",
      threadId: "whatsapp-agent:user:15550001111",
      isDirect: true,
      from: "user:15550001111",
      fromLabel: "Ana",
      channelName: null,
      participants: [],
      content: "hello",
      mediaUrl: null,
      workspaceId: "wa-test",
      conversationKey: "user:15550001111",
    });
  });

  it("keeps the delivery order and every entry of a page", () => {
    const events = parse([text("a", "one"), text("b", "two"), text("c", "three")]);
    expect(events.map((event) => event.handle)).toEqual(["a", "b", "c"]);
  });

  it("drops reactions, old messages, empty messages and unsupported kinds", () => {
    const events = parse([
      {
        from: "user:1",
        id: "r",
        timestamp: seconds(),
        type: "reaction",
        reaction: { message_id: "x", emoji: "x" },
      },
      text("old", "stale", { timestamp: seconds(-25 * 3_600_000) }),
      text("empty", "   "),
      { from: "user:1", id: "loc", timestamp: seconds(), type: "location", location: {} },
      text("fresh", "ok", { timestamp: seconds(-23 * 3_600_000) }),
    ]);
    expect(events.map((event) => event.handle)).toEqual(["fresh"]);
  });

  it("drops malformed entries instead of failing the page", () => {
    const events = parse([
      null,
      "text",
      { id: "no-from", type: "text", text: { body: "x" } },
      { from: "user:1", type: "text", text: { body: "no id" } },
      { from: "bad sender!", id: "bad", type: "text", text: { body: "x" } },
      { from: "user:1", id: "no-media", type: "image", image: {} },
      text("good", "kept"),
    ]);
    expect(events.map((event) => event.handle)).toEqual(["good"]);
    expect(whatsappAgentMessages("nope", { workspaceId: "w", fetchMedia })).toEqual([]);
    expect(
      whatsappAgentMessages(
        { entry: [{ changes: [{ value: {} }] }] },
        { workspaceId: "w", fetchMedia },
      ),
    ).toEqual([]);
  });

  it("keeps a caption as the text and an attachment that fetches on demand", async () => {
    fetchMedia.mockClear();
    const [event] = parse([
      {
        from: "user:15550001111",
        id: "img",
        timestamp: seconds(),
        type: "image",
        image: { id: "m-1", mime_type: "image/jpeg", caption: "look" },
      },
    ]);
    expect(event?.content).toBe("look");
    expect(event?.attachments).toHaveLength(1);
    expect(event?.attachments?.[0]).toMatchObject({ name: "image.jpg", mimeType: "image/jpeg" });
    expect(fetchMedia).not.toHaveBeenCalled();
    expect(new TextDecoder().decode(await event!.attachments![0]!.fetch())).toBe("bytes:m-1");
  });

  it("names a voice note voice-message.<ext> and a document after its filename", () => {
    const [voice, document] = parse([
      {
        from: "user:1",
        id: "v",
        timestamp: seconds(),
        type: "audio",
        audio: { id: "m-2", mime_type: "audio/ogg; codecs=opus", voice: true },
      },
      {
        from: "user:1",
        id: "d",
        timestamp: seconds(),
        type: "document",
        document: { id: "m-3", mime_type: "application/pdf", filename: "../plan.pdf" },
      },
    ]);
    expect(voice?.attachments?.[0]?.name).toBe("voice-message.ogg");
    expect(voice?.content).toBe("");
    expect(document?.attachments?.[0]?.name).toBe(".._plan.pdf");
  });

  it("never splits a surrogate pair when cutting long text or a long filename", () => {
    const [long] = parse([text("a", "😀".repeat(5_000))]);
    expect(long?.content).not.toMatch(/[\ud800-\udbff]$/);
    expect(long?.content).toBe(long?.content.normalize());
    const [doc] = parse([
      {
        from: "user:1",
        id: "d",
        timestamp: seconds(),
        type: "document",
        document: { id: "m-3", mime_type: "application/pdf", filename: `${"😀".repeat(119)}x.pdf` },
      },
    ]);
    const name = doc?.attachments?.[0]?.name ?? "";
    expect(name).not.toMatch(/[\ud800-\udbff]$/);
    expect([...name].length).toBeLessThanOrEqual(120);
  });

  it("replaces the delete character and control characters in a filename", () => {
    const [doc] = parse([
      {
        from: "user:1",
        id: "d",
        timestamp: seconds(),
        type: "document",
        document: { id: "m-3", mime_type: "application/pdf", filename: "a\u007fb\u0001c.pdf" },
      },
    ]);
    expect(doc?.attachments?.[0]?.name).toBe("a_b_c.pdf");
  });

  it("falls back to the default name when the filename is only whitespace", () => {
    const [doc] = parse([
      {
        from: "user:1",
        id: "d",
        timestamp: seconds(),
        type: "document",
        document: { id: "m-3", mime_type: "application/pdf", filename: "   " },
      },
    ]);
    expect(doc?.attachments?.[0]?.name).toBe("document.pdf");
  });

  it("uses the only contact as the name when ids do not match, and none when ambiguous", () => {
    const only = parse([text("a", "x")], [{ wa_id: "other", profile: { name: "Solo" } }]);
    expect(only[0]?.fromLabel).toBe("Solo");
    const ambiguous = parse(
      [text("a", "x")],
      [
        { wa_id: "p", profile: { name: "P" } },
        { wa_id: "q", profile: { name: "Q" } },
      ],
    );
    expect(ambiguous[0]?.fromLabel).toBeNull();
  });
});
