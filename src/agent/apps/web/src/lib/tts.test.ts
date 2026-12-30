import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_VOICE_AUDIO_BYTES, Speaker, VOICE_RESPONSE_TIMEOUT_MS, type VoiceOpeningConfirmation } from "./tts.js";
import { GENERAL_PREFERENCES_KEY } from "./general-preferences";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubSelectedSpace(id: string) {
  const chatWindow = { kind: "floating", spaceId: id };
  vi.stubGlobal("window", { mycelliosDesktop: { chatWindow } });
  return (next: string) => { chatWindow.spaceId = next; };
}

describe("Speaker", () => {
  it.each([true, false])(
    "confirms the spoken text only after the final clip ends successfully (%s)",
    async (finished) => {
      const speaker = new Speaker();
      const instance = speaker as unknown as {
        prepare: () => Promise<string[]>;
        render: () => Promise<Blob>;
        play: () => Promise<boolean>;
      };
      vi.spyOn(instance, "prepare").mockResolvedValue(["Ready?", "Answer now."]);
      vi.spyOn(instance, "render").mockResolvedValue(new Blob(["audio"]));
      let release = (_ok: boolean) => {};
      vi.spyOn(instance, "play")
        .mockResolvedValueOnce(true)
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              release = resolve;
            }),
        );
      const onPlayed = vi.fn();
      const pending = speaker.speak("Ready? Answer now.", { onPlayed });
      await vi.waitFor(() => expect(instance.play).toHaveBeenCalledTimes(2));
      expect(onPlayed).not.toHaveBeenCalled();
      release(finished);
      await pending;
      if (finished) expect(onPlayed).toHaveBeenCalledExactlyOnceWith("Ready? Answer now.");
      else expect(onPlayed).not.toHaveBeenCalled();
    },
  );

  it("keeps the first AntSeed clip short and batches later sentences after playback", async () => {
    const speaker = new Speaker();
    const instance = speaker as unknown as {
      render: (text: string) => Promise<Blob>;
      play: () => Promise<boolean>;
    };
    const render = vi.spyOn(instance, "render").mockResolvedValue(new Blob(["audio"]));
    let finishFirst: (finished: boolean) => void = () => {};
    vi.spyOn(instance, "play")
      .mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
      .mockResolvedValue(true);
    const first = "Confirma primero la recepción.";
    const following = "Revisa el calendario. Propón una fecha realista. Informa de cualquier cambio.";
    const pending = speaker.speak(first + " " + following, {
      networkLanguage: "es", networkProvider: "antseed", spaceId: "space-1",
    });
    await vi.waitFor(() => expect(instance.play).toHaveBeenCalledOnce());
    expect(render.mock.calls.map(([text]) => text)).toEqual([first]);
    finishFirst(true);
    await expect(pending).resolves.toBeUndefined();
    expect(render.mock.calls.map(([text]) => text)).toEqual([first, following]);
  });

  it("does not request a second network clip or fall back when the first one lacks credits", async () => {
    const fetcher = vi.fn(async () => Response.json({ error: "Insufficient credits" }, { status: 402 }));
    const localSpeak = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    vi.stubGlobal("window", { mycelliosDesktop: { localVoice: { speak: localSpeak } } });
    const speaker = new Speaker();
    await expect(speaker.speak("Hola, esta es una prueba. ".repeat(45), {
      networkLanguage: "es",
      botId: "bot-1",
      spaceId: "space-1",
    })).resolves.toBe("Insufficient credits");
    expect(fetcher).toHaveBeenCalledOnce();
    expect(localSpeak).not.toHaveBeenCalled();
  });

  it("does not prefetch another billable reply clip after a provider failure", async () => {
    const speaker = new Speaker();
    const instance = speaker as unknown as {
      prepare: () => Promise<string[]>;
      render: (text: string) => Promise<Blob>;
    };
    vi.spyOn(instance, "prepare").mockResolvedValue(["first", "second"]);
    const render = vi.spyOn(instance, "render").mockRejectedValue(new Error("No credit"));
    await expect(
      speaker.speak("reply", { readReply: true, messageId: "m1" }),
    ).resolves.toBeTruthy();
    expect(render).toHaveBeenCalledTimes(1);
    expect(speaker.readingMessageId).toBeUndefined();
  });

  it("closing a chat cannot stop another source sharing the speaker", async () => {
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockImplementation(() => new Promise<string[]>(() => {}));
    const first = speaker.speak("read", { readReply: true, messageId: "reply" });
    expect(speaker.readingMessageId).toBe("reply");
    const call = speaker.speak("call", { messageId: "call-turn" });
    await first;
    speaker.stopReading();
    expect(speaker.state).toMatchObject({ status: "preparing", messageId: "call-turn" });
    speaker.stop();
    await call;
  });

  it("reads manually with a device voice and makes no network request", async () => {
    const fetchMock = vi.fn();
    const cancel = vi.fn();
    let utterance: SpeechSynthesisUtterance | undefined;
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("navigator", { language: "es-ES" });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        constructor(public text: string) {}
        onend: (() => void) | null = null;
        onerror: (() => void) | null = null;
      },
    );
    vi.stubGlobal("window", {
      mycelliosDesktop: { localVoice: { status: vi.fn(() => { throw new Error("Explicit device preview must not use Supertonic"); }) } },
      speechSynthesis: {
        getVoices: () => [{ localService: true, lang: "es-ES" }],
        speak: (value: SpeechSynthesisUtterance) => {
          utterance = value;
        },
        cancel,
      },
    });
    const speaker = new Speaker();
    const pending = speaker.speak("Hola", { browser: true, messageId: "reply" });
    expect(speaker.state).toMatchObject({ status: "speaking", messageId: "reply" });
    expect(utterance?.text).toBe("Hola");
    speaker.stop();
    await expect(pending).resolves.toBeUndefined();
    expect(cancel).toHaveBeenCalledOnce();
    expect(speaker.state.status).toBe("idle");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not send reply text to an online browser voice", async () => {
    const speak = vi.fn();
    vi.stubGlobal("navigator", { language: "en" });
    vi.stubGlobal("SpeechSynthesisUtterance", class {});
    vi.stubGlobal("window", {
      speechSynthesis: {
        getVoices: () => [{ localService: false, lang: "en-US" }],
        speak,
      },
    });
    const speaker = new Speaker();
    await expect(speaker.speak("Private reply", { browser: true })).resolves.toContain(
      "No device voice",
    );
    expect(speak).not.toHaveBeenCalled();
    expect(speaker.state.status).toBe("idle");
  });

  it("reads a reply in its chosen language with a matching device voice", async () => {
    const spoken: Array<{ voice?: { lang: string } }> = [];
    vi.stubGlobal("navigator", { language: "es-ES" });
    vi.stubGlobal("SpeechSynthesisUtterance", class { voice?: { lang: string }; constructor(public text: string) {} });
    const voices = [
      { localService: true, lang: "es-ES", voiceURI: "monica" },
      { localService: true, lang: "en_GB", voiceURI: "oliver-gb" },
    ];
    vi.stubGlobal("window", { speechSynthesis: { getVoices: () => voices, speak: (u: { voice?: { lang: string } }) => spoken.push(u), cancel: vi.fn() } });
    const saved = JSON.stringify({ deviceVoice: "monica" });
    vi.stubGlobal("localStorage", { getItem: (key: string) => key === GENERAL_PREFERENCES_KEY ? saved : null, setItem: vi.fn(), removeItem: vi.fn() });
    const speaker = new Speaker();
    void speaker.speak("Ready.", { browser: true, language: "en" });
    void speaker.speak("Listo.", { browser: true });
    voices.splice(1, 1);
    void speaker.speak("Ready.", { browser: true, language: "en" });
    speaker.stop();
    // English reply: the English voice, not the preferred Spanish one; otherwise the preference.
    // Without any English voice the reply is still read with the preferred voice.
    expect(spoken.map(u => u.voice?.lang)).toEqual(["en_GB", "es-ES", "es-ES"]);
  });

  it("interrupting before audio arrives leaves the speaker idle", async () => {
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockImplementation(() => new Promise(() => undefined));
    const pending = speaker.speak("Hello there.", { messageId: "m1" });
    speaker.stop();
    await expect(pending).resolves.toBeUndefined();
    expect(speaker.state.status).toBe("idle");
  });

  it("does not report a failure for a request a newer one replaced", async () => {
    const speaker = new Speaker();
    let fail: (error: Error) => void = () => undefined;
    vi.spyOn(speaker as unknown as { prepare: () => Promise<string[]> }, "prepare")
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      )
      .mockResolvedValueOnce([]);
    const first = speaker.speak("First.", { messageId: "m1" });
    await speaker.speak("Second.", { messageId: "m2" });
    fail(new Error("Your voice provider is out of credit."));
    await expect(first).resolves.toBeUndefined();
    expect(speaker.state.error).toBeUndefined();
  });

  it("resolves with an error snapshot instead of rejecting", async () => {
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockRejectedValue(new Error("ElevenLabs rejected that key."));
    await expect(speaker.speak("Hi there.")).resolves.toBe("ElevenLabs rejected that key.");
    expect(speaker.state.error).toBe("ElevenLabs rejected that key.");
  });

  it.each([
    { spaceId: undefined, expectedSpaceId: "space-support" },
    { spaceId: "space-edited", expectedSpaceId: "space-edited" },
  ])("keeps both speech requests in $expectedSpaceId", async ({ spaceId, expectedSpaceId }) => {
    const changeSelectedSpace = stubSelectedSpace("space-support");
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
      ok: true,
      blob: async () => new Blob(["audio"]),
      json: async () => ({}),
    }));
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal(
      "Audio",
      class {
        src = "";
        onended: (() => void) | null = null;
        onerror: (() => void) | null = null;
        play() {
          queueMicrotask(() => this.onended?.());
          return Promise.resolve();
        }
        pause() {}
      },
    );
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:voice");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);

    const speaker = new Speaker();
    const prepare = vi
      .spyOn(
        speaker as unknown as {
          prepare: (
            text: string,
            opts: unknown,
            signal: AbortSignal,
            spaceId: string | null,
          ) => Promise<string[]>;
        },
        "prepare",
      )
      .mockImplementation(async () => {
        changeSelectedSpace("space-other");
        return ["Hello."];
      });
    await speaker.speak("Hello.", { messageId: "m1", spaceId });

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/voice/speak",
      expect.objectContaining({ credentials: "include" }),
    );
    const headers = new Headers(fetchMock.mock.calls[0]?.[1]?.headers);
    expect(headers.get("x-rakazo-space-id")).toBe(expectedSpaceId);
    expect(headers.get("content-type")).toBe("application/json");
    expect(prepare.mock.calls[0]?.[3]).toBe(expectedSpaceId);
  });

  it("rejects oversized audio without waiting for response cancellation", async () => {
    const cancel = vi.fn(() => new Promise<void>(() => undefined));
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(new ReadableStream({ cancel }), {
            headers: { "content-length": String(MAX_VOICE_AUDIO_BYTES + 1) },
          }),
      ),
    );
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockResolvedValue(["Hello."]);

    await expect(speaker.speak("Hello.")).resolves.toBe("Voice response is too large.");

    expect(speaker.state.error).toBe("Voice response is too large.");
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ["VOICE_OUT_OF_CREDIT", 402, "Your voice provider is out of credit."],
    ["VOICE_KEY_REJECTED", 403, "Your voice provider key was rejected."],
  ])("shows its own copy for %s", async (code, status, copy) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: "Insufficient API credit at fish.audio", code }), {
            status,
          }),
      ),
    );
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockResolvedValue(["Hello."]);

    await expect(speaker.speak("Hello.")).resolves.toBe(copy);

    expect(speaker.state.error).toBe(copy);
  });

  it("times out while a voice response body is stalled", async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            new ReadableStream({
              pull: () => new Promise<void>(() => undefined),
            }),
          ),
      ),
    );
    const speaker = new Speaker();
    vi.spyOn(
      speaker as unknown as { prepare: () => Promise<string[]> },
      "prepare",
    ).mockResolvedValue(["Hello."]);

    const pending = speaker.speak("Hello.");
    await vi.advanceTimersByTimeAsync(VOICE_RESPONSE_TIMEOUT_MS);
    await pending;

    expect(speaker.state.error).toBe("Voice request timed out.");
  });
});

describe("local speech routing", () => {
 it("does not send text to a provider when the local model is not ready", async () => {
   const fetchMock=vi.fn(); vi.stubGlobal("fetch",fetchMock);
   const speak=vi.fn(); vi.stubGlobal("window",{mycelliosDesktop:{localVoice:{status:async()=>({ready:false}),speak,stop:vi.fn(async()=>{})}}});
   const speaker=new Speaker(); const error=await speaker.speak("Hola");
   expect(error).toContain("Supertonic"); expect(fetchMock).not.toHaveBeenCalled(); expect(speak).not.toHaveBeenCalled();
 });
 it("discards an inference result after playback is cancelled without making a paid fallback request", async () => {
   let finish!: (v:unknown)=>void;
   const speak=vi.fn(()=>new Promise(resolve=>{finish=resolve;})),stop=vi.fn(async()=>{}),fetchMock=vi.fn();
   vi.stubGlobal("fetch",fetchMock); vi.stubGlobal("navigator",{language:"es-ES"});
   vi.stubGlobal("window",{mycelliosDesktop:{localVoice:{status:async()=>({ready:true}),speak,stop}}});
   const speaker=new Speaker(); const pending=speaker.speak("Hola");
   await vi.waitFor(()=>expect(speak).toHaveBeenCalled()); speaker.stop(); finish({samples:new Float32Array([0]),sampleRate:24000}); await pending;
   expect(stop).toHaveBeenCalledOnce(); expect(fetchMock).not.toHaveBeenCalled(); expect(speaker.state.status).toBe("idle");
 });
});

it("renders local PCM audio with the selected speed without calling a speech provider", async () => {
 const fetchMock=vi.fn(),speak=vi.fn(async()=>({samples:new Float32Array([0,0.1,0]),sampleRate:24000}));
 vi.stubGlobal("fetch",fetchMock);vi.stubGlobal("navigator",{language:"es-ES"});
 vi.stubGlobal("window",{mycelliosDesktop:{localVoice:{status:async()=>({ready:false,models:{asr:{ready:false},tts:{ready:true}}}),speak,stop:vi.fn(async()=>{})}}});
 const close=vi.fn(async()=>{}),copy=vi.fn();
 vi.stubGlobal("AudioContext",class {
  destination={};resume=async()=>{};close=close;
  createBuffer(){return {copyToChannel:copy};}
  createBufferSource(){return {buffer:null,connect:()=>{},onended:null as null|(()=>void),start(){queueMicrotask(()=>this.onended?.());}};}
 });
 const speaker=new Speaker(); expect(await speaker.speak("Hola",{speed:1.25})).toBeUndefined();
 expect(speak).toHaveBeenCalledWith({text:"Hola",language:"es",speed:1.25});
 expect(copy).toHaveBeenCalledOnce();expect(close).toHaveBeenCalledOnce();expect(fetchMock).not.toHaveBeenCalled();expect(speaker.state.status).toBe("idle");
});


it.each([true, false])("renders an early sentence and waits until playback is approved (%s)", async (approved) => {
  const speaker = new Speaker();
  const instance = speaker as unknown as { render: (text: string) => Promise<Blob>; play: () => Promise<boolean> };
  const render = vi.spyOn(instance, "render").mockResolvedValue(new Blob(["audio"]));
  const play = vi.spyOn(instance, "play").mockResolvedValue(true);
  let confirm!: (value: VoiceOpeningConfirmation) => void;
  const confirmOpening = new Promise<VoiceOpeningConfirmation>(resolve => { confirm = resolve; });
  const pending = speaker.speak("Confirma que lo has recibido.", {
    networkLanguage: "es", networkProvider: "antseed", spaceId: "space", confirmOpening,
  });
  expect(render).toHaveBeenCalledOnce();
  expect(play).not.toHaveBeenCalled();
  confirm(approved ? { continuation: "" } : false);
  await pending;
  expect(play).toHaveBeenCalledTimes(approved ? 1 : 0);
});

it.each([false, true])("prepares one saved AntSeed clip during playback (interrupt=%s)", async (interrupt) => {
  const speaker = new Speaker();
  const audios: TestAudio[] = [];
  class TestAudio {
    onended: (() => void) | null = null;
    onerror: (() => void) | null = null;
    start!: () => void;
    play = () => new Promise<void>(resolve => { this.start = resolve; });
    pause = vi.fn();
    constructor() { audios.push(this); }
  }
  vi.stubGlobal("Audio", TestAudio);
  const render = vi.spyOn(speaker as unknown as {
    render: (text: string, opts: unknown, signal: AbortSignal) => Promise<Blob>;
  }, "render").mockResolvedValue(new Blob(["audio"]));
  let confirm!: (value: VoiceOpeningConfirmation) => void;
  const confirmOpening = new Promise<VoiceOpeningConfirmation>(resolve => { confirm = resolve; });
  const first = "Confirma que lo has recibido.";
  const second = "Dile cuándo vas a contestar.";
  const pending = speaker.speak(first, {
    networkLanguage: "es", networkProvider: "antseed", spaceId: "space",
    confirmOpening, prefetchFollowups: true,
  });
  expect(render.mock.calls.map(([text]) => text)).toEqual([first]);
  expect(audios).toHaveLength(0);
  confirm({ continuation: second });
  await vi.waitFor(() => expect(audios).toHaveLength(1));
  expect(render).toHaveBeenCalledOnce();
  audios[0]!.start();
  await vi.waitFor(() => expect(render.mock.calls.map(([text]) => text)).toEqual([first, second]));
  expect(audios).toHaveLength(1);
  if (interrupt) {
    speaker.stop();
    expect(render.mock.calls[1]![2].aborted).toBe(true);
    expect(audios).toHaveLength(1);
  } else {
    audios[0]!.onended?.();
    await vi.waitFor(() => expect(audios).toHaveLength(2));
    audios[1]!.start();
    audios[1]!.onended?.();
  }
  await expect(pending).resolves.toBeUndefined();
  expect(render).toHaveBeenCalledTimes(2);
});

it.each([false, true])("waits for installed voices on first use (hang up: %s)", async hangUp => {
  const synth = Object.assign(new EventTarget(), {
    getVoices: vi.fn().mockReturnValueOnce([]).mockReturnValue([{ localService: true, lang: "es" }]),
    speak: vi.fn(utterance => utterance.onend()), cancel: vi.fn(),
  });
  vi.stubGlobal("navigator", { language: "es" });
  vi.stubGlobal("SpeechSynthesisUtterance", class {});
  vi.stubGlobal("window", { speechSynthesis: synth });
  const speaker = new Speaker();
  const pending = speaker.speak("Hola", { browser: true, readReply: true, messageId: "cold" });
  expect(speaker.readingMessageId).toBe("cold");
  if (hangUp) speaker.stopReading();
  synth.dispatchEvent(new Event("voiceschanged"));
  await expect(pending).resolves.toBeUndefined();
  expect(synth.speak).toHaveBeenCalledTimes(hangUp ? 0 : 1);
});
