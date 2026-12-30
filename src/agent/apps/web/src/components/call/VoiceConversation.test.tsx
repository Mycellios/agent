// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { callIdFromClientNonce } from "@mycellios/core";
import type { RpcClient } from "../../lib/rpc";
import { setGeneralPreferences } from "../../lib/general-preferences";
import type { VoiceOpeningConfirmation } from "../../lib/tts";

const audio = vi.hoisted(() => ({ listen: vi.fn(), stop: vi.fn(), speak: vi.fn(), silence: vi.fn() }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((text, part, index) => text + part + (values[index] ?? ""), ""), i18n: { locale: "en" } }) }));
vi.mock("@mycellios/ui-web", async () => ({ ...(await import("../../../../../packages/ui-web/src/components/ui/dropdown-menu")), BotAvatar: () => <span />, Button: ({ variant: _v, size: _s, ...props }: any) => <button {...props} /> }));
vi.mock("../IconTooltip", () => ({ IconTooltip: ({ children }: any) => children }));
const dictationWatchers = vi.hoisted(() => new Set<(state: { status: string; level?: number; transcript?: string }) => void>());
vi.mock("../../lib/dictation", () => ({ webSpeechAvailable: () => true, dictation: { listen: audio.listen, stop: audio.stop, subscribe: (fn: any) => { dictationWatchers.add(fn); return () => dictationWatchers.delete(fn); } } }));
vi.mock("../../lib/tts", () => ({ browserSpeechAvailable: () => true, speaker: { speak: audio.speak, stop: audio.silence, subscribe: () => () => {} } }));
const writes = vi.hoisted(() => ({
  trackLiveWrite: vi.fn((_id: string, request: Promise<unknown>) => request),
  finishAfterCallWrites: vi.fn((_id: string, close: () => Promise<unknown>) => { void close(); }),
}));
vi.mock("../../lib/call-session", () => ({ endCall: vi.fn(), ...writes }));
const live = vi.hoisted(() => ({ prime: vi.fn() }));
vi.mock("../../lib/live-transcription", () => ({
  LIVE_TRANSCRIPTION_STOPPED: "Live transcription stopped. Say that again.",
  primeLiveTranscription: live.prime,
}));
const realtime = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("../../lib/realtime-call", () => ({ connectRealtimeCall: realtime.connect }));
import { VoiceConversation } from "./VoiceConversation";
import { VoiceSession, type VoiceSessionControls } from "./VoiceSession";

let root: ReturnType<typeof createRoot> | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; vi.clearAllMocks(); vi.unstubAllGlobals(); });

it("ignores a previous failed turn and reads only the new reply in the owned task chat", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const get = vi.fn().mockResolvedValue({ cursor: 3, messages: [] });
  const send = vi.fn(async (_input: unknown, _options?: unknown) => {
    get.mockResolvedValueOnce({
      cursor: 3, messages: [], run: { id: "old-run", taskId: "old-turn", status: "failed" },
    }).mockResolvedValue({
      cursor: 6, activeRuns: [],
      run: { id: "voice-run", taskId: "voice-turn", status: "completed" },
      messages: [
        { id: "unrelated", runId: "old-run", role: "bot", blocks: [{ kind: "text", text: "No leer." }] },
        { id: "reply", runId: "voice-run", role: "bot", blocks: [{ kind: "text", text: "Listo." }] },
      ],
    });
    return { taskId: "voice-turn", runId: "voice-run", seq: 4 };
  });
  const client = { threads: { get, send } } as unknown as RpcClient;
  const close = vi.fn(), host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="owned-space" taskThreadId="private-task" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={close} onSettings={() => {}} transcribe />));
  expect(audio.listen).toHaveBeenCalledOnce();
  expect(audio.listen.mock.calls[0]![0]).toMatchObject({ spaceId: "owned-space" });
  const turn = audio.listen.mock.calls[0]![0] as { onFinal: (text: string) => void };
  setGeneralPreferences({ busyMessageMode: "steer" });
  try {
    await act(async () => { turn.onFinal("Hola"); });
  } finally {
    setGeneralPreferences({ busyMessageMode: "queue" });
  }
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0]![0]).toMatchObject({ botId: "mico", taskThreadId: "private-task", text: "Hola", clientNonce: expect.stringMatching(/^call:voice-[^:]+:/), delivery: "steer" });
  expect(send.mock.calls[0]![1]).toMatchObject({ context: { responseLocale: undefined } });
  expect(get.mock.calls.every(call => call[0].taskThreadId === "private-task")).toBe(true);
  await act(async () => {
    await vi.waitFor(() => expect(audio.speak).toHaveBeenCalledWith("Listo.", expect.objectContaining({ botId: "mico" })));
  });
  expect(audio.speak).toHaveBeenCalledOnce();
  expect(host.querySelector("[role=alert]")).toBeNull();
  await act(async () => root!.unmount()); root = undefined;
  expect(audio.stop).toHaveBeenCalledWith("cancel");
  expect(audio.silence).toHaveBeenCalled();
});

it("shows the call card in the chat once the conversation hears sound", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { useLiveVoiceCall } = await import("../../lib/live-voice-call");
  const seen: unknown[] = [];
  function Probe() { seen.push(useLiveVoiceCall("thread-1")); return null; }
  const get = vi.fn().mockResolvedValue({ threadId: "thread-1", cursor: 1, messages: [] });
  const client = { threads: { get, send: vi.fn() } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<><Probe /><VoiceConversation rpc={client} spaceId="owned-space" taskThreadId="private-task" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe /></>));
  expect(seen.at(-1)).toBeNull();
  await act(async () => { for (const watch of dictationWatchers) watch({ status: "listening", level: 0.02 }); });
  expect(seen.at(-1)).toBeNull();
  await act(async () => { for (const watch of dictationWatchers) watch({ status: "listening", level: 0.5 }); });
  expect(seen.at(-1)).toMatchObject({ threadId: "thread-1", callId: expect.stringMatching(/^voice-/) });
  await act(async () => root!.render(<Probe />));
  expect(seen.at(-1)).toBeNull();
});

it("closes with the farewell when the Mico hangs up", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const get = vi.fn().mockResolvedValue({ cursor: 1, messages: [] });
  const send = vi.fn(async () => {
    get.mockResolvedValue({
      cursor: 4, activeRuns: [],
      run: { id: "voice-run", taskId: "voice-turn", status: "completed" },
      messages: [{ id: "bye", runId: "voice-run", role: "bot", blocks: [{ kind: "voice_call", title: "Plan", farewell: "Hasta luego." }] }],
    });
    return { taskId: "voice-turn", runId: "voice-run", seq: 2 };
  });
  const client = { threads: { get, send } } as unknown as RpcClient;
  const close = vi.fn(), host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="owned-space" taskThreadId="private-task" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={close} onSettings={() => {}} transcribe />));
  const turn = audio.listen.mock.calls[0]![0] as { onFinal: (text: string) => void };
  await act(async () => { turn.onFinal("Cuelga"); });
  await act(async () => {
    await vi.waitFor(() => expect(audio.speak).toHaveBeenCalledWith("Hasta luego.", expect.anything()));
  });
  // Hanging up releases the microphone instead of listening again.
  await act(async () => { await vi.waitFor(() => expect(audio.stop).toHaveBeenCalled()); });
  // Only the first turn and its interruption listener; no new turn after the farewell.
  expect(audio.listen).toHaveBeenCalledTimes(2);
});

it.each(["voice-run", "continuation"])("follows the second turn claimed by %s in the same task chat", async (accepted) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const run = { id: "voice-run", taskId: "voice-turn", status: "running" };
  const threadId = "private-task";
  const subscribe = vi.fn(async function* ({ cursor }: { cursor: number }) {
    if (cursor === 1) yield {
      type: "run.steering.claimed", seq: 4, threadId, botId: "mico", runId: accepted,
      payload: { steeringIds: ["ticket"], nextMessageSeq: 4 },
    };
  });
  const get = vi.fn().mockResolvedValue({ threadId, cursor: 0, messages: [] });
  const send = vi.fn()
    .mockImplementationOnce(async () => {
      get.mockResolvedValue({ threadId, cursor: 1, messages: [], run });
      return { taskId: run.taskId, runId: run.id, seq: 1 };
    })
    .mockImplementationOnce(async () => {
      get.mockResolvedValue({
        threadId, cursor: 6, run: { id: accepted, taskId: "accepted-task", status: "completed" },
        messages: [
          { id: "old", runId: run.id, seq: 3, role: "bot", blocks: [{ kind: "text", text: "El mes completo." }] },
          { id: "reply", runId: accepted, seq: 4, role: "bot", blocks: [{ kind: "text", text: "Solo la última semana." }] },
        ],
      });
      return { taskId: run.taskId, runId: run.id, seq: 2, steeringId: "ticket" };
    });
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<VoiceConversation
    rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient}
    spaceId="owned-space" taskThreadId="private-task"
    bot={{ id: "mico", name: "Mico", color: "#9B5CF6", busyMessageMode: "steer" }}
    onClose={() => {}} onSettings={() => {}} transcribe
  />));
  await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Prepara el informe del mes."); });
  expect(send).toHaveBeenCalledOnce();
  expect(audio.speak).not.toHaveBeenCalled();
  await act(async () => { audio.listen.mock.calls[1]![0].onFinal("Espera, solo la última semana."); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]![0]).toMatchObject({
    botId: "mico", taskThreadId: "private-task", text: "Espera, solo la última semana.", delivery: "steer",
  });
  expect(audio.speak).toHaveBeenCalledOnce();
  expect(audio.speak).toHaveBeenCalledWith("Solo la última semana.", expect.objectContaining({ botId: "mico" }));
  expect(subscribe).toHaveBeenLastCalledWith(
    { botId: "mico", taskThreadId: threadId, cursor: 1 }, expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
});

// Group sends persist just the first run on the user row. The event carries all
// routing receipts, including any queue holders, in a separate sequence space.
function groupTurn(clientNonce: string, seq: number, runIds: string[]) {
  const callId = callIdFromClientNonce(clientNonce);
  const user = { threadId: "thread", id: "voice", role: "user", runId: runIds[0], seq, callId, blocks: [] };
  const receipt = { taskId: "t1", runId: user.runId, runIds, messageId: user.id, seq };
  const created = {
    type: "thread.message.created", threadId: user.threadId, seq: 23, botId: "chief", runId: user.runId,
    payload: { role: "user", messageId: user.id, seq, runIds, clientNonce, callId },
  };
  const started = (runId: string, botId: string, seq: number) => ({
    type: "run.started", threadId: user.threadId, seq, runId, botId, payload: { trigger: "user" },
  });
  return { user, receipt, created, started };
}

it("talks to a group and reads each member's answer in its own voice as it finishes", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const chief = { botId: "chief", name: "Chief", color: "#3F9F78" }, sales = { botId: "sales", name: "Sales", color: "#9B5CF6" };
  const first = { threadId: "thread", seq: 5, id: "a", runId: "r1", botId: "chief", role: "bot", blocks: [{ kind: "text", text: "Reparto las tareas." }] };
  const second = { threadId: "thread", seq: 6, id: "b", runId: "r2", botId: "sales", role: "bot", blocks: [{ kind: "text", text: "Cerró un 12% por encima." }] };
  const before = { threadId: "thread", cursor: 22, messages: [] };
  const get = vi.fn().mockResolvedValue(before), subscribe = vi.fn();
  const send = vi.fn(async ({ clientNonce }: { clientNonce: string }) => {
    const { user, receipt, created, started } = groupTurn(clientNonce, 4, ["r1", "r2"]);
    subscribe.mockResolvedValue((async function* () {
      yield created;
      yield started("r1", "chief", 24);
      yield started("r2", "sales", 25);
    })());
    get.mockResolvedValueOnce(before)
      .mockResolvedValueOnce({ threadId: "thread", cursor: 27, run: null, messages: [user, first],
        activeRuns: [{ id: "r2", taskId: "t2", botId: "sales", status: "running" }] })
      .mockResolvedValue({ threadId: "thread", cursor: 29, run: null, activeRuns: [], messages: [user, first, second] });
    return receipt;
  });
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient} spaceId="owned-space"
    bot={{ id: "chief", name: "Chief", color: "#3F9F78" }} group={{ id: "team", name: "Project room", members: [chief, sales], leadBotId: "chief" }}
    onClose={() => {}} onSettings={() => {}} transcribe />));
  expect(host.querySelector("[data-testid=voice-panel-header]")?.textContent).toContain("Project room");
  expect(host.querySelector("[data-testid=voice-member]")?.textContent).toBe("Chief");
  expect(get.mock.calls[0]![0]).toEqual({ groupId: "team" });
  const turn = audio.listen.mock.calls[0]![0] as { onFinal: (text: string) => void };
  await act(async () => { turn.onFinal("Empezad por los números"); });
  expect(send.mock.calls[0]![0]).toEqual({ groupId: "team", text: "Empezad por los números", clientNonce: expect.any(String) });
  await act(async () => {
    await vi.waitFor(() => expect(audio.speak).toHaveBeenCalledTimes(2), { timeout: 3000 });
  });
  expect(audio.speak.mock.calls[0]).toEqual(["Reparto las tareas.", expect.objectContaining({ botId: "chief" })]);
  expect(audio.speak.mock.calls[1]).toEqual(["Cerró un 12% por encima.", expect.objectContaining({ botId: "sales" })]);
  expect(host.querySelector("[role=alert]")).toBeNull();
  // Opening, background capture while the group works, then listening for the next turn.
  await act(async () => { await vi.waitFor(() => expect(audio.listen).toHaveBeenCalledTimes(3)); });
  expect(send).toHaveBeenCalledOnce();
});

it.each([true, false])("never reads the queue holder in a group (another member answered: %s)", async (mixed) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const chief = { botId: "chief", name: "Chief", color: "#3F9F78" };
  const sales = { botId: "sales", name: "Sales", color: "#9B5CF6" };
  const busy = { id: "busy", taskId: "old-task", botId: chief.botId, status: "running" };
  const get = vi.fn().mockResolvedValue({ threadId: "thread", cursor: 22, messages: [], activeRuns: [busy] });
  const subscribe = vi.fn();
  const send = vi.fn(async ({ clientNonce }: { clientNonce: string }) => {
    const { user, receipt, created, started } = groupTurn(clientNonce, 3, mixed ? [busy.id, "accepted"] : [busy.id]);
    subscribe.mockResolvedValue((async function* () {
      yield created;
      if (mixed) yield started("accepted", "sales", 24);
    })());
    get.mockResolvedValue({
      threadId: "thread", cursor: 28, run: { ...busy, status: "completed" }, activeRuns: [],
      messages: [
        user,
        { threadId: "thread", id: "previous", seq: 4, runId: busy.id, botId: chief.botId, role: "bot", blocks: [{ kind: "text", text: "Unrelated reply." }] },
        { threadId: "thread", id: "new", seq: 5, runId: "accepted", botId: sales.botId, role: "bot", blocks: [{ kind: "text", text: "Sales replied." }] },
      ],
    });
    return { ...receipt, taskId: busy.taskId };
  });
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation
    rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient}
    bot={{ id: chief.botId, name: chief.name, color: chief.color }}
    group={{ id: "team", name: "Project room", members: [chief, sales] }}
    onClose={() => {}} onSettings={() => {}} transcribe
  />));
  await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Update please"); });
  expect(send).toHaveBeenCalledOnce();
  if (mixed) {
    expect(audio.speak).toHaveBeenCalledExactlyOnceWith("Sales replied.", expect.objectContaining({ botId: "sales" }));
    expect(host.querySelector("[role=alert]")).toBeNull();
  } else {
    expect(audio.speak).not.toHaveBeenCalled();
    expect(host.querySelector("[role=alert]")?.textContent).toContain("Check the chat");
  }
});

it.each([
  "concurrent", "mixed", "other receipt", "other nonce", "other call", "no start",
  "wrong member", "non-user", "resumed", "other answer", "interrupted sibling",
])(
  "checks each group run against the voice receipt (%s)",
  async (scenario) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const chief = { botId: "chief", name: "Chief", color: "#3F9F78" };
    const sales = { botId: "sales", name: "Sales", color: "#9B5CF6" };
    const resuming = scenario === "resumed" || scenario === "other answer";
    const prior = { id: "held", botId: "chief", status: "waiting_input" };
    const get = vi.fn().mockResolvedValue({
      threadId: "thread", cursor: 20, messages: [], activeRuns: resuming ? [prior] : [],
    });
    const subscribe = vi.fn();
    const send = vi.fn(async ({ clientNonce }: { clientNonce: string }) => {
      const mixed = scenario === "mixed" || scenario === "interrupted sibling";
      const { user, receipt, created, started } = groupTurn(clientNonce, 4, mixed ? ["held", "new"] : ["held"]);
      subscribe.mockResolvedValue((async function* () {
        // The pre-send snapshot was idle. Another send put Chief behind an older
        // turn as a secondary recipient. Even its run.started may arrive after ours.
        if (scenario === "mixed" || scenario === "concurrent") {
          yield {
            ...created, seq: 21, runId: "other", botId: "sales",
            payload: { role: "user", messageId: "typed", seq: 3, runIds: ["other", "held"] },
          };
          if (scenario === "concurrent") yield started("held", "chief", 22);
          else yield { ...started("other", "sales", 22), type: "run.completed", payload: {} };
        }
        if (resuming) {
          const answerMessageId = scenario === "resumed" ? user.id : "other";
          yield {
            type: "thread.message.updated", threadId: "thread", seq: 22, runId: prior.id, botId: prior.botId,
            payload: { messageId: "ask", role: "bot", blocks: [{ kind: "ask", status: "answered", answerMessageId }] },
          };
        }
        yield {
          ...created,
          payload: {
            ...created.payload,
            ...(scenario === "other receipt" && { messageId: "other" }),
            ...(scenario === "other nonce" && { clientNonce: "another-send" }),
          },
        };
        if (scenario !== "concurrent" && scenario !== "no start") {
          const start = started("held", scenario === "wrong member" ? "sales" : "chief", 24);
          yield scenario === "non-user" ? { ...start, payload: { trigger: "routine" } } : start;
        }
        if (mixed) yield started("new", "sales", 25);
      })());
      get.mockResolvedValue({
        threadId: "thread", cursor: 29, run: null, activeRuns: [],
        messages: [
          scenario === "other call" ? { ...user, callId: "other" } : user,
          { threadId: "thread", id: "old", seq: 5, runId: "held", botId: "chief", role: "bot",
            interrupted: scenario === "interrupted sibling" || undefined,
            blocks: [{ kind: "text", text: resuming ? "Updated." : "Previous work." }] },
          ...(mixed ? [{ threadId: "thread", id: "answer", seq: 6, runId: "new", botId: "sales", role: "bot", blocks: [{ kind: "text", text: "Confirmed." }] }] : []),
        ],
      });
      return receipt;
    });
    const host = document.createElement("div");
    root = createRoot(host);
    await act(async () => root!.render(<VoiceConversation
      rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient}
      bot={{ id: chief.botId, name: chief.name, color: chief.color }}
      group={{ id: "team", name: "Project room", members: [chief, sales] }}
      onClose={() => {}} onSettings={() => {}} transcribe
    />));
    await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Chief and Sales, update please."); });
    expect(send).toHaveBeenCalledOnce();
    if (scenario === "mixed" || scenario === "interrupted sibling" || scenario === "resumed") {
      expect(audio.speak).toHaveBeenCalledExactlyOnceWith(scenario === "resumed" ? "Updated." : "Confirmed.",
        expect.objectContaining({ botId: scenario === "resumed" ? "chief" : "sales" }));
      expect(host.querySelector("[role=alert]")).toBeNull();
    } else {
      expect(audio.speak).not.toHaveBeenCalled();
      expect(host.querySelector("[role=alert]")?.textContent).toContain("Check the chat");
    }
    expect(subscribe).toHaveBeenCalledWith({ groupId: "team", cursor: 20 }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  },
);

it.each(["idle", "queued", "reply ahead", "unconfirmed", "missing sibling"])(
  "reconciles a group heartbeat while the subscription stays open (%s)",
  async (scenario) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const chief = { botId: "chief", name: "Chief", color: "#3F9F78" };
    const sales = { botId: "sales", name: "Sales", color: "#9B5CF6" };
    const get = vi.fn().mockResolvedValue({ threadId: "thread", cursor: 20, messages: [] });
    const subscribe = vi.fn();
    const mixed = scenario === "missing sibling";
    const late = scenario === "queued" || scenario === "reply ahead";
    let resume!: () => void;
    const pause = new Promise<void>((resolve) => { resume = resolve; });
    const send = vi.fn(async ({ clientNonce }: { clientNonce: string }) => {
      const { user, receipt, created, started } = groupTurn(clientNonce, 4, mixed ? ["r1", "r2"] : ["r1"]);
      const reply = {
        threadId: "thread", id: "a", runId: "r1", botId: "chief", role: "bot", seq: 5,
        blocks: [{ kind: "text", text: "All done." }],
      };
      const completed = {
        threadId: "thread", cursor: 27, run: null, activeRuns: [],
        lastCompletedUserRunId: "r1", messages: [user, reply],
      };
      get.mockResolvedValue(scenario === "reply ahead" || scenario === "unconfirmed" || mixed ? completed : {
        threadId: "thread", cursor: 23, run: null, messages: [user],
        activeRuns: scenario === "queued" ? [{ id: "r1", botId: "chief", status: "queued" }] : [],
      });
      subscribe.mockResolvedValue((async function* () {
        yield created;
        if (mixed) {
          yield started("r1", "chief", 24);
          yield { ...started("r1", "chief", 27), type: "run.completed", payload: {} };
        }
        const heartbeat = { type: "heartbeat", threadId: "thread", seq: 0, payload: {} };
        yield heartbeat;
        if (scenario === "unconfirmed") yield heartbeat;
        // A real subscription does not end when the server has nothing to send.
        await pause;
        if (late) {
          get.mockResolvedValue(completed);
          yield started("r1", "chief", 24);
        }
      })());
      return receipt;
    });
    const host = document.createElement("div");
    root = createRoot(host);
    await act(async () => root!.render(<VoiceConversation
      rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient}
      bot={{ id: chief.botId, name: chief.name, color: chief.color }}
      group={{ id: "team", name: "Project room", members: [chief, sales] }}
      onClose={() => {}} onSettings={() => {}} transcribe
    />));
    try {
      await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Please check."); });
      if (late) {
        expect(audio.speak).not.toHaveBeenCalled();
        expect(host.querySelector("[role=alert]")).toBeNull();
        expect(subscribe.mock.calls[0]![1].signal.aborted).toBe(false);
        await act(async () => resume());
      }
      if (scenario === "idle" || scenario === "unconfirmed") {
        expect(audio.speak).not.toHaveBeenCalled();
        expect(host.querySelector("[role=alert]")?.textContent).toContain("Check the chat");
      } else {
        expect(audio.speak).toHaveBeenCalledExactlyOnceWith("All done.", expect.objectContaining({ botId: "chief" }));
        expect(audio.listen).toHaveBeenCalledTimes(3);
        expect(host.querySelector("[role=alert]")).toBeNull();
      }
      expect(subscribe.mock.calls[0]![1].signal.aborted).toBe(true);
      expect(send).toHaveBeenCalledOnce();
    } finally {
      await act(async () => resume());
    }
  },
);

it("resumes listening after Stop removes an accepted turn without a reply", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const get = vi.fn().mockResolvedValue({ threadId: "thread", cursor: 2, messages: [] });
  const send = vi.fn(async () => {
    get.mockResolvedValue({
      threadId: "thread", cursor: 6, run: null, activeRuns: [],
      messages: [{ id: "message", runId: "accepted", role: "user", seq: 3, blocks: [] }],
    });
    return { messageId: "message", taskId: "task", runId: "accepted", seq: 3 };
  });
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(<VoiceConversation
    rpc={{ threads: { get, send } } as unknown as RpcClient}
    bot={{ id: "mico", name: "Mico", color: "" }} onClose={() => {}} onSettings={() => {}} transcribe
  />));
  await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Check it"); });
  expect(audio.listen).toHaveBeenCalledTimes(3);
  expect(audio.speak).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledOnce();
});

it("requires a manual live retry after WebRTC microphone denial", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "own_key" })));
  const host = document.createElement("div");
  root = createRoot(host);
  const controller = { close: vi.fn(), setMuted: vi.fn() };
  realtime.connect.mockRejectedValueOnce(new DOMException("Denied", "NotAllowedError"));
  setGeneralPreferences({ realtimeCalls: true });
  try {
    const rpc = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }) } } as unknown as RpcClient;
    await act(async () => root!.render(<VoiceConversation rpc={rpc} bot={{ id: "mico", name: "Mico", color: "" }}
      onClose={() => {}} onSettings={() => {}} transcribe />));
    expect(audio.listen).not.toHaveBeenCalled();
    expect(realtime.connect).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("Check its permission");
    const retry = [...host.querySelectorAll("button")].find(button => button.textContent === "Retry");
    realtime.connect.mockResolvedValueOnce(controller);
    await act(async () => retry!.click());
    expect(realtime.connect).toHaveBeenCalledTimes(2);
    expect(controller.setMuted).toHaveBeenCalledExactlyOnceWith(false);
    expect(audio.listen).not.toHaveBeenCalled();
  } finally { setGeneralPreferences({ realtimeCalls: false }); }
});

it("shows a microphone error and restarts capture without resending a message", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  audio.listen.mockRejectedValueOnce(new Error("Microphone denied"));
  const send = vi.fn();
  const client = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }), send } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} />));
  expect(host.querySelector("[role=alert]")?.textContent).toContain("Check its permission");
  const start = [...host.querySelectorAll("button")].find(button => button.textContent === "Start talking");
  expect(start).toBeDefined();
  await act(async () => start!.click());
  expect(host.querySelector("[role=alert]")).toBeNull();
  expect(audio.listen).toHaveBeenCalledTimes(2);
  expect(send).not.toHaveBeenCalled();
});

it("reads the reply in the chosen dictation language when the menus use another one", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const get = vi.fn().mockResolvedValue({ cursor: 1, messages: [] });
  const send = vi.fn(async (_input: unknown, _options?: unknown) => {
    get.mockResolvedValue({
      cursor: 3, activeRuns: [], run: { id: "voice-run", taskId: "voice-turn", status: "completed" },
      messages: [{ id: "reply", runId: "voice-run", role: "bot", blocks: [{ kind: "text", text: "Son las tres." }] }],
    });
    return { taskId: "voice-turn", runId: "voice-run", seq: 2 };
  });
  setGeneralPreferences({ dictationLanguage: "es" });
  try {
    root = createRoot(document.createElement("div"));
    await act(async () => root!.render(<VoiceConversation rpc={{ threads: { get, send } } as unknown as RpcClient} bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe />));
    await act(async () => { audio.listen.mock.calls[0]![0].onFinal("¿Qué hora es?"); });
    expect(send.mock.calls[0]![1]).toMatchObject({ context: { responseLocale: "es" } });
    await act(async () => {
      await vi.waitFor(() => expect(audio.speak).toHaveBeenCalledWith("Son las tres.", expect.objectContaining({ language: "es", networkLanguage: undefined })));
    });
  } finally {
    await act(async () => setGeneralPreferences({ dictationLanguage: "auto" }));
  }
});

it("prepares local models once and never starts the microphone after the panel closes", async () => {
 vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
 let complete!: ()=>void;
 const prepare = vi.fn(()=>new Promise<void>(resolve=>{complete=resolve;}));
 const native={status:vi.fn(async()=>({ready:false,preparing:false,downloaded:0,total:200})),prepare,stop:vi.fn(async()=>{})};
 Object.defineProperty(window,"mycelliosDesktop",{configurable:true,value:{localVoice:native}});
 const get=vi.fn(); const host=document.createElement("div");root=createRoot(host);
 try {
  await act(async()=>root!.render(<VoiceConversation rpc={{threads:{get}} as unknown as RpcClient} bot={{id:"mico",name:"Mico",color:"#3F9F78"}} onClose={()=>{}} onSettings={()=>{}} />));
  const activate=[...host.querySelectorAll("button")].find(b=>b.textContent==="Activate local voice")!;
  await act(async()=>{activate.click();activate.click();}); expect(prepare).toHaveBeenCalledOnce();
  await act(async()=>root!.unmount());root=undefined;
  native.status.mockClear();
  await act(async()=>complete()); expect(get).not.toHaveBeenCalled(); expect(audio.listen).not.toHaveBeenCalled();
  expect(native.status).not.toHaveBeenCalled();
  expect(native.stop).toHaveBeenCalled();
 } finally {delete window.mycelliosDesktop;}
});

it.each(["status", "failed status", "prepare", "refresh", "failed prepare"] as const)(
  "keeps live voice in control after a mode switch (local %s)",
  async (stage) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true })),
    );
    const ready = { ready: true, preparing: false, downloaded: 200, total: 200 };
    const checking = stage.endsWith("status");
    let finish!: () => void;
    const pending = new Promise<typeof ready>((resolve, reject) => {
      finish = () =>
        stage.startsWith("failed") ? reject(new Error("Local voice stopped")) : resolve(ready);
    });
    const status = vi.fn().mockResolvedValue(ready);
    const prepare = vi.fn().mockResolvedValue(undefined);
    if (!checking) status.mockResolvedValueOnce({ ...ready, ready: false, downloaded: 0 });
    if (checking || stage === "refresh") status.mockReturnValueOnce(pending);
    else prepare.mockReturnValueOnce(pending);
    vi.stubGlobal("mycelliosDesktop", {
      localVoice: { status, prepare, stop: vi.fn(async () => {}) },
    });
    const controller = { setMuted: vi.fn(), close: vi.fn() };
    realtime.connect.mockResolvedValueOnce(controller);
    const get = vi.fn().mockResolvedValue({ messages: [] });
    const host = document.createElement("div");
    root = createRoot(host);
    setGeneralPreferences({ realtimeCalls: false });
    try {
      await act(async () =>
        root!.render(
          <VoiceConversation
            rpc={{ threads: { get } } as unknown as RpcClient}
            bot={{ id: "mico", name: "Mico", color: "#3F9F78" }}
            onClose={() => {}}
            onSettings={() => {}}
          />,
        ),
      );
      if (stage === "prepare") vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      if (!checking) {
        const activate = [...host.querySelectorAll("button")].find(
          (b) => b.textContent === "Activate local voice",
        )!;
        await act(async () => activate.click());
        expect(prepare).toHaveBeenCalledOnce();
      }
      await act(async () =>
        host.querySelector<HTMLButtonElement>('[aria-label="Live voice"]')!.click(),
      );
      const hooks = realtime.connect.mock.calls[0]![0].hooks;
      await act(async () => hooks.phase("speaking"));
      expect(status).toHaveBeenCalled();
      status.mockClear();
      if (stage === "prepare")
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1000);
        });
      await act(async () => finish());
      expect(audio.listen).not.toHaveBeenCalled();
      expect(get).not.toHaveBeenCalled();
      expect(status).not.toHaveBeenCalled();
      expect(host.querySelector("[role=alert]")).toBeNull();
      expect(host.querySelector(".mico-live")?.getAttribute("data-phase")).toBe("speaking");
      await act(async () => hooks.phase("listening"));
      expect(host.querySelector(".mico-live")?.getAttribute("data-phase")).toBe("listening");
      await act(async () => root!.unmount());
      root = undefined;
      expect(controller.close).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      setGeneralPreferences({ realtimeCalls: false });
    }
  },
);

it.each([true, false])("reads confirmed text before completion without repeating it (AntSeed: %s)", async (antseed) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const run = { id: "voice-run", taskId: "voice-turn", status: "running" };
  const message = (id: string, text: string) => ({
    id, runId: run.id, role: "bot", blocks: [{ kind: "text", text }],
  });
  const early = message("narration", "Voy a comprobar el saldo.");
  const get = vi.fn().mockResolvedValue({ cursor: 2, messages: [] });
  const send = vi.fn(async () => {
    get.mockResolvedValue({
      cursor: 5, run,
      messages: [message("progress:voice-run", "Borrador que puede cambiar."), early],
    });
    return { taskId: run.taskId, runId: run.id, seq: 3 };
  });
  let finishPlayback!: () => void;
  audio.speak.mockImplementationOnce(() => new Promise<void>(resolve => {
    finishPlayback = resolve;
  }));
  setGeneralPreferences({ networkSpeechAccount: antseed ? "owner" : "", networkAntseedSpeechAccount: antseed ? "owner" : "", dictationLanguage: "es" });
  root = createRoot(document.createElement("div"));
  try {
    await act(async () => root!.render(<VoiceConversation
      rpc={{ threads: { get, send } } as unknown as RpcClient}
      accountId="owner" bot={{ id: "mico", name: "Mico", color: "#3F9F78", busyMessageMode: "queue" }}
      onClose={() => {}} onSettings={() => {}} transcribe
    />));
    await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Comprueba el saldo."); });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "Comprueba el saldo." }), {
      signal: expect.any(AbortSignal),
      context: { responseLocale: "es" },
    });
    expect(audio.speak).toHaveBeenCalledExactlyOnceWith("Voy a comprobar el saldo.", expect.objectContaining({
      networkProvider: antseed ? "antseed" : undefined, networkLanguage: antseed ? "es" : undefined,
    }));
    await act(async () => {
      get.mockResolvedValue({
        cursor: 7, run: null, activeRuns: [],
        messages: [early, message("result", "Quedan cuarenta euros.")],
      });
      finishPlayback();
      await vi.waitFor(() => expect(audio.speak).toHaveBeenCalledTimes(2));
    });
    expect(audio.speak.mock.calls.map(([text]) => text)).toEqual([
      "Voy a comprobar el saldo.", "Quedan cuarenta euros.",
    ]);
  } finally {
    await act(async () => {
      setGeneralPreferences({ networkSpeechAccount: "", networkAntseedSpeechAccount: "", dictationLanguage: "auto" });
    });
  }
});


it.each([
  { matches: true, mode: "queue" },
  { matches: false, mode: "queue" },
  { matches: true, mode: "steer" },
] as const)("only plays the confirmed AntSeed opening ($mode, match=$matches)", async ({ matches, mode }) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const first = "Recibí tu solicitud.";
  const threadRun = { id: "run", taskId: "task", status: "running" };
  const get = vi.fn().mockResolvedValue({ cursor: 2, messages: [] });
  const send = vi.fn(async (_input: unknown, _options?: unknown) => {
    get.mockResolvedValue({ cursor: 4, run: threadRun, messages: [] });
    return { runId: "run", taskId: "task", seq: 3 };
  });
  const subscribe = vi.fn(async function* () {
    yield { type: "thread.progress", runId: "run", botId: "mico", seq: 4, payload: { streaming: true, text: first } };
  });
  const allowed = vi.fn();
  audio.speak.mockImplementationOnce(async (_text, opts: { confirmOpening: Promise<VoiceOpeningConfirmation> }) => {
    allowed(await opts.confirmOpening);
  });
  setGeneralPreferences({ networkSpeechAccount: "owner", networkAntseedSpeechAccount: "owner", dictationLanguage: "es" });
  root = createRoot(document.createElement("div"));
  try {
    await act(async () => root!.render(<VoiceConversation
      rpc={{ threads: { get, send, subscribe } } as unknown as RpcClient}
      accountId="owner" taskThreadId={matches ? "owned-task" : undefined}
      bot={{ id: "mico", name: "Mico", color: "#3F9F78", busyMessageMode: mode }}
      onClose={() => {}} onSettings={() => {}} transcribe
    />));
    await act(async () => { audio.listen.mock.calls[0]![0].onFinal("Confirma mi solicitud."); });
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "Confirma mi solicitud." }), expect.anything());
    if (mode === "steer") expect(send.mock.calls[0]?.[0]).toMatchObject({ delivery: "steer" });
    if (matches) expect(send.mock.calls[0]?.[0]).toMatchObject({ taskInstructions: expect.stringContaining("Give the direct answer first") });
    else expect(send.mock.calls[0]?.[0]).not.toHaveProperty("taskInstructions");
    expect(subscribe).toHaveBeenCalledExactlyOnceWith({ botId: "mico", taskThreadId: matches ? "owned-task" : undefined, cursor: 2 },
      { signal: expect.any(AbortSignal) });
    expect(audio.speak.mock.calls[0]![0]).toBe(first);
    expect(audio.speak.mock.calls[0]![1]).toMatchObject({ prefetchFollowups: true });
    expect(allowed).not.toHaveBeenCalled();
    const rest = "El importe es de 1.240,50 euros.";
    get.mockResolvedValue({
      cursor: 6, run: null, messages: [{
        id: "final", runId: "run", role: "bot", blocks: [
          { kind: "text", text: matches ? first + " " + rest : rest },
        ],
      }],
    });
    await act(async () => { await vi.waitFor(() => expect(allowed).toHaveBeenCalledOnce()); });
    expect(allowed).toHaveBeenCalledWith(matches ? { continuation: rest } : false);
    expect(audio.speak).toHaveBeenCalledTimes(matches ? 1 : 2);
    if (!matches) expect(audio.speak.mock.calls[1]![0]).toBe(rest);
  } finally {
    await act(async () => {
      setGeneralPreferences({ networkSpeechAccount: "", networkAntseedSpeechAccount: "", dictationLanguage: "auto" });
    });
  }
});

it("talks live when realtime calls are on, and keeps the conversation's thread for its tools", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const controller = { setMuted: vi.fn(), notify: vi.fn(), interrupt: vi.fn(), close: vi.fn() };
  realtime.connect.mockResolvedValue(controller);
  const get = vi.fn().mockResolvedValue({ cursor: 1, messages: [] });
  const client = { threads: { get, send: vi.fn(), followUp: vi.fn(), answer: vi.fn() } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="owned-space" taskThreadId="side" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe />));
  } finally {
    setGeneralPreferences({ realtimeCalls: false });
  }
  expect(realtime.connect).toHaveBeenCalledOnce();
  const options = realtime.connect.mock.calls[0]![0];
  expect(options).toMatchObject({ botId: "mico", spaceId: "owned-space", greeting: false });
  await options.rpc.threads.get({ botId: "mico" });
  expect(get).toHaveBeenCalledWith({ botId: "mico", taskThreadId: "side" }, undefined);
  expect(audio.listen).not.toHaveBeenCalled();
  // No playback speed in a live call; mute and interrupt reach the live line.
  expect(host.querySelector("[aria-label='Playback speed']")).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>("[aria-label='Mute microphone']")!.click());
  expect(controller.setMuted).toHaveBeenLastCalledWith(true);
  await act(async () => root!.unmount()); root = undefined;
  expect(controller.close).toHaveBeenCalled();
});

it("continues with the standard voice when the live call cannot start", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  realtime.connect.mockRejectedValue(new Error("Realtime calls are not enabled on this server."));
  const client = { threads: { get: vi.fn().mockResolvedValue({ cursor: 1, messages: [] }) } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    await act(async () => root!.render(<VoiceConversation rpc={client} bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe />));
  } finally {
    setGeneralPreferences({ realtimeCalls: false });
  }
  await act(async () => { await vi.waitFor(() => expect(audio.listen).toHaveBeenCalledOnce()); });
  expect(host.textContent).toContain("Live voice is not available on this server. Continuing with standard voice.");
});

it("asks for live transcription on every turn and primes its status once on open", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = { threads: { get: vi.fn().mockResolvedValue({ cursor: 1, messages: [] }) } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="owned-space" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe />));
  expect(live.prime).toHaveBeenCalledWith("owned-space");
  expect(audio.listen).toHaveBeenCalledOnce();
  expect(audio.listen.mock.calls[0]![0]).toMatchObject({ mode: "endpoint", botId: "mico", liveTranscription: true });
});

it("listens again, without ending the conversation, when live transcription stops", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = { threads: { get: vi.fn().mockResolvedValue({ cursor: 1, messages: [] }) } } as unknown as RpcClient;
  const host = document.createElement("div");
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="owned-space" bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} />));
  expect(audio.listen).toHaveBeenCalledOnce();
  await act(async () => { for (const watch of dictationWatchers) watch({ status: "idle", error: "Live transcription stopped. Say that again." } as never); });
  await act(async () => { await vi.waitFor(() => expect(audio.listen).toHaveBeenCalledTimes(2)); });
  expect(host.textContent).toContain("Could not catch that. Say it again.");
});

it("starts with device dictation while provider status loads and explains denied access", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const client = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }) } } as unknown as RpcClient;
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} spaceId="space" bot={{ id: "mico", name: "Mico", color: "" }} onClose={() => {}} onSettings={() => {}} />));
  expect(audio.listen.mock.calls[0]![0].transcribe).toBe(false);
  const denied = { status: "idle", error: "Dictation failed: not-allowed" };
  await act(async () => { for (const watch of dictationWatchers) watch(denied); });
  expect(host.querySelector("[role=alert]")?.textContent).toContain("permission");
  expect(host.querySelector("[data-phase=ready]")).toBeTruthy();
});

it("retries temporary recognition failures twice and cancels a pending retry on hangup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const client = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }) } } as unknown as RpcClient;
  const fail = async () => act(async () => {
    const failure = { status: "idle", error: "Dictation failed: network" };
    for (const watch of dictationWatchers) watch(failure);
  });
  root = createRoot(host);
  await act(async () => root!.render(<VoiceConversation rpc={client} bot={{ id: "mico", name: "Mico", color: "" }} onClose={() => {}} onSettings={() => {}} />));
  vi.useFakeTimers();
  try {
    for (const delay of [300, 600, 1000]) {
      await fail();
      await act(async () => { await vi.advanceTimersByTimeAsync(delay); });
    }
    expect(audio.listen).toHaveBeenCalledTimes(3);
    const start = [...host.querySelectorAll("button")].find(b => b.textContent === "Start talking");
    expect(start).toBeDefined();
    await act(async () => start!.click());
    await fail();
    await act(async () => root!.unmount());
    root = undefined;
    await vi.advanceTimersByTimeAsync(1000);
    expect(audio.listen).toHaveBeenCalledTimes(4);
  } finally { vi.useRealTimers(); }
});

it("keeps a Qwen walk active when minimized and releases the screen on hangup", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const release = vi.fn(async () => {});
  const request = vi.fn(async () => ({ released: false, release }));
  vi.stubGlobal("navigator", { wakeLock: { request }, userAgent: "jsdom", platform: "", userAgentData: undefined });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true })));
  const controller = { setMuted: vi.fn(), interrupt: vi.fn(), close: vi.fn(), silenceOutput: vi.fn() };
  realtime.connect.mockResolvedValue(controller);
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    await act(async () => root!.render(<VoiceConversation rpc={{} as RpcClient}
      bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} />));
    const click = async (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
    const options = realtime.connect.mock.calls[0]![0];
    expect(options.greeting).toBe(true);
    await click('.mico-live [aria-label="More"]');
    const walking = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')).find(item => item.textContent?.includes("Walk mode"));
    await act(async () => walking!.click());
    expect(request).toHaveBeenCalledWith("screen");
    await act(async () => options.hooks.phase("speaking"));
    await click(".mico-interrupt");
    expect(controller.interrupt).toHaveBeenCalledOnce();
    await click('.mico-live [aria-label="Mute audio"]');
    expect(controller.silenceOutput).toHaveBeenCalledWith(true);
    await click('[aria-label="Minimize call"]');
    expect(release).not.toHaveBeenCalled();
    await click('[aria-label="Expand"]');
    await act(async () => options.hooks.reconnecting(true));
    expect(host.querySelector(".mico-live")?.textContent).toContain("Reconnecting");
    await click('.mico-live [aria-label="End voice conversation"]');
    expect(controller.close).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  } finally { setGeneralPreferences({ realtimeCalls: false }); }
});

it.each([
  ["Live voice unavailable", "Live voice could not connect."],
  ["Managed voice unavailable", "Mycellios network voice is unavailable."],
  ["Managed voice funding", "Mycellios live voice is temporarily unavailable. Your Credits were not charged."],
  ["Managed voice busy", "Mycellios network voice is busy."],
  ["Not enough Credits", "Not enough Credits for live voice."],
])("retries Qwen without switching providers after %s", async (failure, message) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true })));
  const controller = { setMuted: vi.fn(), close: vi.fn() };
  realtime.connect.mockRejectedValueOnce(new Error(failure)).mockResolvedValueOnce(controller);
  const host = document.createElement("div");
  root = createRoot(host);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    const client = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }) } } as unknown as RpcClient;
    await act(async () => root!.render(<VoiceConversation rpc={client} bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onClose={() => {}} onSettings={() => {}} transcribe />));
    expect(audio.listen).not.toHaveBeenCalled();
    expect(host.textContent).toContain(message);
    const retry = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Retry");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(realtime.connect).toHaveBeenCalledTimes(2);
    expect(realtime.connect.mock.calls[1]![0].qwen).toBe(true);
    expect(host.querySelector(".mico-live")?.getAttribute("data-phase")).toBe("listening");
    expect(host.textContent).not.toContain(message);
    expect(audio.listen).not.toHaveBeenCalled();
  } finally { setGeneralPreferences({ realtimeCalls: false }); }
});

it("hands off a muted outgoing call once, keeps its RPC on navigation and files one hang-up", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const controller = { setMuted: vi.fn(), close: vi.fn(), interrupt: vi.fn(), maxMinutes: 15 };
  realtime.connect.mockResolvedValueOnce(controller);
  const host = document.body.appendChild(document.createElement("div"));
  const send = vi.fn(async () => ({}));
  const endCall = vi.fn(async () => ({}));
  const rpc = { threads: { send, endCall } } as unknown as RpcClient;
  const target = { id: "mico", name: "Mico", color: "#9B5CF6", rpc, spaceId: "owned", taskThreadId: "planning" };
  const pickup = {
    callId: "ringing-id", muted: true, minimized: true,
    status: { enabled: true, payer: "credits" as const, qwen: true, omni: true, maxMinutes: 30 },
  };
  let session!: VoiceSessionControls;
  const render = (key: string) => <VoiceSession accountId="owner">{value => {
    session = value;
    return <main key={key} />;
  }}</VoiceSession>;
  root = createRoot(host);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    await act(async () => root!.render(render("chat")));
    await act(async () => session.open({ ...target, pickup }));
    expect(controller.setMuted).toHaveBeenCalledExactlyOnceWith(true);
    expect(host.querySelector(".mico-live")?.parentElement?.hidden).toBe(true);
    expect(host.querySelector(".mico-live-compact")?.getAttribute("data-muted")).toBe("true");
    expect(fetch).not.toHaveBeenCalled();
    const connection = realtime.connect.mock.calls[0]![0];
    expect(connection).toMatchObject({ botId: "mico", callId: "ringing-id", spaceId: "owned", qwen: true });
    expect(connection.muted()).toBe(true);
    await act(async () => { root!.render(render("different-chat")); session.setSurface({ hidden: true }); });
    await act(async () => session.open({ ...target, rpc: {} as RpcClient }));
    expect(host.querySelector(".mico-live")?.parentElement?.hidden).toBe(false);
    expect(realtime.connect).toHaveBeenCalledOnce();
    await connection.rpc.threads.send({ botId: "mico", text: "Una tarea" });
    expect(send).toHaveBeenCalledExactlyOnceWith({ botId: "mico", text: "Una tarea", taskThreadId: "planning" });
    expect(writes.trackLiveWrite).toHaveBeenCalledWith("ringing-id", expect.any(Promise));
    expect(controller.close).not.toHaveBeenCalled();
    await act(async () => session.close());
    await act(async () => root!.unmount());
    root = undefined;
    expect(controller.close).toHaveBeenCalledOnce();
    expect(writes.finishAfterCallWrites).toHaveBeenCalledExactlyOnceWith("ringing-id", expect.any(Function));
    expect(endCall).toHaveBeenCalledExactlyOnceWith({ botId: "mico", callId: "ringing-id", durationSeconds: expect.any(Number) });
  } finally { setGeneralPreferences({ realtimeCalls: false }); host.remove(); }
});

it("keeps the call, captions and work independent across menus, chat review and retry", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true, omni: true, maxMinutes: 12 })));
  const makeController = () => ({ setMuted: vi.fn(), close: vi.fn(), interrupt: vi.fn(), maxMinutes: 1 });
  const first = makeController(), next = makeController();
  realtime.connect.mockResolvedValueOnce(first).mockResolvedValueOnce(next);
  const host = document.body.appendChild(document.createElement("div"));
  const chat = vi.fn(), close = vi.fn();
  root = createRoot(host);
  const rpc = { threads: { get: vi.fn().mockResolvedValue({ messages: [] }) } } as unknown as RpcClient;
  const panel = () => host.querySelector<HTMLElement>(".mico-live")!;
  const button = (label: string) => panel().querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
  const pressEscape = () => act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); });
  const caption = "First words " + "a long reply ".repeat(40);
  setGeneralPreferences({ realtimeCalls: true });
  try {
    await act(async () => root!.render(<VoiceConversation rpc={rpc} bot={{ id: "mico", name: "Mico", color: "#9B5CF6" }} onOpenChat={chat} onClose={close} onSettings={() => {}} />));
    expect(panel().textContent).toContain("01:00 left");
    const hooks = realtime.connect.mock.calls[0]![0].hooks;
    await act(async () => { hooks.work("working"); hooks.bot(caption); hooks.user("Question", true); hooks.phase("speaking"); hooks.interrupted(); hooks.reconnecting(true); });
    expect(panel().textContent).toContain("Working");
    expect(panel().textContent).toContain(caption);
    expect(panel().dataset.phase).toBe("reconnecting");
    await act(async () => button("More").click());
    await pressEscape();
    expect(panel().parentElement!.hidden).toBe(false);
    await act(async () => button("More").click());
    const transcript = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(item => item.textContent === "Transcript");
    await act(async () => transcript!.click());
    const entries = panel().querySelectorAll("li");
    expect(entries[0]?.textContent).toContain("YouQuestion");
    expect(entries[1]?.textContent).toContain("Interrupted");
    await pressEscape();
    expect(panel().querySelector("ol")).toBeNull();
    await pressEscape();
    expect(panel().parentElement!.hidden).toBe(true);
    const expand = host.querySelector<HTMLButtonElement>('[aria-label="Expand"]')!;
    await act(async () => { expand.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })); expand.click(); });
    expect(first.close).not.toHaveBeenCalled();
    await act(async () => { hooks.reconnecting(false); hooks.work("waiting"); });
    await act(async () => panel().querySelector<HTMLButtonElement>(".mico-work button")!.click());
    expect(chat).toHaveBeenCalledOnce();
    expect(panel().parentElement!.hidden).toBe(true);
    await act(async () => { expand.click(); hooks.work("failed"); hooks.ended("microphone"); });
    expect(panel().textContent).toContain("Work failed");
    expect(panel().textContent).toContain("Could not use the microphone.");
    expect(realtime.connect).toHaveBeenCalledTimes(1);
    await act(async () => Array.from(panel().querySelectorAll("button")).find(b => b.textContent === "Retry")!.click());
    await act(async () => { hooks.work("working"); hooks.ended("hang_up"); hooks.bot("stale"); });
    expect(panel().dataset.phase).toBe("listening");
    expect(panel().textContent).not.toContain("stale");
    expect(panel().textContent).toContain("Work failed");
    expect(next.close).not.toHaveBeenCalled();
    expect(audio.listen).not.toHaveBeenCalled();
  } finally { setGeneralPreferences({ realtimeCalls: false }); host.remove(); }
});
