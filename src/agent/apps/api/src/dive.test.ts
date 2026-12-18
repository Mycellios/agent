import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import { DiveSession, diveCost, type DiveControl, type DiveObserve } from "@mycellios/adapters";
import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import { wavePcm } from "./dive-speech.js";
import { mountDive } from "./dive.js";

const usage = {
  input_tokens: 1123, output_tokens: 44, total_tokens: 1167,
  input_tokens_details: { text_tokens: 776, audio_tokens: 35, video_tokens: 312 },
  output_tokens_details: { text_tokens: 11, audio_tokens: 33 },
};

function fixture(control?: DiveControl, observe?: DiveObserve, speech?: (text: string, signal: AbortSignal) => Promise<Buffer>, direct = false, hybrid = false) {
  const socket = Object.assign(new EventEmitter(), {
    bufferedAmount: 0, readyState: 1, send: vi.fn(), terminate: vi.fn(),
  });
  const peer = { send: vi.fn(), close: vi.fn() };
  const release = vi.fn();
  const session = new DiveSession(socket as never, peer, "Mico", release, control, observe, speech, direct, hybrid);
  const emit = (type: string, response?: object) => socket.emit("message", JSON.stringify({ type, response }));
  emit("session.updated");
  return { socket, session, emit, peer, release };
}

it.each([{code:"AllocationQuota.FreeTierOnly"}, {type:"error",error:{code:"AllocationQuota.FreeTierOnly"}}])(
  "reports exhausted free quota before the transport disconnects", event => {
    const f = fixture();
    f.socket.emit("message",JSON.stringify(event));
    f.socket.emit("close");
    expect(f.peer.close).toHaveBeenCalledExactlyOnceWith(4007);
    expect(f.release).toHaveBeenCalledOnce();
  });

it("requires an explicit owner and key and checks origin before credentials", async () => {
  const app = new Hono();
  const auth = vi.fn(async () => ({ userId: "other" } as never));
  const deps = { prisma: {} as never, trustedOrigin: (s: string) => s === "https://example.org" };
  mountDive(app, deps, auth, { MYCELLIOS_DIVE_API_KEY: "test", MYCELLIOS_DIVE_USER_ID: "owner" });
  const req = (origin: string) => app.request("/api/dive/live?v=1&bot=mico", {
    headers: { origin, upgrade: "websocket", connection: "Upgrade" },
  });
  expect((await req("https://other.org")).status).toBe(403);
  expect(auth).not.toHaveBeenCalled();
  expect((await req("https://example.org")).status).toBe(404);
  expect(await (await app.request("/api/dive/status")).json()).toEqual({ enabled: false });
  const off = new Hono();
  mountDive(off, deps, auth, {});
  expect(await (await off.request("/api/dive/status")).json()).toEqual({ enabled: false });
});

it("only forwards one JPEG during the current speech window, even when fragmented", () => {
  const { socket, session, emit, peer } = fixture();
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_started");
  expect(peer.send).toHaveBeenCalledWith("frame:1");
  session.receive("1:+/9j/");
  session.receive("1:.AAAA");
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_started");
  session.receive("1:./9j/AAAA");
  emit("input_audio_buffer.speech_stopped");
  session.receive("2:./9j/AAAA");
  expect(socket.send).toHaveBeenCalledTimes(1);
  expect(JSON.parse(socket.send.mock.calls[0]![0])).toMatchObject({ type: "input_image_buffer.append", image: "/9j/AAAA" });
  session.close();
});

it("prices completed turns including history and fails closed on missing usage", () => {
  const { session, emit, peer, release } = fixture();
  expect(diveCost(usage)).toBe(35220);
  expect(() => diveCost({ ...usage, total_tokens: 1 })).toThrow();
  emit("response.done", { usage });
  emit("response.done", { usage });
  expect(peer.send).toHaveBeenCalledWith("cost:70440");
  emit("response.done", {});
  expect(peer.close).toHaveBeenCalledWith(4004);
  session.close();
  expect(release).toHaveBeenCalledOnce();
});

it("limits duration and malformed PCM without opening a fallback call", () => {
  vi.useFakeTimers();
  try {
    const a = fixture();
    a.session.receive(new ArrayBuffer(1920));
    expect(a.peer.close).toHaveBeenCalledWith(4003);
    const b = fixture();
    vi.advanceTimersByTime(600_000);
    expect(b.peer.close).toHaveBeenCalledWith(4001);
  } finally { vi.useRealTimers(); }
});

it("stops on the first usage report over the threshold and rejects further audio", () => {
  const { session, peer, emit, socket } = fixture();
  emit("response.done", { usage: {
    ...usage, total_tokens: 61_123, output_tokens: 60_000,
    output_tokens_details: { text_tokens: 0, audio_tokens: 60_000 },
  } });
  expect(peer.close).toHaveBeenCalledWith(4001);
  session.receive(new ArrayBuffer(1280));
  expect(socket.send).not.toHaveBeenCalled();
  expect(socket.terminate).toHaveBeenCalledOnce();
});

function desktop(control?: DiveControl) {
  const f = fixture(control);
  function request(args: object, id = "call") {
    f.socket.emit("message", JSON.stringify({ type: "response.function_call_arguments.done",
      response_id:"r1", call_id: id, name: "desktop", arguments: JSON.stringify(args) }));
  }
  const speech = () => {
    f.emit("input_audio_buffer.speech_started");
    f.session.receive("1:./9j/AAAA");
    f.emit("input_audio_buffer.speech_stopped");
    f.emit("response.created",{id:"r1"});
  };
  const done = () => f.emit("response.done", { id:"r1", status: "completed", usage });
  return { ...f, request, speech, done };
}

it("only offers tools to a control session and waits for the native decision", async () => {
  for (const enabled of [false, true]) {
    const f = desktop(enabled ? vi.fn() : undefined);
    f.socket.emit("message", JSON.stringify({ type: "session.created", session: { model: "qwen3.8-omni-flash-realtime" } }));
    expect(!!JSON.parse(f.socket.send.mock.calls[0]![0]).session.tools).toBe(enabled);
    f.session.close();
  }
  const control = vi.fn<DiveControl>().mockResolvedValue("sent");
  const f = desktop(control);
  f.speech();
  f.request({ action: "browser" });
  expect(control).not.toHaveBeenCalled();
  f.done();
  await vi.waitFor(() => expect(f.peer.send).toHaveBeenCalledWith("action:sent"));
  expect(control).toHaveBeenCalledWith({action:"browser"}, expect.any(AbortSignal));
  expect(JSON.parse(f.socket.send.mock.calls.at(-2)![0]).item).toMatchObject({call_id:"call", output:'{"result":"sent"}'});
  f.request({ action: "editor" }, "again");
  f.done();
  expect(control).toHaveBeenCalledTimes(1);
  f.session.close();
});

it("accepts spoken flight dates without allowing arbitrary search URLs", async () => {
  const control = vi.fn<DiveControl>().mockResolvedValue("sent");
  const f = desktop(control);
  f.speech();
  f.request({action:"search",query:"Vuelos Madrid Lisboa 22/01/2027"});
  f.done();
  await vi.waitFor(() => expect(control).toHaveBeenCalledWith(
    {action:"search",query:"Vuelos Madrid Lisboa 22-01-2027"}, expect.any(AbortSignal)));
  f.session.close();
});

it.each([{action:"search",query:"https://example.com"}, {action:"shell"}, {action:"click", x:1001, y:200}, {action:"browser",url:"file:///"},
  {action:"search", query:"abc\nother"}, {action:"move", x:-1, y:0}])("rejects unsafe actions %j", args => {
  const control = vi.fn<DiveControl>();
  const f = desktop(control);
  f.speech(); f.request(args); f.done();
  expect(control).not.toHaveBeenCalled();
  f.session.close();
});

it("requires a fresh screen and rejects a batch or an interrupted response", () => {
  const control = vi.fn<DiveControl>();
  const f = desktop(control);
  f.request({action:"browser"}); f.done();
  f.speech(); f.request({action:"browser"}); f.request({action:"editor"}, "two"); f.done();
  f.request({action:"browser"}); f.emit("input_audio_buffer.speech_started"); f.done();
  expect(control).not.toHaveBeenCalled();
  f.session.close();
});

it.each(["off","close","interrupt"])("cancels a pending native prompt on %s", how => {
  const control = vi.fn<DiveControl>((_, signal) => new Promise(resolve =>
    signal.addEventListener("abort", () => resolve("denied"))));
  const f = desktop(control);
  f.speech(); f.request({action:"calculator"}); f.done();
  if (how === "off") f.session.receive("control:off");
  else if (how === "close") f.session.close();
  else f.emit("input_audio_buffer.speech_started");
  expect(control.mock.calls[0]![1].aborted).toBe(true);
  f.session.close();
});

it("does not act on a stale screen or after revocation", () => {
  vi.useFakeTimers();
  try {
    for (const mode of ["late", "revoked"]) {
      const control = vi.fn<DiveControl>();
      const f = desktop(control);
      f.speech();
      if (mode === "late") vi.advanceTimersByTime(16_000);
      else f.session.receive("control:off");
      f.request({action:"browser"}); f.done();
      expect(control).not.toHaveBeenCalled();
      f.session.close();
    }
  } finally { vi.useRealTimers(); }
});

it("accepts a text-only tool receipt only when every output token is accounted for", () => {
  expect(diveCost({ ...usage, output_tokens_details: { text_tokens: 44 } })).toBe(31359);
  expect(() => diveCost({ ...usage, output_tokens_details: { text_tokens: 43 } })).toThrow();
});

it("binds a missing tool name to its own output item only", async () => {
  for (const call_id of ["same", "different"]) {
    const control = vi.fn<DiveControl>().mockResolvedValue("denied");
    const f = desktop(control);
    f.speech();
    f.socket.emit("message", JSON.stringify({type:"response.output_item.added", response_id:"r1",
      item:{type:"function_call", name:"desktop", call_id:"same"}}));
    f.socket.emit("message", JSON.stringify({type:"response.function_call_arguments.done", response_id:"r1",
      call_id, arguments: JSON.stringify({action:"browser"})}));
    f.done();
    expect(control).toHaveBeenCalledTimes(call_id === "same" ? 1 : 0);
    f.session.close();
  }
});

function stream(observe?: DiveObserve) {
  const run = vi.fn<DiveControl>().mockResolvedValue("sent");
  const f = fixture(run, observe);
  const send = (type: string, fields: object) => f.socket.emit("message", JSON.stringify({type,...fields}));
  function start(n: number, frame = true) {
    f.emit("input_audio_buffer.speech_started");
    if (frame) f.session.receive(n + ":./9j/AAAA");
    f.emit("input_audio_buffer.speech_stopped");
    f.emit("response.created", {id:"r"+n});
  }
  function call(n: number, action = "browser") {
    send("response.function_call_arguments.done", {response_id:"r"+n, name:"desktop", call_id:"c"+n,
      arguments:JSON.stringify({action})});
  }
  const done = (n: number) => f.emit("response.done", {id:"r"+n, status:"completed",usage});
  return {...f,run,send,start,call,done};
}

it.each(["late","early","duplicate","mismatched","replay"])("discards an unrelated or ambiguous order: %s", kind => {
  const f = stream();
  f.start(1);
  if (kind === "late") f.start(2);
  if (kind === "replay") { f.done(1); f.emit("response.created",{id:"r1"}); }
  f.call(1);
  if (kind === "early") f.start(2);
  if (kind === "duplicate") f.call(1,"files");
  f.done(kind === "early" || kind === "mismatched" ? 2 : 1);
  expect(f.run).not.toHaveBeenCalled();
  f.session.close();
});

it("accepts a short app request with a late local image but never appends it to the next audio turn", () => {
  const f = stream();
  f.start(1,false); f.call(1); f.done(1);
  expect(f.run).not.toHaveBeenCalled();
  f.session.receive("1:./9j/AAAA");
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.socket.send.mock.calls.some(([s])=>s.includes("input_image_buffer"))).toBe(false);
  f.session.close();
});

it("reports a missing frame and never points using an unseen image", () => {
  vi.useFakeTimers();
  try {
    const f=stream();
    f.start(1,false); f.call(1,"scroll_down"); f.done(1);
    f.session.receive("1:./9j/AAAA");
    vi.advanceTimersByTime(2000);
    expect(f.run).not.toHaveBeenCalled();
    expect(f.peer.send).toHaveBeenCalledWith("action:retry");
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("ignores a delayed completion without dropping the next valid action", () => {
  const f=stream();
  f.start(1); f.call(1); f.start(2); f.call(2,"calculator"); f.done(1);
  expect(f.run).not.toHaveBeenCalled();
  f.done(2);
  expect(f.run).toHaveBeenCalledExactlyOnceWith({action:"calculator"},expect.any(AbortSignal));
  f.session.close();
});

it.each(["interrupt","revoke","disconnect","timeout"])("cleans up late capture on %s", mode => {
  vi.useFakeTimers();
  try {
    const f=stream();
    f.start(1,false); f.call(1); f.done(1);
    if(mode==="interrupt") f.start(2);
    if(mode==="revoke") f.session.receive("control:off");
    if(mode==="disconnect") f.session.close();
    vi.advanceTimersByTime(1500);
    f.session.receive("1:./9j/AAAA");
    expect(f.run).not.toHaveBeenCalled();
    if(mode==="timeout") expect(f.peer.send).toHaveBeenCalledWith("action:retry");
    else expect(f.peer.send).not.toHaveBeenCalledWith("action:retry");
    f.session.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it("aborts the native prompt when its original screen becomes stale", () => {
  vi.useFakeTimers();
  try {
    const f=stream();
    f.run.mockImplementationOnce((_,signal)=>new Promise(resolve=>signal.addEventListener("abort",()=>resolve("denied"))));
    f.start(1); vi.advanceTimersByTime(14000); f.call(1); f.done(1);
    vi.advanceTimersByTime(1001);
    expect(f.run.mock.calls[0]![1].aborted).toBe(true);
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("does not charge or prompt twice when a completion is replayed", () => {
  const f = stream();
  f.start(1); f.call(1); f.done(1); f.done(1);
  expect(f.run).toHaveBeenCalledOnce();
  expect(f.peer.send.mock.calls.filter(([s]) => String(s).startsWith("cost:"))).toHaveLength(1);
  f.session.close();
});

it("blocks mismatched final tool output and stays connected for a new turn", () => {
  const f = stream();
  f.start(1); f.call(1);
  f.emit("response.done", {id:"r1",status:"completed",usage,
    output:[{type:"function_call",name:"desktop",call_id:"unrelated"}]});
  expect(f.run).not.toHaveBeenCalled();
  expect(f.peer.send).toHaveBeenCalledWith("action:retry");
  f.start(2); f.call(2); f.done(2);
  expect(f.run).toHaveBeenCalledOnce();
  f.session.close();
});

it("does not bind a delayed response creation to speech still in progress", () => {
  const f = stream();
  f.start(1);
  f.emit("input_audio_buffer.speech_started");
  f.session.receive("2:./9j/AAAA");
  f.emit("response.created", {id:"r3"});
  f.emit("input_audio_buffer.speech_stopped");
  f.call(3); f.done(3);
  expect(f.run).not.toHaveBeenCalled();
  f.session.close();
});

it.each([false, true])("drops interrupted audio while billing once, control=%s", control => {
  const { socket, session, emit, peer } = fixture(control ? vi.fn() : undefined);
  const audio = (id: string) => socket.emit("message", JSON.stringify({
    type: "response.audio.delta", response_id: id, delta: "AAA=",
  }));
  emit("response.created", { id: "old" });
  audio("old");
  emit("input_audio_buffer.speech_started");
  audio("old");
  emit("input_audio_buffer.speech_stopped");
  emit("response.created", { id: "new" });
  audio("old");
  emit("response.done", { id: "old", usage });
  audio("new");
  audio("old");
  expect(peer.send.mock.calls.map(([msg]) => typeof msg === "string" ? msg : "audio"))
    .toEqual(["ready", "audio", "frame:1", "cost:" + diveCost(usage), "audio"]);
  session.close();
});

it("ignores old attempt markers when reopening a Dev profile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dive-status-"));
  try {
    for (let n = 1; n <= 10; n++) writeFileSync(join(dir, "dive-trial-" + n), "");
    const app = new Hono();
    mountDive(app, { prisma: {} as never, trustedOrigin: () => true },
      async () => ({ userId: "owner" } as never),
      { MYCELLIOS_DIVE_API_KEY: "test", MYCELLIOS_DIVE_USER_ID: "owner" }, dir);
    const status = async () => (await app.request("/api/dive/status")).json();
    expect(await status()).toMatchObject({ enabled: true });
    expect(await status()).not.toHaveProperty("limited");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

it("revokes control for the session after a native pointer takeover", async () => {
  const f = desktop(vi.fn<DiveControl>().mockResolvedValue("interrupted"));
  f.speech();
  f.request({ action:"move", x:500, y:300 });
  f.done();
  await vi.waitFor(() => expect(f.peer.send).toHaveBeenCalledWith("control:off"));
  expect(f.peer.send).not.toHaveBeenCalledWith("action:sent");
  expect(JSON.parse(f.socket.send.mock.calls.at(-1)![0]).session.tools).toEqual([]);
  f.session.close();
});

function sequence() {
  const observe = vi.fn<DiveObserve>().mockResolvedValue([{name:"buscar",x:100,y:200}]);
  const f = stream(observe);
  f.start(1); f.call(1); f.done(1);
  const next = (i: number, args: object) => {
    f.emit("response.created", {id:"r"+i});
    f.send("response.function_call_arguments.done", {response_id:"r"+i,name:"desktop",
      call_id:"c"+i, arguments:JSON.stringify(args)});
    f.done(i);
  };
  const capture = async (i:number, image = "BBBB") => {
    await vi.advanceTimersByTimeAsync(600);
    expect(f.peer.send).toHaveBeenCalledWith("frame:"+(40+i));
    f.session.receive((40+i)+":./9j/"+image);
    await vi.advanceTimersByTimeAsync(1);
    const output = JSON.parse(f.socket.send.mock.calls.at(-2)![0]).item.output;
    return JSON.parse(output);
  };
  return {...f,observe,next,capture};
}

it("chains browser, navigation and scroll on a single utterance with fresh local checks", async () => {
  vi.useFakeTimers();
  try {
    const f = sequence();
    const first = await f.capture(1);
    expect(first.controls).toEqual([{target:0,name:"buscar"}]);
    f.next(2,{action:"click",resume:first.next,target:0});
    expect(f.run.mock.calls[1]![0]).toEqual({action:"click",x:100,y:200,expectedName:"buscar"});
    const second = await f.capture(2,"CCCC");
    expect(second.next).not.toEqual(first.next);
    f.next(3,{action:"scroll_down",resume:second.next});
    expect(f.run).toHaveBeenCalledTimes(3);
    await f.capture(3,"DDDD");
    f.emit("response.created",{id:"final"});
    f.emit("response.done",{id:"final",status:"completed",usage});
    expect(f.peer.send).toHaveBeenCalledWith("action:sent");
    expect(f.socket.send.mock.calls.filter(([m])=>m.includes("input_image_buffer"))).toHaveLength(1);
    f.next(4,{action:"files",resume:second.next});
    expect(f.run).toHaveBeenCalledTimes(3);
    f.session.close();
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});

it.each(["repeated","token","coordinate","unknown","stale","unchanged","revoked","interrupted","timeout","closed"])(
  "stops a sequence on %s", async mode => {
    vi.useFakeTimers();
    try {
      const f = sequence();
      if (["revoked","interrupted","timeout","closed"].includes(mode)) {
        await vi.advanceTimersByTimeAsync(600);
        if (mode==="revoked") f.session.receive("control:off");
        if (mode==="interrupted") f.emit("input_audio_buffer.speech_started");
        if (mode==="closed") f.session.close();
        await vi.advanceTimersByTimeAsync(3000);
        f.session.receive("41:./9j/BBBB");
        expect(f.observe).not.toHaveBeenCalled();
      } else {
        const result = await f.capture(1,mode==="unchanged"?"AAAA":"BBBB");
        if(mode==="unchanged") expect(result.next).toBeUndefined();
        if(mode==="stale") vi.advanceTimersByTime(16000);
        f.next(2,{action: mode==="repeated"?"browser":mode==="coordinate"||mode==="unknown"?"click":"files",
          resume:mode==="token"?"old":result.next,...(mode==="coordinate"?{x:200,y:100}:mode==="unknown"?{target:1}:{})});
      }
      expect(f.run).toHaveBeenCalledOnce();
      f.session.close();
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

it("continues through 100 fresh screens without asking for another order", async () => {
  vi.useFakeTimers();
  try {
    const f = sequence();
    for(let i=1;i<100;i++) {
      const result = await f.capture(i,String(i).padStart(4,"0"));
      expect(result.next).toBeTruthy();
      f.next(i+1,{action:"scroll_down",resume:result.next});
    }
    expect(f.run).toHaveBeenCalledTimes(100);
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("advertises text editing, accepts literal corrections and rejects keys and control characters", () => {
  for (const text of ["mañana","a\nb","   ","a\u202eb"]) {
    const control = vi.fn();
    const f = desktop(control);
    f.socket.emit("message", JSON.stringify({ type: "session.created", session: { model: "qwen3.8-omni-flash-realtime" } }));
    const schema = JSON.parse(f.socket.send.mock.calls[0]![0]).session.tools[0].function.parameters;
    expect(schema.properties.action.enum).toContain("type");
    f.speech();
    f.request({action:"type",text,replace:"hoy"});
    f.done();
    expect(control).toHaveBeenCalledTimes(text === "mañana" ? 1 : 0);
    f.session.close();
  }
});

it("interrupts typed speech and accepts another task without opening a second connection", async () => {
  vi.useFakeTimers();
  const speech = vi.fn(async (_text:string,_signal:AbortSignal) => Buffer.alloc(3200));
  const f = fixture(undefined,undefined,speech);
  try {
    f.session.receive("text:  ");
    expect(f.peer.send).toHaveBeenCalledWith("task:error");
    f.session.receive("text:Primero");
    await vi.advanceTimersByTimeAsync(800);
    f.emit("input_audio_buffer.speech_started");
    f.session.receive("task:stop");
    expect(speech.mock.calls[0]![1].aborted).toBe(true);
    const count = f.socket.send.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.socket.send).toHaveBeenCalledTimes(count);
    f.session.receive("text:Segundo");
    await vi.advanceTimersByTimeAsync(800);
    f.emit("input_audio_buffer.speech_started");
    f.emit("input_audio_buffer.speech_stopped");
    await vi.advanceTimersByTimeAsync(2000);
    expect(f.peer.send).toHaveBeenCalledWith("task:ready");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("accepts only complete mono PCM wave data at 16 kHz", () => {
  const wav = Buffer.from("524946462600000057415645666d74201000000001000100803e0000007d0000020010006461746102000000abcd","hex");
  expect(wavePcm(wav)).toEqual(Buffer.from([171,205]));
  expect(() => wavePcm(wav.subarray(0,45))).toThrow();
  wav.writeUInt16LE(2,22);
  expect(() => wavePcm(wav)).toThrow();
});

it("drops queued writes on stop even if the model completes later", () => {
  const control = vi.fn();
  const f = desktop(control);
  f.speech();
  f.request({action:"type",text:"draft"});
  f.session.receive("task:stop");
  f.done();
  expect(control).not.toHaveBeenCalled();
  expect(f.peer.send).toHaveBeenCalledWith("task:stopped");
  expect(f.peer.send).toHaveBeenCalledWith(expect.stringMatching(/^cost:/));
  f.session.close();
});

it("allows browser arrows on fresh screens but rejects a repeated direction on the same screen", async () => {
  vi.useFakeTimers();
  const f=sequence();
  try {
    for(let i=1;i<=8;i++){
      const step=await f.capture(i,"AAA"+i);
      f.next(i+1,{action:"shortcut",command:i%2?"arrow_left":"arrow_up",resume:step.next});
    }
    expect(f.run).toHaveBeenCalledTimes(9);
    const step=await f.capture(9,"AAA8");
    f.next(10,{action:"shortcut",command:"arrow_up",resume:step.next});
    expect(f.run).toHaveBeenCalledTimes(9);
    expect(f.peer.send).toHaveBeenCalledWith("action:retry");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("stops oscillating actions on changing screens", async () => {
  vi.useFakeTimers();
  try {
    const f = sequence();
    for (let i=1;i<=6;i++) {
      const step = await f.capture(i,"AAA"+i);
      f.next(i+1,{action:i%2?"scroll_down":"scroll_up",resume:step.next});
    }
    expect(f.run).toHaveBeenCalledTimes(6);
    expect(f.peer.send).toHaveBeenCalledWith("action:retry");
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("refreshes the screen during speech and never appends after the turn", async () => {
  vi.useFakeTimers();
  try {
    const f=fixture(vi.fn());
    f.emit("input_audio_buffer.speech_started");
    f.session.receive("1:./9j/AAAA");
    await vi.advanceTimersByTimeAsync(1100);
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1100);
    f.emit("input_audio_buffer.speech_stopped");
    f.session.receive("42:./9j/CCCC");
    await vi.advanceTimersByTimeAsync(1500);
    expect(f.socket.send.mock.calls.filter(([m])=>m.includes("input_image_buffer"))).toHaveLength(2);
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:43");
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("pairs exact typed requests with local speech and uses silence only after an action", async () => {
  vi.useFakeTimers();
  try {
    const run=vi.fn<DiveControl>().mockResolvedValue("sent");
    const f=fixture(run,async()=>[],async()=>Buffer.alloc(8000,1),true);
    f.socket.emit("message",JSON.stringify({type:"session.created",session:{model:"qwen3.8-omni-flash-realtime"}}));
    const events=()=>f.socket.send.mock.calls.map(([s])=>JSON.parse(s));
    expect(events()[0].session.turn_detection).toBeNull();
    f.session.receive("text:Escribe «mañana 08:02»");
    await vi.advanceTimersByTimeAsync(0);
    expect(events().at(-2).session.instructions).toContain("mañana 08:02");
    expect(events().at(-1).audio).toBe(Buffer.alloc(8000,1).toString("base64"));
    f.session.receive("1:./9j/AAAA");
    expect(events().slice(-4).map(e=>e.type)).toEqual(["input_audio_buffer.append","input_image_buffer.append","input_audio_buffer.commit","response.create"]);
    f.emit("response.created",{id:"one"});
    f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
      response_id:"one",call_id:"a",arguments:'{"action":"editor"}'}));
    f.emit("response.done",{id:"one",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    const receipt=JSON.parse(events().at(-6).item.output);
    const followup=events().at(-5).session.instructions;
    expect(followup).toContain(JSON.stringify({resume:receipt.next}));
    expect(followup).toContain("mañana 08:02");
    expect(events().at(-4).audio).toBe(Buffer.alloc(8000).toString("base64"));
    expect(events().at(-3).image).toBe("/9j/BBBB");
    expect(events().at(-1).type).toBe("response.create");
    f.session.receive("text:primera corrección");
    f.session.receive("text:Otra petición");
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:2");
    f.emit("response.created",{id:"two"});
    f.emit("response.created",{id:"foreign"});
    f.emit("response.done",{id:"foreign",status:"completed",usage});
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:2");
    f.emit("response.done",{id:"two",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(0);
    expect(events().at(-2).session.instructions).toContain("Otra petición");
    expect(f.peer.send).toHaveBeenCalledWith("frame:2");
    f.session.receive("task:stop");
    const count=events().length;
    f.session.receive("2:./9j/CCCC");
    expect(events()).toHaveLength(count);
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it.each([
  [{action:"activate",label:"Ver ficha"},true],
  [{action:"activate",label:"Ver ficha",url:"https://example.com"},false],
  [{action:"activate",label:"  "},false],
  [{action:"fill",label:"Destino",text:"Madrid"},true],
  [{action:"fill",label:"Destino",text:"Madrid",submit:true},false],
  [{action:"fill",label:"Destino",text:"Madrid\n"},false],
  [{action:"open_image",x:500,y:480},true],
  [{action:"open_image",x:1001,y:100},false],
  [{action:"open_image",x:100,y:200,url:"https://example.com"},false],
  [{action:"select",text:"planeta"},true],
  [{action:"copy",text:"planeta"},true],
  [{action:"copy",text:"planeta",keys:"enter"},false],
  [{action:"navigation_click",x:200,y:450},true],
  [{action:"navigation_click",x:-1,y:450},false],
  [{action:"copy",text:""},false],
  [{action:"point",x:10,y:200,note:"Pulsa aquí"},true],
  [{action:"point",x:10,y:200,note:"a\nb"},false],
  [{action:"drag_window",x:250,y:300},true],
  [{action:"drag_window",x:1250,y:300},false],
] as const)("validates exact desktop tool arguments %j", (args,allowed) => {
  const control=vi.fn();
  const f=desktop(control);
  f.speech(); f.request(args); f.done();
  expect(control).toHaveBeenCalledTimes(allowed?1:0);
  f.session.close();
});

function hybridSession(render: NonNullable<Parameters<typeof fixture>[2]> = async()=>Buffer.alloc(8000,1)) {
  const run = vi.fn<DiveControl>().mockResolvedValue("sent");
  const f = fixture(run,async()=>[],render,true,true);
  f.socket.emit("message",JSON.stringify({type:"session.created",session:{model:"qwen3.8-omni-flash-realtime"}}));
  const events = () => f.socket.send.mock.calls.map(([s])=>JSON.parse(s));
  const voice = (n:number,level=1300) => {
    for(let i=0;i<n;i++){
      f.session.receive(new Int16Array(640).fill(level).buffer);
      vi.advanceTimersByTime(40);
    }
  };
  return {...f,events,voice,run};
}

function acknowledge(f:ReturnType<typeof hybridSession>) {
  expect(f.events().at(-1).response.modalities).toEqual(["text"]);
  expect(f.events().at(-3).session.tools).toEqual([]);
  expect(f.events().at(-2).item.type).toBe("function_call_output");
  f.emit("response.created",{id:"ack"});
  f.emit("response.done",{id:"ack",status:"completed",usage});
}

it.each([0, 3, 8000, 960002])("rejects silent or malformed typed audio (%i bytes) and allows retry", async size=>{
  vi.useFakeTimers();
  const f=hybridSession(async text=>text==="retry" ? Buffer.alloc(8000,1) : Buffer.alloc(size,size===8000?0:1));
  try {
    f.session.receive("text:bad");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.peer.send).toHaveBeenCalledWith("task:error");
    expect(f.events().map(e=>e.type)).toEqual(["session.update"]);
    f.session.receive("text:retry");
    await vi.advanceTimersByTimeAsync(0);
    f.session.receive("2:./9j/AAAA");
    expect(f.events().at(-1).type).toBe("response.create");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each([0, 15, 100])("discards a superseded typed turn after %i ms before committing voice", async ms=>{
  vi.useFakeTimers();
  const f=hybridSession(async()=>{
    await new Promise(resolve=>setTimeout(resolve,10));
    return Buffer.alloc(70000,1);
  });
  try {
    f.session.receive("text:anterior");
    await vi.advanceTimersByTimeAsync(ms);
    f.voice(6);
    f.voice(10,0);
    f.session.receive("1:./9j/AAAA");
    f.session.receive("2:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(100);
    expect(f.events().filter(e=>e.type==="input_audio_buffer.clear")).toHaveLength(ms?1:0);
    expect(f.events().filter(e=>e.type==="input_image_buffer.append").map(e=>e.image)).toEqual(["/9j/BBBB"]);
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(1);
    expect(f.events().at(-1).type).toBe("response.create");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each([false,true])("closes an interrupted tool once before a correction, already dispatched=%s",async dispatched=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(6);
    f.voice(10,0);
    f.session.receive("1:./9j/AAAA");
    f.emit("response.created",{id:"old"});
    const call={type:"function_call",name:"desktop",call_id:"calc",arguments:'{"action":"calculator"}'};
    f.socket.emit("message",JSON.stringify({...call,type:"response.function_call_arguments.done",response_id:"old"}));
    const done=()=>f.emit("response.done",{id:"old",status:"completed",usage,output:[call]});
    if(dispatched) done();
    f.session.receive("text:¿Qué asunto tiene?");
    done();
    done();
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.run).toHaveBeenCalledTimes(dispatched?1:0);
    const outputs=f.events().filter(e=>e.type==="conversation.item.create");
    expect(outputs).toHaveLength(1);
    expect(outputs[0].item.call_id).toBe("calc");
    expect(JSON.parse(outputs[0].item.output).result).toBe("cancelled");
    expect(f.events().at(-2).session.instructions).toContain("¿Qué asunto tiene?");
    expect(f.peer.send).toHaveBeenCalledWith("frame:2");
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(1);
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("accepts a softer follow-up after the background drops",()=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(65,500);
    f.voice(10,20);
    f.voice(12,300);
    f.voice(10,0);
    expect(f.peer.send).toHaveBeenCalledWith("frame:2");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("recalibrates after continuous microphone noise without submitting a turn", () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(65,320);
    expect(f.events().some(e=>e.type==="response.create")).toBe(false);
    expect(f.events().some(e=>e.type==="input_audio_buffer.clear")).toBe(true);
    f.voice(10,1900);
    f.voice(12,320);
    f.session.receive("2:./9j/AAAA");
    expect(f.events().at(-1).type).toBe("response.create");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("ends speech over fluctuating noise without interrupting the reply or losing the next order", () => {
  vi.useFakeTimers();
  const f=hybridSession();
  const noise=(pairs:number)=>{
    for(let i=0;i<pairs;i++){ f.voice(1,280); f.voice(1,710); }
  };
  try {
    f.voice(20,2100);
    noise(7);
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:1");
    f.voice(6,2000);
    noise(12);
    expect(f.peer.send).toHaveBeenCalledWith("frame:1");
    f.session.receive("1:./9j/AAAA");
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(1);
    noise(30);
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:2");
    f.voice(10,2100);
    noise(12);
    expect(f.peer.send).toHaveBeenCalledWith("frame:2");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("commits a command over fan noise and does not interrupt it with the same noise", () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(8,25);
    f.voice(12,1800);
    f.voice(18,270);
    f.session.receive("1:./9j/AAAA");
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(1);
    f.voice(30,290);
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:2");
    f.voice(5,1700);
    f.voice(12,290);
    expect(f.peer.send).toHaveBeenCalledWith("frame:2");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("enables compact video before hybrid audio and keeps hosted sessions unchanged", () => {
  const f=hybridSession();
  expect(f.events()[0].session.video.input.representation_compact).toBe("normal");
  f.session.close();
  const hosted=fixture();
  hosted.socket.emit("message",JSON.stringify({type:"session.created",session:{model:"qwen3.8-omni-flash-realtime"}}));
  expect(JSON.parse(hosted.socket.send.mock.calls[0]![0]).session.video).toBeUndefined();
  hosted.session.close();
});

it.each(["stale","unrelated","unchanged"])("checks local named voice continuations (%s)",async mode=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    const respond=(id:string,args:object)=>{
      f.emit("response.created",{id});
      f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
        response_id:id,call_id:id,arguments:JSON.stringify(args)}));
      f.emit("response.done",{id,status:"completed",usage});
    };
    f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
    respond("a",{action:"fill",label:"Destino",text:"Granada"});
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    const token=JSON.parse(f.events().find(e=>e.item?.call_id==="a").item.output).next;
    expect(token).toBeTruthy();
    expect(f.events().at(-3).session.instructions).toContain(JSON.stringify({action:"fill",label:"Destino"}));
    expect(f.events().at(-3).session.tools[0].function.parameters.properties.resume.enum).toEqual([token]);
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(1);
    respond("b",{action:"activate",label:"Montaña",resume:token,inspect:false});
    expect(f.run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive(mode==="unchanged"?"42:./9j/BBBB":"42:./9j/CCCC");
    await vi.advanceTimersByTimeAsync(1);
    const second=JSON.parse(f.events().find(e=>e.item?.call_id==="b").item.output);
    if(mode==="unchanged") expect(second.result).toBe("unverified");
    else respond("c",mode==="stale"?{action:"activate",label:"Otra",resume:token}:{action:"browser",resume:second.next});
    expect(f.run).toHaveBeenCalledTimes(2);
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each(["resume","target"])("requests one fresh decision for a stale %s on a new spoken order", async field => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    const respond=(id:string,args:object)=>{
      f.emit("response.created",{id});
      f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
        response_id:id,call_id:id,arguments:JSON.stringify(args)}));
      f.emit("response.done",{id,status:"completed",usage});
    };
    f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
    respond("open",{action:"browser"});
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    const out=f.events().findIndex(e=>e.item?.call_id==="open");
    expect(f.events()[out-1].session.tools).toEqual([]);
    expect(f.events()[out+1].response.tools).toEqual([]);
    acknowledge(f);
    const token=JSON.parse(f.events().find(e=>e.item?.call_id==="open").item.output).next;
    expect(token).toBeTruthy();
    f.emit("response.created",{id:"summary"});
    f.emit("response.done",{id:"summary",status:"completed",usage});
    f.voice(6); f.voice(10,0); f.session.receive("2:./9j/BBBB");
    respond("stale",field==="resume" ? {action:"search",query:"vuelo",resume:token} : {action:"click",target:0});
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.events().at(-1).type).toBe("response.create");
    expect(f.events().filter(e=>e.type==="session.update").at(-1).session.tools[0].function.parameters.properties.resume).toBeUndefined();
    respond("corrected",{action:"search",query:"Madrid Lisboa"});
    expect(f.run).toHaveBeenLastCalledWith({action:"search",query:"Madrid Lisboa"},expect.any(AbortSignal));
    expect(f.run).toHaveBeenCalledTimes(2);
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each(["stale again","stop","revoke","expired screen"])(
  "never executes a rejected call or loops on a fresh decision after %s", async mode=>{
    vi.useFakeTimers();
    const f=hybridSession();
    try {
      f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
      const answer=(id:string,stale:boolean)=>{
        f.emit("response.created",{id});
        f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
          response_id:id,call_id:id,arguments:JSON.stringify({action:"browser",...(stale && {resume:"expired"})})}));
        f.emit("response.done",{id,status:"completed",usage});
      };
      answer("old",true);
      if(mode==="stop") f.session.receive("task:stop");
      if(mode==="revoke") f.session.receive("control:off");
      if(mode==="expired screen") await vi.advanceTimersByTimeAsync(15001);
      answer("second",mode==="stale again");
      expect(f.run).not.toHaveBeenCalled();
      expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(2);
      expect(f.peer.send).toHaveBeenCalledWith("cost:"+2*diveCost(usage));
    } finally { f.session.close(); vi.useRealTimers(); }
  });

it.each(["inspect","default","missing","unrelated","abandoned","denied"])("checks a new view for named actions only when appropriate (%s)",async mode=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    const respond=(id:string,args:object)=>{
      f.emit("response.created",{id});
      f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
        response_id:id,call_id:id,arguments:JSON.stringify(args)}));
      f.emit("response.done",{id,status:"completed",usage});
    };
    f.run.mockResolvedValue(mode==="inspect"||mode==="default"?"sent":mode==="denied"?"denied":"missing");
    f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
    respond("first",{action:"activate",label:"Panel",inspect:mode==="default"?undefined:mode==="inspect"});
    await vi.advanceTimersByTimeAsync(600);
    if (mode==="denied") {
      expect(f.peer.send).not.toHaveBeenCalledWith("frame:41");
      return;
    }
    f.session.receive(mode==="missing"?"41:./9j/AAAA":"41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.parse(f.events().find(e=>e.item?.call_id==="first").item.output).next).toBeUndefined();
    acknowledge(f);
    const resume=f.events().filter(e=>e.type==="session.update").at(-1).session.tools[0].function.parameters.properties.resume.enum[0];
    expect(resume).toBeTruthy();
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(2);
    if(mode==="unrelated") {
      respond("next",{action:"browser",resume});
      expect(f.run).toHaveBeenCalledTimes(1);
      expect(f.peer.send).toHaveBeenCalledWith("action:retry");
      return;
    }
    if(mode==="abandoned") {
      f.emit("response.created",{id:"abandoned"});
      f.emit("response.done",{id:"abandoned",status:"completed",usage});
      expect(f.peer.send).toHaveBeenCalledWith("action:retry");
      expect(f.peer.send).not.toHaveBeenCalledWith("action:sent");
      return;
    }
    respond("next",{action:"activate",label:"Detalles",resume});
    await vi.advanceTimersByTimeAsync(600);
    expect(f.run).toHaveBeenCalledTimes(2);
    if(mode==="missing") expect(f.peer.send).not.toHaveBeenCalledWith("frame:42");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each([["search",false],["search",true],["open_image",false],["open_image",true]] as const)(
  "checks %s locally and commits a second image only for inspection=%s",async (action,inspect)=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
    f.emit("response.created",{id:"search"});
    f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
      response_id:"search",call_id:"find",arguments:JSON.stringify({action,...(action==="search"?{query:"Lisboa"}:{x:500,y:500}),...(inspect&&{inspect})})}));
    f.emit("response.done",{id:"search",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(600);
    expect(f.peer.send).toHaveBeenCalledWith("frame:41");
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    if (action==="open_image") {
      const output=f.events().find(e=>e.type==="conversation.item.create").item.output;
      expect(JSON.parse(output).imageTabSelected).toBe(true);
    }
    if (inspect) acknowledge(f);
    expect(f.events().filter(e=>e.type==="input_audio_buffer.commit")).toHaveLength(inspect?2:1);
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(inspect?2:1);
    expect(f.events().at(-1).type).toBe("response.create");
    expect(f.events().filter(e=>e.type==="conversation.item.create")).toHaveLength(1);
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each(["task:stop","control:off"])("does not upload the pending result after %s during tool acknowledgement",async event=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(6); f.voice(10,0); f.session.receive("1:./9j/AAAA");
    f.emit("response.created",{id:"open"});
    f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
      response_id:"open",call_id:"open",arguments:'{"action":"browser"}'}));
    f.emit("response.done",{id:"open",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive("41:./9j/BBBB");
    await vi.advanceTimersByTimeAsync(1);
    f.emit("response.created",{id:"internal"});
    f.session.receive(event);
    f.emit("response.done",{id:"internal",status:"completed",usage});
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(1);
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(2);
    expect(f.peer.send).toHaveBeenCalledWith("cost:"+2*diveCost(usage));
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("verifies unchanged actions locally and replies without a second JPEG or silent audio", async () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.session.receive("text:abre el navegador");
    await vi.advanceTimersByTimeAsync(0);
    f.session.receive("1:./9j/AAAA");
    f.emit("response.created",{id:"open"});
    f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
      response_id:"open",call_id:"browser",arguments:'{"action":"browser"}'}));
    f.emit("response.done",{id:"open",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(600);
    expect(f.peer.send).toHaveBeenCalledWith("frame:41");
    f.session.receive("41:./9j/AAAA");
    await vi.advanceTimersByTimeAsync(1);
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(1);
    expect(f.events().filter(e=>e.type==="input_audio_buffer.append")).toHaveLength(1);
    expect(JSON.parse(f.events().at(-2).item.output)).toEqual({result:"sent",changed:false,controls:[]});
    expect(f.events().at(-1).type).toBe("response.create");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("checks each turn but uploads only changes and refreshes after 15 seconds", () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    const views=["AAAA","AAAA","AAAB","AAAA","AAAA","AAAA"];
    views.forEach((image,i)=>{
      if (i===5) vi.advanceTimersByTime(15000);
      f.voice(6);
      f.voice(10,0);
      expect(f.peer.send).toHaveBeenCalledWith("frame:"+(i+1));
      f.session.receive((i+1)+":./9j/"+image);
      f.emit("response.created",{id:String(i)});
      f.emit("response.done",{id:String(i),status:"completed",usage});
    });
    expect(f.events().filter(e=>e.type==="input_image_buffer.append").map(e=>e.image))
      .toEqual(["/9j/AAAA","/9j/AAAB","/9j/AAAA","/9j/AAAA"]);
    expect(f.events().filter(e=>e.type==="input_audio_buffer.commit")).toHaveLength(6);
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("waits for a pending refresh and never uploads a cancelled voice frame", () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(5);
    f.voice(10,0);
    f.session.receive("task:stop");
    f.voice(32);
    f.voice(10,0);
    f.session.receive("1:./9j/AAAA");
    expect(f.events().some(e=>e.type==="input_image_buffer.append")).toBe(false);
    f.session.receive("2:./9j/CCCC");
    expect(f.events().filter(e=>e.type==="input_image_buffer.append").map(e=>e.image)).toEqual(["/9j/CCCC"]);
    expect(f.events().at(-1).type).toBe("response.create");
  } finally { f.session.close(); vi.useRealTimers(); }
});

it("streams a spoken turn before the pause and shows the result to the model after acting", async () => {
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(30,20);
    expect(f.events().map(e=>e.type)).toEqual(["session.update"]);
    f.voice(150);
    expect(f.peer.send).toHaveBeenCalledWith("task:listening");
    expect(f.peer.send).not.toHaveBeenCalledWith(expect.stringMatching(/^frame:/));
    expect(f.events().filter(e=>e.type==="input_image_buffer.append")).toHaveLength(0);
    expect(f.events().some(e=>e.type==="response.create")).toBe(false);
    f.voice(10,0);
    expect(f.peer.send).toHaveBeenCalledWith("frame:1");
    f.session.receive("1:./9j/BBBB");
    expect(f.events().at(-1).type).toBe("response.create");
    expect(f.events().filter(e=>e.type==="input_image_buffer.append").map(e=>e.image)).toEqual(["/9j/BBBB"]);
    f.emit("response.created",{id:"voice"});
    f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
      response_id:"voice",call_id:"open",arguments:'{"action":"browser"}'}));
    f.emit("response.done",{id:"voice",status:"completed",usage});
    await vi.advanceTimersByTimeAsync(600);
    f.session.receive("41:./9j/CCCC");
    await vi.advanceTimersByTimeAsync(1);
    acknowledge(f);
    expect(f.events().at(-3).image).toBe("/9j/CCCC");
    expect(f.run).toHaveBeenCalledOnce();
    f.voice(4);
    f.voice(10,0);
    f.session.receive("2:./9j/DDDD");
    f.emit("response.created",{id:"old"});
    f.emit("response.done",{id:"old",status:"completed",usage});
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(4);
    expect(f.run).toHaveBeenCalledOnce();
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each(["task:stop","control:off","text:Nueva orden"])("clears partial audio on %s", event=>{
  vi.useFakeTimers();
  const f=hybridSession();
  try {
    f.voice(6);
    f.session.receive(event);
    f.session.receive("1:./9j/AAAA");
    f.voice(15,0);
    expect(f.events().some(e=>e.type==="input_audio_buffer.clear")).toBe(true);
    expect(f.events().some(e=>e.type==="response.create")).toBe(false);
    expect(f.run).not.toHaveBeenCalled();
  } finally { f.session.close(); vi.useRealTimers(); }
});

it.each(["arrow_left","arrow_right","arrow_up","arrow_down","arrow_up+Enter","find","zoom_in","new_tab","bold","Ctrl+Enter","paste","run","close","delete"])(
  "checks shortcut %s against the fixed vocabulary",command=>{
    const run=vi.fn();
    const f=desktop(run);
    f.speech(); f.request({action:"shortcut",command}); f.done();
    expect(run).toHaveBeenCalledTimes(["arrow_left","arrow_right","arrow_up","arrow_down","find","zoom_in","new_tab","bold"].includes(command)?1:0);
    f.session.close();
  });

it("builds a multi-line change at a named passage without synthesizing Enter",()=>{
  const run=vi.fn();
  const f=desktop(run);
  f.speech();
  f.request({action:"edit",anchor:"Plan",position:"after",lines:["Martes","Viernes"]});
  f.done();
  expect(run).toHaveBeenCalledWith({action:"type",replace:"Plan",text:"Plan\nMartes\nViernes"},expect.any(AbortSignal));
  f.session.close();
});

it.runIf(process.platform==="win32")("detects a Spanish request from the installed offline speech engine",async()=>{
  const {renderInstruction}=await import("./dive-speech.js");
  const {LensVoice}=await import("../../../packages/adapters/src/lens-voice.js");
  const pcm=await renderInstruction("Abre el navegador y busca el tiempo en Madrid",new AbortController().signal);
  expect(pcm.length).toBeGreaterThan(12800);
  const speech=new LensVoice();
  const track=Buffer.concat([Buffer.alloc(16000),pcm,Buffer.alloc(24000)]);
  const events=[];
  for (let offset=0;offset+1280<=track.length;offset+=1280) {
    const result=speech.push(track.subarray(offset,offset+1280));
    if (result && result.kind!=="audio") events.push(result.kind);
  }
  expect(events).toEqual(["start","end"]);
},15000);

async function arrowSequence(text: string, moves?: number) {
  const f = hybridSession();
  if (text) {
    f.session.receive("text:"+text);
    await vi.advanceTimersByTimeAsync(0);
  } else f.voice(5);
  if (!text) f.voice(12,0);
  f.session.receive("1:./9j/AAAA");
  f.emit("response.created",{id:"first"});
  f.socket.emit("message",JSON.stringify({type:"response.function_call_arguments.done",name:"desktop",
    response_id:"first",call_id:"arrow",arguments:JSON.stringify({action:"shortcut",command:"arrow_left",moves})}));
  f.emit("response.done",{id:"first",status:"completed",usage});
  const frame = async (n:number) => {
    await vi.advanceTimersByTimeAsync(180);
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:"+(40+n));
    await vi.advanceTimersByTimeAsync(20);
    expect(f.peer.send).toHaveBeenCalledWith("frame:"+(40+n));
    f.session.receive((40+n)+":./9j/"+String(n).padStart(4,"0"));
    await vi.advanceTimersByTimeAsync(1);
  };
  const answer = (id:string,delta:string,response_id=id) => {
    f.emit("response.created",{id});
    f.socket.emit("message",JSON.stringify({type:"response.text.delta",response_id,delta}));
    f.emit("response.done",{id,status:"completed",usage});
  };
  await frame(1);
  if (f.events().at(-1).type==="response.create") acknowledge(f);
  return {...f,frame,answer};
}

it("chains twelve fresh browser moves with one tool call and restores normal input", async()=>{
  vi.useFakeTimers();
  try {
    const f=await arrowSequence("Haz 12 movimientos con las flechas");
    for(let i=2;i<=12;i++){
      const update=f.events().at(i===2?-5:-4).session;
      expect(update.tools).toEqual([]);
      expect(update.instructions).toContain("Haz 12 movimientos");
      expect(update.instructions).toContain((13-i)+" moves still requested");
      expect(f.events().at(i===2?-4:-5).audio).toEqual(Buffer.alloc(8000,1).toString("base64"));
      expect(f.events().at(-1).response.modalities).toEqual(["text"]);
      f.answer("step"+i,i%2?"Arriba.":"right");
      await f.frame(i);
    }
    expect(f.run).toHaveBeenCalledTimes(12);
    const receipts=f.events().filter(e=>e.type==="conversation.item.create");
    expect(receipts).toHaveLength(1);
    expect(JSON.parse(receipts[0].item.output)).toEqual({result:"sent",changed:true});
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(13);
    f.answer("step12","left");
    expect(f.run).toHaveBeenCalledTimes(12);
    f.session.receive("text:Abre el navegador");
    await vi.advanceTimersByTimeAsync(0);
    expect(f.events().at(-2).session.tools).toHaveLength(1);
    expect(f.events().at(-2).session.modalities).toEqual(["text","audio"]);
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it.each(["stop","right and enter","stale","task:stop","control:off","repeat","interrupted"])(
  "stops an automatic arrow sequence on %s",async reason=>{
    vi.useFakeTimers();
    try {
      const f=await arrowSequence("Juega automáticamente");
      expect(f.run.mock.calls[0]?.[0]).toEqual({action:"shortcut",command:"arrow_left"});
      if(reason==="task:stop" || reason==="control:off") f.session.receive(reason);
      if(reason==="interrupted") f.run.mockResolvedValueOnce("interrupted");
      const again=reason==="repeat" || reason==="interrupted";
      f.answer("second",again || reason==="stale"?"right":reason,reason==="stale"?"other":"second");
      if(reason==="repeat") {
        await f.frame(2);
        f.answer("third","up");
      }
      await vi.advanceTimersByTimeAsync(610);
      if(reason==="repeat") {
        f.session.receive("43:./9j/0001");
        await vi.advanceTimersByTimeAsync(1);
        expect(f.events().at(-4).session.instructions).toContain("left, up, down or stop");
        f.answer("fourth","right");
      }
      expect(f.run).toHaveBeenCalledTimes(reason==="repeat"?3:again?2:1);
      expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(reason==="repeat"?5:3);
      if(reason==="interrupted") expect(f.peer.send).toHaveBeenCalledWith("control:off");
      f.session.close();
    } finally { vi.useRealTimers(); }
  });

it("clears speculative audio if control stops before the next screen",async()=>{
  vi.useFakeTimers();
  try {
    const f=await arrowSequence("Haz 5 movimientos");
    f.answer("second","right");
    await vi.advanceTimersByTimeAsync(10);
    expect(f.events().at(-1).type).toBe("input_audio_buffer.append");
    f.session.receive("task:stop");
    await vi.advanceTimersByTimeAsync(500);
    expect(f.events().at(-1).type).toBe("input_audio_buffer.clear");
    expect(f.peer.send).not.toHaveBeenCalledWith("frame:42");
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("respects a single requested move even when the model proposes automatic play",async()=>{
  vi.useFakeTimers();
  try {
    const f=await arrowSequence("Haz una jugada",0);
    expect(f.run).toHaveBeenCalledTimes(1);
    expect(f.events().filter(e=>e.type==="response.create")).toHaveLength(1);
    f.session.close();
  } finally { vi.useRealTimers(); }
});

it("continues a spoken arrow sequence and stops on a new utterance",async()=>{
  vi.useFakeTimers();
  try {
    const f=await arrowSequence("",0);
    f.answer("second","down");
    await f.frame(2);
    expect(f.run).toHaveBeenCalledTimes(2);
    f.voice(6);
    f.answer("late","up");
    expect(f.run).toHaveBeenCalledTimes(2);
    f.session.close();
  } finally { vi.useRealTimers(); }
});
