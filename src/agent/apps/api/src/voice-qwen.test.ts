import { EventEmitter } from "node:events";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { realtimeCallsFromEnv } from "./env.js";
import { callRecap, CallTranscript } from "./voice-call-history.js";
import { CallLink, mountQwenCalls, QwenCall, qwenInputPcm } from "./voice-qwen.js";

function fixture(voice?: "default" | "brisa" | "albor", omni = false, minutes = 15, serial = false) {
  const upstream = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, terminate: vi.fn(), send: vi.fn(),
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const finish = vi.fn();
  const transcript = new CallTranscript();
  const call = new QwenCall(upstream as never, peer, "Ada", 0.1, finish, transcript, voice, undefined, omni, minutes, serial);
  const emit = (type: string, data: object = {}) => upstream.emit("message", JSON.stringify({ type, ...data }));
  emit("session.created", { session: { id: "origin" } });
  emit("session.updated");
  call.receive(new ArrayBuffer(1920));
  const tool = (words = "¿Con quién?") => {
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "turn" });
    if (words) emit("conversation.item.input_audio_transcription.completed", { item_id: "turn", transcript: words });
    emit("response.done", { response: { status: "completed", output: [
      { type: "function_call", name: "ask_mico", call_id: "ask", arguments: "{}" },
    ] } });
  };
  const cost = (cost_dollars: number) => emit("openrouter.session.cost", { cost_dollars });
  return { call, transcript, emit, finish, upstream, peer, cost, tool };
}

afterEach(() => vi.useRealTimers());

describe("Qwen voice", () => {
  it.each(["completed", "cancelled", "incomplete", "failed", "tool"])("signals final audio only on completed output (%s)", status => {
    const { call, peer, emit, cost } = fixture();
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "turn" });
    emit("response.output_audio_transcript.done", { item_id: "reply", transcript: "¿Continuar?" });
    const marker = JSON.stringify({ type: "audio_complete" });
    expect(peer.send).not.toHaveBeenCalledWith(marker);
    emit("response.output_audio.delta", { delta: "AQI=" });
    const response = status === "tool" ? { status: "completed", output: [
      { type: "function_call", name: "ask_mico", call_id: "ask", arguments: "{}" },
    ] } : { status };
    emit("response.done", { response });
    if (status === "completed") expect(peer.send).toHaveBeenLastCalledWith(marker);
    else {
      expect(peer.send).not.toHaveBeenCalledWith(marker);
      expect(peer.send).toHaveBeenCalledWith(JSON.stringify({ type: "audio_discarded" }));
    }
    cost(0.001);
    call.close();
  });

  it.each([
    ["brisa", "qwen-audio-3.1-tts-flash-brisa_es_mx"],
    ["albor", "qwen-audio-3.1-tts-flash-albor_es"],
    ["default", undefined],
    ["arbitrary-provider-id", undefined],
    ["__proto__", undefined],
  ] as const)("limits %s to an approved voice in the initial update", (alias, expected) => {
    const { upstream, call, tool, cost } = fixture(alias as "brisa");
    const sessions = () => upstream.send.mock.calls.map(([json]) => JSON.parse(json))
      .filter(event => event.type === "session.update").map(event => event.session);
    expect(sessions()[0].voice).toBe(expected);
    tool();
    cost(0.001);
    call.receive(JSON.stringify({ type: "result", id: "ask", output: "REPLY: Hola" }));
    expect(sessions()[1]).not.toHaveProperty("voice");
    call.close();
  });

  it("keeps late transcripts in order without speculative, interrupted or duplicate speech", () => {
    const { call, emit, transcript, tool, cost } = fixture();
    tool();
    cost(0.001);
    const reply = (item_id: string) => emit("response.output_audio_transcript.done", { item_id, transcript: item_id });
    reply("guess");
    call.receive(JSON.stringify({ type: "result", id: "ask", output: "REPLY: Laura" }));
    reply("Laura");
    emit("response.done", { response: { status: "completed" } });
    cost(0.002);
    const user = (transcript: string) => emit("conversation.item.input_audio_transcription.completed", { item_id: "turn", transcript });
    user("¿Con quién?");
    user("duplicate");
    emit("input_audio_buffer.speech_started");
    reply("interrupted");
    call.close();
    expect(transcript.lines()).toEqual([
      { role: "user", text: "¿Con quién?" }, { role: "bot", text: "Laura" },
    ]);
  });

  it("streams a general answer before transcription and saves it in order", () => {
    const { call, peer, emit, upstream, transcript, cost, finish } = fixture();
    const session = JSON.parse(upstream.send.mock.calls[0]![0]).session;
    expect(session).toMatchObject({ tool_choice: "auto", output_modalities: ["audio"] });
    expect(session.instructions).toContain("Answer directly");
    expect(JSON.stringify(session)).not.toContain("beyond small talk");
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "capital" });
    emit("response.output_audio.delta", { delta: "AQI=" });
    expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    emit("response.output_audio_transcript.done", { item_id: "reply", transcript: "París" });
    emit("response.done", { response: { status: "completed" } });
    expect(peer.send).not.toHaveBeenCalledWith(expect.stringContaining('"tool"'));
    call.close();
    emit("conversation.item.input_audio_transcription.completed", { item_id: "capital", transcript: "¿Capital de Francia?" });
    cost(0.002);
    expect(finish).toHaveBeenCalledExactlyOnceWith(0.002, 1, "origin");
    expect(transcript.lines()).toEqual([
      { role: "user", text: "¿Capital de Francia?" }, { role: "bot", text: "París" },
    ]);
  });

  it("ignores late audio and tool calls from the interrupted response", () => {
    const { call, emit, peer, cost } = fixture();
    for (const id of ["old", "new"]) {
      emit("input_audio_buffer.speech_started");
      emit("input_audio_buffer.committed", { item_id: id });
      emit("response.created", { response: { id } });
    }
    expect(peer.send).toHaveBeenCalledWith(JSON.stringify({ type: "user", id: "old", text: "" }));
    emit("conversation.item.input_audio_transcription.completed", { item_id: "new", transcript: "Hola" });
    emit("response.output_audio.delta", { response_id: "old", delta: "AQI=" });
    emit("response.done", { response: { id: "old", status: "completed", output: [
      { type: "function_call", name: "ask_mico", call_id: "stale", arguments: "{}" },
    ] } });
    cost(0.001);
    expect(peer.send).not.toHaveBeenCalledWith(expect.any(ArrayBuffer));
    expect(peer.send).not.toHaveBeenCalledWith(expect.stringContaining('"tool"'));
    emit("response.output_audio.delta", { response_id: "new", delta: "AQI=" });
    expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    call.close();
  });

  it("cannot authorize a tool with words from a previous direct turn", () => {
    vi.useFakeTimers();
    const { call, peer, emit, tool, cost, upstream } = fixture();
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "old" });
    emit("conversation.item.input_audio_transcription.completed", { item_id: "old", transcript: "Sí" });
    emit("response.done", { response: { status: "completed" } });
    cost(0.001);
    tool("");
    cost(0.002);
    emit("conversation.item.input_audio_transcription.completed", { item_id: "old", transcript: "Sí" });
    vi.advanceTimersByTime(1501);
    expect(peer.send).not.toHaveBeenCalledWith(expect.stringContaining('"tool"'));
    expect(upstream.send).toHaveBeenCalledWith(expect.stringContaining("NOT SENT"));
    call.close();
  });

  it("waits for current words, then restores direct mode after a lookup", () => {
    const { call, emit, tool, cost, peer, upstream } = fixture();
    tool("");
    cost(0.001);
    expect(peer.send).not.toHaveBeenCalledWith(expect.stringContaining('"tool"'));
    emit("conversation.item.input_audio_transcription.completed", { item_id: "turn", transcript: "Mi agenda" });
    expect(peer.send).toHaveBeenCalledWith(expect.stringContaining("ask_mico"));
    call.receive(JSON.stringify({ type: "result", id: "ask", output: "REPLY: Laura" }));
    emit("response.done", { response: { status: "completed" } });
    cost(0.002);
    expect(upstream.send).toHaveBeenLastCalledWith(expect.stringContaining('"tool_choice":"auto"'));
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "next" });
    emit("response.output_audio.delta", { delta: "AQI=" });
    expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    call.close();
  });

  it("drops cancelled answers", () => {
    const { call, emit, transcript, tool, cost } = fixture();
    tool("Hola");
    cost(0.001);
    call.receive(JSON.stringify({ type: "result", id: "ask", output: "REPLY: Laura" }));
    emit("response.output_audio_transcript.done", { item_id: "reply", transcript: "Laura" });
    emit("response.done", { response: { status: "cancelled" } });
    call.close();
    emit("conversation.item.input_audio_transcription.completed", { item_id: "turn", transcript: "Hola" });
    cost(0.002);
    expect(transcript.lines()).toEqual([{ role: "user", text: "Hola" }]);
  });

  it("highlights mid-call commitments and redacts credentials before storage", () => {
    const transcript = new CallTranscript();
    for (let i = 0; i < 10; i++)
      transcript.final(String(i), "user", i === 4 ? "Mi contraseña es abc123. Mañana haré el informe." : "Gracias");
    expect(JSON.stringify(transcript.lines())).not.toContain("abc123");
    const recap = callRecap(transcript.lines(), true);
    expect(recap).toContain("Mañana haré el informe.");
    expect(recap.match(/Tú ·/g)).toHaveLength(4);
  });

  it("needs a dedicated key and respects the server kill switch", () => {
    const source = { MYCELLIOS_QWEN_VOICE_API_KEY: "test" };
    expect(realtimeCallsFromEnv({ OPENROUTER_API_KEY: "other" })).toBeUndefined();
    expect(realtimeCallsFromEnv(source)?.qwenKey).toBe("test");
    expect(realtimeCallsFromEnv({ ...source, MYCELLIOS_REALTIME_CALLS: "false" })).toBeUndefined();
  });

  it("rejects cross-origin and unauthenticated upgrades before reserving anything", async () => {
    const app = new Hono();
    const auth = vi.fn(async () => null);
    mountQwenCalls(app, {
      env: { realtimeCalls: realtimeCallsFromEnv({ MYCELLIOS_QWEN_VOICE_API_KEY: "test" }) },
      events: {} as never, jobs: {} as never, prisma: {} as never, secrets: {} as never, trustedOrigin: origin => origin === "https://app.example",
    }, auth);
    const request = (origin: string) => app.request("/api/voice/realtime/qwen?v=1&bot=ada", {
      headers: { origin, upgrade: "websocket", connection: "Upgrade" },
    });
    expect((await request("https://elsewhere.example")).status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
    expect((await request("https://app.example")).status).toBe(401);
  });

  it("silences speculative output and accepts only the matching tool result once", () => {
    const { call, emit, upstream, peer, tool, cost } = fixture();
    tool();
    cost(0.001);
    const delta = () => emit("response.output_audio.delta", { delta: "AQI=" });
    delta();
    expect(peer.send).not.toHaveBeenCalledWith(expect.any(ArrayBuffer));
    upstream.send.mockClear();
    const answer = (id: string) => call.receive(JSON.stringify({ type: "result", id, output: "REPLY: Laura" }));
    answer("wrong");
    expect(upstream.send).not.toHaveBeenCalled();
    answer("ask");
    answer("ask");
    expect(upstream.send).toHaveBeenCalledTimes(3);
    delta();
    expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    emit("input_audio_buffer.speech_started");
    peer.send.mockClear();
    delta();
    expect(peer.send).not.toHaveBeenCalled();
    call.close();
  });

  it("uses the cumulative provider total, never the browser's or a sum of reports", () => {
    const { call, cost, finish, tool } = fixture();
    tool();
    cost(0.002);
    cost(0.006);
    cost(0.006);
    call.receive(JSON.stringify({ type: "openrouter.session.cost", cost_dollars: 1 }));
    expect(finish).not.toHaveBeenCalled();
    call.close();
    call.close();
    expect(finish).toHaveBeenCalledExactlyOnceWith(0.006, 3, "origin");
  });

  it("drains the last report on hangup and stops at the cap", () => {
    const first = fixture();
    first.tool();
    first.call.close();
    expect(first.finish).not.toHaveBeenCalled();
    first.cost(0.012);
    expect(first.finish).toHaveBeenCalledExactlyOnceWith(0.012, 1, "origin");
    const second = fixture();
    second.cost(0.11);
    expect(second.peer.close).toHaveBeenCalledWith(4008);
    expect(second.upstream.terminate).toHaveBeenCalledOnce();
  });

  it("keeps missing usage pending, refunds silence and enforces time limits", () => {
    vi.useFakeTimers();
    const first = fixture();
    first.tool();
    vi.advanceTimersByTime(3001);
    expect(first.finish).toHaveBeenCalledExactlyOnceWith(undefined, 0, "origin");
    const partial = fixture();
    partial.tool();
    partial.cost(0.001);
    partial.tool();
    partial.call.close();
    vi.advanceTimersByTime(3001);
    expect(partial.finish).toHaveBeenCalledExactlyOnceWith(undefined, 1, "origin");
    const second = fixture();
    vi.advanceTimersByTime(900_000);
    expect(second.finish).toHaveBeenCalledExactlyOnceWith(0, 0, "origin");
  });
});

it("resumes only the same detached call, never buffers audio and expires after ten seconds", () => {
  vi.useFakeTimers();
  const first = { send: vi.fn(), close: vi.fn() }, next = { send: vi.fn(), close: vi.fn() };
  const end = vi.fn();
  const link = new CallLink(first, "owned", end);
  expect(link.resume(next, "owned", link.id)).toBe(false);
  link.detach(first, 1006);
  link.send("stale");
  expect(link.resume(next, "other", link.id)).toBe(false);
  expect(link.resume(next, "owned", "wrong")).toBe(false);
  expect(link.resume(next, "owned", link.id)).toBe(true);
  link.send("fresh");
  expect(next.send.mock.calls).toEqual([["fresh"]]);
  link.detach(first, 1000);
  vi.advanceTimersByTime(11000);
  expect(end).not.toHaveBeenCalled();
  link.detach(next, 1006);
  vi.advanceTimersByTime(10000);
  expect(end).toHaveBeenCalledOnce();
});

it("detects a silent link, ignores old sockets after a resume and never loses a link still carrying audio", () => {
  vi.useFakeTimers();
  const first = { send: vi.fn(), close: vi.fn() };
  const next = { send: vi.fn(), close: vi.fn() };
  const ended = vi.fn();
  const link = new CallLink(first, "owned", ended);
  const upstream = Object.assign(new EventEmitter(), { bufferedAmount: 0, send: vi.fn(), terminate: vi.fn() });
  const call = new QwenCall(upstream as never, link, "Ada", 0.1, vi.fn(), undefined, "default", undefined, true, 30, true);
  upstream.emit("message", '{"type":"session.updated"}');
  vi.advanceTimersByTime(12_000);
  expect(first.close).not.toHaveBeenCalled();
  call.receive('{"type":"ping"}', first);
  expect(first.send).toHaveBeenLastCalledWith('{"type":"pong"}');
  vi.advanceTimersByTime(9000);
  call.receive(new ArrayBuffer(1920), first);
  vi.advanceTimersByTime(9000);
  expect(first.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1001);
  expect(first.close).toHaveBeenCalledExactlyOnceWith(4100);
  expect(link.resume(next, "owned", link.id)).toBe(true);
  call.reattached();
  upstream.send.mockClear();
  call.receive(new ArrayBuffer(1920), first);
  call.receive('{"type":"ping"}', first);
  expect(upstream.send).not.toHaveBeenCalled();
  expect(next.send).not.toHaveBeenCalled();
  call.receive(new ArrayBuffer(1920), next);
  expect(upstream.send).toHaveBeenCalledOnce();
  call.receive('{"type":"ping"}', next);
  expect(next.send).toHaveBeenLastCalledWith('{"type":"pong"}');
  call.close();
  vi.advanceTimersByTime(30_000);
  expect(ended).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it("greets once without tools or a spurious chat summary", () => {
  const { call, upstream, transcript, emit, cost } = fixture();
  const greet = () => call.receive(JSON.stringify({ type: "greet", language: "es" }));
  greet();
  emit("response.output_audio_transcript.done", { item_id: "g", transcript: "Hola" });
  emit("response.done", { response: { status: "completed" } });
  cost(0.001);
  greet();
  const events = upstream.send.mock.calls.map(([raw]) => JSON.parse(raw));
  expect(events.filter(e => e.type === "response.create")).toHaveLength(1);
  expect(events.filter(e => e.session)[1].session.tool_choice).toBe("none");
  expect(transcript.lines()).toEqual([]);
  call.close();
});

it("separates explicit commitments and pending items from questions and bot suggestions", () => {
  const summary = callRecap([
    { role: "user", text: "¿Acordamos algo?" }, { role: "bot", text: "Voy a proponer una idea." },
    { role: "user", text: "Acordamos salir el jueves." }, { role: "user", text: "Tengo que revisar el informe." },
  ], true);
  expect(summary).toContain("Acuerdos\nTú · Acordamos salir el jueves.\n\nPendientes\nTú · Tengo que revisar el informe.");
  expect(summary).toContain("¿Acordamos algo?");
});

it("finishes the spoken wrap-up before hanging up and lets fresh speech cancel it", () => {
  for (const interrupt of [true, false]) {
    const { call, emit, peer, cost } = fixture();
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: "last" });
    emit("conversation.item.input_audio_transcription.completed", { item_id: "last", transcript: "Adiós" });
    emit("response.done", { response: { status: "completed", output: [
      { type: "function_call", name: "end_call", call_id: "bye", arguments: "{}" },
    ] } });
    cost(0.001);
    expect(peer.send).not.toHaveBeenCalledWith('{"type":"hang_up"}');
    if (interrupt) emit("input_audio_buffer.speech_started");
    emit("response.done", { response: { status: "completed" } });
    cost(0.002);
    expect(peer.send.mock.calls.some(([data]) => data === '{"type":"hang_up"}')).toBe(!interrupt);
    call.close();
  }
});

it("converts the whole 40 ms browser frame to 16 kHz mono signed little-endian input", () => {
  const frame = Buffer.alloc(1920);
  frame.writeInt16LE(-32768, 0);
  frame.writeInt16LE(-32768, 2);
  frame.writeInt16LE(32767, 1916);
  frame.writeInt16LE(32767, 1918);
  const pcm = qwenInputPcm(frame);
  expect(pcm.length).toBe(1280);
  expect(pcm.readInt16LE(0)).toBe(-32768);
  expect(pcm.readInt16LE(2)).toBe(-10923);
  expect(pcm.readInt16LE(1278)).toBe(32767);
  expect(() => qwenInputPcm(Buffer.alloc(1919))).toThrow();
  const { call, upstream } = fixture();
  const append = upstream.send.mock.calls.map(([raw]) => JSON.parse(raw)).find(e => e.type === "input_audio_buffer.append");
  expect(Buffer.from(append.audio, "base64")).toEqual(Buffer.alloc(1280));
  call.close();
});

it("keeps an unfinished utterance when the client reconnects mid-sentence", () => {
  const { call, emit, peer } = fixture();
  emit("input_audio_buffer.speech_started");
  call.reattached();
  emit("input_audio_buffer.committed", { item_id: "first" });
  expect(peer.send).toHaveBeenCalledWith(JSON.stringify({ type: "committed", id: "first" }));
  call.reattached();
  emit("response.output_audio.delta", { delta: "AQI=" });
  expect(peer.send).not.toHaveBeenCalledWith(expect.any(ArrayBuffer));
  call.close();
});

function startupFixture() {
  const socket = () => Object.assign(new EventEmitter(), { bufferedAmount: 0, terminate: vi.fn(), send: vi.fn() });
  const first = socket(), second = socket();
  const reopen = vi.fn(() => second as never);
  const peer = { send: vi.fn(), close: vi.fn() }, finish = vi.fn();
  const call = new QwenCall(first as never, peer, "Ada", 0.1, finish, undefined, "brisa", reopen);
  return { call, first, second, reopen, peer, finish };
}

it("recovers one broken provider handshake in the same hold, ignoring all late events", () => {
  const { first, second, reopen, peer, finish } = startupFixture();
  first.emit("error", new Error("Unexpected server response: 503"));
  first.emit("close", 1006);
  first.emit("message", '{"type":"session.updated"}');
  expect(peer.send).not.toHaveBeenCalled();
  expect(finish).not.toHaveBeenCalled();
  second.emit("message", '{"type":"session.created","session":{"id":"replacement"}}');
  expect(JSON.parse(second.send.mock.calls[0]![0]).session.voice).toMatch(/brisa/);
  second.emit("message", '{"type":"session.updated"}');
  expect(peer.send).toHaveBeenCalledOnce();
  second.emit("close", 1006);
  expect(reopen).toHaveBeenCalledOnce();
  expect(finish).toHaveBeenCalledExactlyOnceWith(0, 0, "replacement");
});

it.each([401, 402, 403, 429])("does not retry provider rejection %s", status => {
  const { first, reopen, finish, peer } = startupFixture();
  first.emit("error", new Error(`Unexpected server response: ${status}`));
  expect(reopen).not.toHaveBeenCalled();
  expect(peer.close).toHaveBeenCalledWith(status === 402 ? 4015 : 4014);
  expect(finish).toHaveBeenCalledExactlyOnceWith(0, 0, undefined);
});

it.each([true, false])("waits for late farewell confirmation without guessing (confirmed: %s)", confirmed => {
  vi.useFakeTimers();
  const { call, emit, peer, cost, upstream } = fixture();
  emit("input_audio_buffer.speech_started");
  emit("input_audio_buffer.committed", { item_id: "bye" });
  emit("response.done", { response: { status: "completed", output: [
    { type: "function_call", name: "end_call", call_id: "end", arguments: "{}" },
  ] } });
  cost(0.001);
  vi.advanceTimersByTime(2100);
  expect(upstream.send).not.toHaveBeenCalledWith(expect.stringContaining("function_call_output"));
  if (confirmed) emit("conversation.item.input_audio_transcription.completed", { item_id: "bye", transcript: "Cuelga" });
  else vi.advanceTimersByTime(2000);
  expect(upstream.send).toHaveBeenCalledWith(expect.stringContaining(confirmed ? "Call ending" : "NOT SENT"));
  emit("response.done", { response: { status: "completed" } });
  cost(0.002);
  expect(peer.send.mock.calls.some(([data]) => data === '{"type":"hang_up"}')).toBe(confirmed);
  call.close();
});

it("trims only the quiet start of the first audio packet and preserves soft attacks and pauses", () => {
  const { call, emit, peer } = fixture();
  emit("input_audio_buffer.speech_started");
  emit("input_audio_buffer.committed", { item_id: "q" });
  const packet = (id: string, data: Buffer) =>
    emit("response.output_audio.delta", { response_id: id, delta: data.toString("base64") });
  const start = (id: string) => emit("response.created", { response: { id } });
  const audio = () => peer.send.mock.calls.flatMap(([data]) =>
    data instanceof ArrayBuffer ? [Buffer.from(data)] : []);
  const pcm = Buffer.alloc(400 * 48);
  pcm.writeInt16LE(-25, 200 * 48);
  start("a");
  packet("a", Buffer.alloc(0));
  packet("a", pcm);
  packet("a", pcm);
  expect(audio()).toEqual([pcm.subarray(150 * 48), pcm]);
  start("b");
  packet("b", Buffer.alloc(400 * 48));
  expect(audio()[2]?.length).toBe(220 * 48);
  start("c");
  packet("c", Buffer.alloc(150 * 48));
  expect(audio()[3]?.length).toBe(120 * 48);
  start("d");
  pcm.writeInt16LE(26, 10 * 48);
  packet("d", pcm);
  expect(audio()[4]).toEqual(pcm);
  start("e");
  packet("e", Buffer.alloc(80 * 48));
  expect(audio()[5]?.length).toBe(80 * 48);
  call.close();
});

it("retains the greeting's startup buffer while the audio stream warms up", () => {
  const { call, emit, peer } = fixture();
  call.receive(JSON.stringify({ type: "greet", language: "es" }));
  emit("response.created", { response: { id: "hello" } });
  const raw = Buffer.alloc(400 * 48);
  raw.writeInt16LE(300, 220 * 48);
  emit("response.output_audio.delta", { response_id: "hello", delta: raw.toString("base64") });
  expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
  const data = peer.send.mock.calls.find(([frame]) => frame instanceof ArrayBuffer)![0];
  expect(Buffer.from(data)).toEqual(raw);
  call.close();
});

describe("Omni calls", () => {
  const usage = { total_tokens: 15, input_tokens: 10, output_tokens: 5,
    input_tokens_details: { text_tokens: 10 }, output_tokens_details: { text_tokens: 2, audio_tokens: 3 } };
  it("requires dedicated credentials and native billing, independent of Lens", () => {
    const env = { MYCELLIOS_OMNI_VOICE_API_KEY: "voice", MYCELLIOS_LENS_SERVICE_KEY: "lens" };
    expect(realtimeCallsFromEnv(env)).toBeUndefined();
    const hosted = { ...env, MYCELLIOS_VOICE_WALLET_SECRET: "s".repeat(32) };
    expect(realtimeCallsFromEnv(hosted)?.omniKey).toBe("voice");
    expect(realtimeCallsFromEnv({ ...hosted, MYCELLIOS_REALTIME_CALLS: "false" })).toBeUndefined();
  });
  it("handles text-only greeting input, cancellation, duplicate receipts and draining on hangup", () => {
    const { call, emit, finish, upstream, cost } = fixture("albor", true);
    expect(JSON.parse(upstream.send.mock.calls[0]![0]).session).toMatchObject({
      audio: { output: { voice: "Ryan" } }, turn_detection: { silence_duration_ms: 740 },
    });
    cost(1);
    const done = (id: string) => emit("response.done", { response: { id, status: "completed", usage } });
    emit("response.created", { response: { id: "a" } });
    done("a");
    done("a");
    emit("response.done", { response: { id: "old", status: "cancelled" } });
    emit("response.created", { response: { id: "b" } });
    call.close();
    expect(finish).not.toHaveBeenCalled();
    done("b");
    expect(finish).toHaveBeenCalledExactlyOnceWith(2 * (230 + 140 + 561) / 1e8, 2, "origin");
  });
  it("delivers Omni audio and saves both sides of the conversation", () => {
    const { call, emit, transcript, peer } = fixture("default", true);
    emit("input_audio_buffer.committed", { item_id: "q" });
    emit("conversation.item.input_audio_transcription.completed", { item_id: "q", transcript: "Hola" });
    emit("response.created", { response: { id: "reply" } });
    emit("response.audio.delta", { delta: "AQI=" });
    emit("response.audio_transcript.done", { item_id: "a", transcript: "Buenas" });
    emit("response.done", { response: { id: "reply", status: "completed", usage } });
    expect(peer.send).toHaveBeenCalledWith(expect.any(ArrayBuffer));
    expect(transcript.lines().map(x => x.text)).toEqual(["Hola","Buenas"]);
    call.close();
  });
});

it("keeps Omni connected on a raced tool result and never resends it", () => {
  const {call,emit,peer,upstream} = fixture("brisa",true);
  emit("input_audio_buffer.committed",{item_id:"turn"});
  emit("conversation.item.input_audio_transcription.completed",{item_id:"turn",transcript:"Revisa la agenda"});
  emit("response.created",{response:{id:"r"}});
  emit("response.done",{response:{id:"r",status:"completed",output:[
    {type:"function_call",name:"ask_mico",call_id:"ask",arguments:"{}"},
  ], usage:{total_tokens:3,input_tokens:2,output_tokens:1,
    input_tokens_details:{text_tokens:1,audio_tokens:1},output_tokens_details:{text_tokens:1}}}});
  call.receive(JSON.stringify({type:"result",id:"ask",output:"Cita a las diez"}));
  emit("input_audio_buffer.speech_started");
  emit("error",{error:{message:"Unknown function call id: ask"}});
  emit("error",{error:{message:"Cannot create response after rejected function_call_output; submit valid input or retry for the current input"}});
  expect(peer.close).not.toHaveBeenCalled();
  expect(upstream.send.mock.calls.filter(([msg])=>msg.includes("function_call_output"))).toHaveLength(1);
  emit("error",{error:{message:"Unknown function call id: another"}});
  expect(peer.close).toHaveBeenCalledWith(1011);
});

it("stops Omni when reported costs exhaust the budget and rejects mismatched totals", () => {
  const usage = {total_tokens:200001, input_tokens:1, output_tokens:200000,
    input_tokens_details:{text_tokens:0,audio_tokens:1},output_tokens_details:{text_tokens:0,audio_tokens:200000}};
  for (const valid of [true,false]) {
    const {call,emit,peer,finish} = fixture("default",true);
    call.receive(JSON.stringify({type:"greet",language:"es"}));
    emit("response.created",{response:{id:"test"}});
    emit("response.done",{response:{id:"test",status:"completed",usage:valid ? usage : {...usage,total_tokens:1}}});
    expect(peer.close).toHaveBeenCalledWith(valid ? 4008 : 1011);
    expect(finish).toHaveBeenCalledWith(valid ? 0.37400093 : undefined,valid ? 1 : 0,"origin");
  }
});

it.each([true, false])("crosses 15 minutes, stops admission at 30 and drains final usage once (Omni %s)", omni => {
  vi.useFakeTimers();
  const { call, emit, finish, peer, upstream, cost } = fixture("brisa", omni, 30);
  expect(peer.send).toHaveBeenCalledWith(expect.stringContaining('"maxMinutes":30'));
  vi.advanceTimersByTime(15 * 60_000);
  expect(peer.close).not.toHaveBeenCalled();
  emit("response.created", { response: { id: "last" } });
  vi.advanceTimersByTime(15 * 60_000);
  const calls = upstream.send.mock.calls.length;
  call.receive(new ArrayBuffer(1920));
  expect(upstream.send.mock.calls).toHaveLength(calls);
  if (!omni) cost(0.001);
  expect(finish).not.toHaveBeenCalled();
  emit("response.done", { response: { id: "last", status: "completed", usage: {
    input_tokens: 1, output_tokens: 1, total_tokens: 2,
    input_tokens_details: { text_tokens: 1 }, output_tokens_details: { text_tokens: 1 },
  } } });
  if (!omni) cost(0.002);
  expect(peer.close).toHaveBeenCalledWith(4009);
  expect(finish).toHaveBeenCalledExactlyOnceWith(omni ? 93 / 1e8 : 0.002, omni ? 1 : 2, "origin");
  vi.advanceTimersByTime(3001);
  expect(finish).toHaveBeenCalledOnce();
});

it("forwards 45,000 frames in 30 minutes of microphone time and settles once", () => {
  vi.useFakeTimers();
  let frames = 0;
  let bytes = 0;
  const upstream = Object.assign(new EventEmitter(), {
    bufferedAmount: 0,
    terminate: vi.fn(),
    send(raw: string) {
      const packet = JSON.parse(raw);
      if (packet.type !== "input_audio_buffer.append") return;
      frames++;
      bytes += Buffer.from(packet.audio, "base64").byteLength;
    },
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const finish = vi.fn();
  const call = new QwenCall(upstream as never, peer, "Ada", 0.1, finish, undefined, "default", undefined, true, 30, true);
  upstream.emit("message", JSON.stringify({ type: "session.created", session: { id: "long" } }));
  upstream.emit("message", JSON.stringify({ type: "session.updated" }));
  const frame = new ArrayBuffer(1920);
  for (let i = 0; i < 45_000; i++) {
    call.receive(frame);
    vi.advanceTimersByTime(40);
  }
  call.receive(frame);
  call.close();
  expect(frames).toBe(45_000);
  expect(bytes).toBe(16_000 * 2 * 1800);
  expect(peer.close).toHaveBeenCalledExactlyOnceWith(4009);
  expect(finish).toHaveBeenCalledExactlyOnceWith(0, 0, "long");
}, 30_000);

it("recalls sanitized exchanges from early in this call after 120 turns without invoking a chat action", () => {
  const { call, transcript, emit, upstream, peer, cost } = fixture(undefined, false, 30, true);
  for (let i = 0; i < 120; i++) {
    transcript.committed("u" + i);
    transcript.final("u" + i, "user", i ? "Otra pregunta " + i : "Proyecto Orquídea. Mi contraseña es abc123.");
    transcript.final("b" + i, "bot", i ? "Otra respuesta " + i : "Lo vemos el martes.");
  }
  emit("input_audio_buffer.speech_started");
  emit("input_audio_buffer.committed", { item_id: "current" });
  emit("conversation.item.input_audio_transcription.completed", { item_id: "current", transcript: "Orquídea, turno actual" });
  emit("response.done", { response: { status: "completed", output: [
    { type: "function_call", name: "read_conversation", call_id: "read", arguments: '{"scope":"call","keywords":"orquidea"}' },
  ] } });
  cost(0.001);
  const sent = upstream.send.mock.calls.map(([raw]) => JSON.parse(raw));
  const spec = sent.find(event => event.session?.tools)?.session.tools.find((tool: { name: string }) => tool.name === "read_conversation");
  expect(spec.parameters.properties.scope.enum).toEqual(["chat", "call"]);
  const output = sent.find(event => event.item?.type === "function_call_output")?.item;
  expect(output?.call_id).toBe("read");
  expect(output.output).toContain("Proyecto Orquídea");
  expect(output.output).toContain("Lo vemos el martes.");
  expect(output.output).not.toMatch(/abc123|actual|Otra pregunta/);
  expect(peer.send).not.toHaveBeenCalledWith(expect.stringContaining('"type":"tool"'));
  expect(sent.at(-2)?.session.tool_choice).toBe("none");
  expect(new CallTranscript().excerpts("next", "orquidea")).toEqual([]);
  call.close();
});

it("limits speech recall to at most four earlier exchanges with clipped text and no raw fallbacks", () => {
  const transcript = new CallTranscript();
  for (let i = 0; i < 10; i++) {
    transcript.committed("u" + i);
    transcript.final("b" + i, "bot", "Respuesta " + i);
    transcript.final("u" + i, "user", "Turno " + i + " " + "a".repeat(1000));
  }
  const lines = transcript.excerpts("u9", "");
  expect(lines).toHaveLength(8);
  expect(lines.every(line => line.text.length <= 360)).toBe(true);
  expect(lines.filter(line => line.role === "bot").map(line => line.text)).toEqual([
    "Respuesta 0", "Respuesta 1", "Respuesta 7", "Respuesta 8",
  ]);
  expect(transcript.excerpts("u9", "inexistente")).toEqual([]);
});

it("will not look up past speech without a fresh transcript", () => {
  vi.useFakeTimers();
  const { call, transcript, emit, upstream, cost } = fixture();
  transcript.final("old", "user", "texto anterior");
  emit("input_audio_buffer.speech_started");
  emit("input_audio_buffer.committed", { item_id: "current" });
  emit("response.done", { response: { status: "completed", output: [
    { type: "function_call", name: "read_conversation", call_id: "read", arguments: '{"scope":"call"}' },
  ] } });
  cost(0.001);
  vi.advanceTimersByTime(1500);
  const output = upstream.send.mock.calls.map(([raw]) => JSON.parse(raw)).find(event => event.item)?.item.output;
  expect(output).toMatch(/NOT SENT/);
  expect(output).not.toContain("texto anterior");
  call.close();
});

it("warns once at 80% of the actual reservation and closes only at the cap", () => {
  const { cost, peer, finish } = fixture(undefined, false, 30, true);
  const warning = JSON.stringify({ type: "spending_warning" });
  cost(0.07999);
  expect(peer.send).not.toHaveBeenCalledWith(warning);
  cost(0.08);
  cost(0.08);
  cost(0.09);
  expect(peer.send.mock.calls.filter(([data]) => data === warning)).toHaveLength(1);
  expect(peer.close).not.toHaveBeenCalled();
  cost(0.1);
  expect(peer.close).toHaveBeenCalledExactlyOnceWith(4008);
  expect(finish).toHaveBeenCalledExactlyOnceWith(0.1, 5, "origin");
});

it("bounds missing duration usage and stops a funded extended call early at the credit cap", () => {
  vi.useFakeTimers();
  const missing = fixture("brisa", false, 30);
  missing.emit("response.created", { response: { id: "late" } });
  vi.advanceTimersByTime(30 * 60_000 + 3000);
  expect(missing.peer.close).toHaveBeenCalledWith(4009);
  expect(missing.finish).toHaveBeenCalledExactlyOnceWith(undefined, 0, "origin");
  const exhausted = fixture("brisa", false, 30);
  vi.advanceTimersByTime(16 * 60_000);
  exhausted.cost(0.1);
  expect(exhausted.peer.close).toHaveBeenCalledWith(4008);
  expect(exhausted.finish).toHaveBeenCalledExactlyOnceWith(0.1, 1, "origin");
});

it("serializes two completed jobs behind actual playout, ignores stale drains and resumes interrupted information only", () => {
  const { call, emit, cost, upstream, peer } = fixture(undefined, false, 30, true);
  let seq = 0;
  const receive = (type: string, data: object) => call.receive(JSON.stringify({ type, ...data }));
  const complete = () => { emit("response.done", { response: { status: "completed" } }); cost(0.001); };
  const started = () => upstream.send.mock.calls.filter(([raw]) => JSON.parse(raw).type === "response.create").length;
  for (const id of ["first", "second"]) {
    emit("input_audio_buffer.speech_started");
    emit("input_audio_buffer.committed", { item_id: id });
    emit("conversation.item.input_audio_transcription.completed", { item_id: id, transcript: "Busca" });
    emit("response.done", { response: { status: "completed", output: [
      { type: "function_call", name: "ask_mico", call_id: id, arguments: "{}" },
    ] } });
    cost(0.001);
    receive("result", { id, output: "STILL WORKING: checking", seq: ++seq });
    complete();
    if (id === "first") receive("played", { token: 1 });
  }
  for (const id of ["invalid", "first", "second"]) receive("notice", { id, text: id + " completed", seq: ++seq });
  expect(started()).toBe(2);
  receive("played", { token: 1 });
  expect(started()).toBe(2);
  receive("played", { token: 2 });
  expect(started()).toBe(3);
  complete();
  receive("played", { token: 3 });
  expect(started()).toBe(4);
  call.disconnected();
  call.reattached();
  receive("resume_delivery", {});
  expect(started()).toBe(5);
  expect(peer.send).toHaveBeenLastCalledWith('{"type":"report"}');
  expect(upstream.send.mock.calls.filter(([raw]) => raw.includes("first completed"))).toHaveLength(1);
  expect(upstream.send.mock.calls.filter(([raw]) => raw.includes("second completed"))).toHaveLength(2);
  expect(upstream.send.mock.calls.filter(([raw]) => raw.includes("invalid completed"))).toHaveLength(0);
  call.close();
});

it.each([false, true])("does not strand a queued result behind manually stopped playback (new speech: %s)", speaking => {
  vi.useFakeTimers();
  const { call, emit, tool, cost, upstream } = fixture(undefined, false, 30, true);
  tool();
  cost(0.001);
  call.receive(JSON.stringify({ type: "result", seq: 1, id: "ask", output: "STILL WORKING: checking" }));
  emit("response.done", { response: { status: "completed" } });
  cost(0.002);
  call.receive(JSON.stringify({ type: "notice", seq: 2, id: "ask", text: "Finished in background" }));
  const reports = () => upstream.send.mock.calls.filter(([raw]) => raw.includes("Finished in background"));
  call.receive('{"type":"interrupt"}');
  call.receive('{"type":"played","token":1}');
  vi.advanceTimersByTime(500);
  expect(reports()).toHaveLength(0);
  if (speaking) emit("input_audio_buffer.speech_started");
  vi.advanceTimersByTime(500);
  if (speaking) {
    expect(reports()).toHaveLength(0);
    emit("input_audio_buffer.committed", { item_id: "another" });
    emit("response.done", { response: { status: "completed" } });
    cost(0.003);
    call.receive('{"type":"played","token":2}');
  }
  expect(reports()).toHaveLength(1);
  call.close();
  expect(vi.getTimerCount()).toBe(0);
});

it("accepts the result of the same job after on-screen input, without repeating an interrupted prompt", () => {
  const { call, emit, tool, cost, upstream } = fixture(undefined, false, 30, true);
  tool();
  cost(0.001);
  call.receive(JSON.stringify({ type: "result", seq: 1, id: "ask", output: "STILL WORKING: checking" }));
  emit("response.done", { response: { status: "completed" } });
  cost(0.002);
  call.receive('{"type":"played","token":1}');
  call.receive(JSON.stringify({ type: "notice", seq: 2, id: "ask", text: "Review it on screen", more: true }));
  call.receive('{"type":"interrupt"}');
  call.receive(JSON.stringify({ type: "notice", seq: 3, id: "ask", text: "The job finished" }));
  emit("response.done", { response: { status: "completed" } });
  cost(0.003);
  call.receive('{"type":"played","token":2}');
  call.receive(JSON.stringify({ type: "notice", seq: 4, id: "ask", text: "The job finished" }));
  const events = upstream.send.mock.calls.map(([raw]) => raw);
  expect(events.filter(raw => raw.includes("Review it on screen"))).toHaveLength(1);
  expect(events.filter(raw => raw.includes("The job finished"))).toHaveLength(1);
  call.close();
});

it.each([true, false])("reconciles an interrupted tool once on resume (still running: %s)", running => {
  const { call, tool, cost, upstream } = fixture(undefined, false, 30, true);
  tool();
  cost(0.001);
  call.disconnected();
  call.reattached();
  const marker = JSON.stringify({ type: "resume_delivery", running: running ? ["ask"] : [] });
  call.receive(marker);
  call.receive(marker);
  call.receive(JSON.stringify({ type: "result", id: "ask", output: "REPLY: confirmed", seq: 1 }));
  const sent = upstream.send.mock.calls.map(([raw]) => raw);
  expect(sent.filter(raw => raw.includes("UNCERTAIN:"))).toHaveLength(running ? 0 : 1);
  expect(sent.filter(raw => raw.includes("REPLY: confirmed"))).toHaveLength(running ? 1 : 0);
  expect(sent.filter(raw => raw.includes("response.create"))).toHaveLength(1);
  call.close();
});

it("delivers an orphaned result after fresh speech, without submitting a second provider tool output", () => {
  const { call, emit, cost, tool, upstream } = fixture(undefined, false, 30, true);
  tool();
  cost(0.001);
  emit("input_audio_buffer.speech_started");
  const result = JSON.stringify({ type: "result", seq: 1, id: "ask", output: "REPLY: It is ready" });
  call.receive(result);
  call.receive(result);
  expect(upstream.send.mock.calls.some(([raw]) => raw.includes("It is ready"))).toBe(false);
  emit("input_audio_buffer.committed", { item_id: "next" });
  emit("response.done", { response: { status: "completed" } });
  cost(0.002);
  call.receive('{"type":"played","token":1}');
  expect(upstream.send.mock.calls.filter(([raw]) => raw.includes("It is ready"))).toHaveLength(1);
  expect(upstream.send.mock.calls.some(([raw]) => raw.includes("function_call_output"))).toBe(false);
  call.close();
});
