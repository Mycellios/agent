import { execFileSync } from "node:child_process";
import { createHash, generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { Agent, request as httpsRequest } from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { type CentinelaPreHost, centinelaPre, listenCentinelaPre } from "./centinela-pre.js";
import { type NativePreServices, nativePreHost } from "./centinela-pre-native.js";
import { type OpeningHost, requestPreOpening } from "./centinela-pre-opening.js";
import { admitMicoTaskComputer } from "./mico-task-computer.js";

const fixtureRepository = "qa-fixtures/example-api";
const otherRepository = "qa-fixtures/other-api";

vi.mock(import("node:crypto"), async (importOriginal) => {
  const crypto = await importOriginal();
  return {
    ...crypto,
    // Exercise the signed protocol with a synthetic repository. Other inputs use the real hash.
    hash: (algorithm, data) =>
      algorithm === "sha256" && data === fixtureRepository
        ? "8f423f0bb4668faa61063d1b7dbcf0b29aa7ccf05ed85d6bcd47e78e00c63952"
        : crypto.hash(algorithm, data),
  };
});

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

it("revokes the reservation after a read for a different QA run", async () => {
  const { client, host, scope, message } = await preFixture();
  const denied = vi.fn();
  host.run = async ({ tools, signal }) => {
    await tools
      .jarvis_qa_assignment({ challenge: scope.challenge, qaRunId: randomUUID() })
      .catch(() => denied(signal.aborted));
    throw new Error("No result after denied read");
  };
  const request = client();
  const grant = await (await request("/qa/pre/reservations", scope)).json();
  const delivery = await (await request("/qa/pre/messages", message(grant.reservationId))).json();
  await vi.waitFor(() => expect(host.revokeAndStop).toHaveBeenCalledOnce());
  expect(denied).toHaveBeenCalledWith(true);
  expect(host.read).not.toHaveBeenCalled();
  expect((await request(`/qa/pre/deliveries/${delivery.id}`)).status).toBe(403);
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

function apiAnswer(challenge: string, mode: string) {
  return JSON.stringify({
    challenge,
    verdict: ["negative", "contradiction", "cautious"].includes(mode) ? "failed" : "passed",
    themes: mode === "bad-themes" ? "API" : ["API"],
    controls: {
      health: mode !== "bad-health",
      readiness: mode !== "bad-readiness",
      revision: !["bad-revision", "negative", "contradiction"].includes(mode),
    },
    note: "Synthetic PRE review",
  });
}

async function nativeFixture(reportCost = true, mode = "confirmed") {
  const { host, limits } = await preFixture();
  const { qaRunId, connection, expiresAt, issuedAt, reviewer } = host.grant;
  const task = {
    qaRunId,
    runnerRunId: `jqr-${randomUUID()}`,
    app: "ataula-api",
    sha: "a".repeat(40),
    imageDigest: `sha256:${"b".repeat(64)}`,
    manifestSha256: "c".repeat(64),
    repository: fixtureRepository,
    baseSha: "d".repeat(40),
    author: "operator",
    reviewer,
    connection,
    attribution: "sole-author-entire-range-v1",
    nonce: randomUUID(),
    issuedAt,
    expiresAt,
  };
  const bytes = Buffer.from(JSON.stringify(task));
  const challenge = createHash("sha256").update(bytes).digest("hex");
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const apiKey = randomUUID();
  const binding = {
    operation: "create" as const,
    apiKeySha256: createHash("sha256").update(apiKey).digest("hex"),
  };
  const grant = { ...host.grant, challenge };
  let revoked = false;
  const services: NativePreServices = {
    grant,
    boatState: host.boatState,
    boat: { apiKey, binding },
    stop: host.stop,
    authorityPublicKey: publicKey.export({ type: "spki", format: "pem" }).toString(),
    assignment: { task, signature: sign(null, bytes, privateKey).toString("base64") },
    model: { provider: "test", id: "private" },
    runtime: {
      describe: () => ({
        id: "pi",
        adapterVersion: "1",
        contractVersion: "1",
        capabilities: { streaming: true, compaction: false, tools: true, scripted: false },
      }),
      abort: vi.fn(async () => {}),
      async *run(req) {
        expect(req.tools.map((t) => t.name)).toEqual([grant.tool]);
        expect(req.tools[0]?.inputSchema).toEqual({
          type: "object",
          additionalProperties: false,
          required: ["qaRunId", "challenge"],
          properties: {
            qaRunId: { const: qaRunId, type: "string" },
            challenge: { const: challenge, type: "string" },
          },
        });
        expect(req.history).toEqual([]);
        expect(req.privateContent).toBe(true);
        // The evidence cannot prove database state or authorship, so neither may be demanded.
        expect(req.prompt).not.toMatch(/PostgreSQL|Comprueba la autoría|verificas la autoría/);
        expect(req.prompt).toContain("no exijas pruebas de ella");
        expect(req.prompt).toContain("lo que no pudiste comprobar");
        expect(req.prompt).toContain("Si algún control es false, verdict debe ser failed.");
        await req.beforeModelCall?.();
        await req.executeTool?.(grant.tool, { qaRunId, challenge }, "read");
        yield {
          type: "usage" as const,
          provider: "test",
          model: "private",
          inputTokens: 1,
          outputTokens: 1,
          costUsd: 0,
          ...(reportCost ? { costSource: "provider-reported" as const } : {}),
        };
        yield { type: "done" as const, text: apiAnswer(challenge, mode) };
      },
    },
    limits: async () => limits,
    lookup: async () => ({
      ...grant,
      ...binding,
      active: !revoked,
      environment: "PRE",
      permissions: [grant.permission],
      tools: [grant.tool],
      projects: [],
      global: false,
      provider: "test",
      modelId: "private",
      engine: "pi",
      maxCharge: 0,
      sharedReservation: true,
      sandboxId: null,
    }),
    publicCheck: async (sandboxId) => ({ sandboxId, passed: true }),
    call: vi.fn(async () => {
      if (revoked) return { connection, status: 403, reason: "revoked" };
      const { app, sha, runnerRunId, imageDigest, manifestSha256, repository, baseSha, author } =
        task;
      return {
        structuredContent: { qaRunId, app, sha },
        content: [
          {
            type: "text",
            text: JSON.stringify({
              qaRunId,
              app,
              sha,
              runnerRunId,
              imageDigest,
              manifestSha256,
              repository,
              baseSha,
              author,
              expiresAt,
              captures: [],
              checks: ["ready", "health"].map((p) => ({
                name: `health /api/v1/${p}`,
                kind: "health",
                status: "passed",
                viewport: null,
                httpStatus: 200,
                observedRevision: mode === "negative" && p === "health" ? baseSha : sha,
              })),
            }),
          },
        ],
      };
    }),
    revoke: async () => {
      revoked = true;
      return { connection, revoked };
    },
    settlement: async (_, runId, sandboxId) => ({
      runId,
      sandboxId,
      challenge,
      charged: 0,
      stopped: true,
    }),
  };
  return services;
}

it("requires the independent PRE authority and a genuine shared lease before native dispatch", async () => {
  const services = await nativeFixture();
  const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("No network"));
  try {
    expect(() => nativePreHost({ ...services, authorityPublicKey: "" })).toThrow();
    expect(() =>
      nativePreHost({ ...services, grant: { ...services.grant, challenge: "0".repeat(64) } }),
    ).toThrow();
    const host = nativePreHost(services);
    const input = {
      ...services.grant,
      runId: randomUUID(),
      conversationId: randomUUID(),
      tools: { jarvis_qa_assignment: vi.fn() },
      prompt: "test",
      signal: host.stop,
    };
    await expect(
      host.run({
        ...input,
        boatLease: { seconds: 10, check: async () => {}, close: async () => {} },
      }),
    ).rejects.toThrow();
    const denied = nativePreHost({
      ...services,
      lookup: async () => ({
        ...((await services.lookup(host.grant, host.stop)) as object),
        sharedReservation: false,
      }),
    });
    await expect(denied.active(host.grant, host.stop)).rejects.toThrow();
    expect(network).not.toHaveBeenCalled();
  } finally {
    network.mockRestore();
  }
});

const deliveryModes = [
  "confirmed",
  "negative",
  "contradiction",
  "cautious",
  "bad-health",
  "bad-readiness",
  "bad-revision",
  "bad-themes",
  "still-readable",
  "unmeasured",
  "unattributed",
];
it.each(deliveryModes)(
  "delivers once over TLS only after confirmed revocation and cost (%s)",
  async (mode) => {
    const services = await nativeFixture(mode !== "unattributed", mode);
    const { reviewer, qaRunId, challenge, expiresAt, tool, permission, connection } =
      services.grant;
    if (mode === "still-readable") services.revoke = async () => ({ connection, revoked: true });
    if (mode === "unmeasured") services.settlement = async () => ({ runId: null, charged: null });
    const root = services.boatState;
    const cert = join(root, "cert.pem");
    const key = join(root, "key.pem");
    execFileSync(
      "openssl",
      [
        "req",
        "-newkey",
        "ec",
        "-pkeyopt",
        "ec_paramgen_curve:P-256",
        "-x509",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=127.0.0.1",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    const ca = await readFile(cert);
    const port = 30000 + Math.floor(Math.random() * 25000);
    const network = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("No external access"))
      .mockResolvedValueOnce(Response.json({ sandbox: { id: "synthetic" } }))
      .mockResolvedValueOnce(Response.json({ ok: true, id: "synthetic" }))
      .mockResolvedValueOnce(
        Response.json({
          sandbox: { id: "synthetic", state: "archived", stop: { id: "s1", status: "completed" } },
        }),
      );
    const server = listenCentinelaPre(nativePreHost(services), port, ca, await readFile(key));
    // PRE ends the assignment when its authenticated connection closes.
    const agent = new Agent({ keepAlive: true, maxSockets: 1, ca });
    function request(path: string, body?: object) {
      return new Promise<Record<string, string>>((resolve, reject) => {
        const req = httpsRequest(
          {
            host: "127.0.0.1",
            port,
            agent,
            ca,
            path: `/agent/api/v1/micos/${reviewer}/qa/pre/${path}`,
            method: body ? "POST" : "GET",
            headers: {
              authorization: `Bearer mycs_${"x".repeat(43)}`,
              "content-type": "application/json",
            },
            signal: AbortSignal.timeout(1500),
          },
          (res) => {
            let data = "";
            res.on("data", (chunk) => {
              data += chunk;
            });
            res.on("end", () => {
              if (!data) reject(new Error("denied"));
              else resolve(JSON.parse(data));
            });
          },
        );
        req.on("error", reject);
        req.end(body ? JSON.stringify(body) : undefined);
      });
    }
    try {
      await once(server, "listening");
      const closed = once(server, "close", { signal: AbortSignal.timeout(3500) });
      const { reservationId } = await request("reservations", {
        reviewer,
        qaRunId,
        challenge,
        expiresAt,
        tool,
        permission,
        connection,
      });
      const { id } = await request("messages", {
        reservationId,
        conversation: "new",
        clientMessageId: `qa-${challenge}`,
        text: "trigger",
      });
      const path = `deliveries/${id}`;
      if (!["confirmed", "negative", "cautious"].includes(mode)) {
        await closed;
        await expect(request(path)).rejects.toThrow();
        expect(services.call).toHaveBeenCalledTimes(2);
        expect(network).toHaveBeenCalledTimes(3);
        return;
      }
      await vi.waitFor(async () =>
        expect(await request(path)).toMatchObject({
          status: "completed",
          answer: apiAnswer(challenge, mode),
          settlement: { revoked: true, charged: 0 },
        }),
      );
      expect(server.listening).toBe(false);
      await closed;
      await expect(request(path)).rejects.toThrow();
      expect(services.call).toHaveBeenCalledTimes(2);
      expect(network).toHaveBeenCalledTimes(3);
    } finally {
      agent.destroy();
      network.mockRestore();
      server.close();
    }
  },
);

it.each([
  "ok",
  "injected",
  "self",
  "agent",
  "agent-coordinator-challenge",
  "agent-coordinator-receipt",
  "coordinator",
  "coordinator-wrong-repo",
  "coordinator-agent-challenge",
  "coordinator-agent-receipt",
  "coordinator-wrong-challenge-target",
  "coordinator-wrong-receipt-target",
  "agent-wrong-target",
  "agent-wrong-repo",
  "same-key",
  "unregistered",
  "wrong-pin",
  "wrong-base",
  "wrong-repository",
  "wrong-challenge-repository",
  "wrong-receipt-repository",
  "wrong-proof",
  "revoked",
  "wrong-session",
  "wrong-signature",
  "uncertain",
  "expired",
  "inactive",
  "binding-failed",
  "persist-failed",
  "persist-stop",
  "stop",
])("PRE opening isolates the requester and operator (%s)", async (scenario) => {
  const directory = await mkdtemp(join(tmpdir(), "opening-"));
  const path = join(directory, "authority.sock");
  const pair = () => generateKeyPairSync("ed25519");
  const authority = pair(),
    operator = pair();
  const pem = (keys: ReturnType<typeof pair>) =>
    keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  const requestId = randomUUID(),
    session = randomUUID();
  const coordinator = scenario.startsWith("coordinator");
  const agent = scenario.startsWith("agent") && scenario !== "agent-wrong-target";
  const mycellios = (coordinator || agent) && !scenario.endsWith("-wrong-repo");
  const scope = {
    environment: "PRE",
    target: coordinator
      ? "nucleus:mycellios:coordinator"
      : agent
        ? "nucleus:mycellios:agent"
        : "nucleus:ataula:api",
    repository:
      mycellios || scenario === "agent-wrong-target"
        ? "Mycellios/mycellios"
        : scenario === "wrong-repository"
          ? otherRepository
          : fixtureRepository,
    requestId,
    reviewer: "cmy4zjjjfpbqaqn1vlt4ehyxu",
    expiresAt: Date.now() + (scenario === "expired" ? -1 : 60000),
    baseSha: "a".repeat(40),
    author: scenario === "self" ? "Centinela" : "operator1",
    operatorKey: pem(operator),
    reviewerKey: scenario === "same-key" ? pem(operator) : pem(pair()),
  } as const;
  // Cross the two contracts without changing repository, base, session or keys.
  const challengeV2 = coordinator
    ? scenario !== "coordinator-agent-challenge"
    : scenario === "agent-coordinator-challenge";
  const receiptV2 = coordinator
    ? scenario !== "coordinator-agent-receipt"
    : scenario === "agent-coordinator-receipt";
  const targetField = (wrong: boolean) =>
    wrong ? "nucleus:mycellios:agent" : "nucleus:mycellios:coordinator";
  const fields = [
    session,
    scenario === "wrong-challenge-repository" ? otherRepository : scope.repository,
    ...(challengeV2 ? [targetField(scenario === "coordinator-wrong-challenge-target")] : []),
    scenario === "wrong-base" ? "b".repeat(40) : scope.baseSha,
    scope.author,
    scope.operatorKey,
  ];
  const signed = (bytes: string, keys: ReturnType<typeof pair>) =>
    sign(null, Buffer.from(bytes), keys.privateKey).toString("base64");
  const commands: string[] = [];
  const server = net.createServer((socket) => {
    let pending = "";
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => {
      pending += chunk.toString();
      if (!pending.endsWith("\n")) return;
      const line = pending.trim();
      pending = "";
      commands.push(line);
      if (line === "status")
        socket.end(
          `${JSON.stringify({
            environment: "PRE",
            authorityKey: pem(authority),
            registered: scenario !== "unregistered",
          })}\n`,
        );
      else if (line === "open") {
        socket.write(challengeV2 ? '["qa-pre-possession-v2",' : '["qa-pre-possession-v1",');
        socket.write(`${JSON.stringify(fields).slice(1)}\n`);
      } else if (scenario === "uncertain") socket.end();
      else
        socket.end(
          `${JSON.stringify({
            session: scenario === "wrong-session" ? randomUUID() : session,
            operatorKey: scope.operatorKey,
            opening: signed(
              JSON.stringify([
                receiptV2 ? "qa-pre-open-v2" : "qa-pre-open-v1",
                session,
                scenario === "wrong-receipt-repository" ? otherRepository : scope.repository,
                ...(receiptV2
                  ? [targetField(scenario === "coordinator-wrong-receipt-target")]
                  : []),
                scope.baseSha,
                scope.author,
                scope.operatorKey,
              ]),
              scenario === "wrong-signature" ? operator : authority,
            ),
            changes: [],
          })}\n`,
        );
    });
  });
  server.listen(path);
  await once(server, "listening");
  const connect = net.createConnection;
  const mock = vi.spyOn(net, "createConnection").mockImplementation((options: unknown) => {
    if (
      !options ||
      typeof options !== "object" ||
      !("path" in options) ||
      options.path !== "/run/qa-authority-pre.sock"
    )
      throw new Error("Unexpected endpoint");
    return connect({ ...options, path });
  });
  onTestFinished(async () => {
    mock.mockRestore();
    server.close();
    await rm(directory, { recursive: true, force: true });
  });
  const abort = new AbortController();
  let claimed = false,
    active = scenario !== "inactive";
  const bindSession = vi.fn(async () => scenario !== "binding-failed");
  const persist = vi.fn(async () => {
    if (scenario === "persist-stop") {
      abort.abort();
      return new Promise<boolean>(() => {});
    }
    return scenario !== "persist-failed";
  });
  const prove = vi.fn(async (_scope: unknown, bytes: string) => {
    if (scenario === "revoked") active = false;
    if (scenario === "stop") {
      abort.abort();
      return new Promise<string>(() => {});
    }
    return signed(bytes, scenario === "wrong-proof" ? authority : operator);
  });
  const host: OpeningHost = {
    authorityKey: scenario === "wrong-pin" ? pem(pair()) : pem(authority),
    stop: abort.signal,
    claim: async () => {
      if (claimed) throw new Error("Already consumed");
      claimed = true;
      return scope;
    },
    active: async () => active,
    bindSession,
    prove,
    persist,
  };
  const run = () =>
    requestPreOpening(
      host,
      scenario === "injected" ? { requestId, repository: otherRepository } : { requestId },
    );
  if (scenario === "ok" || scenario === "agent" || scenario === "coordinator") {
    await expect(run()).resolves.toEqual({ requestId, status: "opened" });
    expect(prove).toHaveBeenCalledWith(
      scope,
      JSON.stringify([challengeV2 ? "qa-pre-possession-v2" : "qa-pre-possession-v1", ...fields]),
      expect.any(AbortSignal),
    );
    expect(persist).toHaveBeenCalledWith(
      scope,
      expect.objectContaining({ session, changes: [] }),
      expect.any(AbortSignal),
    );
  } else {
    await expect(run()).rejects.toThrow("PRE opening unavailable");
    expect(persist).toHaveBeenCalledTimes(scenario.startsWith("persist-") ? 1 : 0);
  }
  if (
    [
      "expired",
      "inactive",
      "binding-failed",
      "injected",
      "self",
      "same-key",
      "unregistered",
      "wrong-pin",
      "wrong-base",
      "wrong-repository",
      "wrong-challenge-repository",
    ].includes(scenario)
  )
    expect(prove).not.toHaveBeenCalled();
  if (scenario.endsWith("-challenge") || scenario === "coordinator-wrong-challenge-target") {
    expect(bindSession).not.toHaveBeenCalled();
    expect(prove).not.toHaveBeenCalled();
  }
  if (scenario.endsWith("-receipt") || scenario === "coordinator-wrong-receipt-target")
    expect(prove).toHaveBeenCalledOnce();
  if (prove.mock.calls.length) {
    expect(bindSession).toHaveBeenCalledWith(scope, session, expect.any(AbortSignal));
    expect(bindSession).toHaveBeenCalledBefore(prove);
  }
  if (scenario === "injected") expect(claimed).toBe(false);
  if (
    scenario.endsWith("-wrong-repo") ||
    ["wrong-repository", "agent-wrong-target"].includes(scenario)
  )
    expect(mock).not.toHaveBeenCalled();
  if (["revoked", "stop", "wrong-proof"].includes(scenario))
    expect(commands).toEqual(["status", "open"]);
  const count = mock.mock.calls.length;
  await expect(run()).rejects.toThrow("PRE opening unavailable");
  expect(mock).toHaveBeenCalledTimes(count);
});
