import {
  type ProductEvent,
  type ThreadMessage,
  type ThreadSnapshot,
  ThreadSnapshotSchema,
} from "@mycellios/contracts";
import {
  callIdFromClientNonce,
  groupVoiceChats,
  INTERIM_BARGE_IN_MS,
  runThreadSubscription,
  toUtterances,
} from "@mycellios/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pickUp } from "./call-pickup.js";
import {
  CALL_NOTICE_POLL_MS,
  ECHO_GUARD_MS,
  endCall,
  finishAfterCallWrites,
  getSnapshot,
  setCallMinimized,
  startCall,
  toggleMute,
  trackLiveWrite,
} from "./call-session";
import { dictation } from "./dictation.js";
import { primeLiveTranscription } from "./live-transcription.js";
import { connectRealtimeCall } from "./realtime-call.js";
import { rpc } from "./rpc.js";
import { reduceThreadSnapshot } from "./thread-events.js";
import { speaker } from "./tts.js";

// The macro compiles away in the app build; tests run the source, so tag the template as-is.
vi.mock("@lingui/core/macro", () => ({
  t: (strings: TemplateStringsArray, ...values: unknown[]) => String.raw(strings, ...values),
}));

vi.mock("@mycellios/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mycellios/core")>()),
  runThreadSubscription: vi.fn(async () => undefined),
}));

const preferences = vi.hoisted(() => ({ realtimeCalls: false }));
vi.mock("./general-preferences", () => ({
  getGeneralPreferences: () => ({
    ...preferences,
    dictationEngine: "device",
    dictationLanguage: "auto",
  }),
  networkDictationByDefault: () => false,
}));
vi.mock("./realtime-call.js", () => ({ connectRealtimeCall: vi.fn() }));

vi.mock("./call-pickup.js", () => ({
  pickUp: vi.fn(async () => undefined),
}));

vi.mock("./dictation.js", () => ({
  dictation: {
    listen: vi.fn(async () => undefined),
    stop: vi.fn(),
    subscribe: vi.fn(() => () => undefined),
  },
  transcriptionLanguage: () => "es",
}));

vi.mock("./live-transcription.js", () => ({
  primeLiveTranscription: vi.fn(),
  LIVE_TRANSCRIPTION_STOPPED: "Live transcription stopped. Say that again.",
}));

vi.mock("./tts.js", () => ({
  speaker: {
    speak: vi.fn(async () => undefined),
    stop: vi.fn(),
    isSpeaking: vi.fn(() => false),
    subscribe: vi.fn(() => () => undefined),
  },
}));

vi.mock("./rpc.js", () => ({
  selectedSpaceId: () => "space-1",
  withSpaceHeaders: (headers: HeadersInit) => new Headers(headers),
  rpc: {
    threads: {
      answer: vi.fn(),
      endCall: vi.fn(async () => ({ ok: true })),
      followUp: vi.fn(),
      get: vi.fn(),
      head: vi.fn(),
      send: vi.fn(),
      subscribe: vi.fn(),
    },
    runs: { list: vi.fn() },
  },
}));

const listen = vi.mocked(dictation.listen);
const speak = vi.mocked(speaker.speak);
const isSpeaking = vi.mocked(speaker.isSpeaking);
const send = vi.mocked(rpc.threads.send);
const answer = vi.mocked(rpc.threads.answer);
const followUp = vi.mocked(rpc.threads.followUp);
const getThread = vi.mocked(rpc.threads.get);
const endCallRpc = vi.mocked(rpc.threads.endCall);
const listRuns = vi.mocked(rpc.runs.list);
const connectRealtime = vi.mocked(connectRealtimeCall);

describe("call session", () => {
  beforeEach(() => {
    endCall();
    vi.clearAllMocks();
    vi.useFakeTimers();
    isSpeaking.mockReturnValue(false);
    listen.mockResolvedValue(undefined);
    speak.mockReset().mockResolvedValue(undefined);
    answer.mockResolvedValue({ ok: true } as never);
    listRuns.mockResolvedValue({ runs: [] } as never);
    preferences.realtimeCalls = false;
    getThread.mockResolvedValue(snapshot([]) as never);
    send.mockResolvedValue({ runId: "run-1", taskId: "task-1" } as never);
    endCallRpc.mockResolvedValue({ ok: true } as never);
  });

  afterEach(() => {
    endCall();
    vi.useRealTimers();
  });

  it("waits for an explicit unmute after the browser denies the pickup probe", async () => {
    vi.mocked(pickUp).mockResolvedValueOnce("denied");
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: true });
    expect(getSnapshot()).toMatchObject({
      muted: true,
      microphoneError: expect.stringContaining("permission"),
    });
    expect(listen).not.toHaveBeenCalled();
    expect(connectRealtime).not.toHaveBeenCalled();
    toggleMute();
    await flushMicrotasks();
    expect(listen).toHaveBeenCalledOnce();
    expect(getSnapshot()?.microphoneError).toBeUndefined();
    expect(getSnapshot()?.openingMicrophone).toBe(true);
    listen.mock.calls.at(-1)?.[0]?.onReady?.();
    expect(getSnapshot()?.openingMicrophone).toBe(false);
  });

  it("does not start the paid voice transport after a denied probe", async () => {
    preferences.realtimeCalls = true;
    vi.mocked(pickUp).mockResolvedValueOnce("denied");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json({
          enabled: true,
          payer: "credits",
          qwen: true,
          maxMinutes: 30,
        }),
      ),
    );
    const onManagedPickup = vi.fn();
    try {
      startCall({ botId: "call-bot", botName: "Ada", onManagedPickup });
      await vi.advanceTimersByTimeAsync(0);
      expect(onManagedPickup).not.toHaveBeenCalled();
      expect(listen).not.toHaveBeenCalled();
      expect(connectRealtime).not.toHaveBeenCalled();
      endCall();
      await answeredCall({ botId: "other", botName: "Ana" });
      expect(onManagedPickup).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("starts listening for the bot on the call", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: true });
    await Promise.resolve();

    expect(getSnapshot()).toMatchObject({
      botId: "call-bot",
      botName: "Ada",
      phase: "listening",
      muted: false,
    });
    expect(listen).toHaveBeenCalledWith(expect.objectContaining({ transcribe: true }));
  });

  it("releases the microphone after an empty give-up without retrying automatically", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await Promise.resolve();
    const watcher = vi.mocked(dictation.subscribe).mock.calls.at(-1)?.[0];
    const error = "The browser keeps dropping the microphone. Start dictation again to retry.";
    watcher?.({ status: "idle", transcript: "", error });

    expect(getSnapshot()).toMatchObject({ muted: true, microphoneError: error });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(listen).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();

    // Playback cannot reopen a failed capture. Only the caller can.
    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Are you there?" });
    await Promise.resolve();
    expect(listen).toHaveBeenCalledOnce();
    expect(getSnapshot()?.microphoneError).toBe(error);
    toggleMute();
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it("sends what it heard to the bot on the call, not the bot on screen", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await heard("book the flight");

    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "call-bot", text: "book the flight" }),
    );
    expect(getSnapshot()).toMatchObject({
      phase: "thinking",
      exchanges: [{ role: "user", text: "book the flight" }],
    });
  });

  it("tags a spoken answer with this call's client nonce", async () => {
    const ask = {
      ...botMessage("ask-1", ""),
      blocks: [{ kind: "ask" as const, text: "Which city?", status: "pending" as const }],
    };
    const waitingRun = { ...runningRun, status: "waiting_input" } as ThreadSnapshot["run"];
    getThread.mockResolvedValue(snapshot([ask], waitingRun) as never);
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)?.[0];
    await feed?.refresh();

    await heard("Toronto");

    expect(answer).toHaveBeenCalledWith(
      expect.objectContaining({
        botId: "call-bot",
        messageId: "ask-1",
        answer: "Toronto",
        clientNonce: expect.stringMatching(/^call:/),
      }),
    );
    expect(callIdFromClientNonce(String(answer.mock.calls[0]?.[0]?.clientNonce))).toBeDefined();
  });

  async function waitingApproval(scenario = "complete") {
    const question = {
      kind: "ask" as const,
      text: "Send the email to Ana?",
      status: "pending" as const,
      approvalEffectId: "effect-1",
      actions: [
        { id: "allow", label: "Allow once" },
        { id: "always", label: "Always allow" },
        { id: "deny", label: "Deny" },
      ],
      ...(scenario === "unsupported" ? { actions: [{ id: "always", label: "Always allow" }] } : {}),
      ...(scenario === "detail" ? { detail: "Also send the attachment." } : {}),
    };
    const ask = { ...botMessage("ask-1", ""), blocks: [question] };
    const waiting = { ...runningRun, status: "waiting_input" } as ThreadSnapshot["run"];
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
    getThread.mockResolvedValue(snapshot([ask], waiting) as never);
    if (scenario === "unheard") {
      await feed.refresh();
    } else {
      const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)![0];
      // Exercise the production playback loop: even a failed play() can emit
      // "speaking", "idle" and resolve speak() with no error.
      const { Speaker } = await vi.importActual<typeof import("./tts.js")>("./tts.js");
      const player = new Speaker();
      player.subscribe(speech);
      const audio = player as unknown as {
        prepare: (text: string) => Promise<string[]>;
        render: () => Promise<Blob>;
        play: () => Promise<boolean>;
      };
      vi.spyOn(audio, "prepare").mockImplementation(async (text) => {
        if (scenario === "single") return [text.split("?")[0]!];
        const clips = toUtterances(text);
        if (scenario === "mismatch") clips[0] = "Another request?";
        return clips;
      });
      const render = vi.spyOn(audio, "render").mockResolvedValue(new Blob(["audio"]));
      if (scenario === "failure")
        render.mockRejectedValueOnce(new Error("Could not play the request."));
      let started = 0;
      vi.spyOn(audio, "play").mockImplementation(async () => {
        if (scenario === "last-cancelled" && ++started > 1) return false;
        if (scenario === "interrupted") {
          interim("wait a second");
          await new Promise<void>((resolve) => setTimeout(resolve, INTERIM_BARGE_IN_MS + 1));
          return false;
        }
        return scenario !== "cancelled";
      });
      speak.mockImplementationOnce((text, options) => player.speak(text, options));
      if (scenario === "streamed") getThread.mockResolvedValueOnce(snapshot([], runningRun));
      await heard("Draft a message.");
      if (scenario === "streamed") {
        await flushMicrotasks();
        const event = { ...callEndedEvent("unused"), runId: ask.runId };
        feed.applyEvent({
          ...event,
          type: "thread.message.created",
          seq: 18,
          payload: { messageId: ask.id, role: ask.role, blocks: ask.blocks },
        });
        feed.applyEvent({ ...event, type: "run.waiting_input", seq: 19, payload: {} });
      }
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(scenario === "early" ? 749 : 750);
      send.mockClear();
      speak.mockClear();
    }
    return { ask, question, waiting, feed };
  }

  describe("a pending approval", () => {
    it.each(["yes", "no", "mixed", "restart", "corrected after restart", "continued"])(
      "requires final Web Speech for an approval (%s)",
      async (scenario) => {
        await waitingApproval();
        // Drive the actual endpoint timer with the recorder options opened after playback.
        const { Dictation } =
          await vi.importActual<typeof import("./dictation.js")>("./dictation.js");
        const capture = new Dictation();
        let recognition!: Recognition;
        class Recognition {
          onresult?: ((event: unknown) => void) | null;
          onend?: (() => void) | null;
          onspeechstart?: (() => void) | null;
          start() {
            recognition = this;
          }
          stop = vi.fn();
          abort = vi.fn();
        }
        const say = (...parts: [string, boolean][]) =>
          recognition.onresult?.({
            resultIndex: 0,
            results: parts.map(([transcript, isFinal]) =>
              Object.assign([{ transcript }], { isFinal }),
            ),
          });
        vi.stubGlobal("window", { SpeechRecognition: Recognition });
        vi.stubGlobal("navigator", { language: "en-US" });
        try {
          capture.subscribe(vi.mocked(dictation.subscribe).mock.calls.at(-1)![0]);
          await capture.listen(listen.mock.calls.at(-1)![0]);
          if (scenario === "continued") {
            say(["yes", true]);
            await vi.advanceTimersByTimeAsync(1_100);
            recognition.onspeechstart?.();
          } else if (scenario === "mixed") say(["yes", true], ["please", false]);
          else say([scenario === "no" ? "no" : "yes", false]);
          expect(getSnapshot()?.heard).toBe(
            scenario === "mixed" ? "yes please" : scenario === "no" ? "no" : "yes",
          );
          if (scenario === "restart" || scenario === "corrected after restart") {
            recognition.onend?.();
            // An unconfirmed "yes" must not become "yes please" in the next session.
            if (scenario === "restart") say(["please", true]);
          }
          await vi.advanceTimersByTimeAsync(1_500);
          expect(answer).not.toHaveBeenCalled();
          expect(send).not.toHaveBeenCalled();
          expect(followUp).not.toHaveBeenCalled();
          if (scenario === "restart" || scenario === "continued") return;
          if (scenario === "mixed") say(["yes", true], ["please", true]);
          else say([scenario === "no" ? "yes" : "no", true]);
          await vi.advanceTimersByTimeAsync(1_200);
          expect(answer).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
              messageId: "ask-1",
              answer: scenario === "mixed" || scenario === "no" ? "allow" : "deny",
            }),
          );
        } finally {
          capture.stop();
          vi.unstubAllGlobals();
        }
      },
    );

    it.each(["same", "changed action", "changed effect"])(
      "matches a streamed approval after rehydration (%s)",
      async (scenario) => {
        const { ask, waiting, question, feed } = await waitingApproval("streamed");
        // Event 18 and stored message 4 are the very same card. Parsing also
        // reconstructs object keys in schema order, unlike the raw event payload.
        const block = {
          ...question,
          ...(scenario === "changed effect" && { approvalEffectId: "different-effect" }),
          ...(scenario === "changed action" && {
            actions: question.actions.map((action) => ({ ...action, label: `${action.label}!` })),
          }),
        };
        const saved = ThreadSnapshotSchema.parse({
          ...snapshot([{ ...ask, botId: "call-bot", blocks: [block] }], waiting),
          cursor: 19,
        });
        getThread.mockResolvedValue(saved);
        await feed.refresh();
        await heard("yes");
        if (scenario === "same") {
          expect(answer).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({ messageId: ask.id, runId: ask.runId, answer: "allow" }),
          );
        } else expect(answer).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(speak).not.toHaveBeenCalled();
      },
    );

    it.each([
      "unheard",
      "cancelled",
      "last-cancelled",
      "mismatch",
      "failure",
      "single",
      "early",
      "interrupted",
      "detail",
      "unsupported",
    ])("does not authorize a request without confirmed playback (%s)", async (scenario) => {
      await waitingApproval(scenario);
      await heard("yes please");
      expect(answer).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(followUp).not.toHaveBeenCalled();
    });

    it.each(["changed", "replaced", "cancelled", "muted", "other call"])(
      "invalidates the exact spoken request when it is %s",
      async (scenario) => {
        const { ask, question, waiting, feed } = await waitingApproval();
        if (scenario === "muted") {
          toggleMute();
          toggleMute();
        } else if (scenario === "other call") {
          await answeredCall({ botId: "call-bot", botName: "Ada" });
          await vi.mocked(runThreadSubscription).mock.calls.at(-1)![0].refresh();
        } else {
          const next =
            scenario === "changed"
              ? {
                  ...ask,
                  blocks: [
                    {
                      ...question,
                      text: "Send it to somebody else?",
                      approvalEffectId: "effect-2",
                    },
                  ],
                }
              : { ...ask, id: "ask-2" };
          getThread.mockResolvedValueOnce(
            (scenario === "cancelled" ? snapshot([]) : snapshot([next], waiting)) as never,
          );
          await feed.refresh();
        }
        await heard("yes");
        expect(answer).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
      },
    );

    it("never consumes a delayed final from the recorder that heard playback", async () => {
      await waitingApproval();
      listen.mock.calls[1]![0].onFinal("yes");
      await flushMicrotasks();
      expect(answer).not.toHaveBeenCalled();
    });

    it.each([["Sí, hazlo."], ["yes please"], ["Vale"]])(
      "allows it once on a clear yes (%s)",
      async (said) => {
        await waitingApproval();
        await heard(said);
        expect(answer).toHaveBeenCalledWith(
          expect.objectContaining({ messageId: "ask-1", answer: "allow" }),
        );
      },
    );

    it("does not deny an approval when the caller says para during playback", async () => {
      await waitingApproval();
      const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
      speech?.({ status: "speaking", caption: "Send the email to Ana?" });
      await heard("¡Para!");
      expect(answer).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(getSnapshot()?.phase).toBe("speaking");
    });

    it("denies it on a clear no", async () => {
      await waitingApproval();
      await heard("No, mejor no.");
      expect(answer).toHaveBeenCalledWith(expect.objectContaining({ answer: "deny" }));
    });

    it.each(["stopped", "stopped on refresh", "late reply"])(
      "reconciles a spoken approval before observing the resumed run (%s)",
      async (scenario) => {
        const { ask, question, feed } = await waitingApproval();
        const read = deferred<ThreadSnapshot>();
        getThread.mockReturnValueOnce(read.promise);
        const captures = listen.mock.calls.length;
        await heard("yes");
        expect(answer).toHaveBeenCalledExactlyOnceWith(
          expect.objectContaining({ messageId: ask.id, runId: ask.runId, answer: "allow" }),
        );
        const callId = callIdFromClientNonce(answer.mock.calls[0]![0].clientNonce)!;
        const utterance = {
          ...botMessage("utterance", "allow"),
          role: "user" as const,
          seq: 5,
          callId,
        };
        const answered = {
          ...ask,
          blocks: [{ ...question, status: "answered" as const, answer: "allow" }],
        };
        // The two events can arrive before the read, and neither proves that work stopped.
        feed.applyEvent({
          ...userMessageEvent(callId),
          runId: ask.runId,
          payload: { messageId: utterance.id, role: "user", blocks: utterance.blocks, callId },
        });
        feed.applyEvent({
          ...callEndedEvent(callId),
          type: "thread.message.updated",
          payload: { messageId: ask.id, role: "bot", blocks: answered.blocks },
        });
        expect(getSnapshot()?.phase).toBe("thinking");
        const idle = { ...snapshot([answered, utterance]), cursor: 9, activeRuns: [] };
        if (scenario !== "late reply") {
          // Stop removed the run and its event was lost. answer only returned { ok: true }.
          if (scenario === "stopped") {
            read.resolve(idle);
            await flushMicrotasks();
          } else {
            read.resolve({
              ...idle,
              cursor: 7,
              messages: [{ ...answered, id: "other-ask", runId: "other-run" }],
            });
            await flushMicrotasks();
            expect(getSnapshot()?.phase).toBe("thinking");
            getThread.mockResolvedValue(idle);
            await feed.refresh();
          }
          expect(getSnapshot()?.phase).toBe("listening");
          expect(listen).toHaveBeenCalledTimes(captures + 1);
          expect(speak).not.toHaveBeenCalled();
        } else {
          read.resolve({ ...snapshot([ask]), cursor: 6, activeRuns: [] });
          await flushMicrotasks();
          expect(getSnapshot()?.phase).toBe("thinking");
          getThread.mockResolvedValueOnce({ ...idle, activeRuns: [runningRun!] });
          await feed.refresh();
          expect(getSnapshot()?.phase).toBe("thinking");
          const reply = { ...botMessage("sent", "Sent to Ana."), seq: 6 };
          getThread.mockResolvedValue({ ...idle, cursor: 11, messages: [...idle.messages, reply] });
          await feed.refresh();
          expect(speak).toHaveBeenCalledExactlyOnceWith(
            "Sent to Ana.",
            expect.objectContaining({ messageId: reply.id }),
          );
        }
        expect(send).not.toHaveBeenCalled();
        expect(followUp).not.toHaveBeenCalled();
        expect(answer).toHaveBeenCalledOnce();
      },
    );

    it("reads the resumed reply without repeating the approval it just answered", async () => {
      await waitingApproval();
      await heard("yes");
      expect(answer).toHaveBeenCalledWith(expect.objectContaining({ answer: "allow" }));
      expect(speak).not.toHaveBeenCalled();

      getThread.mockResolvedValue(snapshot([botMessage("sent", "Sent to Ana.")]) as never);
      await vi.mocked(runThreadSubscription).mock.calls.at(-1)![0].refresh();
      expect(speak).toHaveBeenCalledExactlyOnceWith(
        "Sent to Ana.",
        expect.objectContaining({ messageId: "sent" }),
      );
    });

    it.each([["Always allow"], ["sí, pero antes dime a quién"], ["Gracias por ver el vídeo"]])(
      "never answers with anything but a clear yes or no (%s)",
      async (said) => {
        await waitingApproval();
        await heard(said);
        expect(answer).not.toHaveBeenCalled();
        expect(send).not.toHaveBeenCalled();
        expect(followUp).not.toHaveBeenCalled();
        expect(speak).toHaveBeenLastCalledWith(
          expect.stringContaining("say yes to allow it once"),
          expect.objectContaining({ botId: "call-bot" }),
        );
      },
    );
  });

  describe("realtime voice", () => {
    function controller() {
      return { setMuted: vi.fn(), notify: vi.fn(), close: vi.fn(), interrupt: vi.fn() };
    }

    it("hands outgoing managed voice to the chat once with the ringing controls preserved", async () => {
      preferences.realtimeCalls = true;
      const status = { enabled: true, payer: "credits", qwen: true, maxMinutes: 30 };
      vi.stubGlobal("fetch", vi.fn(async () => Response.json(status)));
      const onManagedPickup = vi.fn();
      try {
        startCall({ botId: "call-bot", botName: "Ada", onManagedPickup });
        toggleMute();
        setCallMinimized(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(onManagedPickup).toHaveBeenCalledExactlyOnceWith({
          status, callId: expect.any(String), muted: true, minimized: true,
        });
        expect(getSnapshot()).toBeNull();
        expect(endCallRpc).not.toHaveBeenCalled();
        expect(connectRealtime).not.toHaveBeenCalled();
        expect(listen).not.toHaveBeenCalled();
        const id = onManagedPickup.mock.calls[0]![0].callId;
        let finish!: () => void;
        const write = trackLiveWrite(id, new Promise<void>(resolve => { finish = resolve; }));
        const closeServer = vi.fn(async () => {});
        finishAfterCallWrites(id, closeServer);
        expect(closeServer).not.toHaveBeenCalled();
        finish();
        await write;
        await flushMicrotasks();
        expect(closeServer).toHaveBeenCalledOnce();
      } finally { vi.unstubAllGlobals(); }
    });

    it("never transfers a cancelled pickup", async () => {
      preferences.realtimeCalls = true;
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true })));
      const onManagedPickup = vi.fn();
      try {
        startCall({ botId: "call-bot", botName: "Ada", onManagedPickup });
        endCall();
        await vi.advanceTimersByTimeAsync(0);
        expect(onManagedPickup).not.toHaveBeenCalled();
        expect(connectRealtime).not.toHaveBeenCalled();
      } finally { vi.unstubAllGlobals(); }
    });

    it("stays on the standard voice unless the person turned realtime on", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      expect(connectRealtime).not.toHaveBeenCalled();
      expect(listen).toHaveBeenCalled();
    });

    it("connects the realtime voice and keeps the turn-based pipeline quiet", async () => {
      preferences.realtimeCalls = true;
      const realtime = controller();
      connectRealtime.mockResolvedValue(realtime);
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await flushMicrotasks();

      expect(connectRealtime).toHaveBeenCalledWith(
        expect.objectContaining({ botId: "call-bot", micoName: "Ada", callId: expect.any(String) }),
      );
      expect(listen).not.toHaveBeenCalled();
      const hooks = connectRealtime.mock.calls[0]?.[0].hooks;
      hooks?.user("Hola");
      hooks?.bot("¿Qué tal?");
      hooks?.phase("speaking");
      expect(getSnapshot()).toMatchObject({
        phase: "speaking",
        exchanges: [
          { role: "user", text: "Hola" },
          { role: "bot", text: "¿Qué tal?" },
        ],
      });

      toggleMute();
      expect(realtime.setMuted).toHaveBeenCalledWith(true);
      expect(listen).not.toHaveBeenCalled();
      endCall();
      expect(realtime.close).toHaveBeenCalledOnce();
    });

    it("does not fall back after getUserMedia denies WebRTC capture, and retries only on unmute", async () => {
      preferences.realtimeCalls = true;
      const actual =
        await vi.importActual<typeof import("./realtime-call.js")>("./realtime-call.js");
      const getUserMedia = vi.fn().mockRejectedValue(new DOMException("Denied", "NotAllowedError"));
      vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ enabled: true, payer: "own_key" })),
      );
      connectRealtime.mockImplementationOnce(actual.connectRealtimeCall);
      try {
        await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: true });
        await vi.advanceTimersByTimeAsync(5_000);
        expect(getUserMedia).toHaveBeenCalledOnce();
        expect(connectRealtime).toHaveBeenCalledOnce();
        expect(listen).not.toHaveBeenCalled();
        expect(getSnapshot()).toMatchObject({
          connectedAt: null,
          muted: true,
          microphoneError: expect.stringContaining("permission"),
        });
        connectRealtime.mockResolvedValueOnce(controller());
        toggleMute();
        await flushMicrotasks();
        expect(connectRealtime).toHaveBeenCalledTimes(2);
        expect(getSnapshot()).toMatchObject({ muted: false, connectedAt: expect.any(Number) });
        expect(listen).not.toHaveBeenCalled();
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("falls back to the standard voice and says why", async () => {
      preferences.realtimeCalls = true;
      connectRealtime.mockRejectedValue(
        new Error("Realtime calls are not enabled on this server."),
      );
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await flushMicrotasks();

      expect(listen).toHaveBeenCalled();
      expect(getSnapshot()?.caption).toContain("not enabled");
      expect(getSnapshot()?.caption).toContain("Continuing with standard voice.");
    });

    it.each(["send", "followUp", "answer"] as const)(
      "closes the live microphone immediately but waits for %s before filing the wrap-up",
      async (method) => {
        preferences.realtimeCalls = true;
        const line = controller();
        connectRealtime.mockResolvedValue(line);
        await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
        await flushMicrotasks();
        const options = connectRealtime.mock.calls[0]![0];
        const pending = deferred<unknown>();
        vi.mocked(rpc.threads[method]).mockReturnValueOnce(pending.promise as never);
        const request = options.rpc.threads[method]({
          botId: "call-bot", text: "parte", clientNonce: "nonce",
          runId: "run", messageId: "message", answer: "deny",
        });
        endCall();
        expect(line.close).toHaveBeenCalledOnce();
        expect(endCallRpc).not.toHaveBeenCalled();
        pending.resolve({ ok: true });
        await request;
        await flushMicrotasks();
        expect(endCallRpc).toHaveBeenCalledOnce();
        expect(endCallRpc).toHaveBeenCalledWith(expect.objectContaining({ callId: options.callId }));
      },
    );

    it("files only the old call after an uncertain write, without retrying it", async () => {
      preferences.realtimeCalls = true;
      connectRealtime.mockResolvedValue(controller());
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await flushMicrotasks();
      const first = connectRealtime.mock.calls[0]![0];
      const pending = deferred<unknown>();
      send.mockReturnValueOnce(pending.promise as never);
      const request = first.rpc.threads.send({ botId: "call-bot", text: "parte", clientNonce: "nonce" });
      endCall();
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await flushMicrotasks();
      expect(endCallRpc).not.toHaveBeenCalled();
      pending.resolve(Promise.reject(new Error("disconnected")));
      await expect(request).rejects.toThrow("disconnected");
      await flushMicrotasks();
      expect(send).toHaveBeenCalledOnce();
      expect(endCallRpc).toHaveBeenCalledOnce();
      expect(endCallRpc).toHaveBeenCalledWith(expect.objectContaining({ callId: first.callId }));
      expect(getSnapshot()?.botId).toBe("call-bot");
    });

    it("hangs up when the realtime line ends", async () => {
      preferences.realtimeCalls = true;
      connectRealtime.mockResolvedValue(controller());
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await flushMicrotasks();
      connectRealtime.mock.calls[0]?.[0].hooks.ended("hang_up");
      expect(getSnapshot()).toBeNull();
    });
  });

  describe("notices about other work", () => {
    function finishedElsewhere(at: number) {
      return {
        runId: "other-run",
        botId: "bot-2",
        botName: "Bruno",
        groupId: null,
        groupName: null,
        threadId: "other-thread",
        status: "completed",
        trigger: "user",
        notificationsEnabled: true,
        updatedAt: new Date(at).toISOString(),
      };
    }

    it("mentions work that finished elsewhere once, in a quiet moment", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      listRuns.mockImplementation(
        async ({ filter }) =>
          ({ runs: filter === "recent" ? [finishedElsewhere(Date.now() + 1)] : [] }) as never,
      );
      await vi.advanceTimersByTimeAsync(CALL_NOTICE_POLL_MS + 10);

      expect(speak).toHaveBeenCalledWith(
        "Bruno finished.",
        expect.objectContaining({ botId: "call-bot" }),
      );
      speak.mockClear();
      await vi.advanceTimersByTimeAsync(CALL_NOTICE_POLL_MS);
      expect(speak).not.toHaveBeenCalled();
    });

    it("waits while the caller is mid-turn", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      send.mockReturnValue(new Promise(() => undefined) as never);
      await heard("book the flight");
      listRuns.mockImplementation(
        async ({ filter }) =>
          ({ runs: filter === "recent" ? [finishedElsewhere(Date.now() + 1)] : [] }) as never,
      );
      await vi.advanceTimersByTimeAsync(CALL_NOTICE_POLL_MS + 10);
      expect(speak).not.toHaveBeenCalledWith("Bruno finished.", expect.anything());
    });

    it("stops looking when the call ends", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      endCall();
      listRuns.mockClear();
      await vi.advanceTimersByTimeAsync(CALL_NOTICE_POLL_MS * 3);
      expect(listRuns).not.toHaveBeenCalled();
    });
  });

  it("drops a send that finishes after the same bot is called again", async () => {
    let finishSend: (value: { runId: string; taskId: string }) => void = () => undefined;
    let failSend: (error: Error) => void = () => undefined;
    send.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finishSend = resolve;
          failSend = reject;
        }) as never,
    );

    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const first = heard("book the flight");
    expect(send).toHaveBeenCalledTimes(1);

    endCall();
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const listens = listen.mock.calls.length;
    getThread.mockClear();
    finishSend({ runId: "run-old", taskId: "task-old" });
    await first;

    expect(getThread).not.toHaveBeenCalled();
    expect(getSnapshot()).toMatchObject({
      botId: "call-bot",
      phase: "listening",
      caption: "",
    });
    expect(listen.mock.calls.length).toBe(listens);

    const second = heard("window seat");
    expect(send).toHaveBeenCalledTimes(2);
    endCall();
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const listensAfter = listen.mock.calls.length;
    failSend(new Error("offline"));
    await second;

    expect(getSnapshot()).toMatchObject({
      botId: "call-bot",
      phase: "listening",
      caption: "",
    });
    expect(listen.mock.calls.length).toBe(listensAfter);
  });

  it.each(["feed", "post-send"])(
    "drops an old %s read after redialing the same Mico",
    async (source) => {
      const call = { botId: "call-bot", botName: "Ada" };
      await answeredCall(call);
      const stale = deferred<ThreadSnapshot>();
      getThread.mockReturnValueOnce(stale.promise as never);
      if (source === "feed") void vi.mocked(runThreadSubscription).mock.calls.at(-1)![0].refresh();
      else await heard("First question");

      endCall();
      await answeredCall(call);
      stale.resolve(snapshot([], runningRun));
      await flushMicrotasks();
      await heard("New question");
      expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ text: "New question" }));
      expect(followUp).not.toHaveBeenCalled();
    },
  );

  it("ignores a final transcript from the previous call to the same Mico", async () => {
    const call = { botId: "call-bot", botName: "Ada" };
    await answeredCall(call);
    const previous = listen.mock.calls.at(-1)![0];
    await answeredCall(call);
    previous.onFinal("Old question");
    await heard("New question");
    expect(send).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: "New question" }));
  });

  it("tags every message in one call with the same call id", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await heard("book the flight");
    await heard("window seat please");

    const nonces = send.mock.calls.map((call) => String(call[0]?.clientNonce));
    expect(nonces).toHaveLength(2);
    expect(nonces[0]?.startsWith("call:")).toBe(true);
    expect(callIdFromClientNonce(nonces[0])).toBe(callIdFromClientNonce(nonces[1]));
    expect(nonces[0]).not.toBe(nonces[1]);
  });

  it("waits for the accepted run and skips unrelated messages before and after it finishes", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada" });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
    const receipt = deferred<{ runId: string; taskId: string }>();
    send.mockReturnValueOnce(receipt.promise as never);
    const other = { ...botMessage("old", "Unrelated answer"), runId: "old-run" };
    getThread.mockResolvedValue(snapshot([other], runningRun) as never);
    listen.mock.calls.at(-1)![0].onFinal("Which day?");
    await feed.refresh();
    expect(speak).not.toHaveBeenCalled();

    receipt.resolve({ runId: "run-1", taskId: "task-1" });
    await flushMicrotasks();
    expect(getSnapshot()?.exchanges).toEqual([{ role: "user", text: "Which day?" }]);
    const reply = botMessage("reply", "Friday.");
    getThread.mockResolvedValue({ ...snapshot([reply]), activeRuns: [runningRun] } as never);
    await feed.refresh();
    expect(speak).not.toHaveBeenCalled();

    getThread.mockResolvedValue(snapshot([reply, other]) as never);
    await feed.refresh();
    await feed.refresh();
    expect(speak).toHaveBeenCalledExactlyOnceWith(
      "Friday.",
      expect.objectContaining({ messageId: "reply" }),
    );
  });

  it.each(["run.cancelled", "run.failed", "run.completed"] as const)(
    "returns to listening when the accepted run ends without an answer (%s)",
    async (type) => {
      await answeredCall({ botId: "call-bot", botName: "Ada" });
      const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
      getThread.mockResolvedValue(snapshot([], runningRun) as never);
      await heard("When is it?");
      const terminal = { ...callEndedEvent("unused"), type, payload: {} };
      feed.applyEvent({ ...terminal, runId: "unrelated", seq: 5 });
      expect(getSnapshot()?.phase).toBe("thinking");
      feed.applyEvent(terminal);
      expect(getSnapshot()?.phase).toBe("listening");
      expect(listen).toHaveBeenCalledTimes(2);
      expect(speak).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("retires a running turn dropped by a refresh after Stop", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada" });
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await heard("When is it?");
    await flushMicrotasks();
    expect(getSnapshot()?.phase).toBe("thinking");
    getThread.mockResolvedValue({ ...snapshot([]), cursor: 7 } as never);
    await vi.mocked(runThreadSubscription).mock.calls.at(-1)![0].refresh();
    expect(getSnapshot()?.phase).toBe("listening");
    expect(speak).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it.each(["after send", "after refresh"])(
    "recovers a missed Stop before the first matching read (%s)",
    async (when) => {
      await answeredCall({ botId: "call-bot", botName: "Ada" });
      const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
      await feed.refresh();
      send.mockResolvedValueOnce({ runId: "run-1", taskId: "task-1", messageId: "voice", seq: 4 });
      const read = deferred<ThreadSnapshot>();
      getThread.mockReturnValueOnce(read.promise as never);
      await heard("When is it?");
      const callId = callIdFromClientNonce(send.mock.calls[0]![0].clientNonce)!;
      const user = { ...botMessage("voice", "When is it?"), role: "user" as const, callId };
      // The live user event alone is not a snapshot of the run: run.started may follow.
      feed.applyEvent({
        ...userMessageEvent(callId),
        runId: user.runId,
        seq: user.seq,
        payload: { messageId: user.id, role: user.role, blocks: user.blocks, callId },
      });
      expect(getSnapshot()?.phase).toBe("thinking");
      const stopped = { ...snapshot([user]), cursor: 17, activeRuns: [] };
      if (when === "after send") {
        read.resolve(stopped);
        await flushMicrotasks();
      } else {
        // A different user row, even with a high event cursor, proves nothing.
        read.resolve({ ...snapshot([{ ...user, id: "previous" }]), cursor: 16, activeRuns: [] });
        await flushMicrotasks();
        expect(getSnapshot()?.phase).toBe("thinking");
        getThread.mockResolvedValue(stopped);
        await feed.refresh();
      }
      expect(getSnapshot()?.phase).toBe("listening");
      expect(listen).toHaveBeenCalledTimes(2);
      expect(speak).not.toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
    },
  );

  it("remembers Stop before the receipt and never reads the interrupted draft", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada" });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
    await feed.refresh();
    const receipt = deferred<{ runId: string; taskId: string }>();
    send.mockReturnValueOnce(receipt.promise as never);
    await heard("When is it?");
    getThread.mockResolvedValue(snapshot([botMessage("draft", "Unfinished")], runningRun) as never);
    await feed.refresh();
    feed.applyEvent({ ...callEndedEvent("unused"), type: "run.cancelled", payload: {} });
    receipt.resolve({ runId: "run-1", taskId: "task-1" });
    await flushMicrotasks();
    expect(getSnapshot()?.phase).toBe("listening");
    expect(speak).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledOnce();
  });

  it("waits for a queued follow-up claim and never reads earlier output from its run", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada" });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await feed.refresh();
    const claim: ProductEvent = {
      id: "claim",
      seq: 5,
      spaceId: "space-1",
      botId: "call-bot",
      threadId: "thread-1",
      type: "run.steering.claimed",
      runId: "accepted",
      createdAt: "2026-12-01T00:00:00Z",
      payload: { steeringIds: ["ticket"], nextMessageSeq: 6 },
    };
    const subscribe = vi.mocked(rpc.threads.subscribe);
    subscribe.mockRejectedValueOnce(new Error("lost stream")).mockResolvedValueOnce(
      (async function* () {
        yield { ...claim, runId: "previous", seq: 2 };
        yield { ...claim, runId: "previous", threadId: "another" };
        yield claim;
      })() as never,
    );
    followUp.mockResolvedValueOnce({ ok: true, steeringId: "ticket" });
    const earlier = { ...botMessage("earlier", "Old work"), runId: "accepted", seq: 5 };
    getThread.mockResolvedValue(snapshot([earlier]) as never);
    await heard("And the time?");
    await vi.advanceTimersByTimeAsync(0);
    expect(subscribe).toHaveBeenCalledTimes(2);
    expect(subscribe).toHaveBeenLastCalledWith({ botId: "call-bot", cursor: 3 }, expect.anything());
    expect(speak).not.toHaveBeenCalled();
    getThread.mockResolvedValue(
      snapshot([
        earlier,
        {
          ...botMessage("new", "At noon."),
          runId: "accepted",
          seq: 6,
        },
      ]) as never,
    );
    await feed.refresh();
    expect(speak).toHaveBeenCalledExactlyOnceWith(
      "At noon.",
      expect.objectContaining({ messageId: "new" }),
    );
    expect(followUp).toHaveBeenCalledOnce();
  });

  it("follows the run accepted for a follow-up even when the prior run finishes first", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada" });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)![0];
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await feed.refresh();
    followUp.mockResolvedValueOnce({ runId: "next-run", taskId: "next-task" } as never);
    getThread.mockResolvedValue(snapshot([botMessage("prior", "Earlier work")]) as never);
    await heard("And the train?");
    expect(followUp).toHaveBeenCalledOnce();
    expect(speak).not.toHaveBeenCalled();

    const reply = { ...botMessage("train", "At noon."), runId: "next-run" };
    getThread.mockResolvedValue(snapshot([reply]) as never);
    await feed.refresh();
    expect(speak).toHaveBeenCalledExactlyOnceWith(
      "At noon.",
      expect.objectContaining({ messageId: "train" }),
    );
  });

  it("speaks a reply from the call's own feed, then listens again", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Booked for Friday")]) as never);
    await heard("book the flight");

    expect(speak).toHaveBeenCalledWith(
      "Booked for Friday",
      expect.objectContaining({ botId: "call-bot", messageId: "message-1" }),
    );
    expect(getSnapshot()?.exchanges.at(-1)).toEqual({ role: "bot", text: "Booked for Friday" });

    const speech = vi.mocked(speaker.subscribe).mock.calls[0]?.[0];
    listen.mockClear();
    speech?.({ status: "speaking", caption: "Booked for Friday" });
    await Promise.resolve();
    expect(getSnapshot()?.phase).toBe("speaking");
    // Dictation runs through playback so the caller can cut in.
    expect(listen).toHaveBeenCalledTimes(1);

    listen.mockClear();
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(getSnapshot()?.phase).toBe("listening");
    expect(listen).not.toHaveBeenCalled();
  });

  it("waits out the echo guard when the mic was shut through playback", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await Promise.resolve();
    toggleMute();
    listen.mockClear();

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Booked for Friday" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS * 2);
    expect(listen).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");

    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS - 1);
    expect(getSnapshot()?.phase).toBe("speaking");

    await vi.advanceTimersByTimeAsync(1);
    expect(getSnapshot()?.phase).toBe("listening");
  });

  it("ignores the reply leaking into the mic while it plays", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("I'm here and hearing you");
    send.mockClear();
    vi.mocked(speaker.stop).mockClear();

    await heard("hey I am here and here");

    expect(send).not.toHaveBeenCalled();
    expect(speaker.stop).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");
  });

  it("stops the reply when the caller talks over it", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const speech = await speakingReply("Booked for Friday");
    send.mockClear();
    speak.mockClear();
    vi.mocked(speaker.stop).mockClear();

    await heard("wait, what about the deploy");

    expect(speaker.stop).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "wait, what about the deploy" }),
    );
    expect(getSnapshot()?.phase).toBe("thinking");

    // The cut-off reply is spoken, so nothing resumes it and no guard runs.
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(speak).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("thinking");
  });

  it("lets a one-word interruption cut the reply short", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("Booked for Friday");
    send.mockClear();
    vi.mocked(speaker.stop).mockClear();

    await heard("stop");

    expect(speaker.stop).toHaveBeenCalled();
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "stop" }));
  });

  it.each(["Espera", "¡Pausa!", "Cuelga", "Adiós"])(
    "interrupts a spoken answer once on the Spanish command %j",
    async (text) => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      await speakingReply("Hay dos notas pendientes.");
      send.mockClear();
      vi.mocked(speaker.stop).mockClear();
      await heard(text);
      expect(speaker.stop).toHaveBeenCalled();
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ text }));
    },
  );

  it("keeps playing through a one-word backchannel", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("Booked for Friday");
    send.mockClear();
    vi.mocked(speaker.stop).mockClear();

    await heard("yeah");

    expect(send).not.toHaveBeenCalled();
    expect(speaker.stop).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");
  });

  it("drops a transcript that is the reply coming back through the mic", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(
      snapshot([botMessage("message-1", "I'm here and hearing you")]) as never,
    );
    await heard("book the flight");
    send.mockClear();
    listen.mockClear();

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    await heard("hey I am here and here");

    expect(send).not.toHaveBeenCalled();
    expect(getSnapshot()?.exchanges.at(-1)).toEqual({
      role: "bot",
      text: "I'm here and hearing you",
    });
    expect(listen).toHaveBeenCalledTimes(2);
  });

  it("ignores the reply coming back after a newer one was spoken", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(
      snapshot([botMessage("message-1", "I'm here and hearing you")]) as never,
    );
    await heard("book the flight");
    getThread.mockResolvedValue(
      snapshot([
        botMessage("message-1", "I'm here and hearing you"),
        botMessage("message-2", "Booked for Friday"),
      ]) as never,
    );
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(2);
    send.mockClear();

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    await heard("hey I am here and here");

    expect(send).not.toHaveBeenCalled();
  });

  it("keeps a turn taken mid-run in the call's card", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await heard("book the flight");
    await heard("window seat please");

    expect(send).toHaveBeenCalledTimes(1);
    expect(followUp).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "call-bot", text: "window seat please" }),
    );
    const sent = String(send.mock.calls[0]?.[0]?.clientNonce);
    const followed = String(followUp.mock.calls[0]?.[0]?.clientNonce);
    expect(followed.startsWith("call:")).toBe(true);
    expect(callIdFromClientNonce(followed)).toBe(callIdFromClientNonce(sent));
    expect(followed).not.toBe(sent);
  });

  it("stops listening while muted", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await Promise.resolve();
    listen.mockClear();

    toggleMute();
    expect(getSnapshot()).toMatchObject({ muted: true, heard: "" });
    expect(dictation.stop).toHaveBeenCalledWith("cancel");
    expect(listen).not.toHaveBeenCalled();

    toggleMute();
    await Promise.resolve();
    expect(getSnapshot()?.muted).toBe(false);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("aborts the call feed and clears the store on hang up", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    expect(feed?.signal.aborted).toBe(false);

    endCall();

    expect(feed?.signal.aborted).toBe(true);
    expect(getSnapshot()).toBeNull();
    expect(speaker.stop).toHaveBeenCalled();
  });

  it("closes the call server-side when the caller presses hang up", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await heard("book the flight");
    const callId = String(callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce)));

    endCall();

    expect(endCallRpc).toHaveBeenCalledWith(expect.objectContaining({ botId: "call-bot", callId }));
  });

  it("waits for an in-flight spoken turn before closing the call server-side", async () => {
    const pendingSend = deferred<{ runId: string; taskId: string }>();
    send.mockReturnValueOnce(pendingSend.promise as never);
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    listen.mock.calls.at(-1)?.[0]?.onFinal("book the flight");
    expect(send).toHaveBeenCalledOnce();

    endCall();
    await flushMicrotasks();
    expect(endCallRpc).not.toHaveBeenCalled();

    pendingSend.resolve({ runId: "run-1", taskId: "task-1" });
    await pendingSend.promise;
    await flushMicrotasks();
    expect(endCallRpc).toHaveBeenCalledOnce();
  });

  it("closes the call server-side once when the caller says goodbye", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Talk soon")]) as never);
    await heard("that's all, bye");
    const callId = String(callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce)));

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Talk soon" });
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(getSnapshot()).toBeNull();
    expect(endCallRpc).toHaveBeenCalledTimes(1);
    expect(endCallRpc).toHaveBeenCalledWith(expect.objectContaining({ botId: "call-bot", callId }));
  });

  it("does not close the call again when the bot ended it", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await heard("end the call and make me a list");
    const callId = String(callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce)));

    feed?.onEvent?.(callEndedEvent(callId), { threadId: "thread-1", cursor: 3 });
    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Talk soon" });
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(getSnapshot()).toBeNull();
    expect(endCallRpc).not.toHaveBeenCalled();
  });

  it("tears the previous call down before opening the next call's feed", async () => {
    const unsubSpeech = vi.fn();
    const unsubDictation = vi.fn();
    vi.mocked(speaker.subscribe).mockReturnValueOnce(unsubSpeech);
    vi.mocked(dictation.subscribe).mockReturnValueOnce(unsubDictation);
    await answeredCall({ botId: "bot-a", botName: "Ada", transcribe: false });
    const feedA = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];

    let abortedWhenNextOpened: boolean | null = null;
    vi.mocked(runThreadSubscription).mockImplementationOnce(async () => {
      abortedWhenNextOpened = feedA?.signal.aborted ?? null;
    });
    await answeredCall({ botId: "bot-b", botName: "Grace", transcribe: false });
    await Promise.resolve();

    expect(unsubSpeech).toHaveBeenCalledTimes(1);
    expect(unsubDictation).toHaveBeenCalledTimes(1);
    expect(abortedWhenNextOpened).toBe(true);
    expect(getSnapshot()?.botId).toBe("bot-b");
  });

  it("does not let an earlier farewell timer end the next call", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Talk soon")]) as never);
    await heard("that's all");
    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Talk soon" });
    await Promise.resolve();

    await heard("see you");
    endCall();
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(20_000);

    expect(getSnapshot()?.botId).toBe("call-bot");
  });

  it.each(["that's all, bye", "Gracias, cuelga.", "¡Hasta luego!"])(
    "hangs up after the bot answers %j",
    async (farewell) => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      getThread.mockResolvedValue(snapshot([botMessage("message-1", "Talk soon")]) as never);
      await heard(farewell);

      expect(send).toHaveBeenCalledWith(
        expect.objectContaining({ botId: "call-bot", text: farewell }),
      );
      expect(speak).toHaveBeenCalledWith(
        "Talk soon",
        expect.objectContaining({ messageId: "message-1" }),
      );

      const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
      speech?.({ status: "speaking", caption: "Talk soon" });
      speech?.({ status: "idle" });
      await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);

      expect(getSnapshot()).toBeNull();
    },
  );

  it("speaks the farewell and hangs up when the bot ends the call itself", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await heard("end the call and make me a list");
    const callId = String(callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce)));

    feed?.onEvent?.(callEndedEvent(callId), { threadId: "thread-1", cursor: 3 });
    expect(speak).toHaveBeenCalledWith(
      "Talk soon",
      expect.objectContaining({ messageId: "message-marker" }),
    );

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Talk soon" });
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(getSnapshot()).toBeNull();
  });

  it("never speaks the work the bot files after it hung up", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([], runningRun) as never);
    await heard("end the call and make me a list");
    const callId = String(callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce)));
    feed?.onEvent?.(callEndedEvent(callId), { threadId: "thread-1", cursor: 3 });
    expect(speak).toHaveBeenCalledTimes(1);

    getThread.mockResolvedValue(snapshot([botMessage("message-2", "Here is the list")]) as never);
    await feed?.refresh();

    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("ignores a call ended event from another call", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Talk soon")]) as never);
    await heard("book the flight");

    feed?.onEvent?.(callEndedEvent("someone-elses-call"), { threadId: "thread-1", cursor: 3 });
    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "Talk soon" });
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);

    expect(getSnapshot()?.phase).toBe("listening");
  });

  it("speaks a streaming reply once, with the text its run finished on", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Booked")], runningRun) as never);
    await heard("book the flight");
    expect(speak).not.toHaveBeenCalled();

    getThread.mockResolvedValue(
      snapshot([botMessage("message-1", "Booked for Friday")], runningRun) as never,
    );
    await feed?.refresh();
    expect(speak).not.toHaveBeenCalled();

    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Booked for Friday")]) as never);
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith(
      "Booked for Friday",
      expect.objectContaining({ messageId: "message-1" }),
    );
  });

  it("does not speak a message a refresh re-delivers", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Booked for Friday")]) as never);
    await heard("book the flight");
    expect(speak).toHaveBeenCalledTimes(1);

    await feed?.refresh();
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(1);
  });

  it("does not start dictation while the speaker is still speaking", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Booked for Friday")]) as never);
    await heard("book the flight");
    listen.mockClear();

    // The previous utterance reports idle after the next one already started playing.
    isSpeaking.mockReturnValue(true);
    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(listen).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).not.toBe("listening");

    isSpeaking.mockReturnValue(false);
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("tags the call's user message for the thread card before the server copy lands", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await heard("book the flight");

    const callId = callIdFromClientNonce(String(send.mock.calls[0]?.[0]?.clientNonce));
    expect(callId).toBeDefined();
    // The event itself carries the call id, so the bubble groups with no run
    // registered anywhere — note the event below has no runId at all.
    const live = reduceThreadSnapshot(snapshot([]), userMessageEvent(String(callId)));
    expect(live?.messages[0]?.callId).toBe(callId);
    expect(groupVoiceChats(live?.messages ?? [])).toEqual([
      { kind: "voiceChat", key: `call:${callId}`, callId, messages: live?.messages },
    ]);
  });

  it("keeps quiet while the reply is still streaming, then speaks it whole", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([streamingMessage("Hey,")], runningRun) as never);
    await heard("are you there");
    expect(speak).not.toHaveBeenCalled();

    getThread.mockResolvedValue(snapshot([botMessage("message-1", "Hey, I'm here.")]) as never);
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith(
      "Hey, I'm here.",
      expect.objectContaining({ messageId: "message-1" }),
    );
  });

  it("never speaks tool activity on a call, and still speaks the reply", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([subagentMessage()], runningRun) as never);
    await heard("what do you know about Anemoia");
    expect(speak).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("thinking");

    getThread.mockResolvedValue(
      snapshot([subagentMessage(), botMessage("message-1", "I know you run Anemoia")]) as never,
    );
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith(
      "I know you run Anemoia",
      expect.objectContaining({ messageId: "message-1" }),
    );
  });

  describe("live transcription", () => {
    it("asks whether it is on while ringing and streams every utterance it opens", async () => {
      startCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      expect(primeLiveTranscription).toHaveBeenCalledWith("space-1");
      await flushMicrotasks();
      expect(listen).toHaveBeenCalledWith(
        expect.objectContaining({ botId: "call-bot", mode: "endpoint", liveTranscription: true }),
      );
    });

    it("shows the partial words as what it heard without sending anything", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      interim("book the");
      expect(getSnapshot()?.heard).toBe("book the");
      interim("book the flight to");
      expect(getSnapshot()?.heard).toBe("book the flight to");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(send).not.toHaveBeenCalled();
      expect(getSnapshot()?.exchanges).toEqual([]);

      await heard("book the flight to Lisbon");
      expect(send).toHaveBeenCalledOnce();
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "book the flight to Lisbon" }));
    });

    it("answers an approval only from the final words, never from a partial yes", async () => {
      await waitingApproval();
      interim("yes");
      interim("yes please");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(answer).not.toHaveBeenCalled();

      await heard("yes please");
      expect(answer).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ messageId: "ask-1", answer: "allow" }),
      );
    });

    it("listens again when live transcription stopped with nothing to fall back on", async () => {
      await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
      const sessions = listen.mock.calls.length;
      const watcher = vi.mocked(dictation.subscribe).mock.calls.at(-1)?.[0];
      watcher?.({ status: "idle", transcript: "", error: "Live transcription stopped. Say that again." });
      await flushMicrotasks();
      expect(getSnapshot()?.caption).toBe("Live transcription stopped. Say that again.");
      expect(listen.mock.calls.length).toBe(sessions + 1);
    });
  });

  it("cuts the reply short on an interim heard over it, then sends the finished turn", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const speech = await speakingReply("Booked for Friday");
    send.mockClear();
    vi.mocked(speaker.stop).mockClear();

    interim("what about the deploy");
    await vi.advanceTimersByTimeAsync(INTERIM_BARGE_IN_MS - 1);
    expect(speaker.stop).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(speaker.stop).toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("listening");

    // The cut-off reply never resumes, and the session that is still open finishes the turn.
    const sessions = listen.mock.calls.length;
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(listen).toHaveBeenCalledTimes(sessions);

    await heard("what about the deploy");
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ text: "what about the deploy" }));
  });

  it("keeps playing when the interim is the reply leaking into the mic", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("I'm here and hearing you");
    vi.mocked(speaker.stop).mockClear();

    interim("I am here and hearing");
    await vi.advanceTimersByTimeAsync(INTERIM_BARGE_IN_MS * 2);

    expect(speaker.stop).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");
  });

  it("keeps playing when an interim phrase is revised back into an echo", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("I'm here and hearing you");
    vi.mocked(speaker.stop).mockClear();

    interim("I am");
    await vi.advanceTimersByTimeAsync(INTERIM_BARGE_IN_MS - 100);
    interim("I am here and hearing");
    await vi.advanceTimersByTimeAsync(INTERIM_BARGE_IN_MS * 2);

    expect(speaker.stop).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");
  });

  it("does not cut the reply for a single interim word", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await speakingReply("Booked for Friday");
    vi.mocked(speaker.stop).mockClear();

    interim("yeah");
    await vi.advanceTimersByTimeAsync(INTERIM_BARGE_IN_MS * 2);

    expect(speaker.stop).not.toHaveBeenCalled();
    expect(getSnapshot()?.phase).toBe("speaking");
  });

  it("speaks only the final reply when a mid-turn progress message came first", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls[0]?.[0];
    getThread.mockResolvedValue(snapshot([botMessage("progress-1", "Hey,")], runningRun) as never);
    await heard("are you there");
    expect(speak).not.toHaveBeenCalled();

    getThread.mockResolvedValue(
      snapshot([
        botMessage("progress-1", "Hey,"),
        botMessage("message-1", "Hey, I'm here."),
      ]) as never,
    );
    await feed?.refresh();
    expect(speak).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledWith(
      "Hey, I'm here.",
      expect.objectContaining({ messageId: "message-1" }),
    );
  });
});

/** Drives a call to the point where the bot's reply is playing and the mic is open. */
/** Starts a call and lets it pick up, the state every conversation test begins from. */
async function answeredCall(call: Parameters<typeof startCall>[0]) {
  startCall(call);
  await flushMicrotasks();
}

async function speakingReply(text: string) {
  getThread.mockResolvedValue(snapshot([botMessage("message-1", text)]) as never);
  await heard("book the flight");
  const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
  speech?.({ status: "speaking", caption: text });
  await Promise.resolve();
  return speech;
}

/** One interim result from the open dictation session, the way the browser reports it. */
function interim(transcript: string) {
  const watcher = vi.mocked(dictation.subscribe).mock.calls.at(-1)?.[0];
  watcher?.({ status: "listening", transcript });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function flushMicrotasks() {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

async function heard(text: string) {
  const onFinal = listen.mock.calls.at(-1)?.[0]?.onFinal;
  await onFinal?.(text);
  await Promise.resolve();
}

function botMessage(id: string, text: string): ThreadMessage {
  return {
    id,
    threadId: "thread-1",
    seq: 4,
    role: "bot",
    runId: "run-1",
    blocks: [{ kind: "text", text }],
    createdAt: "2026-09-20T00:00:00.000Z",
  };
}

/** The live message the thread streams the reply into while the run is still going. */
function streamingMessage(text: string): ThreadMessage {
  return {
    id: "progress:run-1",
    threadId: "thread-1",
    seq: 4,
    role: "bot",
    runId: "run-1",
    blocks: [{ kind: "progress", text }],
    createdAt: "2026-09-20T00:00:00.000Z",
  };
}

function subagentMessage(): ThreadMessage {
  return {
    id: "subagent:agent-1",
    threadId: "thread-1",
    seq: 4,
    role: "bot",
    runId: "run-1",
    blocks: [
      { kind: "subagent", agentId: "agent-1", name: "helper", task: "dig", status: "running" },
    ],
    createdAt: "2026-09-20T00:00:00.000Z",
  };
}

const runningRun = {
  id: "run-1",
  botId: "call-bot",
  threadId: "thread-1",
  taskId: "task-1",
  status: "running",
  trigger: "user",
  routineId: null,
  modelProvider: null,
  modelId: null,
  error: null,
  startedAt: "2026-09-20T00:00:00.000Z",
  completedAt: null,
  createdAt: "2026-09-20T00:00:00.000Z",
} as ThreadSnapshot["run"];

function callEndedEvent(callId: string, farewell = "Talk soon"): ProductEvent {
  return {
    id: "event-2",
    seq: 6,
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "call-bot",
    runId: "run-1",
    type: "thread.call.ended",
    payload: {
      botId: "call-bot",
      threadId: "thread-1",
      runId: "run-1",
      callId,
      title: "Made a list",
      farewell,
      messageId: "message-marker",
    },
    createdAt: "2026-09-20T00:00:00.000Z",
  } as ProductEvent;
}

function userMessageEvent(callId: string): ProductEvent {
  return {
    id: "event-1",
    seq: 5,
    spaceId: "space-1",
    threadId: "thread-1",
    botId: "call-bot",
    type: "thread.message.created",
    payload: { messageId: "message-user", role: "user", blocks: [], callId },
    createdAt: "2026-09-20T00:00:00.000Z",
  } as ProductEvent;
}

function snapshot(messages: ThreadMessage[], run: ThreadSnapshot["run"] = null): ThreadSnapshot {
  return {
    botId: "call-bot",
    threadId: "thread-1",
    cursor: 3,
    messages,
    olderCursor: null,
    run,
  };
}

describe("call pickup", () => {
  beforeEach(() => {
    endCall();
    vi.clearAllMocks();
    vi.useFakeTimers();
    isSpeaking.mockReturnValue(false);
    listen.mockResolvedValue(undefined);
    getThread.mockResolvedValue(snapshot([]) as never);
    send.mockResolvedValue({ runId: "run-1", taskId: "task-1" } as never);
    endCallRpc.mockResolvedValue({ ok: true } as never);
  });

  afterEach(() => {
    endCall();
    vi.useRealTimers();
  });

  it("rings without listening or speaking until the call picks up", async () => {
    const ring = deferred<undefined>();
    vi.mocked(pickUp).mockReturnValueOnce(ring.promise);
    getThread.mockResolvedValue(snapshot([botMessage("old-1", "Earlier reply")]) as never);
    startCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)?.[0];
    await feed?.refresh();

    expect(getSnapshot()).toMatchObject({ phase: "ringing", connectedAt: null });
    expect(listen).not.toHaveBeenCalled();
    expect(speak).not.toHaveBeenCalled();

    ring.resolve(undefined);
    await flushMicrotasks();

    expect(getSnapshot()).toMatchObject({ phase: "listening" });
    expect(getSnapshot()?.connectedAt).toEqual(expect.any(Number));
    expect(listen).toHaveBeenCalledOnce();
  });

  it("stops ringing when the caller hangs up before pickup", async () => {
    const ring = deferred<undefined>();
    vi.mocked(pickUp).mockReturnValueOnce(ring.promise);
    startCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    const signal = vi.mocked(pickUp).mock.calls.at(-1)?.[0];

    endCall();
    ring.resolve(undefined);
    await flushMicrotasks();

    expect(signal?.aborted).toBe(true);
    expect(getSnapshot()).toBeNull();
    expect(listen).not.toHaveBeenCalled();
    expect(endCallRpc).toHaveBeenCalledWith({ botId: "call-bot", callId: expect.any(String) });
  });

  it("reports the connected time when the caller hangs up", async () => {
    await answeredCall({ botId: "call-bot", botName: "Ada", transcribe: false });
    await heard("book the flight");
    await vi.advanceTimersByTimeAsync(83_000);

    endCall();

    expect(endCallRpc).toHaveBeenCalledWith(expect.objectContaining({ durationSeconds: 83 }));
  });
});

describe("answered incoming call", () => {
  beforeEach(() => {
    endCall();
    vi.clearAllMocks();
    vi.useFakeTimers();
    isSpeaking.mockReturnValue(false);
    listen.mockResolvedValue(undefined);
    getThread.mockResolvedValue(snapshot([botMessage("old-1", "Third reminder.")]) as never);
    endCallRpc.mockResolvedValue({ ok: true } as never);
  });

  afterEach(() => {
    endCall();
    vi.useRealTimers();
  });

  it("skips the ringing, speaks the bot's opening, then listens", async () => {
    startCall({
      botId: "call-bot",
      botName: "Ada",
      transcribe: false,
      answered: { callId: "bot-call-1", opening: "You missed my reminders, so I'm calling." },
    });
    const feed = vi.mocked(runThreadSubscription).mock.calls.at(-1)?.[0];
    await feed?.refresh();
    await flushMicrotasks();

    expect(pickUp).toHaveBeenCalledWith(expect.anything(), { ring: false });
    expect(speak).toHaveBeenCalledOnce();
    expect(speak).toHaveBeenCalledWith("You missed my reminders, so I'm calling.", {
      botId: "call-bot",
    });
    expect(listen).not.toHaveBeenCalled();
    expect(getSnapshot()?.exchanges).toEqual([
      { role: "bot", text: "You missed my reminders, so I'm calling." },
    ]);

    const speech = vi.mocked(speaker.subscribe).mock.calls.at(-1)?.[0];
    speech?.({ status: "speaking", caption: "You missed my reminders" });
    speech?.({ status: "idle" });
    await vi.advanceTimersByTimeAsync(ECHO_GUARD_MS);
    expect(listen).toHaveBeenCalled();
    expect(speak).toHaveBeenCalledOnce();
  });

  it("hangs up on the bot's call id", async () => {
    startCall({
      botId: "call-bot",
      botName: "Ada",
      transcribe: false,
      answered: { callId: "bot-call-2", opening: "Hi!" },
    });
    await flushMicrotasks();
    endCall();
    expect(endCallRpc).toHaveBeenCalledWith(
      expect.objectContaining({ botId: "call-bot", callId: "bot-call-2" }),
    );
  });
});
