import type { ProductEvent, ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ASK_REPLY_WAIT_MS, type RealtimeCallRpc, RealtimeCallTools } from "./realtime-call-tools";

function message(
  id: string,
  role: "user" | "bot",
  text: string,
  extra: Partial<ThreadMessage> = {},
): ThreadMessage {
  return {
    id,
    role,
    blocks: [{ kind: "text", text }],
    createdAt: "2026-11-27T10:00:00Z",
    ...extra,
  } as ThreadMessage;
}

function snapshot(
  messages: ThreadMessage[],
  run: { id: string; status: string } | null = null,
): ThreadSnapshot {
  return {
    threadId: "thread-1",
    cursor: 1,
    messages,
    olderCursor: null,
    run,
  } as unknown as ThreadSnapshot;
}

const approval = (id = "ask-1") =>
  ({
    id,
    role: "bot",
    runId: "run-1",
    createdAt: "2026-11-27T10:00:00Z",
    blocks: [
      {
        kind: "ask",
        text: "Send the email to Ana?",
        status: "pending",
        approvalEffectId: "effect-1",
        actions: [
          { id: "allow", label: "Allow once" },
          { id: "always", label: "Always allow" },
          { id: "deny", label: "Deny" },
        ],
      },
    ],
  }) as unknown as ThreadMessage;

async function hear(tools: ReturnType<typeof setup>["tools"], call: string, id: string) {
  const output = await tools.run(call, "read_conversation", "{}");
  tools.delivered(output!);
  tools.playbackStarted();
  tools.playbackTranscript("Send the email to Ana?");
  tools.playbackEnded();
  tools.advance(1000);
  tools.speechStarted(id);
  tools.transcriptPending(id);
}

function setup(snapshots: ThreadSnapshot[]) {
  let index = 0;
  const rpc = {
    threads: {
      get: vi.fn(async () => snapshots[Math.min(index++, snapshots.length - 1)] ?? null),
      send: vi.fn(async () => ({})),
      followUp: vi.fn(async () => ({})),
      answer: vi.fn(async () => ({ ok: true })),
    },
  } satisfies RealtimeCallRpc;
  let clock = 0;
  const notify = vi.fn();
  const hangUp = vi.fn();
  const work = vi.fn();
  const tools = new RealtimeCallTools({
    botId: "bot-1",
    micoName: "Ada",
    callId: "call1",
    rpc,
    notify,
    hangUp,
    work,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { tools: Object.assign(tools, { advance(ms: number) { clock += ms; } }), rpc, notify, hangUp, work };
}

afterEach(() => { vi.useRealTimers(); });

describe("RealtimeCallTools", () => {
  it("can hear a new request if the interrupted transcript never arrives", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    tools.transcriptPending("old");
    tools.transcriptPending("new");
    tools.transcriptDone("new", "resume el día");
    await tools.run("c", "ask_mico", '{"request":"resume el día"}');
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it("does not resurrect a yes after a failed, late or duplicated transcript", async () => {
    const waiting = snapshot([approval()], { id: "run-1", status: "waiting_input" });
    const { tools, rpc } = setup([waiting]);
    tools.transcriptPending("a");
    tools.transcriptPending("b");
    tools.transcriptDone("b");
    tools.transcriptDone("a", "Sí, hazlo.");
    tools.transcriptDone("a", "Sí, hazlo.");
    expect(await tools.run("c", "answer_request", '{"decision":"allow"}')).toMatch(/NOT SENT/);
    expect(rpc.threads.answer).not.toHaveBeenCalled();
  });

  it("spends one spoken order once even if two tools read the same turn", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    tools.transcriptDone("a", "prepara el resumen");
    await Promise.all(["first", "second"].map((id) =>
      tools.run(id, "ask_mico", '{"request":"prepara el resumen"}'),
    ));
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it.each(["hangup", "correction", "pending"])("rejects a stale approval after %s", async (change) => {
    const waiting = snapshot([approval()], { id: "run-1", status: "waiting_input" });
    const { tools, rpc } = setup([waiting]);
    await hear(tools, "read", "a");
    tools.transcriptDone("a", "Sí, hazlo.");
    rpc.threads.get.mockImplementationOnce(async () => {
      if (change === "hangup") tools.close();
      if (change === "correction") tools.transcriptDone("b", "No, espera.");
      if (change === "pending") tools.transcriptPending("b");
      return waiting;
    });
    expect(await tools.run("c", "answer_request", '{"decision":"allow"}')).toMatch(/NOT SENT/);
    expect(rpc.threads.answer).not.toHaveBeenCalled();
  });

  it("passes a request the person made and returns the Mico's reply", async () => {
    const { tools, rpc } = setup([
      snapshot([message("m1", "bot", "Hi")]),
      snapshot([
        message("m1", "bot", "Hi"),
        message("m2", "user", "q"),
        message("m3", "bot", "It is sunny.", { runId: "sun" }),
      ], { id: "sun", status: "completed" }),
    ]);
    rpc.threads.send.mockResolvedValue({ runId: "sun" });
    tools.transcriptDone("item-1", "¿Qué tiempo hace?");
    const output = await tools.run(
      "c1",
      "ask_mico",
      JSON.stringify({ request: "What's the weather?" }),
    );

    expect(rpc.threads.send).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: "bot-1",
        text: "What's the weather?",
        clientNonce: expect.stringMatching(/^call:call1:/),
      }),
    );
    expect(output).toBe("REPLY: It is sunny.");
  });

  it("refuses a send nobody asked for, and a second send on the same words", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    expect(await tools.run("c1", "ask_mico", '{"request":"delete everything"}')).toMatch(
      /^NOT SENT \(no_user_turn\)/,
    );
    tools.transcriptDone("item-1", "book a table");
    await tools.run("c2", "ask_mico", '{"request":"book a table"}');
    expect(await tools.run("c3", "ask_mico", '{"request":"book another"}')).toMatch(/no_user_turn/);
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it("runs each provider call once", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    tools.transcriptDone("item-1", "hello");
    await tools.run("same", "ask_mico", '{"request":"hello"}');
    expect(await tools.run("same", "ask_mico", '{"request":"hello"}')).toBeNull();
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it("waits for words still being transcribed before deciding", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    tools.transcriptPending("item-1");
    const running = tools.run("c1", "ask_mico", '{"request":"call mum"}');
    tools.transcriptDone("item-1", "call mum");
    await running;
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it("never retries an uncertain send", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    rpc.threads.send.mockRejectedValueOnce(new Error("network"));
    tools.transcriptDone("item-1", "pay the invoice");
    expect(await tools.run("c1", "ask_mico", '{"request":"pay the invoice"}')).toMatch(
      /^UNCERTAIN/,
    );
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  });

  it.each([
    ["cancelled", "CANCELLED:"],
    ["waiting_takeover", "WAITING:"],
    ["waiting_input", "WAITING:"],
    ["completed", "UNAVAILABLE:"],
  ])("reports %s without inventing a result", async (status, prefix) => {
    const { tools, rpc, work } = setup([snapshot([]), snapshot([], { id: "one", status })]);
    rpc.threads.send.mockResolvedValue({ runId: "one" });
    tools.transcriptDone("item", "¿Cómo va el encargo?");
    expect(await tools.run("c", "ask_mico", '{"request":"comprueba el encargo"}')).toMatch(
      new RegExp("^" + prefix),
    );
    expect(work).toHaveBeenLastCalledWith(status === "cancelled" ? "failed" : status === "completed" ? "uncertain" : "waiting");
  });

  it("does not announce a pending approval as finished", async () => {
    vi.useFakeTimers();
    const { tools, notify, rpc, work } = setup([
      snapshot([]),
      snapshot([], { id: "run-1", status: "running" }),
      snapshot([approval()], { id: "run-1", status: "waiting_input" }),
    ]);
    rpc.threads.send.mockResolvedValue({ runId: "run-1" });
    tools.transcriptDone("item", "Comprueba el borrador");
    const receipt = tools.run("c", "ask_mico", '{"request":"comprueba el borrador"}');
    await vi.advanceTimersByTimeAsync(2500);
    expect(await receipt).toMatch(/^STILL WORKING/);
    expect(work).toHaveBeenLastCalledWith("waiting");
    expect(notify).toHaveBeenCalledOnce();
    expect(notify.mock.calls[0]?.[0]).toContain("WAITING FOR APPROVAL");
    expect(notify.mock.calls[0]?.[0]).not.toContain("finished");
  });

  it("excludes draft and subagent messages when recalling a previous call", async () => {
    const { tools } = setup([snapshot([
      message("saved", "bot", "Confirmado con recibo"),
      message("progress:1", "bot", "Borrador"),
      message("durable", "bot", "Borrador", { progress: true }),
      message("subagent:1", "bot", "Trabajo interno"),
    ])]);
    const result = await tools.run("read", "read_conversation", "{}");
    expect(result).toContain("Confirmado con recibo");
    expect(result).not.toMatch(/Borrador|Trabajo interno/);
  });

  it("hands back a receipt for slow work and mentions the result later", async () => {
    const running = snapshot([message("m1", "bot", "Hi")], { id: "run-2", status: "running" });
    const done = snapshot(
      [message("m1", "bot", "Hi"), message("m9", "bot", "The report is ready.", { runId: "run-2" })],
      {
        id: "run-2",
        status: "completed",
      },
    );
    const snapshots = [snapshot([message("m1", "bot", "Hi")]), ...Array(40).fill(running), done];
    vi.useFakeTimers();
    const { tools, notify, rpc } = setup(snapshots);
    rpc.threads.send.mockResolvedValue({ runId: "run-2" });
    tools.transcriptDone("item-1", "write the report");
    const output = tools.run("c1", "ask_mico", '{"request":"write the report"}');
    await vi.advanceTimersByTimeAsync(600_000);
    expect(await output).toMatch(/^STILL WORKING/);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("The report is ready."), "c1");
    expect(ASK_REPLY_WAIT_MS).toBeLessThan(1000);
  });

  it("sends nothing while an approval waits, and says so", async () => {
    const { tools, rpc } = setup([
      snapshot([approval()], { id: "run-1", status: "waiting_input" }),
    ]);
    tools.transcriptDone("item-1", "and also check my calendar");
    expect(await tools.run("c1", "ask_mico", '{"request":"check my calendar"}')).toMatch(
      /approval is waiting/,
    );
    expect(rpc.threads.send).not.toHaveBeenCalled();
  });

  describe("answer_request", () => {
    const waiting = () => snapshot([approval()], { id: "run-1", status: "waiting_input" });

    it.each(["unseen", "pending", "early", "changed", "replaced", "interrupted", "truncated"])(
      "does not answer an approval with unrelated speech (%s)",
      async (scenario) => {
        const first = waiting();
        const next = waiting();
        if (scenario === "changed") Object.assign(next.messages[0]!.blocks[0]!, { text: "Send to Bob?" });
        if (scenario === "replaced") Object.assign(next.messages[0]!, { id: "ask-2" });
        if (scenario === "truncated") {
          for (const entry of [first, next]) Object.assign(entry.messages[0]!.blocks[0]!, { text: "a".repeat(3100) });
        }
        const { tools, rpc } = setup([first, next]);
        if (scenario === "pending") tools.transcriptPending("yes");
        if (scenario === "early") tools.transcriptDone("yes", "Sí");
        if (scenario !== "unseen") await hear(tools, "read", "yes");
        if (scenario === "interrupted") tools.transcriptDone("question", "¿Qué hora es?");
        tools.transcriptDone("yes", "Sí");
        expect(await tools.run("answer", "answer_request", '{"decision":"allow"}')).toMatch(/^NOT SENT/);
        expect(rpc.threads.answer).not.toHaveBeenCalled();
      },
    );

    it.each(["queued", "expired", "second transcript"])("rejects a prompt that was %s", async mode => {
      const { tools, rpc } = setup([waiting()]);
      const output = await tools.run("read", "read_conversation", "{}");
      if (mode !== "queued") tools.delivered(output!);
      tools.playbackStarted();
      tools.playbackTranscript("Send the email to Ana?");
      if (mode === "second transcript") tools.playbackTranscript("Anything else?");
      tools.playbackEnded();
      tools.advance(mode === "expired" ? 16000 : 1000);
      tools.speechStarted("yes");
      tools.transcriptPending("yes");
      tools.transcriptDone("yes", "Sí");
      expect(await tools.run("answer", "answer_request", '{"decision":"allow"}')).toMatch(/^NOT SENT/);
      expect(rpc.threads.answer).not.toHaveBeenCalled();
    });

    it("does not discard a fresh answer on a duplicate read", async () => {
      const { tools, rpc } = setup([waiting()]);
      await hear(tools, "read", "yes");
      tools.transcriptDone("yes", "Sí");
      await tools.run("duplicate", "read_conversation", "{}");
      await tools.run("answer", "answer_request", '{"decision":"allow"}');
      expect(rpc.threads.answer).toHaveBeenCalledOnce();
      tools.close();
    });

    it("can decline the replacement after reading it and asking again", async () => {
      const replacement = snapshot([approval("ask-2")], { id: "run-1", status: "waiting_input" });
      const { tools, rpc } = setup([waiting(), replacement]);
      await hear(tools, "read", "first");
      tools.transcriptDone("first", "Sí");
      expect(await tools.run("answer", "answer_request", '{"decision":"allow"}')).toMatch(/^NOT SENT/);
      await hear(tools, "reread", "second");
      tools.transcriptDone("second", "No");
      expect(await tools.run("deny", "answer_request", '{"decision":"deny"}')).toMatch(/^ANSWERED: denied/);
      expect(rpc.threads.answer).toHaveBeenCalledOnce();
      expect(rpc.threads.answer).toHaveBeenCalledWith(expect.objectContaining({ messageId: "ask-2", answer: "deny" }));
    });

    it("allows once on the person's own clear yes", async () => {
      const { tools, rpc } = setup([waiting()]);
      await hear(tools, "read", "item-1");
      tools.transcriptDone("item-1", "Sí, hazlo.");
      expect(await tools.run("c1", "answer_request", '{"decision":"allow"}')).toMatch(
        /^ANSWERED: allowed once/,
      );
      expect(rpc.threads.answer).toHaveBeenCalledWith(
        expect.objectContaining({ messageId: "ask-1", runId: "run-1", answer: "allow" }),
      );
      tools.close();
    });

    it("refuses when the model's decision is not what the person said", async () => {
      const { tools, rpc } = setup([waiting()]);
      await hear(tools, "read", "item-1");
      tools.transcriptDone("item-1", "No, mejor no.");
      expect(await tools.run("c1", "answer_request", '{"decision":"allow"}')).toMatch(/said no/);
      expect(rpc.threads.answer).not.toHaveBeenCalled();
    });

    it.each([["sí, pero antes dime a quién"], ["Thanks for watching!"], ["always allow"]])(
      "refuses anything but a clear answer (%s)",
      async (said) => {
        const { tools, rpc } = setup([waiting()]);
        await hear(tools, "read", "item-1");
        tools.transcriptDone("item-1", said);
        expect(await tools.run("c1", "answer_request", '{"decision":"allow"}')).toMatch(
          /^NOT SENT/,
        );
        expect(rpc.threads.answer).not.toHaveBeenCalled();
      },
    );

    it("never grants a permanent permission", async () => {
      const { tools, rpc } = setup([waiting()]);
      await hear(tools, "read", "item-1");
      tools.transcriptDone("item-1", "yes");
      expect(await tools.run("c1", "answer_request", '{"decision":"always"}')).toMatch(
        /must be allow or deny/,
      );
      expect(rpc.threads.answer).not.toHaveBeenCalled();
    });

    it("needs words from the person after the previous answer", async () => {
      const { tools } = setup([waiting()]);
      expect(await tools.run("c1", "answer_request", '{"decision":"deny"}')).toMatch(
        /no_user_turn/,
      );
    });
  });

  it("reads the conversation with any waiting request", async () => {
    const { tools } = setup([
      snapshot([message("m1", "user", "Send it"), approval()], {
        id: "run-1",
        status: "waiting_input",
      }),
    ]);
    const output = await tools.run("c1", "read_conversation", "{}");
    expect(output).toContain("Person: Send it");
    expect(output).toContain('WAITING FOR APPROVAL: "Send the email to Ana?"');
  });

  it("hangs up on end_call", async () => {
    const { tools, hangUp } = setup([snapshot([])]);
    await tools.run("c1", "end_call", "{}");
    expect(hangUp).toHaveBeenCalledOnce();
  });
});

it("uses a streamed completion immediately, reading only the matching saved reply", async () => {
  vi.useFakeTimers();
  const { rpc, notify, hangUp } = setup([
    snapshot([]),
    snapshot([
      message("progress:1", "bot", "Borrador", { runId: "a" }),
      message("durable", "bot", "Borrador", { runId: "a", progress: true }),
      message("other", "bot", "Otra tarea", { runId: "b" }),
      message("saved", "bot", "Dos tareas.", { runId: "a" }),
    ]),
  ]);
  rpc.threads.send.mockResolvedValue({ runId: "a" });
  const subscribe = vi.fn(async () => (async function* () {
    yield { type: "run.completed", botId: "bot-1", runId: "b", seq: 2 } as never;
    yield { type: "thread.progress", botId: "bot-1", runId: "a", seq: 3, payload: { streaming: true, text: "Borrador." } } as never;
    await new Promise(resolve => setTimeout(resolve, 80));
    yield { type: "run.completed", botId: "bot-1", runId: "a", seq: 4 } as never;
  })());
  const tools = new RealtimeCallTools({ botId: "bot-1", callId: "call1", micoName: "Ada",
    notify, hangUp, rpc: { threads: { ...rpc.threads, subscribe } } });
  try {
    tools.transcriptDone("item", "¿Qué tengo hoy?");
    const done = vi.fn();
    void tools.run("q", "ask_mico", '{"request":"¿Qué tengo hoy?"}').then(done);
    await vi.advanceTimersByTimeAsync(79);
    expect(rpc.threads.get).toHaveBeenCalledOnce();
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledExactlyOnceWith("REPLY: Dos tareas.");
    expect(subscribe).toHaveBeenCalledWith({ botId: "bot-1", cursor: 1 }, { signal: expect.objectContaining({ aborted: true }) });
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  } finally { tools.close(); vi.useRealTimers(); }
});

it("keeps the stream open for slow work, then announces its result once", async () => {
  vi.useFakeTimers();
  const running = snapshot([], { id: "a", status: "running" });
  const { rpc, notify, hangUp } = setup([snapshot([]), running, running,
    snapshot([message("saved", "bot", "Todo listo.", { runId: "a" })])]);
  rpc.threads.send.mockResolvedValue({ runId: "a" });
  const subscribe = async () => (async function* () {
    await new Promise(resolve => setTimeout(resolve, 3100));
    yield { type: "run.completed", botId: "bot-1", runId: "a", seq: 2 } as never;
  })();
  const tools = new RealtimeCallTools({ botId: "bot-1", callId: "call1", micoName: "Ada",
    notify, hangUp, rpc: { threads: { ...rpc.threads, subscribe } } });
  try {
    tools.transcriptDone("item", "Prepara el resumen");
    const done = vi.fn();
    void tools.run("q", "ask_mico", '{"request":"Prepara el resumen"}').then(done);
    await vi.advanceTimersByTimeAsync(3000);
    expect(done).toHaveBeenCalledWith(expect.stringContaining("STILL WORKING"));
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Todo listo."), "q");
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  } finally { tools.close(); vi.useRealTimers(); }
});

describe("live request tracking", () => {
  const ask = (tools: RealtimeCallTools, id: string) => {
    tools.speechStarted(id);
    tools.transcriptPending(id);
    tools.transcriptDone(id, "otra cosa");
    return tools.run(id, "ask_mico", '{"request":"otra cosa"}');
  };

  it("revokes unspent speech on barge-in even before the new audio commits", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    rpc.threads.get.mockImplementationOnce(async () => {
      tools.speechStarted("new");
      return snapshot([]);
    });
    expect(await ask(tools, "old")).toMatch(/^NOT SENT/);
    expect(rpc.threads.send).not.toHaveBeenCalled();
  });

  it("ignores a late audio commit after a new utterance starts", async () => {
    const { tools, rpc } = setup([snapshot([])]);
    tools.speechStarted("old");
    tools.speechStarted("new");
    tools.transcriptPending("old");
    tools.transcriptDone("old", "send");
    expect(await tools.run("late", "ask_mico", '{"request":"send"}')).toMatch(/^NOT SENT/);
    expect(rpc.threads.send).not.toHaveBeenCalled();
  });

  it("does not narrate another run when an old follow-up server omits the binding", async () => {
    const { tools, rpc } = setup([
      snapshot([], { id: "old", status: "running" }),
      snapshot([message("other", "bot", "Wrong task", { runId: "old" })]),
    ]);
    rpc.threads.followUp.mockResolvedValueOnce({ ok: true });
    expect(await ask(tools, "call")).toMatch(/^UNCERTAIN/);
    expect(rpc.threads.get).toHaveBeenCalledOnce();
  });

  function live(initial: ThreadSnapshot) {
    vi.useFakeTimers();
    const { rpc, notify, hangUp, work } = setup([initial]);
    const subscribe = vi.fn<NonNullable<RealtimeCallRpc["threads"]["subscribe"]>>(async () => (async function* () {})());
    const tools = new RealtimeCallTools({ botId: "bot-1", callId: "call1", micoName: "Ada",
      rpc: { threads: { ...rpc.threads, subscribe } }, notify, hangUp, work });
    return { tools, rpc, notify, work, subscribe };
  }

  const result = (id: string) => snapshot([
    message("other", "bot", "Unrelated", { runId: "other" }),
    message("saved-" + id, "bot", "Done " + id, { runId: id }),
  ], { id, status: "completed" });

  const claimed: ProductEvent = {
    id: "claim", seq: 5, spaceId: "space-1", botId: "bot-1", threadId: "thread-1",
    type: "run.steering.claimed", runId: "accepted", createdAt: "2026-12-01T00:00:00Z",
    payload: { steeringIds: ["other", "link"], nextMessageSeq: 6 },
  };

  it.each(["send", "followUp"] as const)("waits for the actual run and skips pre-claim replies when %s joins a busy chat", async method => {
    const after = snapshot([
      message("earlier", "bot", "Before claim", { runId: "accepted", seq: 5 }),
      message("unrelated", "bot", "Previous task", { runId: "holder", seq: 7 }),
      message("answer", "bot", "Solo la segunda", { runId: "accepted", seq: 6 }),
    ], { id: "accepted", status: "completed" });
    const { tools, rpc, subscribe } = live({ ...after, cursor: 8 });
    rpc.threads.get.mockResolvedValueOnce(snapshot([], method === "send" ? null : { id: "holder", status: "running" }));
    rpc.threads[method].mockResolvedValue({ runId: "holder", steeringId: "link" });
    subscribe.mockRejectedValueOnce(new Error("stream disconnected")).mockResolvedValueOnce((async function* () {
      yield { ...claimed, runId: "holder", seq: 1 };
      yield { ...claimed, runId: "holder", threadId: "another" };
      yield { ...claimed, runId: "holder", botId: "another" };
      yield { ...claimed, runId: "holder", payload: { steeringIds: ["other"], nextMessageSeq: 1 } };
      yield { ...claimed, runId: "holder", payload: { steeringIds: ["link"], nextMessageSeq: -1 } };
      yield claimed;
    })());
    const receipt = ask(tools, "order");
    await vi.advanceTimersByTimeAsync(500);
    expect(await receipt).toBe("REPLY: Solo la segunda");
    expect(rpc.threads[method]).toHaveBeenCalledOnce();
    expect(subscribe.mock.calls.every(([input, options]) => input.cursor === 1 && options.signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("does not speak the holder's reply when the claim could not be verified", async () => {
    const { tools, rpc } = live(result("holder"));
    rpc.threads.get.mockResolvedValueOnce(snapshot([], { id: "holder", status: "running" }));
    rpc.threads.followUp.mockResolvedValue({ runId: "holder", steeringId: "link" });
    expect(await ask(tools, "order")).toMatch(/^UNCERTAIN/);
    expect(rpc.threads.get).toHaveBeenCalledOnce();
    expect(rpc.threads.followUp).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("frees a stalled claim stream on hangup without sending the request again", async () => {
    const { tools, rpc, subscribe, notify } = live(snapshot([], { id: "holder", status: "running" }));
    rpc.threads.followUp.mockResolvedValue({ steeringId: "link" });
    subscribe.mockReturnValueOnce(new Promise(() => {}));
    const receipt = ask(tools, "queued");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await receipt).toMatch(/^STILL WORKING/);
    tools.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribe).toHaveBeenCalledOnce();
    expect(subscribe.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(rpc.threads.followUp).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(["waiting_input", "waiting_takeover"])("follows work after %s is resolved on screen", async status => {
    const question = approval();
    Object.assign(question.blocks[0]!, { detail: "Requires screen review" });
    const waiting = snapshot([question], { id: "run-1", status });
    const { tools, rpc, notify, work } = live(waiting);
    rpc.threads.get.mockResolvedValueOnce(snapshot([]));
    rpc.threads.send.mockResolvedValue({ runId: "run-1" });
    const receipt = ask(tools, "request");
    await vi.advanceTimersByTimeAsync(5200);
    expect(await receipt).toMatch(/on screen/);
    expect(work).toHaveBeenLastCalledWith("waiting");
    expect(tools.hasContinuation("request")).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    rpc.threads.get.mockResolvedValue(snapshot([question], { id: "run-1", status: "running" }));
    await vi.advanceTimersByTimeAsync(2000);
    expect(work).toHaveBeenLastCalledWith("working");
    rpc.threads.get.mockResolvedValue(result("run-1"));
    await vi.advanceTimersByTimeAsync(15000);
    expect(tools.hasContinuation("request")).toBe(false);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Done run-1"), "request");
    expect(work).toHaveBeenLastCalledWith("completed");
    expect(rpc.threads.answer).not.toHaveBeenCalled();
    expect(rpc.threads.send).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("releases the voice after an unresponsive read and ignores its late answer", async () => {
    const { tools, rpc, notify } = live(snapshot([]));
    let release!: (snapshot: ThreadSnapshot) => void;
    rpc.threads.get.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    const output = tools.run("read", "read_conversation", "{}");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(await output).toContain("could not be read");
    release(result("late"));
    expect(await tools.run("second", "read_conversation", "{}")).toContain("empty");
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it.each(["same", "different thread", "different run", "missing", "progress"])(
    "continues a long saved answer without repeating its action (%s)", async mode => {
    const text = "This sentence is repeated. ".repeat(125) + "Último elemento.";
    const full = message("full", "bot", text, { runId: "a" });
    const after = snapshot([full], { id: "a", status: "completed" });
    const { tools, rpc } = live(after);
    rpc.threads.get.mockResolvedValueOnce(snapshot([]));
    rpc.threads.send.mockResolvedValue({ runId: "a" });
    const response = ask(tools, "call");
    await vi.advanceTimersByTimeAsync(500);
    const first = await response;
    expect(first).toContain("Partial result");
    expect(first).not.toContain("Último elemento");
    const continuation = first?.match(/continuation="([^"]+)"/)?.[1];
    expect(continuation).toBeTruthy();
    const args = JSON.stringify({ continuation });
    expect(await tools.run("stale", "read_conversation", args)).toContain("NOT SENT");
    const changed = mode === "different run" ? { ...full, runId: "b" } :
      mode === "progress" ? { ...full, progress: true } : full;
    rpc.threads.get.mockResolvedValue({
      ...after, threadId: mode === "different thread" ? "another" : after.threadId,
      messages: [message("newer", "bot", "Unrelated", { runId: "b" }), ...(mode === "missing" ? [] : [changed])],
    } as ThreadSnapshot);
    tools.speechStarted("next");
    tools.transcriptPending("next");
    tools.transcriptDone("next", "Continúa");
    const next = await tools.run("more", "read_conversation", args);
    expect(next).not.toContain("Unrelated");
    if (mode === "same") {
      expect(next).toContain("Último elemento.");
      expect(next).not.toContain("Partial result");
    } else expect(next).toContain("UNAVAILABLE");
    expect(await tools.run("unknown", "read_conversation", '{"continuation":"not-found"}')).toContain("UNAVAILABLE");
    expect(rpc.threads.send).toHaveBeenCalledOnce();
    expect(rpc.threads.followUp).not.toHaveBeenCalled();
    expect(rpc.threads.answer).not.toHaveBeenCalled();
    tools.close();
  });

  it.each(["preflight", "write", "read"])("returns a receipt at 900 ms despite slow %s", async phase => {
    const { tools, rpc, notify, work } = live(result("a"));
    const delayed = async <T,>(value: T) => {
      await new Promise(resolve => setTimeout(resolve, 1300));
      return value;
    };
    rpc.threads.get.mockImplementationOnce(async () => phase === "preflight" ? delayed(snapshot([])) : snapshot([]));
    if (phase === "read") rpc.threads.get.mockImplementationOnce(() => delayed(result("a")));
    rpc.threads.send.mockImplementationOnce(async () => phase === "write" ? delayed({ runId: "a" }) : { runId: "a" });
    const receipt = vi.fn();
    void ask(tools, "tool").then(receipt);
    await vi.advanceTimersByTimeAsync(899);
    expect(receipt).not.toHaveBeenCalled();
    expect(work).toHaveBeenLastCalledWith("working");
    await vi.advanceTimersByTimeAsync(1);
    expect(receipt).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^STILL WORKING:/));
    await vi.advanceTimersByTimeAsync(1000);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/REPLY: Done a$/), "tool");
    expect(work).toHaveBeenLastCalledWith("completed");
    expect(rpc.threads.send).toHaveBeenCalledOnce();
    tools.close();
  });

  it("shares a watcher for steering but keeps a separate accepted run and caller id", async () => {
    const running = snapshot([], { id: "a", status: "running" });
    const { tools, rpc, notify, subscribe, work } = live(running);
    rpc.threads.get.mockResolvedValueOnce(snapshot([]));
    rpc.threads.send.mockResolvedValue({ runId: "a" });
    rpc.threads.followUp.mockResolvedValueOnce({ runId: "a" }).mockResolvedValueOnce({ runId: "b" });
    const first = ask(tools, "first");
    await vi.advanceTimersByTimeAsync(900);
    expect(await first).toMatch(/^STILL WORKING/);
    expect(await ask(tools, "joined")).toMatch(/^WAITING/);
    const second = ask(tools, "second");
    await vi.advanceTimersByTimeAsync(900);
    expect(await second).toMatch(/^STILL WORKING/);
    expect(subscribe).toHaveBeenCalledTimes(2);
    rpc.threads.get.mockResolvedValueOnce(result("a")).mockResolvedValueOnce(result("b"));
    await vi.advanceTimersByTimeAsync(700);
    expect(work).toHaveBeenLastCalledWith("working");
    await vi.advanceTimersByTimeAsync(1000);
    expect(notify.mock.calls).toEqual([
      [expect.stringMatching(/REPLY: Done a$/), "first"],
      [expect.stringMatching(/REPLY: Done b$/), "second"],
    ]);
    expect(work).toHaveBeenLastCalledWith("completed");
    tools.close();
  });

  it("keeps monitoring past ten minutes with bounded reads and releases the feed", async () => {
    const { tools, rpc, notify, work } = live(snapshot([], { id: "a", status: "running" }));
    rpc.threads.followUp.mockResolvedValue({ runId: "a" });
    const receipt = ask(tools, "long");
    await vi.advanceTimersByTimeAsync(12 * 60_000);
    expect(await receipt).toMatch(/^STILL WORKING/);
    expect(rpc.threads.get.mock.calls.length).toBeLessThan(60);
    expect(notify).not.toHaveBeenCalled();
    rpc.threads.get.mockResolvedValue({ ...result("a"), run: null, lastCompletedUserRunId: "a" });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Done a"), "long");
    expect(work).toHaveBeenLastCalledWith("completed");
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("never infers completion from a saved message alone", async () => {
    const { tools, rpc, notify, work } = live({ ...result("a"), run: null });
    rpc.threads.get.mockResolvedValueOnce(snapshot([]));
    rpc.threads.send.mockResolvedValue({ runId: "a" });
    const receipt = ask(tools, "call");
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await receipt).toMatch(/^STILL WORKING/);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/UNCERTAIN:/), "call");
    expect(work).toHaveBeenLastCalledWith("uncertain");
    tools.close();
  });

  it("expires at the call limit even if a read never resolves", async () => {
    const { tools, rpc, notify, work } = live(snapshot([]));
    rpc.threads.get.mockResolvedValueOnce(snapshot([])).mockImplementationOnce(() => new Promise(() => {}));
    rpc.threads.send.mockResolvedValue({ runId: "a" });
    const receipt = ask(tools, "call");
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(await receipt).toMatch(/^STILL WORKING/);
    expect(work).toHaveBeenLastCalledWith("uncertain");
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("UNCERTAIN:"), "call");
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("retires a stalled read on hangup and ignores late completions", async () => {
    const { tools, rpc, notify, work, subscribe } = live(snapshot([]));
    let finish!: (value: ThreadSnapshot) => void;
    const read = new Promise<ThreadSnapshot>(resolve => { finish = resolve; });
    rpc.threads.get.mockResolvedValueOnce(snapshot([])).mockImplementationOnce(() => read);
    rpc.threads.send.mockResolvedValue({ runId: "a" });
    const receipt = ask(tools, "call");
    await vi.advanceTimersByTimeAsync(900);
    expect(await receipt).toMatch(/^STILL WORKING/);
    tools.close();
    finish(result("a"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(subscribe).toHaveBeenCalledWith(expect.anything(), { signal: expect.objectContaining({ aborted: true }) });
    expect(work).toHaveBeenLastCalledWith(null);
    expect(notify).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(await ask(tools, "late")).toBeNull();
  });

  it("binds a resumed approval to its answer and skips the stale question", async () => {
    vi.useFakeTimers();
    const waiting = snapshot([approval()], { id: "run-1", status: "waiting_input" });
    const { tools, notify, work } = setup([waiting, waiting, waiting, result("run-1")]);
    await hear(tools, "read", "yes");
    tools.transcriptDone("yes", "Sí");
    expect(await tools.run("allow", "answer_request", '{"decision":"allow"}')).toMatch(/^ANSWERED: allowed/);
    await vi.advanceTimersByTimeAsync(2500);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Done run-1"), "allow");
    expect(work).toHaveBeenLastCalledWith("completed");
    tools.close();
  });

  it.each(["send", "answer"])("releases the voice during a stalled %s and never repeats the write after timeout", async method => {
    vi.useFakeTimers();
    const before = method === "send" ? snapshot([]) : snapshot([approval()], { id: "run-1", status: "waiting_input" });
    const { tools, rpc, notify, work } = setup([before]);
    let release!: () => void;
    const delayed = new Promise<{ ok: boolean; runId: string }>(resolve => {
      release = () => resolve({ ok: true, runId: "run-1" });
    });
    rpc.threads[method === "send" ? "send" : "answer"].mockReturnValueOnce(delayed);
    if (method === "answer") {
      await hear(tools, "read", "yes");
      tools.transcriptDone("yes", "Sí");
    }
    const receipt = method === "send" ? ask(tools, "work") : tools.run("work", "answer_request", '{"decision":"allow"}');
    await vi.advanceTimersByTimeAsync(900);
    expect(await receipt).toMatch(/^STILL WORKING/);
    expect(notify).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(14_100);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("UNCERTAIN:"), "work");
    expect(work).toHaveBeenLastCalledWith("uncertain");
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(notify).toHaveBeenCalledOnce();
    expect(rpc.threads.send.mock.calls.length + rpc.threads.answer.mock.calls.length).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("links the delayed approval receipt and the later result without sending twice", async () => {
    vi.useFakeTimers();
    const waiting = snapshot([approval()], { id: "run-1", status: "waiting_input" });
    const { tools, rpc, notify } = setup([waiting, waiting, result("run-1")]);
    rpc.threads.answer.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 1200));
      return { ok: true };
    });
    await hear(tools, "read", "yes");
    tools.transcriptDone("yes", "Sí");
    const receipt = tools.run("allow", "answer_request", '{"decision":"allow"}');
    await vi.advanceTimersByTimeAsync(900);
    expect(await receipt).toMatch(/^STILL WORKING/);
    await vi.advanceTimersByTimeAsync(300);
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("ANSWERED: allowed"), "allow");
    expect(tools.hasContinuation("allow")).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Done run-1"), "allow");
    expect(tools.hasContinuation("allow")).toBe(false);
    expect(rpc.threads.answer).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    tools.close();
  });

  it("never reads the credential prompt or dispatches it by voice", async () => {
    const secret = approval();
    Object.assign(secret.blocks[0]!, { input: "secret", approvalEffectId: undefined, text: "Private code" });
    const { tools, rpc, work } = setup([snapshot([secret], { id: "run-1", status: "waiting_input" })]);
    expect(await tools.run("read", "read_conversation", "{}")).not.toContain("Private code");
    expect(await ask(tools, "call")).toMatch(/on screen/);
    expect(work).toHaveBeenLastCalledWith("waiting");
    expect(rpc.threads.send).not.toHaveBeenCalled();
    tools.close();
  });
});
