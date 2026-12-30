import type { ThreadSnapshot } from "@mycellios/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  connectRealtimeCall,
  type RealtimeEnvironment,
  RealtimeUnavailableError,
} from "./realtime-call";

vi.mock("./rpc.js", () => ({ withSpaceHeaders: (headers: Record<string, string>) => headers }));
vi.mock("./app-path", () => ({ appPath: (path: string) => path }));

class FakeChannel extends EventTarget {
  readyState = "connecting";
  sent: Array<Record<string, unknown>> = [];
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = "closed";
  }
  open() {
    this.readyState = "open";
    this.dispatchEvent(new Event("open"));
  }
  emit(event: Record<string, unknown>) {
    const message = new Event("message") as Event & { data: string };
    message.data = JSON.stringify(event);
    this.dispatchEvent(message);
  }
}

function environment(response: () => Response) {
  const channel = new FakeChannel();
  const track = Object.assign(new EventTarget(), { enabled: true, stop: vi.fn() });
  const peer = Object.assign(new EventTarget(), {
    connectionState: "new",
    ontrack: null as unknown,
    addTrack: vi.fn(),
    createDataChannel: vi.fn(() => channel),
    createOffer: vi.fn(async () => ({ type: "offer", sdp: "v=0 offer" })),
    setLocalDescription: vi.fn(async () => undefined),
    setRemoteDescription: vi.fn(async () => {
      queueMicrotask(() => channel.open());
    }),
    close: vi.fn(),
  });
  const fetchMock = vi.fn(async () => response());
  const env: RealtimeEnvironment = {
    getUserMedia: vi.fn(
      async () =>
        ({ getTracks: () => [track], getAudioTracks: () => [track] }) as unknown as MediaStream,
    ),
    createPeer: () => peer as unknown as RTCPeerConnection,
    createAudio: () => ({ srcObject: null }) as unknown as HTMLAudioElement,
    fetch: fetchMock as unknown as typeof fetch,
  };
  return { env, channel, peer, track, fetchMock };
}

const emptyThread = {
  threadId: "t1",
  cursor: 0,
  messages: [],
  olderCursor: null,
  run: null,
} as unknown as ThreadSnapshot;

function rpc() {
  return {
    threads: {
      get: vi.fn(async () => emptyThread),
      send: vi.fn(async () => ({})),
      followUp: vi.fn(async () => ({})),
      answer: vi.fn(async () => ({})),
    },
  };
}

function hooks() {
  return { phase: vi.fn(), user: vi.fn(), bot: vi.fn(), ended: vi.fn(), reconnecting: vi.fn() };
}

async function connected() {
  const fake = environment(() => Response.json({ sdp: "v=0 answer", model: "gpt-realtime" }));
  const calls = rpc();
  const events = hooks();
  const controller = await connectRealtimeCall({
    botId: "bot-1",
    micoName: "Ada",
    callId: "call1",
    language: "es",
    rpc: calls,
    hooks: events,
    environment: fake.env,
  });
  return { ...fake, calls, events, controller };
}

describe("connectRealtimeCall", () => {
  afterEach(() => vi.useRealTimers());
  it("keeps a muted call silent before attaching the track to the voice provider", async () => {
    const { env, track, peer } = environment(() => Response.json({ sdp: "v=0 answer" }));
    const atAttach: boolean[] = [];
    peer.addTrack.mockImplementation(() => { atAttach.push(track.enabled); });
    const controller = await connectRealtimeCall({
      botId: "mico", micoName: "Mico", callId: "call", rpc: rpc(), hooks: hooks(), environment: env, muted: () => true,
    });
    expect(atAttach).toEqual([false]);
    expect(track.enabled).toBe(false);
    controller.setMuted(false);
    expect(track.enabled).toBe(true);
    controller.close();
  });
  it.each(["complete", "early", "cleared", "missing", "partial", "detail", "media", "mismatch", "late onset", "manual"])(
    "binds a yes to completed playback of the whole approval (%s)", async (scenario) => {
      vi.useFakeTimers();
      const { channel, calls, controller } = await connected();
      const text = "¿Enviar el correo a Ana?";
      const extra = scenario === "detail" ? { detail: "También a Juan" }
        : scenario === "media" ? { media: { credits: 2 } } : {};
      calls.threads.get.mockResolvedValue({
        ...emptyThread, run: { id: "r", status: "waiting_input" },
        messages: [{ id: "ask", runId: "r", role: "bot", blocks: [{
          kind: "ask", text, approvalEffectId: "effect", status: "pending", ...extra,
          actions: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }],
        }] }],
      } as unknown as ThreadSnapshot);
      const tool = (name: string) => channel.emit({
        type: "response.output_item.done",
        item: { type: "function_call", call_id: name, name, arguments: '{"decision":"allow"}' },
      });
      channel.emit({ type: "response.created" });
      tool("read_conversation");
      channel.emit({ type: "response.done" });
      const results = () => channel.sent.filter(e => e.type === "conversation.item.create");
      await vi.waitFor(() => expect(results()).toHaveLength(1));
      channel.emit({ type: "response.created" });
      channel.emit({ type: "output_audio_buffer.started" });
      channel.emit({ type: "response.output_audio_transcript.done", transcript: scenario === "partial" ? "¿Enviar?" : text });
      const start = () => channel.emit({ type: "input_audio_buffer.speech_started", item_id: "yes" });
      if (scenario === "early") start();
      channel.emit({ type: scenario === "cleared" ? "output_audio_buffer.cleared" : "output_audio_buffer.stopped" });
      if (scenario === "manual") controller.interrupt();
      await vi.advanceTimersByTimeAsync(scenario === "late onset" ? 200 : 1000);
      if (scenario !== "early" && scenario !== "missing") start();
      const item_id = scenario === "mismatch" ? "different" : "yes";
      channel.emit({ type: "input_audio_buffer.committed", item_id });
      channel.emit({ type: "conversation.item.input_audio_transcription.completed", item_id, transcript: "Vale" });
      channel.emit({ type: "response.created" });
      tool("answer_request");
      await vi.waitFor(() => expect(results()).toHaveLength(2));
      controller.close();
      expect(calls.threads.answer).toHaveBeenCalledTimes(scenario === "complete" ? 1 : 0);
    },
  );

  it("negotiates through the server, then lets the Mico answer the phone", async () => {
    const { fetchMock, peer, channel } = await connected();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/voice/realtime/call",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ botId: "bot-1", sdp: "v=0 offer", language: "es", toolFirst: true }),
      }),
    );
    expect(peer.setRemoteDescription).toHaveBeenCalledWith({ type: "answer", sdp: "v=0 answer" });
    expect(channel.sent[0]).toMatchObject({ type: "response.create" });
  });

  it("reports why it is unavailable so the call can fall back", async () => {
    const fake = environment(() =>
      Response.json({ error: "Realtime calls are not enabled on this server." }, { status: 404 }),
    );
    const failure = connectRealtimeCall({
      botId: "bot-1",
      micoName: "Ada",
      callId: "call1",
      rpc: rpc(),
      hooks: hooks(),
      environment: fake.env,
    });
    await expect(failure).rejects.toBeInstanceOf(RealtimeUnavailableError);
    await expect(failure).rejects.toThrow("not enabled");
    expect(fake.track.stop).toHaveBeenCalled();
    expect(fake.peer.close).toHaveBeenCalled();
  });

  it("maps provider events to the call card", async () => {
    const { channel, events } = await connected();
    channel.emit({ type: "input_audio_buffer.speech_started" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "i1",
      transcript: " Hola ",
    });
    channel.emit({ type: "response.created" });
    channel.emit({ type: "output_audio_buffer.started" });
    channel.emit({
      type: "response.output_audio_transcript.done",
      transcript: "¡Hola! ¿Qué necesitas?",
    });
    channel.emit({ type: "output_audio_buffer.stopped" });

    expect(events.user).toHaveBeenCalledWith("Hola");
    expect(events.bot).toHaveBeenCalledWith("¡Hola! ¿Qué necesitas?");
    expect(events.phase.mock.calls.map(([phase]) => phase)).toEqual([
      "listening",
      "thinking",
      "speaking",
      "listening",
    ]);
  });

  it("returns a tool's output and asks for the next response once the current one ends", async () => {
    const { channel, calls } = await connected();
    channel.emit({ type: "response.done" });
    channel.emit({
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "i1",
      transcript: "Pon una alarma",
    });
    channel.emit({ type: "response.created" });
    channel.emit({
      type: "response.output_item.done",
      item: { type: "function_call", call_id: "fc1", name: "read_conversation", arguments: "{}" },
    });
    await vi.waitFor(() =>
      expect(channel.sent.some((event) => event.type === "conversation.item.create")).toBe(true),
    );
    const before = channel.sent.filter((event) => event.type === "response.create").length;
    channel.emit({ type: "response.done" });
    expect(channel.sent.filter((event) => event.type === "response.create").length).toBe(
      before + 1,
    );
    expect(channel.sent.find((event) => event.type === "conversation.item.create")).toMatchObject({
      item: { type: "function_call_output", call_id: "fc1", output: "The conversation is empty." },
    });
    expect(calls.threads.send).not.toHaveBeenCalled();
  });

  it.each(["answer", "speech", "manual", "cancelled"])(
    "waits for the lookup and drops interrupted replies (%s)",
    async (mode) => {
      const { channel, calls, controller } = await connected();
      channel.emit({ type: "response.done" });
      channel.sent.length = 0;
      let finish!: (value: ThreadSnapshot) => void;
      calls.threads.get.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
      channel.emit({ type: "input_audio_buffer.committed", item_id: "calendar" });
      if (mode === "answer") controller.notify("Other work finished.");
      channel.emit({ type: "response.created" });
      channel.emit({
        type: "response.output_item.done",
        item: { type: "function_call", call_id: "fc", name: "read_conversation" },
      });
      channel.emit({
        type: "response.done",
        response: { status: mode === "cancelled" ? "cancelled" : "completed" },
      });
      if (mode !== "cancelled") expect(channel.sent).toEqual([]);
      if (mode === "speech") channel.emit({ type: "input_audio_buffer.speech_started" });
      if (mode === "manual") controller.interrupt();
      finish(emptyThread);
      await vi.waitFor(() => expect(channel.sent.some((event) =>
        (event.item as { call_id?: string })?.call_id === "fc",
      )).toBe(true));
      const reply = channel.sent.findIndex((event) => event.type === "response.create");
      if (mode === "answer") {
        expect(reply).toBe(1);
        expect(channel.sent[reply]).toMatchObject({
          response: { output_modalities: ["audio"], tool_choice: "none" },
        });
      } else {
        expect(reply).toBe(-1);
        expect(JSON.stringify(channel.sent)).not.toContain("The conversation is empty.");
      }
    },
  );

  it("holds notices through playout and reports each as data with tools disabled", async () => {
    const { channel, controller } = await connected();
    channel.emit({ type: "output_audio_buffer.started" });
    controller.notify("Bruno finished.");
    controller.notify("Another reply arrived.");
    expect(channel.sent.some((event) => event.type === "conversation.item.create")).toBe(false);
    channel.emit({ type: "response.done" });
    expect(channel.sent.some((event) => event.type === "conversation.item.create")).toBe(false);
    channel.emit({ type: "output_audio_buffer.stopped" });
    expect(channel.sent.find((event) => event.type === "conversation.item.create")).toMatchObject({
      item: { role: "user", content: [{ type: "input_text", text: "NOTICE: Bruno finished." }] },
    });
    expect(channel.sent.at(-1)).toMatchObject({ type: "response.create", response: { tool_choice: "none" } });
    expect(JSON.stringify(channel.sent)).not.toContain("Another reply arrived.");
    channel.emit({ type: "response.done" });
    expect(channel.sent.at(-2)).toMatchObject({
      item: { role: "user", content: [{ type: "input_text", text: "NOTICE: Another reply arrived." }] },
    });
    controller.close();
  });

  it.each(["NotAllowedError", "PermissionDeniedError", "SecurityError"])(
    "preserves a capture denial from getUserMedia (%s) without negotiating a call",
    async (name) => {
      const { env, peer, fetchMock } = environment(() => Response.json({ sdp: "answer" }));
      const denied = new DOMException("Denied", name);
      vi.mocked(env.getUserMedia).mockRejectedValueOnce(denied);
      await expect(
        connectRealtimeCall({
          botId: "bot",
          micoName: "Ada",
          callId: "call",
          rpc: rpc(),
          hooks: hooks(),
          environment: env,
        }),
      ).rejects.toBe(denied);
      expect(env.getUserMedia).toHaveBeenCalledOnce();
      expect(peer.createOffer).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("releases a late microphone grant without making a paid offer after hang-up", async () => {
    const { env, track, fetchMock } = environment(() => Response.json({ sdp: "answer" }));
    const signal = new AbortController();
    const start = connectRealtimeCall({
      botId: "bot", micoName: "Ada", callId: "call", rpc: rpc(), hooks: hooks(), environment: env,
      signal: signal.signal,
    });
    signal.abort();
    await expect(start).rejects.toMatchObject({ name: "AbortError" });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["createOffer", "setLocalDescription", "setRemoteDescription"] as const)(
    "releases the mic and the peer when %s fails", async (step) => {
      const { env, track, peer } = environment(() => Response.json({ sdp: "answer" }));
      peer[step].mockRejectedValueOnce(new Error("negotiation failed"));
      await expect(connectRealtimeCall({
        botId: "bot", micoName: "Ada", callId: "call", rpc: rpc(), hooks: hooks(), environment: env,
      })).rejects.toBeInstanceOf(RealtimeUnavailableError);
      expect(track.stop).toHaveBeenCalledOnce();
      expect(peer.close).toHaveBeenCalledOnce();
    },
  );

  it("ignores late transcripts, speech and tool callbacks on a closed channel", async () => {
    const { channel, controller, calls, events } = await connected();
    controller.close();
    channel.emit({ type: "input_audio_buffer.speech_started", item_id: "late" });
    channel.emit({ type: "conversation.item.input_audio_transcription.completed", item_id: "late", transcript: "Hello" });
    channel.emit({ type: "response.created" });
    channel.emit({ type: "response.output_item.done", item: { type: "function_call", call_id: "late", name: "read_conversation" } });
    expect(events.phase).not.toHaveBeenCalled();
    expect(events.user).not.toHaveBeenCalled();
    expect(calls.threads.get).not.toHaveBeenCalled();
  });

  it("aborts an unresolved offer without waiting for an unavailable peer", async () => {
    const { env, peer, track, fetchMock } = environment(() => Response.json({ sdp: "answer" }));
    const signal = new AbortController();
    peer.createOffer.mockImplementationOnce(() => new Promise(() => {}));
    const start = connectRealtimeCall({
      botId: "bot", micoName: "Ada", callId: "rtc", rpc: rpc(), hooks: hooks(), environment: env,
      signal: signal.signal,
    });
    await vi.waitFor(() => expect(peer.createOffer).toHaveBeenCalledOnce());
    signal.abort();
    await expect(start).rejects.toMatchObject({ name: "AbortError" });
    expect(peer.close).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows a brief WebRTC dropout and bounds a longer one without redialing", async () => {
    vi.useFakeTimers();
    const { peer, events, track, fetchMock } = await connected();
    function change(state: string) {
      peer.connectionState = state;
      peer.dispatchEvent(new Event("connectionstatechange"));
    }
    change("disconnected");
    vi.advanceTimersByTime(8000);
    change("connected");
    vi.advanceTimersByTime(5000);
    expect(events.reconnecting.mock.calls).toEqual([[true], [false]]);
    expect(events.ended).not.toHaveBeenCalled();
    change("disconnected");
    vi.advanceTimersByTime(10000);
    change("failed");
    expect(events.ended.mock.calls).toEqual([["lost"]]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("ends once if the microphone disappears, even if the channel fails too", async () => {
    const { channel, events, track, peer } = await connected();
    track.dispatchEvent(new Event("ended"));
    channel.dispatchEvent(new Event("error"));
    expect(events.ended.mock.calls).toEqual([["microphone"]]);
    expect(peer.close).toHaveBeenCalledOnce();
  });

  it("keeps the line open if the optional level meter cannot connect", async () => {
    const stop = vi.fn(async () => {});
    vi.stubGlobal("window", { AudioContext: class {
      createAnalyser() { throw new Error("Audio meter unavailable"); }
      close = stop;
    } });
    try {
      const { env, peer } = environment(() => Response.json({ sdp: "answer" }));
      const controller = await connectRealtimeCall({
        botId: "bot", micoName: "Ada", callId: "rtc", rpc: rpc(), hooks: { ...hooks(), level: vi.fn() }, environment: env,
      });
      expect(stop).toHaveBeenCalledOnce();
      expect(peer.close).not.toHaveBeenCalled();
      controller.close();
    } finally { vi.unstubAllGlobals(); }
  });

  it("mutes the microphone and releases everything on close", async () => {
    const { controller, track, peer, events } = await connected();
    controller.setMuted(true);
    expect(track.enabled).toBe(false);
    controller.close();
    expect(track.stop).toHaveBeenCalled();
    expect(peer.close).toHaveBeenCalled();
    expect(events.ended).not.toHaveBeenCalled();
  });

  it("tells the call when the line drops", async () => {
    const { channel, events } = await connected();
    channel.dispatchEvent(new Event("close"));
    expect(events.ended).toHaveBeenCalledWith("lost");
  });
});
