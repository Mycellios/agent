import { createHmac, generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import {
  generateDirectKeyPair,
  verifyDirectTicket,
} from "../../../packages/contracts/src/direct-channel/crypto.js";
import { mountDirectChannel } from "./direct-channel.js";
import { directChannelEnv, turnCredentials } from "./direct-channel-signaling.js";

const signingKey = generateKeyPairSync("ed25519")
  .privateKey.export({ format: "der", type: "pkcs8" })
  .toString("base64");
const ENV = {
  MYCELLIOS_DIRECT_CHANNEL: "true",
  MYCELLIOS_DIRECT_CHANNEL_SIGNING_KEY: signingKey,
  MYCELLIOS_DIRECT_CHANNEL_STUN_URLS: "stun:stun.example.invalid:3478",
  MYCELLIOS_DIRECT_CHANNEL_TURN_URLS:
    "turn:turn.example.invalid:3478?transport=udp,turns:turn.example.invalid:5349",
  MYCELLIOS_DIRECT_CHANNEL_TURN_SECRET: "test-turn-secret",
};

let stop = () => {};
afterEach(() => stop());

function fixture(env: Record<string, string | undefined> = ENV) {
  const app = new Hono();
  const mounted = mountDirectChannel(app, {
    ...directChannelEnv(env),
    authenticate: async (request) => {
      const user = request.headers.get("x-test-user");
      return user
        ? {
            actor: {
              userId: user,
              spaceId: `${user}-space`,
              email: `${user}@example.invalid`,
              isDeploymentOwner: false,
            } as never,
            sessionId: `${user}-session`,
          }
        : null;
    },
    sameSite: (request) => request.headers.get("sec-fetch-site") !== "cross-site",
  });
  stop = mounted;
  const browser = (
    user: string,
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(`/api/direct-channel/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        "x-test-user": user,
        "x-mycellios-direct": "1",
        "content-type": "application/json",
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const pc = (user: string, action: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/direct-channel/pc/${action}`, {
      method: "POST",
      headers: {
        "x-test-user": user,
        "x-mycellios-desktop": "1",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify(body),
    });
  return { app, hub: mounted.hub, browser, pc };
}

async function registered(f: ReturnType<typeof fixture>, user = "alice", deviceId = "pc-1") {
  const key = await generateDirectKeyPair();
  const response = await f.pc(user, "register", {
    deviceId,
    publicKey: key.publicId,
    caps: { rpc: 1, events: 1, files: 1 },
  });
  expect(response.status).toBe(200);
  return {
    key,
    registration: (await response.json()) as {
      ticketKeys: { kid: string; publicKey: string }[];
      iceServers: unknown[];
      accountId: string;
    },
  };
}

async function ticketFor(
  f: ReturnType<typeof fixture>,
  user = "alice",
  extra: Record<string, unknown> = {},
) {
  const client = await generateDirectKeyPair();
  const response = await f.browser(user, "ticket", {
    clientKey: client.publicId,
    deviceId: "phone-1",
    ...extra,
  });
  return {
    client,
    response,
    body: (await response.json()) as {
      ticket: string;
      session: string;
      pcId: string;
      pcKey: string;
      iceServers: { urls: string[]; username?: string }[];
      code?: string;
    },
  };
}

describe("direct channel signaling routes", () => {
  it("stays unavailable without the flag or the ticket key", async () => {
    for (const env of [
      {},
      { MYCELLIOS_DIRECT_CHANNEL: "true" },
      { ...ENV, MYCELLIOS_DIRECT_CHANNEL: "false" },
    ]) {
      const f = fixture(env);
      expect((await f.browser("alice", "config")).status).toBe(404);
      expect(
        (await f.pc("alice", "register", { deviceId: "pc-1", publicKey: "A".repeat(43) })).status,
      ).toBe(404);
      stop();
    }
  });

  it("requires the direct header, a same-site request and a session on browser routes", async () => {
    const f = fixture();
    expect(
      (await f.app.request("/api/direct-channel/config", { headers: { "x-test-user": "alice" } }))
        .status,
    ).toBe(403);
    expect(
      (await f.browser("alice", "config", undefined, { "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    expect(
      (
        await f.app.request("/api/direct-channel/config", {
          headers: { "x-mycellios-direct": "1" },
        })
      ).status,
    ).toBe(401);
    expect((await f.browser("alice", "config")).status).toBe(200);
  });

  it("accepts PC routes only from native Desktop requests", async () => {
    const f = fixture();
    const body = { deviceId: "pc-1", publicKey: "A".repeat(43) };
    expect(
      (await f.pc("alice", "register", body, { origin: "https://evil.example.invalid" })).status,
    ).toBe(403);
    expect(
      (
        await f.app.request("/api/direct-channel/pc/register", {
          method: "POST",
          headers: { "x-test-user": "alice" },
          body: JSON.stringify(body),
        })
      ).status,
    ).toBe(403);
  });

  it("issues a ticket the PC verifies and relays an offer and an answer without keeping them", async () => {
    const f = fixture();
    const { key, registration } = await registered(f);
    expect(registration.accountId).toBe("alice");
    const config = await (await f.browser("alice", "config")).json();
    expect(config).toMatchObject({ enabled: true, pcs: [{ pcId: "pc-1" }] });
    const { client, body } = await ticketFor(f);
    expect(body.pcKey).toBe(key.publicId);
    const keys = new Map(registration.ticketKeys.map((k) => [k.kid, k.publicKey]));
    const verified = await verifyDirectTicket(body.ticket, keys, Date.now());
    expect(verified).toMatchObject({
      claims: { sub: "alice", pc: "pc-1", pck: key.publicId, ck: client.publicId, role: "owner" },
    });
    // TURN credentials are time-limited and never the shared secret.
    const turn = body.iceServers.find((server) =>
      server.urls.some((url) => url.startsWith("turn")),
    );
    expect(turn?.username).toMatch(/^\d+:[a-f0-9]{16}$/);
    expect(JSON.stringify(body)).not.toContain("test-turn-secret");

    expect(
      (
        await f.browser("alice", "signal", {
          ticket: body.ticket,
          kind: "offer",
          payload: "v=0 offer",
        })
      ).status,
    ).toBe(200);
    const polled = await (await f.pc("alice", "poll", { deviceId: "pc-1" })).json();
    expect(polled).toEqual({
      signals: [{ session: body.session, kind: "offer", payload: "v=0 offer" }],
    });
    expect(
      (
        await f.pc("alice", "signal", {
          deviceId: "pc-1",
          session: body.session,
          kind: "answer",
          payload: "v=0 answer",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.pc("alice", "signal", {
          deviceId: "pc-1",
          session: body.session,
          kind: "candidate",
          payload: "candidate:1",
        })
      ).status,
    ).toBe(200);
    expect(await (await f.browser("alice", "poll", { ticket: body.ticket })).json()).toEqual({
      signals: [
        { session: body.session, kind: "answer", payload: "v=0 answer" },
        { session: body.session, kind: "candidate", payload: "candidate:1" },
      ],
    });
    expect(f.hub.stats().queued).toBe(0);
    expect((await f.browser("alice", "signal", { ticket: body.ticket, kind: "bye" })).status).toBe(
      200,
    );
    expect(f.hub.stats().sessions).toBe(0);
    expect(
      (
        await f.browser("alice", "signal", {
          ticket: body.ticket,
          kind: "candidate",
          payload: "late",
        })
      ).status,
    ).toBe(404);
  });

  it("isolates accounts, PCs and sessions", async () => {
    const f = fixture();
    await registered(f, "alice", "pc-1");
    await registered(f, "bob", "pc-b");
    // Bob cannot get a ticket for Alice's PC, nor use Alice's ticket.
    expect((await ticketFor(f, "bob", { pcId: "pc-1" })).response.status).toBe(404);
    const alice = await ticketFor(f, "alice");
    expect(
      (await f.browser("bob", "signal", { ticket: alice.body.ticket, kind: "offer", payload: "x" }))
        .status,
    ).toBe(403);
    expect((await f.browser("bob", "poll", { ticket: alice.body.ticket })).status).toBe(403);
    // Bob's PC cannot answer into Alice's session, and polls only its own queue.
    expect(
      (
        await f.browser("alice", "signal", {
          ticket: alice.body.ticket,
          kind: "offer",
          payload: "for-alice",
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await f.pc("bob", "signal", {
          deviceId: "pc-b",
          session: alice.body.session,
          kind: "answer",
          payload: "x",
        })
      ).status,
    ).toBe(404);
    expect(await (await f.pc("bob", "poll", { deviceId: "pc-b" })).json()).toEqual({ signals: [] });
    // A second session of Alice never sees the first one's answers.
    const second = await ticketFor(f, "alice");
    expect(
      (
        await f.pc("alice", "signal", {
          deviceId: "pc-1",
          session: alice.body.session,
          kind: "answer",
          payload: "first",
        })
      ).status,
    ).toBe(200);
    expect(await (await f.browser("alice", "poll", { ticket: second.body.ticket })).json()).toEqual(
      { signals: [] },
    );
    // Another PC of the same account cannot answer for pc-1's session.
    await registered(f, "alice", "pc-2");
    expect(
      (
        await f.pc("alice", "signal", {
          deviceId: "pc-2",
          session: alice.body.session,
          kind: "answer",
          payload: "x",
        })
      ).status,
    ).toBe(404);
  });

  it("asks which PC when several are online and refuses offline ones", async () => {
    const f = fixture();
    expect((await ticketFor(f)).body.code).toBe("pc_unreachable");
    await registered(f, "alice", "pc-1");
    await registered(f, "alice", "pc-2");
    expect((await ticketFor(f)).body.code).toBe("pc_ambiguous");
    expect((await ticketFor(f, "alice", { pcId: "pc-2" })).body.pcId).toBe("pc-2");
    await f.pc("alice", "leave", { deviceId: "pc-2" });
    expect((await ticketFor(f, "alice", { pcId: "pc-2" })).response.status).toBe(404);
  });

  it("bounds open sessions per account and payload sizes", async () => {
    const f = fixture();
    await registered(f);
    for (let i = 0; i < 4; i++) expect((await ticketFor(f)).response.status).toBe(200);
    expect((await ticketFor(f)).response.status).toBe(429);
    expect((await ticketFor(f, "alice", { reauth: true })).response.status).toBe(200);
    const big = await f.browser("alice", "signal", {
      ticket: "x",
      kind: "offer",
      payload: "x".repeat(20_000),
    });
    expect(big.status).toBe(400);
  });
});

it("derives TURN REST credentials from the shared secret", () => {
  const { username, credential } = turnCredentials("secret", "alice", 1_700_000_000_000, 600);
  expect(username.startsWith("1700000600:")).toBe(true);
  expect(username).not.toContain("alice");
  expect(credential).toBe(createHmac("sha1", "secret").update(username).digest("base64"));
});
