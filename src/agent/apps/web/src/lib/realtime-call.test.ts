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
  const track = { enabled: true, stop: vi.fn() };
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
  return { phase: vi.fn(), user: vi.fn(), bot: vi.fn(), ended: vi.fn() };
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

  it("holds notices until nobody is talking", async () => {
    const { channel, controller } = await connected();
    controller.notify("Bruno finished.");
    expect(channel.sent.some((event) => event.type === "conversation.item.create")).toBe(false);
    channel.emit({ type: "response.done" });
    expect(channel.sent.find((event) => event.type === "conversation.item.create")).toMatchObject({
      item: { role: "system", content: [{ type: "input_text", text: "NOTICE: Bruno finished." }] },
    });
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
