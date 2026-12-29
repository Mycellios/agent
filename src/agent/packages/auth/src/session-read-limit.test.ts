import { afterEach, expect, it, vi } from "vitest";
import { sessionReadRule, withSessionReadLimit } from "./session-read-limit.js";

const request = new Request("https://example.test/agent/api/auth/get-session");
const rule = { max: 2, window: 10 };
const now = 20_000n;
const full = { count: 2, lastRequest: now, sessionHits: [now - 5_000n, now] };

function fixture() {
  vi.spyOn(Date, "now").mockReturnValue(Number(now));
  const findUnique = vi.fn().mockResolvedValue(null);
  const update = vi.fn();
  const upsert = vi.fn().mockResolvedValue(full);
  const deleteMany = vi.fn();
  const transaction = vi.fn(async (run) => run({ rateLimit: { update, upsert } }));
  const prisma = { rateLimit: { findUnique, deleteMany }, $transaction: transaction };
  const log = vi.fn();
  const consume = sessionReadRule(prisma as never, { ipAddressHeaders: [] }, { log });
  const handle = withSessionReadLimit(async (req) => {
    await consume(req, rule);
    return new Response(null, { status: 200 });
  });
  return { handle, findUnique, transaction, upsert, update, deleteMany, log };
}

afterEach(() => {
  vi.restoreAllMocks();
});

it("rejects a full window without acquiring a write lock", async () => {
  const db = fixture();
  db.findUnique.mockResolvedValue(full);
  const response = await db.handle(request);
  expect(response.status).toBe(429);
  expect(response.headers.get("Retry-After")).toBe("5");
  expect(db.transaction).not.toHaveBeenCalled();
});

it("rechecks inside the transaction if another server took the last slot", async () => {
  const db = fixture();
  expect((await db.handle(request)).status).toBe(429);
  expect(db.transaction).toHaveBeenCalledOnce();
  expect(db.update).not.toHaveBeenCalled();
});

it("keeps a committed admission if expired row cleanup fails", async () => {
  const db = fixture();
  db.upsert.mockResolvedValue({ count: 1, lastRequest: 1n, sessionHits: [1n] });
  db.deleteMany.mockRejectedValue(new Error("isolated cleanup failure"));
  expect((await db.handle(request)).status).toBe(200);
  expect(db.update).toHaveBeenCalledOnce();
  expect(db.log).toHaveBeenCalledOnce();
});

it("never grants a read when the counter write fails", async () => {
  const db = fixture();
  db.upsert.mockResolvedValue({ count: 2, lastRequest: now, sessionHits: [0n, now] });
  db.update.mockRejectedValue(new Error("write failed"));
  await expect(db.handle(request)).rejects.toThrow("write failed");
  expect(db.deleteMany).not.toHaveBeenCalled();
});
