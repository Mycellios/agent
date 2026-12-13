import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  BROWSER_X_EMPTY_REQUEST,
  BROWSER_X_MESSAGE_LIMIT,
  type BrowserXPayload,
  composeXMessage,
  parseBrowserXSend,
  pickXAgent,
  X_AGENT_SPAWN_PREFIX,
} from "../../../../contracts/browser-x.js";
import { xClientNonce } from "./browser-x-agent.js";
import { BrowserXReceiveError, mountBrowserXRelay } from "./browser-x-relay.js";

const EXTENSION = "chrome-extension://bnbdbnbloaeblmjpoknddcffkmpfhmgg";
const ID = "11111111-1111-4111-8111-111111111111";
const actor = { userId: "user-1", spaceId: "space-1" } as never;

const payload: BrowserXPayload = {
  message: "is this true?",
  url: "https://x.com/alice/status/1800000000000000000",
  post: { id: "1800000000000000000", name: "Alice", handle: "alice", time: "2026-12-01T10:00:00.000Z", url: "https://x.com/alice/status/1800000000000000000", text: "Moon is cheese", media: ["https://pbs.twimg.com/media/a?name=small"] },
  earlier: [{ name: "Bob", handle: "bob", text: "Earlier\nline two", media: [] }],
  following: [{ name: "Alice", handle: "alice", text: "More", media: [] }],
  article: "Article body",
};

function setup(options: { session?: boolean; agent?: boolean; enabled?: boolean; needsModel?: boolean; actor?: unknown } = {}) {
  const { session = true, agent = true, enabled = true, needsModel = false } = options;
  const received: Array<{ botId: string; clientMessageId: string; text: string }> = [];
  const seen = new Set<string>();
  const receive = vi.fn(async (_actor: unknown, input: { botId: string; clientMessageId: string; text: string }) => {
    const duplicate = seen.has(input.clientMessageId);
    seen.add(input.clientMessageId);
    if (!duplicate) received.push(input);
    return { duplicate };
  });
  const findXAgent = vi.fn(async (_actor: unknown) => (agent ? { id: "bot-x", needsModel } : null));
  const app = new Hono();
  mountBrowserXRelay(app, { enabled, authenticate: async () => (session ? { actor: options.actor ?? actor, sessionId: "s" } : null), findXAgent, receive: receive as never });
  const headers = { origin: EXTENSION, "x-mycellios-extension": "1", "content-type": "application/json" };
  const status = (h: Record<string, string> = headers) => app.request("/api/browser-x/status", { method: "POST", headers: h, body: "{}" });
  const send = (body: unknown, h: Record<string, string> = headers) => app.request("/api/browser-x/send", { method: "POST", headers: h, body: typeof body === "string" ? body : JSON.stringify(body) });
  return { app, status, send, received, receive, findXAgent };
}

describe("X extension routes", () => {
  it("accepts only the extension's origin and header, with no CORS grant", async () => {
    const relay = setup();
    expect((await relay.status({ origin: "https://www.mycellios.com", "x-mycellios-extension": "1" })).status).toBe(403);
    expect((await relay.status({ origin: "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "x-mycellios-extension": "1" })).status).toBe(403);
    expect((await relay.status({ origin: EXTENSION })).status).toBe(403);
    expect((await relay.send({ clientMessageId: ID, payload }, { origin: "https://evil.example", "x-mycellios-extension": "1" })).status).toBe(403);
    const accepted = await relay.status();
    expect(accepted.status).toBe(200);
    expect(accepted.headers.get("access-control-allow-origin")).toBeNull();
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect(relay.receive).not.toHaveBeenCalled();
  });

  it("has no GET route: a GET from an extension carries no Origin to check", async () => {
    const relay = setup();
    expect((await relay.app.request("/api/browser-x/status", { headers: { origin: EXTENSION, "x-mycellios-extension": "1" } })).status).toBe(404);
  });

  it("is off when the operator turns it off", async () => {
    const relay = setup({ enabled: false });
    expect((await relay.status()).status).toBe(404);
    expect((await relay.send({ clientMessageId: ID, payload })).status).toBe(404);
  });

  it("reports signed-out, no X Mico, ready and a failing lookup", async () => {
    const out = setup({ session: false });
    const signedOut = await out.status();
    expect(signedOut.status).toBe(401);
    expect(await signedOut.json()).toMatchObject({ ready: false, reason: "signed-out", hint: expect.any(String) });
    expect((await setup({ agent: false }).status().then((r) => r.json()))).toMatchObject({ ready: false, reason: "no-x-agent", hint: expect.any(String) });
    expect(await setup().status().then((r) => r.json())).toEqual({ ready: true });
    const failing = setup();
    failing.findXAgent.mockRejectedValueOnce(new Error("db down"));
    const failed = await failing.status();
    expect(failed.status).toBe(503);
    expect(await failed.json()).toMatchObject({ ready: false, reason: "server-failed" });
  });

  it("reports a distinct not-ready state while the X Mico has no model, and refuses to send before starting anything", async () => {
    const relay = setup({ needsModel: true });
    expect(await relay.status().then((r) => r.json())).toMatchObject({ ready: false, reason: "no-model", hint: expect.any(String) });
    const response = await relay.send({ clientMessageId: ID, payload });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error: "model_required", reached: false });
    expect(relay.receive).not.toHaveBeenCalled();
  });

  it("looks the X Mico up for the session's own user and Space (the extension sends no Space, so each person resolves to their own) and hands the post to that person's own Mico", async () => {
    const member = { userId: "member-9", spaceId: "space-9" } as never;
    const relay = setup({ actor: member });
    expect(await relay.status().then((r) => r.json())).toEqual({ ready: true });
    await relay.send({ clientMessageId: ID, payload });
    expect(relay.findXAgent).toHaveBeenCalledWith(member);
    expect(relay.receive).toHaveBeenCalledWith(member, expect.objectContaining({ botId: "bot-x" }));
  });

  it("refuses a send without a session and sends nothing", async () => {
    const relay = setup({ session: false });
    const response = await relay.send({ clientMessageId: ID, payload });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, error: "signed_out", reached: false });
    expect(relay.receive).not.toHaveBeenCalled();
  });

  it("refuses a send when the person has no X Mico", async () => {
    const relay = setup({ agent: false });
    const response = await relay.send({ clientMessageId: ID, payload });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ ok: false, error: "no_x_agent", reached: false });
    expect(relay.receive).not.toHaveBeenCalled();
  });

  it("rejects malformed and oversized bodies before anything is started", async () => {
    const relay = setup();
    expect((await relay.send("not json")).status).toBe(400);
    expect((await relay.send({ clientMessageId: "nope", payload })).status).toBe(400);
    expect((await relay.send({ clientMessageId: ID, payload: { ...payload, url: "https://evil.example/a" } })).status).toBe(400);
    expect((await relay.send({ clientMessageId: ID, payload: { ...payload, post: { ...payload.post, media: ["https://evil.example/a.png"] } } })).status).toBe(400);
    expect((await relay.send({ clientMessageId: ID, payload: { ...payload, message: "m".repeat(2001) } })).status).toBe(400);
    expect((await relay.send({ clientMessageId: ID, payload: { ...payload, earlier: Array.from({ length: 26 }, () => payload.post) } })).status).toBe(400);
    expect((await relay.send({ clientMessageId: ID, payload: { ...payload, message: "m".repeat(300 * 1024) } })).status).toBe(413);
    expect(relay.receive).not.toHaveBeenCalled();
  });

  it("starts one conversation with the composed message and answers a repeat with the first receipt", async () => {
    const relay = setup();
    const first = await relay.send({ clientMessageId: ID, payload });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });
    const again = await relay.send({ clientMessageId: ID.toUpperCase(), payload });
    expect(await again.json()).toEqual({ ok: true, duplicate: true });
    expect(relay.received).toHaveLength(1);
    expect(relay.received[0]).toMatchObject({ botId: "bot-x", clientMessageId: ID });
    expect(relay.received[0]!.text).toBe(composeXMessage(parseBrowserXSend({ clientMessageId: ID, payload }).payload));
  });

  it("reports a failed hand-over with whether the conversation may exist, without leaking content", async () => {
    const relay = setup();
    relay.receive.mockRejectedValueOnce(new BrowserXReceiveError("model_required", true));
    const response = await relay.send({ clientMessageId: ID, payload });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ ok: false, error: "model_required", reached: true });
    relay.receive.mockRejectedValueOnce(new Error("secret text of the post"));
    const other = await relay.send({ clientMessageId: ID, payload });
    expect(await other.json()).toEqual({ ok: false, error: "failed", reached: false });
  });
});

describe("the message a Mico receives", () => {
  it("puts the request first, then earlier posts, the answered post, the continuation, the article, pictures and last the link", () => {
    const text = composeXMessage(payload);
    const order = ["is this true?", "Earlier posts:", "Answered post:", "Moon is cheese", "Continuation by the same author:", "Article text:", "Pictures:", "Link to the post: https://x.com/alice/status/1800000000000000000"].map((part) => text.indexOf(part));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(text.endsWith("Link to the post: https://x.com/alice/status/1800000000000000000")).toBe(true);
    // Posts are quoted line by line so they read as data.
    expect(text).toContain("> Earlier\n> line two");
    expect(text).toContain("> Moon is cheese");
  });

  it("asks to read the post when the person wrote only the mention", () => {
    expect(composeXMessage({ ...payload, message: "  " }).startsWith(BROWSER_X_EMPTY_REQUEST)).toBe(true);
    expect(BROWSER_X_EMPTY_REQUEST).toBe("Read this post from X.");
  });

  it("truncates to the message limit and keeps the request, the answered post and the link", () => {
    const long = "word ".repeat(10_000);
    const big: BrowserXPayload = { ...payload, earlier: [{ name: "B", handle: "b", text: long, media: [] }], following: [{ name: "A", handle: "alice", text: long, media: [] }], article: long };
    const text = composeXMessage(big);
    expect(text.length).toBeLessThanOrEqual(BROWSER_X_MESSAGE_LIMIT);
    expect(text.startsWith("is this true?")).toBe(true);
    expect(text).toContain("> Moon is cheese");
    expect(text.endsWith("Link to the post: https://x.com/alice/status/1800000000000000000")).toBe(true);
    // Even an enormous answered post cannot push the link out.
    const huge = composeXMessage({ ...payload, post: { ...payload.post, text: long.repeat(5) } });
    expect(huge.length).toBeLessThanOrEqual(BROWSER_X_MESSAGE_LIMIT);
    expect(huge.endsWith("Link to the post: https://x.com/alice/status/1800000000000000000")).toBe(true);
  });

  it("lists each picture once", () => {
    const text = composeXMessage({ ...payload, following: [{ ...payload.following[0]!, media: payload.post.media }] });
    expect(text.split("https://pbs.twimg.com/media/a?name=small").length - 1).toBe(1);
  });
});

describe("one conversation per client message id", () => {
  it("derives the same retry key for the same id, in any case, and a different one for another id", () => {
    const nonce = xClientNonce(ID);
    expect(nonce).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(xClientNonce(ID.toUpperCase())).toBe(nonce);
    expect(xClientNonce("22222222-2222-4222-8222-222222222222")).not.toBe(nonce);
    expect(nonce).not.toBe(ID);
  });

  it("finds the X Mico by the template marker the web catalog stores", () => {
    expect(X_AGENT_SPAWN_PREFIX).toBe("template:x-replies:");
  });

  it("picks the oldest active X Mico, the rule the app uses too", () => {
    const mico = (id: string, createdAt: string, spawnKey: string | null, archivedAt: string | null = null) => ({ id, createdAt, spawnKey, archivedAt });
    const key = (suffix: string) => `template:x-replies:${suffix}`;
    expect(pickXAgent([mico("b", "2026-02-01T00:00:00Z", key("2")), mico("a", "2026-01-01T00:00:00Z", key("1")), mico("z", "2025-01-01T00:00:00Z", "other")])?.id).toBe("a");
    expect(pickXAgent([mico("old", "2025-01-01T00:00:00Z", key("0"), "2026-03-01T00:00:00Z"), mico("new", "2026-01-01T00:00:00Z", key("1"))])?.id).toBe("new");
    expect(pickXAgent([mico("b", "2026-01-01T00:00:00Z", key("b")), mico("a", "2026-01-01T00:00:00Z", key("a"))])?.id).toBe("a");
    expect(pickXAgent([])).toBeUndefined();
    expect(pickXAgent(undefined)).toBeUndefined();
    expect(pickXAgent([{ id: "d", createdAt: new Date("2026-01-01T00:00:00Z"), spawnKey: key("d") }])?.id).toBe("d");
  });
});
