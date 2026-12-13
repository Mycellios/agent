import { describe, expect, it } from "vitest";
import { askInteraction, discordTestKey, TEST_APPLICATION_ID } from "./discord.test-support.js";
import {
  discordCommandDefinitions,
  discordPublicKey,
  parseDiscordInteraction,
  verifyDiscordRequest,
} from "./interactions.js";

const MAX = 256 * 1024;

describe("Discord request signatures", () => {
  const key = discordTestKey();
  const publicKey = discordPublicKey(key.publicKeyHex);

  it("returns the raw body only for a valid, fresh signature", async () => {
    const body = askInteraction();
    const verified = await verifyDiscordRequest(key.signedRequest(body), publicKey, {
      maxBytes: MAX,
    });
    expect(verified?.toString("utf8")).toBe(body);
  });

  it("refuses a tampered body, another key, stale or future timestamps and bad headers", async () => {
    const body = askInteraction();
    const other = discordPublicKey(discordTestKey().publicKeyHex);
    const now = Math.floor(Date.now() / 1000);
    const refused = await Promise.all([
      verifyDiscordRequest(key.signedRequest(body, { tamper: true }), publicKey, { maxBytes: MAX }),
      verifyDiscordRequest(key.signedRequest(body), other, { maxBytes: MAX }),
      verifyDiscordRequest(key.signedRequest(body, { timestamp: now - 301 }), publicKey, {
        maxBytes: MAX,
      }),
      verifyDiscordRequest(key.signedRequest(body, { timestamp: now + 301 }), publicKey, {
        maxBytes: MAX,
      }),
      verifyDiscordRequest(
        new Request("https://api.example.test", { method: "POST", body }),
        publicKey,
        { maxBytes: MAX },
      ),
    ]);
    expect(refused).toEqual([null, null, null, null, null]);
  });

  it("refuses an oversized body before verifying it", async () => {
    const body = askInteraction({}, "x".repeat(2_000));
    expect(
      await verifyDiscordRequest(key.signedRequest(body), publicKey, { maxBytes: 100 }),
    ).toBeNull();
  });

  it("refuses a request that is not a POST", async () => {
    const signed = key.signedRequest(askInteraction());
    const get = new Request(signed.url, { method: "GET", headers: signed.headers });
    expect(await verifyDiscordRequest(get, publicKey, { maxBytes: MAX })).toBeNull();
  });

  it("rejects malformed public keys", () => {
    expect(() => discordPublicKey("abc")).toThrow("Invalid Discord public key");
  });
});

describe("Discord interaction parsing", () => {
  const parse = (body: string) => parseDiscordInteraction(Buffer.from(body));

  it("reads a /ask command from a bot DM", () => {
    expect(parse(askInteraction())).toEqual({
      kind: "ask",
      id: "987654321098765432",
      applicationId: TEST_APPLICATION_ID,
      channelId: "555555555555555555",
      userId: "444444444444444444",
      userLabel: "Ana",
      text: "What is on my calendar?",
    });
  });

  it("answers PING", () => {
    expect(parse(JSON.stringify({ type: 1, application_id: TEST_APPLICATION_ID }))).toEqual({
      kind: "ping",
    });
  });

  it("keeps server and group-DM use out of the Mico's conversation", () => {
    expect(parse(askInteraction({ guild_id: "1", context: 0, user: undefined }))).toEqual({
      kind: "outside_dm",
      applicationId: TEST_APPLICATION_ID,
    });
    expect(parse(askInteraction({ context: 2 }))).toEqual({
      kind: "outside_dm",
      applicationId: TEST_APPLICATION_ID,
    });
  });

  it("does not accept other commands, empty text, bot senders or invalid ids", () => {
    const unsupported = { kind: "unsupported", applicationId: TEST_APPLICATION_ID };
    expect(parse(askInteraction({ data: { name: "other" } }))).toEqual(unsupported);
    expect(parse(askInteraction({}, "   "))).toEqual(unsupported);
    expect(parse(askInteraction({ user: { id: "4444", bot: true } }))).toEqual(unsupported);
    expect(parse(askInteraction({ channel_id: "not-a-snowflake" }))).toEqual(unsupported);
    expect(parse(askInteraction({ type: 3 }))).toEqual(unsupported);
    expect(parse("not json")).toBeNull();
    expect(parse("[]")).toBeNull();
  });

  it("bounds the message text", () => {
    const parsed = parse(askInteraction({}, "a".repeat(7_000)));
    expect(parsed?.kind === "ask" && parsed.text.length).toBe(6_000);
  });

  it("registers /ask, /link, /new and /stop, all bot-DM-only", () => {
    const commands = discordCommandDefinitions();
    expect(commands.map((command) => command.name)).toEqual(["ask", "link", "new", "stop"]);
    for (const command of commands)
      expect(command).toMatchObject({ contexts: [1], integration_types: [0] });
  });

  it("parses /link with its code and /new and /stop without text", () => {
    const control = (name: string, options?: unknown[]) =>
      parse(askInteraction({ data: { name, ...(options ? { options } : {}) } }));
    expect(control("link", [{ name: "code", type: 3, value: " ABCD-2345 " }])).toMatchObject({
      kind: "control",
      command: "link",
      text: "ABCD-2345",
      userId: "444444444444444444",
      channelId: "555555555555555555",
    });
    expect(control("new")).toMatchObject({ kind: "control", command: "new", text: "" });
    expect(control("stop")).toMatchObject({ kind: "control", command: "stop", text: "" });
    expect(control("link")).toEqual({ kind: "unsupported", applicationId: TEST_APPLICATION_ID });
    expect(parse(askInteraction({ guild_id: "1", data: { name: "stop" } }))).toEqual({
      kind: "outside_dm",
      applicationId: TEST_APPLICATION_ID,
    });
  });
});
