import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopRelayClient } from "./desktop-relay.js";

// specs/desktop-relay-resume/spec.md: a resumable agent run keeps its local loop through a relay
// outage for the grace; other work stops at the stall limit, as before.
const identity = { userId: "owner", spaceId: "space", connectionId: "session" };
const deviceId = "11111111-1111-4111-8111-111111111111";
const cleanups: Array<() => unknown> = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function outage(resumable: boolean, relay: () => { boot: string; listed: boolean } = () => ({ boot: "relay-1", listed: true })) {
  // The native host holds the run open; a closed request means the PC stopped it.
  let stopped = false;
  const host = createServer((request, response) => {
    request.resume();
    response.writeHead(200, { "content-type": "application/x-ndjson" });
    response.on("close", () => { if (!response.writableEnded) stopped = true; });
  });
  await new Promise<void>(resolve => host.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>(done => { host.closeAllConnections(); host.close(() => done()); }));
  let now = 1_000_000, down = false, polls = 0, delivered = false;
  const registrations: Array<Record<string, unknown>> = [];
  const operation = { id: "22222222-2222-4222-8222-222222222222", request: { method: "agentRun", botId: "mico", runId: "run",
    sessionId: "33333333-3333-4333-8333-333333333333", request: {}, ...(resumable ? { resumable: 1 } : {}) } };
  const client = new DesktopRelayClient({
    base: "https://example.test", localUrl: `http://127.0.0.1:${(host.address() as AddressInfo).port}`, localToken: "t".repeat(64),
    revoked: vi.fn(), agentExecution: 1, deviceId, now: () => now,
    fetch: async (url, init) => {
      const action = url.split("/").at(-1);
      const payload = JSON.parse(String(init?.body ?? "{}"));
      if (action === "identity") return Response.json(identity);
      if (action === "channel") return new Response(null, { status: 404 });
      if (action !== "account") return Response.json({ ok: true });
      if (down) return new Response("Bad gateway", { status: 502 });
      registrations.push(payload);
      polls += 1;
      if (payload.wait) await new Promise(resolve => setTimeout(resolve, 10));
      const binding = { deviceId, botId: "mico", generation: payload.generation };
      const operations = delivered ? [] : [{ ...operation, binding }];
      delivered = true;
      const answer = operations.length ? { boot: "relay-1", listed: true } : relay();
      return Response.json({ identity, bindings: [binding], operations, active: answer.listed ? [operation.id] : [], ownership: 1, agentResume: 1, boot: answer.boot });
    },
  });
  cleanups.push(() => client.stop());
  await client.registerAccount(identity);
  await vi.waitFor(() => expect(client.busy()).toBe(true));
  await vi.waitFor(() => expect(registrations.some(value => value.agentResume === 1)).toBe(true));
  return {
    isStopped: () => stopped, client, registrations,
    /** The relay stops answering; the PC's clock moves on by this long. */
    async lose(ms: number) { down = true; await new Promise(resolve => setTimeout(resolve, 100)); now += ms; },
    advance(ms: number) { now += ms; },
  };
}

it("offers to resend only after the server says it keeps resumable runs", async () => {
  const pc = await outage(true);
  expect(pc.registrations[0]).not.toHaveProperty("agentResume");
  expect(pc.registrations.at(-1)).toMatchObject({ agentResume: 1 });
});

it("keeps a resumable run through a relay outage longer than the stall, for the grace", async () => {
  const pc = await outage(true);
  await pc.lose(100_000);
  await new Promise(resolve => setTimeout(resolve, 600));
  expect(pc.isStopped()).toBe(false);
  expect(pc.client.busy()).toBe(true);
  // Past the stall and the grace together, it stops as before.
  pc.advance(120_000);
  await vi.waitFor(() => expect(pc.isStopped()).toBe(true), { timeout: 10_000 });
});

it("still stops other work at the stall limit", async () => {
  const pc = await outage(false);
  await pc.lose(100_000);
  await vi.waitFor(() => expect(pc.isStopped()).toBe(true), { timeout: 10_000 });
});

it("keeps a resumable run a restarted relay has not listed yet", async () => {
  // A new relay process answers: the run is not listed until its worker reattaches.
  let restarted = false;
  const pc = await outage(true, () => restarted ? { boot: "relay-2", listed: false } : { boot: "relay-1", listed: true });
  restarted = true;
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(pc.isStopped()).toBe(false);
  // Once the grace has passed without the run coming back, it stops.
  pc.advance(121_000);
  await vi.waitFor(() => expect(pc.isStopped()).toBe(true), { timeout: 20_000 });
});

it("stops a resumable run at once when the relay that delivered it no longer lists it", async () => {
  let dropped = false;
  const pc = await outage(true, () => ({ boot: "relay-1", listed: !dropped }));
  dropped = true;
  await vi.waitFor(() => expect(pc.isStopped()).toBe(true), { timeout: 10_000 });
});
