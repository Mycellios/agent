import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  access: { role: "interact", identified: true } as { role: string; identified: boolean },
  minimum: "" as string,
  capability: "" as string,
}));
vi.mock("@mycellios/db", async (original) => ({
  ...(await original<typeof import("@mycellios/db")>()),
  resolveHostedWebAccess: async () => ({ site: { liveRevisionId: "r1" }, access: { role: "interact", identified: true } }),
}));
vi.mock("./data.js", async (original) => ({
  ...(await original<typeof import("./data.js")>()),
  requireAppCapability: async (_db: unknown, _actor: unknown, _target: unknown, capability: string, minimum: string) => {
    state.capability = capability;
    state.minimum = minimum;
    return { access: state.access, bundle: { capabilities: ["video"] } };
  },
}));

const { hostedWebVideoEnabled, hostedWebVideoService } = await import("./video.js");
const { hostedWebDataService } = await import("./data.js");
const { demoVideoGateway } = await import("../demo-video-gateway.js");
const { HOSTED_WEB_VIDEO_LIMITS, HostedWebVideoStart } = await import("@mycellios/contracts");

const viewer = { userId: "viewer", spaceId: "space-1", email: "v@test.invalid", isDeploymentOwner: false } as never;
const caller = { actor: viewer, headers: new Headers() };
const target = { id: "00000000-0000-4000-8000-000000000001", preview: false };
const screenplay = JSON.stringify({ url: "https://example.com/", title: "Example", scenes: [{ url: "/pricing", caption: "Plans" }] });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

type Row = { id: string; key: string; siteId: string; userId: string; spaceId: string; preview: boolean; value: unknown; bytes: number };
function fakeDb() {
  const rows: Row[] = [];
  const match = (row: Row, where: Record<string, unknown>) =>
    Object.entries(where).every(([field, expected]) =>
      field === "key" && expected && typeof expected === "object" && "startsWith" in expected
        ? row.key.startsWith((expected as { startsWith: string }).startsWith)
        : (row as Record<string, unknown>)[field] === expected,
    );
  const hostedWebData = {
    findFirst: async ({ where }: { where: Record<string, unknown> }) => rows.find((row) => match(row, where)) ?? null,
    findMany: async ({ where }: { where: Record<string, unknown> }) => rows.filter((row) => match(row, where)),
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      for (const row of rows.filter((candidate) => match(candidate, where))) rows.splice(rows.indexOf(row), 1);
    },
    create: async ({ data }: { data: Row }) => {
      rows.push(data);
    },
    aggregate: async () => ({ _count: { _all: rows.length }, _sum: { bytes: 0 } }),
  };
  const db = {
    hostedWebData,
    spaceMember: { findUnique: async () => ({ spaceId: "space-1", userId: "viewer" }) },
    $queryRaw: async () => [{ bundle: { capabilities: ["video", "storage"] } }],
    transactions: 0,
    tail: Promise.resolve() as Promise<unknown>,
    // One transaction at a time, like the advisory lock the real one takes.
    $transaction: (work: (tx: unknown) => Promise<unknown>) => {
      db.transactions++;
      const run = db.tail.then(() => work(db));
      db.tail = run.catch(() => undefined);
      return run;
    },
  };
  return { db: db as never, rows, raw: db };
}

/** A recorder whose answers the test scripts; every call is kept in order. */
function recorder(rows: unknown[]) {
  const calls: Array<{ action: string; payload?: unknown; key?: string; saved?: number }> = [];
  const answers = new Map<string, Array<unknown>>();
  const script = (action: string, ...replies: unknown[]) => answers.set(action, replies);
  const call = demoVideoGateway({
    token: async (userId) => (userId === "viewer" ? "viewer-key" : null),
    fetch: (async (url: string, init: RequestInit) => {
      const action = String(url).split("/").at(-1)!;
      calls.push({ action, payload: init.body ? JSON.parse(String(init.body)) : undefined, key: (init.headers as Record<string, string>)["idempotency-key"], saved: rows.length });
      const queue = answers.get(action) ?? [];
      const next = queue.length > 1 ? queue.shift() : queue[0];
      if (next instanceof Response) return next;
      if (next instanceof Error) throw next;
      return Response.json(next ?? { status: "ok" });
    }) as never,
  });
  return { call, calls, script };
}
const QUOTE = { maximumMicrounits: 520_000, expiresAt: 1_000_000 + 60_000, token: "signed", serviceFeeBasisPoints: 400 };

function setup(over: { available?: boolean } = {}) {
  const { db, rows, raw } = fakeDb();
  const rec = recorder(rows);
  const clock = { at: 1_000_000 };
  const service = hostedWebVideoService(db, { available: over.available ?? true, call: rec.call, now: () => clock.at });
  return { service, rows, raw, clock, ...rec };
}
async function started(f: ReturnType<typeof setup>) {
  f.script("execute", { status: "running" });
  const answer = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: 1_000_000 + 60_000 });
  expect(answer).toMatchObject({ ok: true });
  return (answer as { result: { id: string } }).result.id;
}

beforeEach(() => {
  state.access = { role: "interact", identified: true };
  state.minimum = "";
});

describe("hosted web video (capability)", () => {
  it("needs the deployment flag, the recorder flag and Credit media", () => {
    const on = { MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED: "true", MYCELLIOS_DEMO_VIDEO_ENABLED: "true", MYCELLIOS_MANAGED_APPS_ENABLED: "true" };
    expect(hostedWebVideoEnabled(on)).toBe(true);
    expect(hostedWebVideoEnabled({ ...on, MYCELLIOS_MANAGED_APPS_ENABLED: undefined, MYCELLIOS_MEDIA_STUDIO_ENABLED: "true" })).toBe(true);
    for (const missing of ["MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED", "MYCELLIOS_DEMO_VIDEO_ENABLED", "MYCELLIOS_MANAGED_APPS_ENABLED"])
      expect(hostedWebVideoEnabled({ ...on, [missing]: undefined })).toBe(false);
    expect(hostedWebVideoEnabled({ ...on, MYCELLIOS_HOSTED_WEB_VIDEO_ENABLED: "1" })).toBe(false);
  });

  it("is unavailable and sends nothing when off, for public visitors, viewers and editor previews", async () => {
    const off = setup({ available: false });
    expect((await off.service.status(caller, target)).available).toBe(false);
    expect(await off.service.quote(caller, { ...target, screenplay })).toMatchObject({ ok: false, error: "unavailable" });
    const on = setup();
    state.access = { role: "view", identified: false };
    expect((await on.service.status(caller, target)).available).toBe(false);
    state.access = { role: "edit", identified: true };
    expect((await on.service.status(caller, { ...target, preview: true })).available).toBe(false);
    expect(await on.service.start(caller, { ...target, preview: true, screenplay, quoteToken: "t", expiresAt: 0 })).toMatchObject({ ok: false, error: "unavailable" });
    expect(off.calls).toEqual([]);
    expect(on.calls).toEqual([]);
    state.access = { role: "owner", identified: true };
    on.script("info", { maxSeconds: 120, serviceFeeBasisPoints: 400 });
    expect(await on.service.status(caller, { ...target, preview: true })).toMatchObject({ available: true, maxSeconds: 120 });
  });

  it("asks the app layer for `video` at interact or more, pinned to the viewer's own key", async () => {
    const f = setup();
    f.script("info", { maxSeconds: 180, serviceFeeBasisPoints: 400 });
    expect((await f.service.status(caller, target)).available).toBe(true);
    expect(state.capability).toBe("video");
    expect(state.minimum).toBe("interact");
    // Another account has no Mycellios key: nothing is available and nothing is sent upstream.
    const stranger = { ...caller, actor: { ...viewer, userId: "someone-else" } as never };
    const before = f.calls.length;
    expect((await f.service.status(stranger, target)).available).toBe(false);
    expect(f.calls.length).toBe(before);
  });

  it("quotes a valid screenplay in Credits and refuses non-public sites before any request", async () => {
    const f = setup();
    f.script("quote", QUOTE);
    expect(await f.service.quote(caller, { ...target, screenplay })).toEqual({
      ok: true,
      result: { maximumMicrounits: 520_000, expiresAt: QUOTE.expiresAt, token: "signed", ttlMs: 60_000, seconds: 180, serviceFeeBasisPoints: 400 },
    });
    for (const url of ["https://localhost/", "https://10.0.0.5/", "http://example.com/", "https://user:pw@example.com/", "https://169.254.169.254/"]) {
      const bad = JSON.stringify({ url, scenes: [{ caption: "x" }] });
      expect(await f.service.quote(caller, { ...target, screenplay: bad })).toMatchObject({ ok: false, error: "invalid" });
      expect(await f.service.start(caller, { ...target, screenplay: bad, quoteToken: "t", expiresAt: 0 })).toMatchObject({ ok: false, error: "invalid" });
      f.clock.at += 61_000;
    }
    expect(await f.service.quote(caller, { ...target, screenplay: "not json" })).toMatchObject({ ok: false, error: "invalid" });
    expect(f.calls.filter((call) => call.action === "quote")).toHaveLength(1);
    expect(f.calls.some((call) => call.action === "execute")).toBe(false);
  });

  it("reports a refused quote as an answer", async () => {
    const f = setup();
    f.script("quote", Response.json({ error: { code: "demo_video_too_long" } }, { status: 422 }));
    expect(await f.service.quote(caller, { ...target, screenplay })).toMatchObject({ ok: false, error: "invalid" });
  });

  it("bounds what a page can send in one request", () => {
    const big = "x".repeat(HOSTED_WEB_VIDEO_LIMITS.screenplayChars + 1);
    expect(HostedWebVideoStart.safeParse({ ...target, screenplay: big, quoteToken: "t", expiresAt: 1 }).success).toBe(false);
    // The page cannot name a key, a format of its own or any other field.
    expect(HostedWebVideoStart.safeParse({ ...target, screenplay, quoteToken: "t", expiresAt: 1, key: "mine-12345678" }).success).toBe(false);
    expect(HostedWebVideoStart.safeParse({ ...target, screenplay, quoteToken: "t", expiresAt: 1 }).success).toBe(true);
  });

  it("mints the purchase key itself and saves it before the execute leaves", async () => {
    const f = setup();
    const id = await started(f);
    expect(id).toMatch(UUID);
    const execute = f.calls.find((call) => call.action === "execute")!;
    // The record already existed when the execute was sent, under the key the host minted.
    expect(execute.saved).toBe(1);
    expect(execute.key).toBe(id);
    expect(execute.payload).toMatchObject({ quoteToken: "signed", request: { url: "https://example.com/" } });
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]!.key).toBe(`_mycellios/video/${id}`);
    // The page-facing answers carry the recording id and a status, never the quote token or Mycellios key.
    expect(JSON.stringify(await f.service.list(caller, target))).not.toMatch(/signed|viewer-key/);
  });

  it("keeps the record and answers 'recording' when the execute's answer is lost", async () => {
    const f = setup();
    f.script("execute", new Error("socket closed"));
    const answer = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
    expect(answer).toMatchObject({ ok: true, result: { status: "recording" } });
    expect(f.rows).toHaveLength(1);
    f.script("execute", { status: "not_submitted", code: "insufficient_contribution_credits" });
    const refused = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
    expect(refused).toMatchObject({ ok: false, error: "insufficient_credits" });
    // Proved never submitted: that record is gone, the first stays.
    expect(f.rows).toHaveLength(1);
  });

  it("drops the record when nothing could have been sent", async () => {
    const f = setup();
    f.script("execute", Response.json({}, { status: 500 }));
    // A 5xx is uncertain, so it is kept; a refused request before the service is not.
    const kept = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
    expect(kept).toMatchObject({ ok: true });
    expect(f.rows).toHaveLength(1);
    const stranger = { ...caller, actor: { ...viewer, userId: "someone-else" } as never };
    expect(await f.service.start(stranger, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt })).toMatchObject({
      ok: false,
      error: "unavailable",
    });
    expect(f.rows).toHaveLength(1);
  });

  it("limits unreleased recordings per person and app, and starts per minute", async () => {
    const f = setup();
    for (let i = 0; i < HOSTED_WEB_VIDEO_LIMITS.recordings; i++) await started(f);
    f.clock.at += 61_000;
    expect(await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt })).toMatchObject({
      ok: false,
      error: "rate_limited",
    });
    expect(f.rows).toHaveLength(HOSTED_WEB_VIDEO_LIMITS.recordings);
  });

  it("writes the record in one locked transaction, never a bare delete then create", async () => {
    const f = setup();
    await started(f);
    expect(f.raw.transactions).toBeGreaterThan(0);
  });

  it("lets exactly one of two concurrent status reads repeat the execute", async () => {
    const f = setup();
    f.script("execute", new Error("socket closed"));
    const answer = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
    const id = (answer as { result: { id: string } }).result.id;
    f.script("status", new Response(null, { status: 404 }));
    f.script("execute", { status: "running" });
    f.clock.at += 5_000;
    await Promise.all([1, 2, 3].map(() => f.service.poll(caller, { ...target, recording: id })));
    expect(f.calls.filter((call) => call.action === "execute")).toHaveLength(2);
    expect((f.rows[0]!.value as { v: { resent: boolean } }).v.resent).toBe(true);
  });

  it("reports the service's own fee when it gives one, and a relative deadline", async () => {
    const f = setup();
    f.script("quote", { ...QUOTE, serviceFeeBasisPoints: 250 });
    expect(await f.service.quote(caller, { ...target, screenplay })).toMatchObject({
      ok: true,
      result: { serviceFeeBasisPoints: 250, ttlMs: 60_000 },
    });
  });

  it("rate-limits status reads", async () => {
    const f = setup();
    f.script("info", { maxSeconds: 180, serviceFeeBasisPoints: 400 });
    for (let i = 0; i < HOSTED_WEB_VIDEO_LIMITS.readsPerMinute; i++) await f.service.status(caller, target);
    expect((await f.service.status(caller, target)).available).toBe(false);
  });

  describe("recovery by status only", () => {
    it("after a reload reads the same key's status and never mints a second key", async () => {
      const f = setup();
      const id = await started(f);
      // A reloaded app lists its recordings and reads status for the one it finds.
      const listed = await f.service.list(caller, target);
      expect(listed).toMatchObject({ ok: true, result: { recordings: [{ id }] } });
      f.script("status", { status: "running" });
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "recording" } });
      const keys = new Set(f.calls.map((call) => call.key).filter(Boolean));
      expect(keys).toEqual(new Set([id]));
      expect(f.calls.at(-1)).toMatchObject({ action: "status", payload: { idempotencyKey: id } });
      expect(f.rows).toHaveLength(1);
    });

    it("repeats the identical execute once, only while the quote is valid, when the service does not know the key", async () => {
      const f = setup();
      f.script("execute", new Error("socket closed"));
      const answer = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
      const id = (answer as { result: { id: string } }).result.id;
      f.script("status", new Response(null, { status: 404 }));
      f.script("execute", { status: "running" });
      f.clock.at += 10_000;
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "recording" } });
      const executes = f.calls.filter((call) => call.action === "execute");
      expect(executes).toHaveLength(2);
      expect(executes[1]).toEqual(executes[0]);
      // Not a third time, even though the key is still unknown.
      f.script("execute", { status: "running" });
      await f.service.poll(caller, { ...target, recording: id });
      expect(f.calls.filter((call) => call.action === "execute")).toHaveLength(2);
    });

    it("never repeats the execute once the quote has expired, and waits out the grace window", async () => {
      const f = setup();
      f.script("execute", new Error("socket closed"));
      const answer = await f.service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
      const id = (answer as { result: { id: string } }).result.id;
      f.script("status", new Response(null, { status: 404 }));
      f.clock.at = QUOTE.expiresAt + 1000;
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "recording" } });
      f.clock.at = QUOTE.expiresAt + HOSTED_WEB_VIDEO_LIMITS.graceMs - 1000;
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "recording" } });
      expect(f.calls.filter((call) => call.action === "execute")).toHaveLength(1);
      expect(f.rows).toHaveLength(1);
      f.clock.at = QUOTE.expiresAt + HOSTED_WEB_VIDEO_LIMITS.graceMs + 1000;
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "not_started" } });
      expect(f.rows).toHaveLength(0);
      expect(f.calls.filter((call) => call.action === "execute")).toHaveLength(1);
    });

    it("does not touch a purchase whose execute is still in flight in this process", async () => {
      const f = setup();
      let release!: (value: Response) => void;
      f.script("execute", new Error("replaced below"));
      const pending = new Promise<Response>((resolve) => (release = resolve));
      const { db, rows } = fakeDb();
      const calls: string[] = [];
      const service = hostedWebVideoService(db, {
        available: true,
        now: () => 1_000_000,
        call: demoVideoGateway({
          token: async () => "viewer-key",
          fetch: (async (url: string) => {
            const action = String(url).split("/").at(-1)!;
            calls.push(action);
            return action === "execute" ? pending : new Response(null, { status: 404 });
          }) as never,
        }),
      });
      const start = service.start(caller, { ...target, screenplay, quoteToken: "signed", expiresAt: QUOTE.expiresAt });
      await vi.waitFor(() => expect(rows).toHaveLength(1));
      const id = rows[0]!.key.slice("_mycellios/video/".length);
      expect(await service.poll(caller, { ...target, recording: id })).toEqual({ ok: true, result: { status: "recording" } });
      expect(calls).toEqual(["execute"]);
      release(Response.json({ status: "running" }, { status: 202 }));
      expect(await start).toMatchObject({ ok: true, result: { id, status: "recording" } });
    });

    it("ends a failed recording honestly and forgets its key", async () => {
      const f = setup();
      const id = await started(f);
      f.script("status", { status: "failed", code: "demo_video_rejected" });
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({
        ok: true,
        result: { status: "failed", reason: "demo_video_rejected" },
      });
      expect(f.rows).toHaveLength(0);
      expect(await f.service.poll(caller, { ...target, recording: id })).toMatchObject({ ok: false, error: "not_found" });
    });

    it("reports a finished recording, serves its file within the bound and releases only on request", async () => {
      const f = setup();
      const id = await started(f);
      f.script("status", { status: "completed", response: { seconds: 20, formats: ["16x9"], mycellios: { creditsMicrounits: 104_000 } } });
      expect(await f.service.poll(caller, { ...target, recording: id })).toEqual({
        ok: true,
        result: { status: "ready", seconds: 20, creditsMicrounits: 104_000 },
      });
      expect(f.rows).toHaveLength(1);
      f.script("content", new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } }));
      expect(await f.service.file(caller, { ...target, recording: id })).toEqual({
        ok: true,
        result: { data: Buffer.from([1, 2, 3]).toString("base64"), mediaType: "video/mp4" },
      });
      expect(f.rows).toHaveLength(1);
      f.script("content", new Response(new Uint8Array(12 * 1024 * 1024), { headers: { "content-type": "video/mp4" } }));
      expect(await f.service.file(caller, { ...target, recording: id })).toMatchObject({ ok: false, error: "failed" });
      f.script("done", { status: "done" });
      expect(await f.service.release(caller, { ...target, recording: id })).toEqual({ ok: true, result: { released: true } });
      expect(f.rows).toHaveLength(0);
      expect(f.calls.filter((call) => call.action === "done")).toHaveLength(1);
    });

    it("keeps the key when releasing fails, and forgets it when the service no longer has the file", async () => {
      const f = setup();
      const id = await started(f);
      f.script("done", Response.json({}, { status: 500 }));
      expect(await f.service.release(caller, { ...target, recording: id })).toMatchObject({ ok: false, error: "failed" });
      expect(f.rows).toHaveLength(1);
      f.script("content", new Response(null, { status: 404 }));
      expect(await f.service.file(caller, { ...target, recording: id })).toMatchObject({ ok: false, error: "not_found" });
      expect(f.rows).toHaveLength(0);
    });

    it("only reads this viewer's recordings for this app, and sweeps what the service no longer keeps", async () => {
      const f = setup();
      const id = await started(f);
      const other = { ...caller, actor: { ...viewer, userId: "viewer-2" } as never };
      expect(await f.service.poll(other, { ...target, recording: id })).toMatchObject({ ok: false, error: "not_found" });
      expect(await f.service.list(other, target)).toMatchObject({ ok: true, result: { recordings: [] } });
      expect(await f.service.poll(caller, { ...target, id: "00000000-0000-4000-8000-000000000002", recording: id })).toMatchObject({
        ok: false,
        error: "not_found",
      });
      f.clock.at += HOSTED_WEB_VIDEO_LIMITS.retentionMs + 1;
      expect(await f.service.list(caller, target)).toMatchObject({ ok: true, result: { recordings: [] } });
      expect(f.rows).toHaveLength(0);
    });
  });
});

describe("reserved host keys", () => {
  it("keep the page's own storage away from purchase records", async () => {
    const { db } = fakeDb();
    const data = hostedWebDataService(db);
    await expect(data.set(viewer, { ...target, key: "_mycellios/video/x", value: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(data.get(viewer, { ...target, key: "_mycellios/video/x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(data.delete(viewer, { ...target, key: "_mycellios/video/x" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("hide the rows from the page's own listing and quota", async () => {
    const f = setup();
    await started(f);
    const aggregates: unknown[] = [];
    const db = f.raw as unknown as { hostedWebData: { aggregate: (args: unknown) => Promise<unknown>; findMany: (args: { where: Record<string, unknown> }) => Promise<unknown[]> } };
    const original = db.hostedWebData.findMany;
    // The fake ignores NOT; the service-side filter must still hide the host's rows.
    db.hostedWebData.findMany = async (args) => original({ where: Object.fromEntries(Object.entries(args.where).filter(([k]) => k !== "NOT")) });
    db.hostedWebData.aggregate = async (args) => {
      aggregates.push(args);
      return { _count: { _all: 0 }, _sum: { bytes: 0 } };
    };
    const data = hostedWebDataService(f.raw as never);
    const listed = await data.list(viewer, { ...target, prefix: "" });
    expect(listed.entries).toEqual([]);
    expect(JSON.stringify(aggregates)).toContain("_mycellios/");
    expect(JSON.stringify(aggregates)).toContain("NOT");
  });
});
