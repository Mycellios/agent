import { EventEmitter } from "node:events";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { realtimeCallsFromEnv } from "./env.js";
import { callRecap, CallTranscript } from "./voice-call-history.js";
import { CallLink, mountQwenCalls, QwenCall, qwenInputPcm } from "./voice-qwen.js";

function fixture(voice?: "default" | "brisa" | "albor", omni = false) {
  const upstream = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, terminate: vi.fn(), send: vi.fn(),
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const finish = vi.fn();
  const transcript = new CallTranscript();
  const call = new QwenCall(upstream as never, peer, "Ada", 0.1, finish, transcript, voice, undefined, omni);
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
