import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SpeechRecognizer } from "./dictation";
import { ENDPOINT_SILENCE_MS, listen, setSpeechRecognizer, stop } from "./dictation";
import { reportMobileError } from "./monitoring";

vi.mock("./monitoring", () => ({ reportMobileError: vi.fn() }));

type Listener = (payload: never) => void;

/** Longest restart delay the module backs off to. */
const RESTART_CAP_MS = 2_000;

function fakeRecognizer() {
  const listeners = new Map<string, Set<Listener>>();
  const start = vi.fn();
  const abort = vi.fn();
  const recognizer: SpeechRecognizer = {
    start,
    stop: vi.fn(),
    abort,
    isRecognitionAvailable: () => true,
    requestPermissionsAsync: async () => ({ granted: true }),
    addListener: (event, listener) => {
      const set = listeners.get(event) ?? new Set();
      set.add(listener as Listener);
      listeners.set(event, set);
      return {
        remove: () => {
          set.delete(listener as Listener);
        },
      };
    },
  };
  const emit = (event: string, payload: unknown) => {
    for (const listener of [...(listeners.get(event) ?? [])])
      (listener as (p: unknown) => void)(payload);
  };
  return {
    recognizer,
    start,
    abort,
    hear: (transcript: string, isFinal = false) =>
      emit("result", { isFinal, results: [{ transcript, confidence: 0.9 }] }),
    end: () => emit("end", null),
    fail: (error: string) => emit("error", { error, message: error }),
  };
}

let fake: ReturnType<typeof fakeRecognizer>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(reportMobileError).mockClear();
  fake = fakeRecognizer();
  setSpeechRecognizer(fake.recognizer);
});

afterEach(() => {
  stop();
  setSpeechRecognizer(null);
  vi.useRealTimers();
});

describe("mobile dictation", () => {
  it("ignores a cancelled permission request arriving after a newer turn", async () => {
    const onFinal = vi.fn();
    await listen({ onFinal });
    const old = new AbortController();
    old.abort();
    await listen({ onFinal: vi.fn(), signal: old.signal });
    fake.hear("revisa el bloqueo", true);
    vi.advanceTimersByTime(ENDPOINT_SILENCE_MS);
    expect(onFinal).toHaveBeenCalledExactlyOnceWith("revisa el bloqueo");
  });

  it("never opens a microphone after hangup during recognizer loading", async () => {
    const controller = new AbortController();
    const pending = listen({ signal: controller.signal, onFinal: vi.fn() });
    controller.abort();
    await pending;
    expect(fake.start).not.toHaveBeenCalled();
  });

  it("ends the turn only after the silence window, not on the recognizer's own final", async () => {
    const onFinal = vi.fn();
    const interims: string[] = [];
    await listen({ onFinal, onInterim: (text) => interims.push(text) });
    expect(fake.start).toHaveBeenCalledWith({
      lang: "en-US",
      interimResults: true,
      continuous: true,
    });

    fake.hear("how is the");
    fake.hear("how is the", true);
    vi.advanceTimersByTime(ENDPOINT_SILENCE_MS - 400);
    expect(onFinal).not.toHaveBeenCalled();

    fake.hear("deploy going");
    vi.advanceTimersByTime(ENDPOINT_SILENCE_MS - 1);
    expect(onFinal).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(onFinal).toHaveBeenCalledTimes(1);
    expect(onFinal).toHaveBeenCalledWith("how is the deploy going");
    expect(interims).toEqual(["how is the", "how is the", "how is the deploy going"]);
  });

  it("restarts a session that ended mid-turn and carries the words already heard", async () => {
    const onFinal = vi.fn();
    await listen({ onFinal });
    fake.hear("hello there");

    fake.end();
    expect(onFinal).not.toHaveBeenCalled();
    vi.advanceTimersByTime(250);
    expect(fake.start).toHaveBeenCalledTimes(2);

    fake.hear("friend");
    vi.advanceTimersByTime(ENDPOINT_SILENCE_MS);
    expect(onFinal).toHaveBeenCalledWith("hello there friend");
  });

  it("keeps carried words pending until silence even after repeated end events", async () => {
    const onFinal = vi.fn();
    await listen({ onFinal });
    fake.hear("half a sentence");
    for (let attempt = 0; attempt < 6; attempt += 1) fake.end();
    vi.advanceTimersByTime(ENDPOINT_SILENCE_MS - 1);
    expect(onFinal).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onFinal).toHaveBeenCalledExactlyOnceWith("half a sentence");
  });

  it("notifies the caller when empty restarts give up", async () => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    await listen({ onFinal, onGiveUp });
    for (let attempt = 0; attempt < 6; attempt += 1) {
      fake.end();
      vi.advanceTimersByTime(RESTART_CAP_MS);
    }
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("idle");
    expect(reportMobileError).not.toHaveBeenCalled();
    expect(onFinal).not.toHaveBeenCalled();
    expect(fake.abort).toHaveBeenCalled();
    fake.end();
    expect(onGiveUp).toHaveBeenCalledOnce();
  });

  it.each([
    ["not-allowed", "denied"],
    ["service-not-allowed", "denied"],
    ["audio-capture", "failed"],
    ["interrupted", "failed"],
    ["aborted", "failed"],
    ["language-not-supported", "unavailable"],
    ["bad-grammar", "unavailable"],
  ])("reports %s as %s before any speech", async (error, reason) => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    await listen({ onFinal, onGiveUp });
    fake.fail(error);
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith(reason);
    expect(reportMobileError).toHaveBeenCalledExactlyOnceWith(
      new Error(`Speech recognition stopped: ${error}`),
      "voice.microphone",
      { source: "dictation" },
    );
    expect(onFinal).not.toHaveBeenCalled();
    fake.end();
    vi.advanceTimersByTime(RESTART_CAP_MS);
    expect(fake.start).toHaveBeenCalledOnce();
  });

  it.each(["no-speech", "speech-timeout", "client"])(
    "carries the words already heard across a recoverable %s restart",
    async (error) => {
      const onGiveUp = vi.fn();
      const onFinal = vi.fn();
      await listen({ onFinal, onGiveUp });
      fake.hear("hello there");
      fake.fail(error);
      fake.end();
      vi.advanceTimersByTime(250);
      expect(fake.start).toHaveBeenCalledTimes(2);
      expect(onFinal).not.toHaveBeenCalled();
      fake.hear("friend");
      vi.advanceTimersByTime(ENDPOINT_SILENCE_MS);
      expect(onFinal).toHaveBeenCalledExactlyOnceWith("hello there friend");
      expect(onGiveUp).not.toHaveBeenCalled();
    },
  );

  it.each(["client", "busy", "network", "unknown", "too-many-requests"])(
    "delivers a turn after a transient %s error and restart",
    async (error) => {
      const onFinal = vi.fn();
      const onGiveUp = vi.fn();
      await listen({ onFinal, onGiveUp });
      fake.fail(error);
      fake.end();
      vi.advanceTimersByTime(250);
      expect(fake.start).toHaveBeenCalledTimes(2);
      fake.hear("status please");
      vi.advanceTimersByTime(ENDPOINT_SILENCE_MS);
      expect(onFinal).toHaveBeenCalledExactlyOnceWith("status please");
      expect(onGiveUp).not.toHaveBeenCalled();
      expect(reportMobileError).not.toHaveBeenCalled();
    },
  );

  it.each(["network", "client", "busy", "unknown", "too-many-requests"])(
    "allows fallback after empty restarts ending in transient %s errors",
    async (error) => {
      const onFinal = vi.fn();
      const onGiveUp = vi.fn();
      await listen({ onFinal, onGiveUp });
      for (let attempt = 0; attempt < 6; attempt += 1) {
        fake.fail(error);
        expect(onGiveUp).not.toHaveBeenCalled();
        fake.end();
        vi.advanceTimersByTime(RESTART_CAP_MS);
      }
      expect(fake.start).toHaveBeenCalledTimes(6);
      expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("unavailable");
      expect(onFinal).not.toHaveBeenCalled();
      expect(reportMobileError).toHaveBeenCalledExactlyOnceWith(
        new Error("Speech recognition stopped: transient-restarts"),
        "voice.microphone",
        { source: "dictation" },
      );
    },
  );

  it.each(["no-speech", "speech-timeout"])(
    "stays idle after empty %s restarts even after an earlier transient error",
    async (error) => {
      const onGiveUp = vi.fn();
      await listen({ onFinal: vi.fn(), onGiveUp });
      fake.fail("network");
      fake.end();
      vi.advanceTimersByTime(RESTART_CAP_MS);
      for (let attempt = 0; attempt < 5; attempt += 1) {
        fake.fail(error);
        fake.end();
        vi.advanceTimersByTime(RESTART_CAP_MS);
      }
      expect(fake.start).toHaveBeenCalledTimes(6);
      expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("idle");
      expect(reportMobileError).not.toHaveBeenCalled();
    },
  );

  it("allows fallback when start throws on an empty restart", async () => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    await listen({ onFinal, onGiveUp });
    fake.start.mockImplementationOnce(() => {
      throw new Error("recognizer unavailable");
    });
    fake.end();
    vi.advanceTimersByTime(RESTART_CAP_MS);
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("unavailable");
    expect(onFinal).not.toHaveBeenCalled();
  });

  it.each(["stop", "abort"])("discards pending words on explicit %s", async (action) => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    const controller = new AbortController();
    await listen({ onFinal, onGiveUp, signal: controller.signal });
    fake.hear("cancel this");

    if (action === "stop") stop();
    else controller.abort();
    expect(fake.abort).toHaveBeenCalled();
    fake.hear("and this", true);
    fake.end();
    vi.advanceTimersByTime(10_000);

    expect(onFinal).not.toHaveBeenCalled();
    expect(onGiveUp).not.toHaveBeenCalled();
  });

  it.each([
    "not-allowed",
    "service-not-allowed",
    "audio-capture",
    "interrupted",
    "aborted",
    "language-not-supported",
    "bad-grammar",
  ])("discards carried and interim words on %s even if end arrives late", async (error) => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    await listen({ onFinal, onGiveUp });
    fake.hear("yes", true);
    fake.hear("open the door");
    fake.fail(error);
    fake.hear("late result", true);
    fake.end();
    vi.advanceTimersByTime(RESTART_CAP_MS);
    expect(onFinal).not.toHaveBeenCalled();
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith(
      error.endsWith("not-allowed") ? "denied" : "failed",
    );
    expect(fake.start).toHaveBeenCalledOnce();
    expect(reportMobileError).toHaveBeenCalledExactlyOnceWith(
      new Error(`Speech recognition stopped: ${error}`),
      "voice.microphone",
      { source: "dictation" },
    );
  });

  it("discards words carried across end when the next start fails", async () => {
    const onFinal = vi.fn();
    const onGiveUp = vi.fn();
    await listen({ onFinal, onGiveUp });
    fake.hear("yes");
    fake.end();
    fake.start.mockImplementationOnce(() => {
      throw new Error("recognizer unavailable");
    });
    vi.advanceTimersByTime(RESTART_CAP_MS);
    expect(onGiveUp).toHaveBeenCalledExactlyOnceWith("failed");
    expect(onFinal).not.toHaveBeenCalled();
  });
});
