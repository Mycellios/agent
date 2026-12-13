// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { createReplySoundGate, playReplySound, unlockReplySound } from "./reply-sound";

describe("reply sound", () => {
  it("announces only a new persisted reply whose run completed, once", () => {
    const check = createReplySoundGate();
    const reply = { threadId: "chat", runId: "run", type: "thread.message.created", seq: 8, payload: { role: "bot" } } as const;
    const completed = { ...reply, type: "run.completed", seq: 9 } as const;
    expect(check(reply, "other-chat", 7)).toBe(false);
    expect(check(reply, "chat", 8)).toBe(false);
    expect(check(completed, "chat", 7)).toBe(false);
    expect(check(reply, "chat", 7)).toBe(false);
    expect(check({ ...completed, type: "run.failed" }, "chat", 7)).toBe(false);
    expect(check(completed, "chat", 7)).toBe(false);
    expect(check(reply, "chat", 7)).toBe(false);
    expect(check(completed, "chat", 7)).toBe(true);
    expect(check(completed, "chat", 7)).toBe(false);
  });

  it("plays a short descending cue on the unlocked audio output", () => {
    const ramp = vi.fn();
    const stop = vi.fn();
    const start = vi.fn();
    const gain = {
      connect: vi.fn(),
      gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
    };
    vi.stubGlobal("AudioContext", class {
      state = "running";
      currentTime = 1;
      createGain = () => gain;
      createOscillator = () => ({
        connect: () => gain,
        frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: ramp },
        start,
        stop,
      });
    });
    try {
      unlockReplySound();
      playReplySound();
      expect(start).toHaveBeenCalledOnce();
      expect(ramp).toHaveBeenCalledWith(185, 1.15);
      expect(stop).toHaveBeenCalledWith(1.2);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it("waits for a suspended audio output before playing the first preview", async () => {
  vi.resetModules(); const start = vi.fn();
  vi.stubGlobal("AudioContext", class {
    state = "suspended"; currentTime = 0; destination = {};
    resume = async () => { await Promise.resolve(); this.state = "running"; };
    createGain = () => ({ connect: vi.fn(), gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } });
    createOscillator = () => ({ connect: (target: unknown) => target, frequency: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, start, stop: vi.fn() });
  });
  try { const { previewReplySound } = await import("./reply-sound"); expect(await previewReplySound("classic")).toBe(true); expect(start).toHaveBeenCalledOnce(); }
  finally { vi.unstubAllGlobals(); }
});

describe("action and run cues", () => {
  it("infers each control's cue from its role and state", async () => {
    const { gestureCue } = await import("./reply-sound");
    document.body.innerHTML = `
      <button id="tap"><span id="inner">Go</span></button>
      <button id="off" role="switch" aria-checked="false"></button>
      <button id="on" role="switch" aria-checked="true"></button>
      <button id="menu" aria-haspopup="menu" aria-expanded="false"></button>
      <button id="open-menu" aria-haspopup="menu" aria-expanded="true"></button>
      <button id="close" data-slot="dialog-close"></button>
      <div role="tab" id="tab"></div>
      <a href="/app" id="link">Chat</a>
      <button id="disabled" disabled></button>
      <div data-sound-preview><button id="preview"></button></div>
      <input type="checkbox" id="box" />
      <p id="text">Plain text</p>`;
    const cue = (id: string, atClick?: boolean) => gestureCue(document.getElementById(id), atClick);
    expect(cue("inner")).toEqual({ sound: "tap" });
    expect(cue("off")).toEqual({ sound: "toggle", direction: "forward" });
    expect(cue("on")).toEqual({ sound: "toggle", direction: "back" });
    expect(cue("menu")).toEqual({ sound: "open" });
    expect(cue("open-menu")).toEqual({ sound: "close" });
    expect(cue("close")).toEqual({ sound: "close" });
    expect(cue("tab")).toEqual({ sound: "select" });
    expect(cue("link")).toEqual({ sound: "navigate" });
    expect(cue("disabled")).toBeNull();
    expect(cue("preview")).toBeNull();
    expect(cue("text")).toBeNull();
    const box = document.getElementById("box") as HTMLInputElement;
    expect(cue("box")).toEqual({ sound: "toggle", direction: "forward" });
    box.checked = true;
    // By click time a native checkbox already shows its new state.
    expect(cue("box", true)).toEqual({ sound: "toggle", direction: "forward" });
    expect(cue("box")).toEqual({ sound: "toggle", direction: "back" });
  });

  it("types only into editable text fields, never passwords or shortcuts", async () => {
    const { typedKey } = await import("./reply-sound");
    document.body.innerHTML = `<textarea id="draft"></textarea><input id="secret" type="password" /><button id="button"></button>`;
    const key = (id: string, init: KeyboardEventInit) => {
      const event = new KeyboardEvent("keydown", init);
      Object.defineProperty(event, "target", { value: document.getElementById(id) });
      return typedKey(event);
    };
    expect(key("draft", { key: "a" })).toBe("printable");
    expect(key("draft", { key: " " })).toBe("space");
    expect(key("draft", { key: "Backspace" })).toBe("delete");
    expect(key("draft", { key: "Enter" })).toBe("enter");
    expect(key("draft", { key: "Shift" })).toBeNull();
    expect(key("draft", { key: "a", ctrlKey: true })).toBeNull();
    expect(key("draft", { key: "a", repeat: true })).toBeNull();
    expect(key("secret", { key: "a" })).toBeNull();
    expect(key("button", { key: "a" })).toBeNull();
  });

  it("asks for attention once per waiting run and errors only for the person's own failed turns", async () => {
    const { createRunCueGate } = await import("./reply-sound");
    const cue = createRunCueGate();
    const event = (type: string, runId: string, seq: number, payload: Record<string, unknown> = {}) =>
      ({ type, runId, threadId: "chat", seq, payload }) as Parameters<typeof cue>[0];
    expect(cue(event("thread.ask", "run", 5), "chat", 4)).toBe("attention");
    expect(cue(event("run.waiting_input", "run", 6), "chat", 4)).toBeNull();
    expect(cue(event("run.started", "run", 7), "chat", 4)).toBeNull();
    expect(cue(event("thread.choice", "run", 8), "chat", 4)).toBe("attention");
    expect(cue(event("thread.ask", "run", 9), "other", 4)).toBeNull();
    expect(cue(event("run.failed", "run", 10), "chat", 4)).toBe("error");
    // A routine run started before the stream cursor still fails quietly.
    expect(cue(event("run.started", "routine", 3, { trigger: "routine" }), "chat", 4)).toBeNull();
    expect(cue(event("run.failed", "routine", 11), "chat", 4)).toBeNull();
    expect(cue(event("run.started", "teammate", 12, { trigger: "bot_message" }), "chat", 4)).toBeNull();
    expect(cue(event("run.failed", "teammate", 13), "chat", 4)).toBeNull();
    expect(cue(event("run.failed", "old", 4), "chat", 4)).toBeNull();
  });

  it("plays action cues in the chosen material and nothing while they are off", async () => {
    vi.resetModules();
    const play = vi.fn();
    vi.doMock("cuelume", () => ({ play, press: vi.fn(), release: vi.fn(), unlock: () => Promise.resolve(true) }));
    try {
      const { playActionSound, previewActionSound } = await import("./reply-sound");
      const { setGeneralPreferences } = await import("./general-preferences");
      setGeneralPreferences({ actionSound: "off" });
      expect(playActionSound("attention")).toBe(false);
      expect(play).not.toHaveBeenCalled();
      setGeneralPreferences({ actionSound: "bubble" });
      expect(playActionSound("attention")).toBe(true);
      expect(play).toHaveBeenLastCalledWith("attention", { theme: "bubble" });
      expect(previewActionSound("off", "mech")).toBe(false);
      expect(play).toHaveBeenLastCalledWith("close", { theme: "mech" });
    } finally {
      vi.doUnmock("cuelume");
      localStorage.clear();
    }
  });
});
