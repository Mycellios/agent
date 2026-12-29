import { afterEach, describe, expect, it, vi } from "vitest";
import { DesktopRelayBroker, DesktopRelayError, DesktopResumeConflict } from "./desktop-relay.js";

// specs/desktop-relay-resume/spec.md: a resumable Desktop agent run survives a lost PC
// connection and a relay restart, continues by sequence and never runs anything twice.
const owner = { userId: "user", spaceId: "space", sessionId: "session" };
const binding = { deviceId: "device", botId: "bot", generation: "generation" };
const context = (signal = new AbortController().signal) => ({ userId: "user", spaceId: "space", botId: "bot", operationId: "op", traceId: "trace", signal });
const frame = (text: string) => Buffer.from(text).toString("base64");
const LOST = frame(JSON.stringify({ error: "Desktop delivery was interrupted. Check results before retrying." }) + "\n");
const brokers: DesktopRelayBroker[] = [];
afterEach(() => { for (const broker of brokers.splice(0)) broker.close(); });
function relay(now?: () => number, resumeGraceMs?: number) {
  const broker = new DesktopRelayBroker(now, resumeGraceMs === undefined ? {} : { resumeGraceMs });
  brokers.push(broker);
  return broker;
}
function connect(broker: DesktopRelayBroker, agentResume = true) {
  broker.register(owner, { ...binding, agentExecution: 1, ...(agentResume ? { agentResume: 1 as const } : {}) });
  broker.connectAccountBot(owner, "bot");
}
const run = (sessionId = crypto.randomUUID(), resumable = true) =>
  ({ method: "agentRun" as const, botId: "bot", runId: "run", sessionId, request: {}, ...(resumable ? { resumable: 1 as const } : {}) });

/** Reads the worker's answer stream one line at a time. */
function lines(response: Response) {
  const reader = response.body!.getReader();
  let pending = "";
  return {
    async next(): Promise<Record<string, unknown> | undefined> {
      for (;;) {
        const end = pending.indexOf("\n");
        if (end >= 0) { const line = pending.slice(0, end); pending = pending.slice(end + 1); return JSON.parse(line); }
        const chunk = await reader.read();
        if (chunk.done) return undefined;
        pending += new TextDecoder().decode(chunk.value);
      }
    },
    cancel: () => reader.cancel(),
  };
}
const inner = (line: Record<string, unknown> | undefined) => Buffer.from(String(line?.data), "base64").toString();

describe("resumable Desktop agent runs", () => {
  it("marks a run resumable only when the worker asks and the PC offered to resend", async () => {
    const broker = relay(); connect(broker);
    const resumable = broker.dispatch(run(), context());
    expect(resumable.headers.get("x-mycellios-desktop-resume")).toBe("1");
    expect(broker.poll(owner, "device").operations[0]!.request).toMatchObject({ method: "agentRun", resumable: 1 });
    // An older worker never asks; its run keeps the plain answer and the PC never sees the flag.
    const older = relay(); connect(older);
    const plain = older.dispatch({ ...run(), resumable: undefined }, context());
    expect(plain.headers.get("x-mycellios-desktop-resume")).toBeNull();
    expect(older.poll(owner, "device").operations[0]!.request).not.toHaveProperty("resumable");
    // An older PC never offered agentResume: the worker's request is not resumable there.
    const olderPc = relay(); connect(olderPc, false);
    expect(olderPc.dispatch(run(), context()).headers.get("x-mycellios-desktop-resume")).toBeNull();
    expect(olderPc.poll(owner, "device").operations[0]!.request).not.toHaveProperty("resumable");
  });

  it("keeps a run whose PC went quiet for the grace, then continues it by sequence", async () => {
    let now = 0; const broker = relay(() => now);
    connect(broker);
    const sessionId = crypto.randomUUID();
    const answer = lines(broker.dispatch(run(sessionId), context()));
    const command = broker.dispatch({ method: "execute", botId: "bot", command: { argv: ["fixture"] } }, context());
    const [runOp, commandOp] = broker.poll(owner, "device").operations.map(op => op.id);
    broker.result(owner, "device", runOp!, 0, frame('{"value":"one"}\n'), false);
    expect(await answer.next()).toEqual({ seq: 0, data: frame('{"value":"one"}\n') });
    // Past the presence lease the PC is no longer offered work, but its run is kept.
    now += 150_000;
    expect(broker.handoffState()).toMatchObject({ openOperations: 1, agentRuns: 1, resumableAgentRuns: 1 });
    expect(broker.available(owner, "bot")).toBe(false);
    // Other work fails exactly as before.
    expect(await command.text()).toContain("desktop_disconnected");
    expect(commandOp).toBeDefined();
    // A message of that run still queues for the PC: it is delivered when the PC is back.
    const message = broker.dispatch({ method: "agentMessage", botId: "bot", runId: "run", sessionId, message: {} }, context());
    // The PC comes back: a registration and poll refresh it, and it continues where it was.
    broker.register(owner, { ...binding, agentExecution: 1, agentResume: 1 });
    const state = broker.poll(owner, "device");
    expect(state.active).toContain(runOp);
    const messageOp = state.operations.find(op => op.request && (op.request as { method?: string }).method === "agentMessage")!.id;
    broker.result(owner, "device", messageOp, 0, frame('{"done":true}\n'), true);
    expect(await message.text()).toBe('{"done":true}\n');
    await broker.result(owner, "device", runOp!, 1, frame('{"value":"two"}\n{"done":true}\n'), true);
    expect(inner(await answer.next())).toBe('{"value":"two"}\n{"done":true}\n');
    expect(await answer.next()).toBeUndefined();
  });

  it("fails the held run exactly as before once the grace ends", async () => {
    let now = 0; const broker = relay(() => now);
    connect(broker);
    const answer = broker.dispatch(run(), context());
    const id = broker.poll(owner, "device").operations[0]!.id;
    broker.result(owner, "device", id, 0, frame('{"value":1}\n'), false);
    now += 90_000 + 120_000 + 1;
    broker.handoffState();
    const text = await answer.text();
    expect(text).toContain('"code":"desktop_disconnected"');
    expect(() => broker.result(owner, "device", id, 1, frame('{"done":true}\n'), true, true)).toThrow("Operation unavailable");
  });

  it("holds nothing when resume is turned off", async () => {
    let now = 0; const broker = relay(() => now, 0);
    connect(broker);
    const answer = broker.dispatch(run(), context());
    expect(answer.headers.get("x-mycellios-desktop-resume")).toBeNull();
    broker.poll(owner, "device");
    now += 95_000; broker.handoffState();
    expect(await answer.text()).toContain("desktop_disconnected");
  });

  it("accepts a repeated frame once and asks for the missing one when a frame skips ahead", async () => {
    const broker = relay(); connect(broker);
    const answer = lines(broker.dispatch(run(), context()));
    const id = broker.poll(owner, "device").operations[0]!.id;
    broker.result(owner, "device", id, 0, frame('{"value":1}\n'), false);
    broker.result(owner, "device", id, 0, frame('{"value":1}\n'), false);
    let conflict: unknown;
    try { broker.result(owner, "device", id, 2, frame('{"value":3}\n'), false); } catch (error) { conflict = error; }
    expect(conflict).toBeInstanceOf(DesktopResumeConflict);
    expect((conflict as DesktopResumeConflict).expected).toBe(1);
    broker.result(owner, "device", id, 1, frame('{"value":2}\n'), false);
    expect((await answer.next())?.seq).toBe(0);
    expect((await answer.next())?.seq).toBe(1);
    // Nobody else's session can continue the run.
    expect(() => broker.result({ ...owner, sessionId: "attacker" }, "device", id, 2, frame("{}\n"), false)).toThrow("Operation unavailable");
  });

  it.each(["initial", "reattached"])("keeps an %s persistent session protected from replay beyond 24 hours", async stage => {
    let now = 0;
    const broker = relay(() => now);
    connect(broker);
    const request = { ...run(), persistentCodex: 1 as const };
    const operationId = crypto.randomUUID();
    const response = stage === "initial" ? broker.dispatch(request, context()) : broker.resume({
      botId: "bot", runId: "run", sessionId: request.sessionId, operationId, fromSeq: 0,
    }, context());
    const id = stage === "initial" ? broker.poll(owner, "device").operations[0]!.id : operationId;
    const answer = lines(response);
    const message = broker.dispatch({
      method: "agentMessage", botId: "bot", runId: "run", sessionId: request.sessionId, message: {},
    }, context());
    const callback = broker.poll(owner, "device").operations[0]!;
    broker.result(owner, "device", callback.id, 0, frame('{"done":true}\n'), true);
    await message.text();
    const ending = broker.result(owner, "device", id, 0, frame('{"done":true}\n'), true, true);
    expect(inner(await answer.next())).toBe('{"done":true}\n');
    expect(await answer.next()).toBeUndefined();
    await ending;
    now = 25 * 60 * 60_000;
    connect(broker);
    expect(() => broker.dispatch(request, context())).toThrow("already dispatched");
    now = 26 * 60 * 60_000 + 1;
    connect(broker);
    expect(() => broker.dispatch(request, context())).not.toThrow();
  });

  it("resumes on a relay that restarted, from the PC that still runs it and from the worker's last frame", async () => {
    const first = relay(); connect(first);
    const sessionId = crypto.randomUUID();
    const old = lines(first.dispatch(run(sessionId), context()));
    const id = first.poll(owner, "device").operations[0]!.id;
    first.result(owner, "device", id, 0, frame('{"value":"one"}\n'), false);
    first.result(owner, "device", id, 1, frame('{"value":"two"}\n'), false);
    expect((await old.next())?.seq).toBe(0);
    // The worker read frame 0 only; the old process goes away with frame 1 unread.
    first.close();
    await old.cancel();

    const next = relay();
    // A frame for a run the new relay has not seen yet waits for the worker, from a PC that keeps it.
    expect(() => next.result(owner, "device", id, 2, frame("{}\n"), false, true)).toThrow(DesktopRelayError);
    expect(() => next.result(owner, "device", id, 2, frame("{}\n"), false)).toThrow("Operation unavailable");
    const resume = { botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 1 };
    // The PC has not reconnected yet: the worker asks again later.
    expect(() => next.resume(resume, context())).toThrow(expect.objectContaining({ code: "desktop_resume_pending", status: 503 }));
    connect(next);
    const timers = vi.spyOn(globalThis, "setTimeout");
    let resumed: Response;
    try {
      resumed = next.resume(resume, context());
      expect(timers.mock.calls.some(([, ms]) => ms === 26 * 60 * 60_000)).toBe(true);
    } finally {
      timers.mockRestore();
    }
    expect(resumed.headers.get("x-mycellios-desktop-resume")).toBe("1");
    const answer = lines(resumed);
    // It is never offered to the PC as a start; the PC sees it as its running operation.
    const state = next.poll(owner, "device");
    expect(state.operations).toEqual([]);
    expect(state.active).toEqual([id]);
    // The PC's next frame is ahead of what the worker has: it sends again from frame 1.
    let conflict: unknown;
    try { next.result(owner, "device", id, 2, frame('{"value":"three"}\n{"done":true}\n'), true, true); } catch (error) { conflict = error; }
    expect(conflict).toMatchObject({ expected: 1 });
    next.result(owner, "device", id, 1, frame('{"value":"two"}\n'), false, true);
    const ending = next.result(owner, "device", id, 2, frame('{"value":"three"}\n{"done":true}\n'), true, true);
    expect(inner(await answer.next())).toBe('{"value":"two"}\n');
    expect(inner(await answer.next())).toBe('{"value":"three"}\n{"done":true}\n');
    expect(await answer.next()).toBeUndefined();
    await ending;
    // The segment stays fenced: the same run cannot start again on the new relay.
    expect(() => next.dispatch(run(crypto.randomUUID()), context())).toThrow("already dispatched");
  });

  it("refuses to resume a different session, a skipped frame or an ended run", async () => {
    const broker = relay(); connect(broker);
    const sessionId = crypto.randomUUID();
    broker.dispatch(run(sessionId), context());
    const id = broker.poll(owner, "device").operations[0]!.id;
    broker.result(owner, "device", id, 0, frame("{}\n"), false);
    expect(() => broker.resume({ botId: "bot", runId: "run", sessionId: crypto.randomUUID(), operationId: id, fromSeq: 1 }, context())).toThrow("cannot be resumed");
    expect(() => broker.resume({ botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 5 }, context())).toThrow("cannot be resumed");
    broker.resume({ botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 0, cancel: true }, context());
    expect(() => broker.resume({ botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 1 }, context())).toThrow("cannot be resumed");
    // A cancelled run is refused to the PC at once, even from a PC that keeps it for a resume.
    expect(() => broker.result(owner, "device", id, 1, frame("{}\n"), false, true)).toThrow("Operation unavailable");
  });

  it("detaches when the worker's stream drops and reattaches on the same relay", async () => {
    let now = 0; const broker = relay(() => now); connect(broker);
    const sessionId = crypto.randomUUID();
    const worker = new AbortController();
    const first = lines(broker.dispatch(run(sessionId), context(worker.signal)));
    const id = broker.poll(owner, "device").operations[0]!.id;
    broker.result(owner, "device", id, 0, frame('{"value":1}\n'), false);
    expect((await first.next())?.seq).toBe(0);
    worker.abort();
    // While no worker reads, the PC's frames wait (503) instead of being accepted and lost.
    expect(() => broker.result(owner, "device", id, 1, frame('{"value":2}\n'), false, true)).toThrow(expect.objectContaining({ status: 503 }));
    const answer = lines(broker.resume({ botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 1 }, context()));
    broker.result(owner, "device", id, 1, frame('{"value":2}\n'), false, true);
    expect(await answer.next()).toEqual({ seq: 1, data: frame('{"value":2}\n') });
    // A worker that never comes back: the run fails at the end of the grace, as a dropped stream did.
    const gone = new AbortController();
    const other = relay(() => now); connect(other);
    other.dispatch(run(), context(gone.signal));
    const otherId = other.poll(owner, "device").operations[0]!.id;
    gone.abort();
    now += 120_001;
    other.handoffState();
    expect(() => other.result(owner, "device", otherId, 0, frame("{}\n"), false, true)).toThrow("Operation unavailable");
  });

  it("fails at once a run the PC reports it no longer has", async () => {
    const first = relay(); connect(first);
    const sessionId = crypto.randomUUID();
    first.dispatch(run(sessionId), context());
    const id = first.poll(owner, "device").operations[0]!.id;
    first.result(owner, "device", id, 0, frame("{}\n"), false);
    first.close();
    const next = relay(); connect(next);
    const answer = next.resume({ botId: "bot", runId: "run", sessionId, operationId: id, fromSeq: 1 }, context());
    // A PC that restarted lists no such run and reports the delivery lost: nothing can continue it.
    next.result(owner, "device", id, 0, LOST, true);
    expect(await answer.text()).toContain('"code":"desktop_disconnected"');
  });

  it("waits the held poll of a PC whose run a restarted relay does not know yet", async () => {
    const broker = relay(); connect(broker);
    const pending = broker.waitPoll(owner, "device", AbortSignal.timeout(200), true, [crypto.randomUUID()]);
    let answered = false; void pending.then(() => { answered = true; }, () => { answered = true; });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(answered).toBe(false);
  });

  it("hands resumable runs to the next relay on shutdown and fails the rest", async () => {
    const broker = relay(); connect(broker);
    const resumable = broker.dispatch(run(), context());
    const plain = broker.dispatch({ ...run(), runId: "other", resumable: undefined }, context());
    const unsent = relay(); connect(unsent);
    const neverDelivered = unsent.dispatch(run(), context());
    for (const op of broker.poll(owner, "device").operations) broker.result(owner, "device", op.id, 0, frame("{}\n"), false);
    expect(broker.handoffState()).toMatchObject({ agentRuns: 2, resumableAgentRuns: 1 });
    broker.close();
    unsent.close();
    expect(await resumable.text()).toContain('{"detached":1}');
    expect(await plain.text()).toContain("relay_restarted");
    // A start the PC never received is not resumable: it waits for the PC as before.
    expect(await neverDelivered.text()).toContain('"dispatched":false');
    // A relay that is shutting down answers no poll as if its PC had nothing to run.
    await expect(broker.waitPoll(owner, "device", new AbortController().signal)).rejects.toMatchObject({ status: 503 });
  });
});
