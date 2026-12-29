import { randomUUID } from "node:crypto";
import { createDb, runAsSystem } from "@mycellios/db";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { type Auth, CLIENT_IP_HEADER, createAuth } from "./index.js";

const url = process.env.VERIFY_DATABASE === "1" && process.env.DATABASE_URL;
const webOrigin = "https://example.test";
const baseURL = webOrigin + "/agent/api/auth";
const address = "192.0.2.72";
const other = "192.0.2.73";
const key = address + "|/get-session";
const otherKey = other + "|/get-session";
const signInKey = address + "|/sign-in/qa-password";

describe.skipIf(!url)("shared session read limit (isolated PostgreSQL)", () => {
  const clients: ReturnType<typeof createDb>[] = [];
  const servers: Auth[] = [];
  const start = Date.now();
  let now = start;

  beforeAll(() => {
    const secret = randomUUID();
    for (let index = 0; index < 2; index++) {
      const client = createDb(url as string);
      clients.push(client);
      servers.push(
        createAuth(client.prisma, {
          secret,
          baseURL,
          webOrigin,
          signupsEnabled: "false",
          signupAllowlist: undefined,
          rateLimit: true,
        }),
      );
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await clients[0]!.prisma.rateLimit.deleteMany({
      where: { key: { in: [key, otherKey, signInKey] } },
    });
  });

  afterAll(async () => {
    for (const server of servers) server.disposeOidcDiscovery();
    for (const client of clients) {
      await client.prisma.$disconnect();
      await client.pool.end();
    }
  });

  function read(index = 0, ip = address) {
    const server = servers[index]!;
    const request = new Request(baseURL + "/get-session", { headers: { [CLIENT_IP_HEADER]: ip } });
    return runAsSystem("test session limit", () =>
      index ? server.fetch(request) : server.handler(request),
    );
  }

  function row() {
    return clients[0]!.prisma.rateLimit.findUniqueOrThrow({ where: { key } });
  }

  it("allows a steady stream without an idle gap and retains only the last ten seconds", async () => {
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (let i = 0; i < 101; i++) {
      now = start + i * 4_000;
      const response = await read(i % 2);
      expect(response.status).toBe(200);
      expect(await response.json()).toBeNull();
    }
    expect(await row()).toMatchObject({
      count: 3,
      sessionHits: [BigInt(now - 8_000), BigInt(now - 4_000), BigInt(now)],
    });
  });

  it("shares the last slot across servers and expires just the oldest hit at the boundary", async () => {
    now = start;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    expect((await read()).status).toBe(200);
    now += 4_000;
    for (let i = 0; i < 98; i++) expect((await read(i % 2)).status).toBe(200);
    const burst = await Promise.all(Array.from({ length: 8 }, (_, i) => read(i % 2)));
    expect(burst.filter((response) => response.status === 200)).toHaveLength(1);
    const rejected = burst.filter((response) => response.status === 429);
    expect(rejected).toHaveLength(7);
    for (const response of rejected) expect(response.headers.get("X-Retry-After")).toBe("6");
    expect((await read(1, other)).status).toBe(200);
    now = start + 9_999;
    expect((await read(1)).headers.get("Retry-After")).toBe("1");
    expect(await row()).toMatchObject({ lastRequest: BigInt(start + 4_000), count: 100 });
    now++;
    expect((await read(1)).status).toBe(200);
    expect((await read()).status).toBe(429);
    expect((await row()).sessionHits).toHaveLength(100);
  });

  it("honors legacy counts on handoff and leaves credential budgets untouched", async () => {
    now = start;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const db = clients[0]!.prisma;
    await db.rateLimit.createMany({
      data: [
        { id: randomUUID(), key, count: 99, lastRequest: BigInt(start) },
        { id: randomUUID(), key: signInKey, count: 6, lastRequest: BigInt(start) },
      ],
    });
    expect((await read()).status).toBe(200);
    expect((await read()).status).toBe(429);
    // An older instance updates only count and lastRequest, even after migration.
    await db.rateLimit.update({ where: { key }, data: { lastRequest: BigInt(start + 2_000) } });
    now += 10_000;
    expect((await read()).status).toBe(429);
    now += 2_000;
    expect((await read()).status).toBe(200);
    expect(await row()).toMatchObject({ count: 1, sessionHits: [BigInt(now)] });
    expect(await db.rateLimit.findUnique({ where: { key: signInKey } })).toMatchObject({
      count: 6,
    });
  });

  it("serializes new buckets and charges session renewal to the same window", async () => {
    now = start;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const batch = await Promise.all(Array.from({ length: 8 }, (_, i) => read(i % 2)));
    expect(batch.every((response) => response.status === 200)).toBe(true);
    expect(await row()).toMatchObject({ count: 8, sessionHits: Array(8).fill(BigInt(start)) });
    const db = clients[0]!.prisma;
    await db.rateLimit.update({
      where: { key },
      data: { count: 100, sessionHits: Array(100).fill(BigInt(start)) },
    });
    const request = new Request(baseURL + "/get-session", {
      method: "POST",
      headers: {
        [CLIENT_IP_HEADER]: address,
        origin: webOrigin,
        "Content-Type": "application/json",
      },
      body: "{}",
    });
    const response = await runAsSystem("test session limit", () => servers[1]!.handler(request));
    expect(response.status).toBe(429);
    expect(response.headers.get("X-Retry-After")).toBe("10");
  });
});
