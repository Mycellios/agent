import type { ThreadMessage, ThreadSnapshot } from "@mycellios/contracts";
import { describe, expect, it, vi } from "vitest";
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
  const tools = new RealtimeCallTools({
    botId: "bot-1",
    micoName: "Ada",
    callId: "call1",
    rpc,
    notify,
    hangUp,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
  return { tools: Object.assign(tools, { advance(ms: number) { clock += ms; } }), rpc, notify, hangUp };
}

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
        message("m3", "bot", "It is sunny."),
      ]),
    ]);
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
    const { tools } = setup([snapshot([]), snapshot([], { id: "one", status })]);
    tools.transcriptDone("item", "¿Cómo va el encargo?");
    expect(await tools.run("c", "ask_mico", '{"request":"comprueba el encargo"}')).toMatch(
      new RegExp("^" + prefix),
    );
  });

  it("does not announce a pending approval as finished", async () => {
    const { tools, notify } = setup([
      snapshot([]),
      snapshot([], { id: "run-1", status: "running" }),
      snapshot([approval()], { id: "run-1", status: "waiting_input" }),
    ]);
    tools.transcriptDone("item", "Comprueba el borrador");
    await tools.run("c", "ask_mico", '{"request":"comprueba el borrador"}');
    await vi.waitFor(() => expect(notify).toHaveBeenCalledOnce());
    expect(notify.mock.calls[0]?.[0]).toContain("WAITING FOR APPROVAL");
    expect(notify.mock.calls[0]?.[0]).not.toContain("finished");
  });

  it("excludes draft and subagent messages when recalling a previous call", async () => {
    const { tools } = setup([snapshot([
      message("saved", "bot", "Confirmado con recibo"),
      message("progress:1", "bot", "Borrador"),
      message("subagent:1", "bot", "Trabajo interno"),
    ])]);
    const result = await tools.run("read", "read_conversation", "{}");
    expect(result).toContain("Confirmado con recibo");
    expect(result).not.toMatch(/Borrador|Trabajo interno/);
  });

  it("hands back a receipt for slow work and mentions the result later", async () => {
    const running = snapshot([message("m1", "bot", "Hi")], { id: "run-2", status: "running" });
    const done = snapshot(
      [message("m1", "bot", "Hi"), message("m9", "bot", "The report is ready.")],
      {
        id: "run-2",
        status: "completed",
      },
    );
    const snapshots = [snapshot([message("m1", "bot", "Hi")]), ...Array(40).fill(running), done];
    const { tools, notify } = setup(snapshots);
    tools.transcriptDone("item-1", "write the report");
    const output = await tools.run("c1", "ask_mico", '{"request":"write the report"}');
    expect(output).toMatch(/^STILL WORKING/);
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith(expect.stringContaining("The report is ready.")),
    );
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
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Todo listo."));
    expect(rpc.threads.send).toHaveBeenCalledOnce();
  } finally { tools.close(); vi.useRealTimers(); }
});
