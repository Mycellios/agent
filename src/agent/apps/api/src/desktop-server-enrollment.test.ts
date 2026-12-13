import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { desktopDeviceKey, desktopRelayKey, signDesktopRelay } from "../../../packages/adapters/src/desktop-relay.js";
import { mountDesktopRelay } from "./desktop-relay.js";
import {
  buildServerInstallCommand,
  createDesktopServerEnrollmentService,
  hashDeviceToken,
  hashServerClaim,
  MAX_ACTIVE_CLAIMS_PER_USER,
  mountDesktopServerEnrollment,
  SERVER_CLAIM_TTL_MS,
  type ServerEnrollmentStore,
} from "./desktop-server-enrollment.js";

function createInMemoryEnrollmentStore(): ServerEnrollmentStore & {
  claims: Map<
    string,
    {
      id: string;
      userId: string;
      spaceId: string;
      claimHash: string;
      expiresAt: Date;
      redeemedAt: Date | null;
      revokedAt: Date | null;
    }
  >;
  credentials: Map<
    string,
    {
      id: string;
      userId: string;
      deviceKey: string;
      tokenHash: string;
      name: string | null;
      platform: string;
      revokedAt: Date | null;
    }
  >;
} {
  const claims = new Map<
    string,
    {
      id: string;
      userId: string;
      spaceId: string;
      claimHash: string;
      expiresAt: Date;
      redeemedAt: Date | null;
      revokedAt: Date | null;
    }
  >();
  const credentials = new Map<
    string,
    {
      id: string;
      userId: string;
      deviceKey: string;
      tokenHash: string;
      name: string | null;
      platform: string;
      revokedAt: Date | null;
    }
  >();

  return {
    claims,
    credentials,
    async createClaim({ userId, spaceId, claimHash, expiresAt, now }) {
      for (const [hash, row] of claims) {
        if (row.userId === userId && row.expiresAt.getTime() <= now.getTime()) claims.delete(hash);
      }
      const active = [...claims.values()].filter(
        (row) => row.userId === userId && !row.redeemedAt && !row.revokedAt && row.expiresAt.getTime() > now.getTime(),
      ).length;
      if (active >= MAX_ACTIVE_CLAIMS_PER_USER) return "too_many";
      claims.set(claimHash, {
        id: randomUUID(),
        userId,
        spaceId,
        claimHash,
        expiresAt,
        redeemedAt: null,
        revokedAt: null,
      });
      return "ok";
    },
    async redeemClaim({ claimHash, deviceKey, tokenHash, name, platform, now }) {
      const claim = claims.get(claimHash);
      if (!claim || claim.redeemedAt || claim.revokedAt || claim.expiresAt.getTime() <= now.getTime()) return null;
      claim.redeemedAt = now;
      const id = randomUUID();
      credentials.set(tokenHash, {
        id,
        userId: claim.userId,
        deviceKey,
        tokenHash,
        name,
        platform,
        revokedAt: null,
      });
      return { credentialId: id, userId: claim.userId, spaceId: claim.spaceId, deviceKey };
    },
    async authenticateDeviceToken({ tokenHash }) {
      const cred = credentials.get(tokenHash);
      if (!cred || cred.revokedAt) return null;
      return { id: cred.id, userId: cred.userId, deviceKey: cred.deviceKey };
    },
    async revokeCredentialById(id, now) {
      for (const cred of credentials.values()) {
        if (cred.id === id && !cred.revokedAt) {
          cred.revokedAt = now;
          return true;
        }
      }
      return false;
    },
    async revokeDeviceCredentials(userId, deviceKey, now) {
      let revoked = false;
      for (const cred of credentials.values()) {
        if (cred.userId === userId && cred.deviceKey === deviceKey && !cred.revokedAt) {
          cred.revokedAt = now;
          revoked = true;
        }
      }
      return revoked;
    },
    async activeDeviceKeys(userId) {
      const keys = new Set<string>();
      for (const cred of credentials.values()) {
        if (cred.userId === userId && !cred.revokedAt) keys.add(cred.deviceKey);
      }
      return keys;
    },
  };
}

const alice = { userId: "user-alice", spaceId: "space-alice", email: "alice@mycellios.invalid", isDeploymentOwner: false };
const bob = { userId: "user-bob", spaceId: "space-bob", email: "bob@mycellios.invalid", isDeploymentOwner: false };

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
});

function createHarness(options: { now?: () => number; webOrigin?: string; enabled?: boolean } = {}) {
  const store = createInMemoryEnrollmentStore();
  const enabled = options.enabled ?? true;
  const service = createDesktopServerEnrollmentService({
    enabled,
    webOrigin: options.webOrigin ?? "https://www.mycellios.com/agent",
    store,
    now: options.now,
    createPerMinute: 10,
    redeemPerIpPerMinute: 5,
    redeemGlobalPerMinute: 20,
  });
  const app = new Hono();
  mountDesktopServerEnrollment(app, {
    enabled,
    service,
    clientIp: (c) => c.req.header("x-test-ip") ?? "203.0.113.10",
    readInstallScript: async () => "#!/usr/bin/env bash\necho ok\n",
  });
  const users = new Map([
    [alice.userId, alice],
    [bob.userId, bob],
  ]);
  const relay = mountDesktopRelay(app, {
    enabled,
    secret: "test-relay-secret",
    authenticate: async (request) => {
      const device = await service.authenticateDeviceRequest(request);
      if (device) {
        const actor = users.get(device.userId);
        if (!actor) return null;
        return {
          actor,
          sessionId: `device-cred:${device.credentialId}`,
          deviceKey: device.deviceKey,
          credentialId: device.credentialId,
        };
      }
      if (request.headers.get("x-test-user") === "alice") return { actor: alice, sessionId: "sess-alice" };
      if (request.headers.get("x-test-user") === "bob") return { actor: bob, sessionId: "sess-bob" };
      return null;
    },
    deviceCredentials: {
      activeKeys: (userId) => service.activeDeviceKeys(userId),
      revokeDevice: (userId, deviceKey) => service.revokeDevice(userId, deviceKey),
      revokeCredential: (id) => service.revokeCredential(id),
    },
    ownsBot: async (actor, botId) =>
      (actor.userId === alice.userId && botId === "bot-alice") ||
      (actor.userId === bob.userId && botId === "bot-bob"),
    privateModel: {
      models: async () => ({ models: [] }),
      call: async () => new Response("{}"),
    },
  });
  cleanup = relay;
  return { app, service, store, relay };
}

describe("headless Linux server enrollment and device credentials", () => {
  it("stores only the claim hash, builds a stdin-only install command, and redeems exactly once", async () => {
    const { app, service, store } = createHarness();
    const issued = await service.createClaim(alice);

    expect(issued.claim).toMatch(/^mcs_claim_[A-Za-z0-9_-]{32,}$/);
    expect(issued.command).toBe(
      `{ echo MYCELLIOS_CLAIM=${issued.claim}; curl -fsSL https://www.mycellios.com/agent/api/desktop-relay/install-server.sh; } | sudo bash -s`,
    );
    // Only the hash is persisted; plaintext claim never appears in store keys or values.
    expect(store.claims.has(issued.claim)).toBe(false);
    expect(store.claims.has(hashServerClaim(issued.claim))).toBe(true);

    const deviceId = randomUUID();
    const first = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
      body: JSON.stringify({ claim: issued.claim, deviceId, deviceName: "vps-eu-01", platform: "linux" }),
    });
    expect(first.status).toBe(200);
    const body = (await first.json()) as { token: string; userId: string; deviceKey: string; name: string; platform: string };
    expect(body.token).toMatch(/^mcs_dev_[A-Za-z0-9_-]{32,}$/);
    expect(body.userId).toBe(alice.userId);
    expect(body.deviceKey).toBe(desktopDeviceKey(deviceId));
    expect(body.name).toBe("vps-eu-01");
    expect(body.platform).toBe("linux");

    // Token stored only as hash.
    expect(store.credentials.has(body.token)).toBe(false);
    expect(store.credentials.has(hashDeviceToken(body.token))).toBe(true);

    // Replay of the exact same claim must fail with uniform 401.
    const replay = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
      body: JSON.stringify({ claim: issued.claim, deviceId: randomUUID(), platform: "linux" }),
    });
    expect(replay.status).toBe(401);
    expect(await replay.json()).toEqual({ error: "Invalid or expired enrollment claim.", code: "invalid_claim" });
  });

  it("appends --server for non-default Agent origins and serves install-server.sh", async () => {
    const { app, service } = createHarness({ webOrigin: "https://agent.example.com" });
    const issued = await service.createClaim(alice);
    expect(issued.command).toBe(
      `{ echo MYCELLIOS_CLAIM=${issued.claim}; curl -fsSL https://agent.example.com/api/desktop-relay/install-server.sh; } | sudo bash -s -- --server https://agent.example.com`,
    );
    expect(
      buildServerInstallCommand({
        claim: issued.claim,
        serverUrl: "https://www.mycellios.com/agent/",
        installUrl: "https://www.mycellios.com/agent/api/desktop-relay/install-server.sh",
      }),
    ).not.toContain("--server");

    const script = await app.request("/api/desktop-relay/install-server.sh");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toContain("text/x-shellscript");
    expect(script.headers.get("cache-control")).toBe("no-store");
    expect(await script.text()).toContain("#!/usr/bin/env bash");
  });

  it("expires claims after 15 minutes and rejects browser CSRF and rate-limit abuse", async () => {
    let clock = Date.parse("2026-12-10T10:00:00.000Z");
    const { app, service } = createHarness({ now: () => clock });
    const issued = await service.createClaim(alice);

    // Reject browser origin header and missing native header.
    const withOrigin = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-mycellios-desktop": "1",
        origin: "https://evil.example",
      },
      body: JSON.stringify({ claim: issued.claim, deviceId: randomUUID() }),
    });
    expect(withOrigin.status).toBe(403);

    // Advance past 15-minute expiry -> uniform 401.
    clock += SERVER_CLAIM_TTL_MS + 1_000;
    const expired = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1", "x-test-ip": "198.51.100.2" },
      body: JSON.stringify({ claim: issued.claim, deviceId: randomUUID() }),
    });
    expect(expired.status).toBe(401);

    // Rate-limit redeem per IP (limit 5/min in harness; 1 used above, 4 more allowed, 6th returns 429).
    for (let i = 0; i < 4; i++) {
      const attempt = await app.request("/api/desktop-relay/claim/redeem", {
        method: "POST",
        headers: { "content-type": "application/json", "x-mycellios-desktop": "1", "x-test-ip": "198.51.100.2" },
        body: JSON.stringify({ claim: "mcs_claim_" + "a".repeat(43), deviceId: randomUUID() }),
      });
      expect(attempt.status).toBe(401);
    }
    const throttled = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1", "x-test-ip": "198.51.100.2" },
      body: JSON.stringify({ claim: "mcs_claim_" + "a".repeat(43), deviceId: randomUUID() }),
    });
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("retry-after")).toBe("60");
  });

  it("scopes device credentials strictly to the relay, enforces deviceKey binding, denies cross-account bots, and revokes immediately", async () => {
    const { app, service, relay } = createHarness();
    const issued = await service.createClaim(alice);
    const deviceId = randomUUID();
    const otherDeviceId = randomUUID();

    const redeem = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
      body: JSON.stringify({ claim: issued.claim, deviceId, deviceName: "prod-vps", platform: "linux" }),
    });
    const { token, deviceKey } = (await redeem.json()) as { token: string; deviceKey: string };
    const authHeaders = {
      "content-type": "application/json",
      "x-mycellios-desktop": "1",
      authorization: `Bearer ${token}`,
    };

    // Device credentials are rejected on private-model (Credits endpoint).
    const privateModel = await app.request("/api/desktop-relay/private-model", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ op: "models" }),
    });
    expect(privateModel.status).toBe(401);

    // Identity works for the owning account.
    const identityRes = await app.request("/api/desktop-relay/identity", {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    expect(identityRes.status).toBe(200);
    const identity = (await identityRes.json()) as { userId: string; spaceId: string; connectionId: string };
    expect(identity.userId).toBe(alice.userId);
    expect(identity.spaceId).toBe(alice.spaceId);

    // Mismatched deviceId is rejected with 403 (prevents impersonating another PC).
    const wrongDevice = await app.request("/api/desktop-relay/account", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        deviceId: otherDeviceId,
        generation: randomUUID(),
        identity,
        agentExecution: 1,
      }),
    });
    expect(wrongDevice.status).toBe(403);

    // Registering with the bound deviceId succeeds and brings the server online.
    const regRes = await app.request("/api/desktop-relay/account", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        deviceId,
        generation: randomUUID(),
        identity,
        agentExecution: 1,
        deviceName: "prod-vps",
        platform: "linux",
      }),
    });
    expect(regRes.status).toBe(200);

    // Cross-account bot bind is denied (404).
    const crossBind = await app.request("/api/desktop-relay/bind", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ deviceId, botId: "bot-bob", generation: randomUUID() }),
    });
    expect(crossBind.status).toBe(404);

    // Device shows up in Alice's Devices list as online and revocable, never in Bob's.
    const aliceDevices = await relay.homes.devices(alice);
    expect(aliceDevices.devices).toEqual([
      expect.objectContaining({
        deviceKey,
        name: "prod-vps",
        platform: "linux",
        state: "online",
        revocable: true,
      }),
    ]);
    expect((await relay.homes.devices(bob)).devices).toEqual([]);

    // Probe confirms Alice's agent device is available.
    const probe = async (scope: { userId: string; spaceId: string }, botId: string) => {
      const body = JSON.stringify({
        probe: botId,
        agentExecution: 1,
        scope: { userId: scope.userId, spaceId: scope.spaceId },
        nonce: randomUUID(),
      });
      const time = String(Date.now());
      return app.request("/api/desktop-relay/internal", {
        method: "POST",
        headers: {
          "x-desktop-time": time,
          "x-desktop-signature": signDesktopRelay(desktopRelayKey("test-relay-secret"), time, body),
        },
        body,
      });
    };
    expect(await (await probe(alice, "bot-alice")).json()).toMatchObject({ available: true });

    // Bob cannot revoke Alice's device.
    expect(await relay.homes.revokeDevice(bob, deviceKey)).toEqual({ ok: true, revoked: false });
    expect(await (await probe(alice, "bot-alice")).json()).toMatchObject({ available: true });

    // Alice revokes the device -> immediately offline and token rejected with 401.
    expect(await relay.homes.revokeDevice(alice, deviceKey)).toEqual({ ok: true, revoked: true });
    expect(await (await probe(alice, "bot-alice")).json()).toMatchObject({ available: false });

    const afterRevoke = await app.request("/api/desktop-relay/identity", {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    expect(afterRevoke.status).toBe(401);
  });

  it("revokes the database credential when a headless server calls /api/desktop-relay/revoke (logout)", async () => {
    const { app, service } = createHarness();
    const issued = await service.createClaim(alice);
    const deviceId = randomUUID();
    const redeem = await app.request("/api/desktop-relay/claim/redeem", {
      method: "POST",
      headers: { "content-type": "application/json", "x-mycellios-desktop": "1" },
      body: JSON.stringify({ claim: issued.claim, deviceId }),
    });
    const { token } = (await redeem.json()) as { token: string };
    const authHeaders = {
      "content-type": "application/json",
      "x-mycellios-desktop": "1",
      authorization: `Bearer ${token}`,
    };

    const logoutRes = await app.request("/api/desktop-relay/revoke", {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ deviceId }),
    });
    expect(logoutRes.status).toBe(200);

    const retry = await app.request("/api/desktop-relay/identity", {
      method: "POST",
      headers: authHeaders,
      body: "{}",
    });
    expect(retry.status).toBe(401);
  });
});
