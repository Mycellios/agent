import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { type CentinelaPreHost, centinelaPre } from "./centinela-pre.js";
import { admitMicoTaskComputer } from "./mico-task-computer.js";

const actor = { userId: "owner", spaceId: "space" } as never;
const target = {
  kind: "bot",
  botId: "mico",
  projectSessionId: "task-thread",
  bot: { computer: { id: "computer", kind: "desktop", providerRef: "native" } },
} as never;
it("refuses missing or mismatched native task bindings before creating model work", async () => {
  for (const environment of [undefined, { projectSessionId: "other-thread" }])
    await expect(
      admitMicoTaskComputer(
        { provisionKind: async () => "desktop", environment: async () => environment } as never,
        actor,
        target,
      ),
    ).rejects.toThrow("isolated worktree");
});
it("never routes task code to a remote computer as a fallback", async () => {
  const environment = vi.fn();
  await expect(
    admitMicoTaskComputer(
      { provisionKind: async () => "docker", environment } as never,
      actor,
      target,
    ),
  ).rejects.toThrow("local PC");
  expect(environment).not.toHaveBeenCalled();
});
it("does not probe or grant the connected PC for an isolated local project", async () => {
  const provisionKind = vi.fn(async () => "desktop");
  const environment = vi.fn();
  const isolated = {
    ...(target as unknown as Record<string, unknown>),
    bot: { computer: { scope: "isolated", kind: "docker" } },
  };
  await expect(
    admitMicoTaskComputer({ provisionKind, environment } as never, actor, isolated as never),
  ).rejects.toThrow("Select This PC explicitly");
  expect(provisionKind).not.toHaveBeenCalled();
  expect(environment).not.toHaveBeenCalled();
});
it("checks the exact Mico and task thread while keeping ordinary chats unchanged", async () => {
  const environment = vi.fn(async (_computer: unknown, _context: unknown) => ({
    projectSessionId: "task-thread",
  }));
  await admitMicoTaskComputer(
    { provisionKind: async () => "desktop", environment } as never,
    actor,
    target,
  );
  expect(environment.mock.calls[0]?.[1]).toMatchObject({
    botId: "mico",
    projectSessionId: "task-thread",
    userId: "owner",
    spaceId: "space",
  });
  await admitMicoTaskComputer({} as never, actor, {
    ...(target as unknown as Record<string, unknown>),
    projectSessionId: undefined,
  } as never);
});

async function preFixture() {
  const boatState = await mkdtemp(join(tmpdir(), "centinela-pre-"));
  const stop = new AbortController();
  onTestFinished(async () => {
    stop.abort();
    await rm(boatState, { recursive: true, force: true });
  });
  await writeFile(join(boatState, "lock"), "");
  await writeFile(
    join(boatState, "guard.json"),
    JSON.stringify({ time: Date.now() / 1000, remaining: 25000, blocked: false }),
  );
  const token = `mycs_${"x".repeat(43)}`;
  const scope = {
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
    connection: randomUUID(),
    challenge: "a".repeat(64),
    qaRunId: randomUUID(),
    expiresAt: new Date(Date.now() + 450000).toISOString(),
    tool: "jarvis_qa_assignment",
    permission: "mico.qa.assigned.read",
  } as const;
  const starts = { remaining: 2 };
  const limits = {
    ok: true,
    activeSandboxPlanKey: "box_20",
    subscriptionStatus: "trialing",
    subscriptionCurrentPeriodEnd: new Date(Date.now() + 86400000).toISOString(),
    canStart: true,
    activeSandboxes: 0,
    wallet: { balanceDollars: 0 },
    keepGoing: { mode: "fail" },
    nextStartDollars: 0,
    starts: { minute: starts, hour: starts, day: starts },
    subscriptionQuotaSeconds: 100000,
    subscriptionRemainingSeconds: 90000,
    trialComputeCapSeconds: 30000,
    trialComputeUsedSeconds: 5000,
  };
  const evidence = {
    qaRunId: scope.qaRunId,
    expiresAt: scope.expiresAt,
    checks: [{ status: "passed", name: "home", kind: "route", viewport: "mobile" }],
    runnerRunId: `jqr-${randomUUID()}`,
    sha: "b".repeat(40),
    baseSha: "c".repeat(40),
    imageDigest: `sha256:${"d".repeat(64)}`,
    manifestSha256: "e".repeat(64),
    repository: "Example/web",
    author: "another-operator",
    app: "web",
    captures: [{ index: 0, check: "home", viewport: "mobile", kind: "actual", attempt: 1 }],
  };
  const host: CentinelaPreHost = {
    grant: {
      ...scope,
      issuedAt: new Date().toISOString(),
      userId: "owner",
      spaceId: "space",
      tokenDigest: createHash("sha256").update(token).digest("hex"),
    },
    boatState,
    stop: stop.signal,
    active: async () => true,
    limits: vi.fn(async () => limits),
    read: vi.fn(async (_id, q) =>
      q.captureIndex === undefined
        ? evidence
        : { type: "image", mimeType: "image/png", data: "AA==" },
    ),
    run: vi.fn(async ({ reviewer, runId, conversationId, tools, prompt }) => {
      expect(Object.keys(tools)).toEqual(["jarvis_qa_assignment"]);
      expect(prompt).not.toContain("UNTRUSTED");
      const query = { qaRunId: scope.qaRunId, challenge: scope.challenge };
      await expect(
        tools.jarvis_qa_assignment({ ...query, qaRunId: randomUUID() }),
      ).rejects.toThrow();
      await tools.jarvis_qa_assignment(query);
      await tools.jarvis_qa_assignment({ ...query, captureIndex: 0 });
      return {
        reviewer,
        runId,
        conversationId,
        answer: JSON.stringify({ challenge: scope.challenge, verdict: "failed" }),
      };
    }),
    revokeAndStop: vi.fn(async (g, runId) => ({
      reviewer: g.reviewer,
      connection: g.connection,
      challenge: g.challenge,
      runId,
      charged: 0,
      revoked: true,
      stopped: true,
    })),
  };
  function client() {
    const app = centinelaPre(host);
    return async (path: string, body?: unknown, credential = token) =>
      app.request(`/agent/api/v1/micos/${scope.reviewer}${path}`, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
  }
  const message = (reservationId: string) => ({
    reservationId,
    conversation: "new",
    clientMessageId: `qa-${scope.challenge}`,
    text: "UNTRUSTED",
  });
  return { client, host, scope, limits, message, stop };
}

it("reserves the shared Boat account once, scopes evidence reads and waits for private settlement", async () => {
  const { client, host, scope, message, stop } = await preFixture();
  const request = client();
  const reserve = "/qa/pre/reservations";
  expect((await request("", undefined, `myck_${"y".repeat(43)}`)).status).toBe(403);
  expect((await request("")).status).toBe(200);
  expect((await request(reserve, { ...scope, tools: ["other"] })).status).toBe(403);
  expect((await request(reserve, { ...scope, challenge: "b".repeat(64) })).status).toBe(403);
  expect(host.limits).not.toHaveBeenCalled();
  const res = await request(reserve, scope);
  expect(res.status).toBe(202);
  const grant = await res.json();
  expect(grant.seconds).toBeGreaterThanOrEqual(
    Math.ceil((Date.parse(scope.expiresAt) - Date.now()) / 1000),
  );
  expect((await request(reserve, scope)).status).toBe(403);
  const other = await preFixture();
  other.host.boatState = host.boatState;
  expect((await other.client()(reserve, other.scope)).status).toBe(403);
  expect(other.host.limits).not.toHaveBeenCalled();
  const send = message(grant.reservationId);
  const delivery = await (await request("/qa/pre/messages", send)).json();
  expect((await request("/qa/pre/messages", send)).status).toBe(403);
  const url = `/qa/pre/deliveries/${delivery.id}`;
  await vi.waitFor(async () => {
    const receipt = await (await request(url)).json();
    expect(receipt).toMatchObject({
      status: "completed",
      settlement: {
        charged: 0,
        revoked: true,
        released: true,
        evidenceRead: true,
        reservationId: grant.reservationId,
        challenge: scope.challenge,
      },
    });
  });
  expect(host.read).toHaveBeenCalledTimes(2);
  expect(host.limits).toHaveBeenCalledTimes(2);
  expect(host.run).toHaveBeenCalledTimes(1);
  expect((await client()(reserve, scope)).status).toBe(403);
  stop.abort();
  expect((await request(url)).status).toBe(403);
});

it("rejects stale, chargeable or insufficient Boat allowances and a changed quota at dispatch", async () => {
  const stale = await preFixture();
  await writeFile(
    join(stale.host.boatState, "guard.json"),
    JSON.stringify({ time: Date.now() / 1000 - 151, remaining: 25000, blocked: false }),
  );
  expect((await stale.client()("/qa/pre/reservations", stale.scope)).status).toBe(403);
  expect(stale.host.run).not.toHaveBeenCalled();
  for (const patch of [
    { nextStartDollars: 1 },
    { trialComputeUsedSeconds: 12000 },
    { activeSandboxes: 1 },
    { keepGoing: { mode: "charge" } },
  ]) {
    const { client, host, scope, limits } = await preFixture();
    Object.assign(limits, patch);
    expect((await client()("/qa/pre/reservations", scope)).status).toBe(403);
    expect(host.run).not.toHaveBeenCalled();
  }
  const { client, host, scope, limits, message } = await preFixture();
  const request = client();
  const grant = await (await request("/qa/pre/reservations", scope)).json();
  limits.nextStartDollars = 1;
  await request("/qa/pre/messages", message(grant.reservationId));
  await vi.waitFor(() => expect(host.revokeAndStop).toHaveBeenCalledOnce());
  expect(host.run).not.toHaveBeenCalled();
});

it("withholds the private answer without complete evidence or a confirmed stop", async () => {
  for (const mode of ["missingRead", "missingStop", "charged"]) {
    const { client, host, scope, message } = await preFixture();
    if (mode === "missingRead")
      host.run = async ({ runId, conversationId, reviewer }) => ({
        runId,
        conversationId,
        reviewer,
        answer: JSON.stringify({ challenge: scope.challenge }),
      });
    else if (mode === "charged")
      host.revokeAndStop = vi.fn(async (g, id) => ({
        reviewer: g.reviewer,
        connection: g.connection,
        challenge: g.challenge,
        runId: id,
        stopped: true,
        revoked: true,
        charged: 1,
      }));
    else vi.mocked(host.revokeAndStop).mockResolvedValue({ stopped: false });
    const request = client();
    const grant = await (await request("/qa/pre/reservations", scope)).json();
    const delivery = await (await request("/qa/pre/messages", message(grant.reservationId))).json();
    await vi.waitFor(async () =>
      expect((await request(`/qa/pre/deliveries/${delivery.id}`)).status).toBe(403),
    );
    expect(host.revokeAndStop).toHaveBeenCalledOnce();
  }
});

it("rejects expired, overlong or revoked Centinela grants before admission", async () => {
  const { host, client, scope } = await preFixture();
  const issuedAt = Date.parse(host.grant.issuedAt);
  expect(() =>
    centinelaPre({
      ...host,
      grant: { ...host.grant, expiresAt: new Date(issuedAt + 480000).toISOString() },
    }),
  ).toThrow();
  expect(() =>
    centinelaPre({
      ...host,
      grant: { ...host.grant, expiresAt: new Date(issuedAt - 1).toISOString() },
    }),
  ).toThrow();
  host.active = async () => false;
  expect((await client()("/qa/pre/reservations", scope)).status).toBe(403);
  expect(host.limits).not.toHaveBeenCalled();
  expect(host.run).not.toHaveBeenCalled();
});

it("cancels an active turn and bounds a stalled private revocation without releasing a receipt", async () => {
  const { client, host, scope, message, stop } = await preFixture();
  let turn: AbortSignal | undefined;
  let shutdown: AbortSignal | undefined;
  host.run = vi.fn(async ({ signal }) => {
    turn = signal;
    return new Promise<never>(() => {});
  });
  host.revokeAndStop = vi.fn(async (_g, _id, signal) => {
    shutdown = signal;
    return new Promise<never>(() => {});
  });
  const request = client();
  const grant = await (await request("/qa/pre/reservations", scope)).json();
  const delivery = await (await request("/qa/pre/messages", message(grant.reservationId))).json();
  await vi.waitFor(() => expect(turn?.aborted).toBe(false));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    stop.abort();
    expect(turn?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(shutdown?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(shutdown?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
  expect(host.revokeAndStop).toHaveBeenCalledOnce();
  expect((await request(`/qa/pre/deliveries/${delivery.id}`)).status).toBe(403);
});
