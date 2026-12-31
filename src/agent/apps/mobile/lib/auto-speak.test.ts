import { describe, expect, it } from "vitest";
import { nextAutoSpeakAction } from "./auto-speak";

function textMessage(id: string, text: string) {
  return {
    id,
    role: "bot" as const,
    blocks: [{ kind: "text" as const, text }],
  };
}

describe("nextAutoSpeakAction", () => {
  const base = {
    botId: "bot-1",
    autoSpeak: true,
    focused: true,
    snapshotReady: true,
    lastSpokenBotId: "bot-1",
    lastSpokenMessageId: "msg-1",
    runStatus: "completed" as string | null,
    messages: [textMessage("msg-1", "Earlier."), textMessage("msg-2", "Hello from the bot.")],
  };

  it.each(["interrupted", "progress"])(
    "leaves a saved %s note in chat without reading it",
    (flag) => {
      const saved = { ...textMessage("m2", "Interrupted rep"), [flag]: true };
      const messages = [textMessage("msg-1", "Earlier."), saved];
      expect(nextAutoSpeakAction({ ...base, runStatus: "failed", messages })).toEqual({
        action: "seed",
        messageId: "m2",
      });
      expect(
        nextAutoSpeakAction({ ...base, messages: [...messages, textMessage("m3", "Finished.")] }),
      ).toEqual({ action: "speak", messageId: "m3", text: "Finished." });
    },
  );

  it("marks replies seen during calls even when the thread is not focused", () => {
    const during = { ...base, activeCallBotId: "bot-1", focused: false };
    expect(nextAutoSpeakAction(during)).toEqual({ action: "seed", messageId: "msg-2" });
    expect(nextAutoSpeakAction({ ...base, lastSpokenMessageId: "msg-2" })).toEqual({ action: "wait" });
  });

  it("does not replay a late voice reply grouped by run after hang-up", () => {
    const messages = [
      { ...textMessage("m1", "Question"), role: "user", callId: "call", runId: "run" },
      { ...textMessage("m2", "Private"), runId: "run" },
    ];
    expect(nextAutoSpeakAction({ ...base, messages })).toEqual({ action: "seed", messageId: "m2" });
    expect(nextAutoSpeakAction({ ...base, messages: [...messages, { ...textMessage("u", "Typed"), role: "user" }, textMessage("m3", "Normal")] }))
      .toEqual({ action: "speak", messageId: "m3", text: "Normal" });
  });

  it("keeps another thread silent while a call owns the audio", () => {
    const other = { ...base, activeCallBotId: "bot-2" };
    expect(nextAutoSpeakAction(other)).toEqual({ action: "seed", messageId: "msg-2" });
    expect(nextAutoSpeakAction({ ...base, lastSpokenMessageId: "msg-2" })).toEqual({ action: "wait" });
  });

  it.each(["run-1", "call-end"])("keeps %s silent after the call marker", runId => {
    const messages = [
      { ...textMessage("u1", "Question"), role: "user", runId: "run-1", callId: "call" },
      { id: "marker", role: "bot", callId: "call",
        blocks: [{ kind: "voice_call" as const, callId: "call", title: "", farewell: "" }] },
      { ...textMessage("m2", "Private"), runId },
    ];
    expect(nextAutoSpeakAction({ ...base, messages })).toEqual({ action: "seed", messageId: "m2" });
    const typed = { ...textMessage("u2", "Typed"), role: "user", runId: "run-2" };
    expect(nextAutoSpeakAction({ ...base, messages: [...messages, typed, textMessage("m3", "Normal")] }))
      .toEqual({ action: "speak", messageId: "m3", text: "Normal" });
  });

  it("keeps a mixed voice and typed run private until a separate typed run", () => {
    const messages = [
      { ...textMessage("u1", "Private question"), role: "user", runId: "shared", callId: "call" },
      { id: "marker", role: "bot", callId: "call",
        blocks: [{ kind: "voice_call" as const, callId: "call", title: "", farewell: "" }] },
      { ...textMessage("u2", "Typed"), role: "user", runId: "shared" },
      { ...textMessage("m2", "Possibly mixed"), runId: "shared" },
    ];
    expect(nextAutoSpeakAction({ ...base, messages })).toEqual({ action: "seed", messageId: "m2" });
    const next = [
      ...messages,
      { ...textMessage("u3", "New topic"), role: "user", runId: "new" },
      { ...textMessage("m3", "Normal"), runId: "new" },
    ];
    expect(nextAutoSpeakAction({ ...base, messages: next }))
      .toEqual({ action: "speak", messageId: "m3", text: "Normal" });
  });

  it("seeds the latest reply when opening a bot so history is not spoken", () => {
    expect(
      nextAutoSpeakAction({
        ...base,
        lastSpokenBotId: null,
        lastSpokenMessageId: null,
      }),
    ).toEqual({ action: "seed", messageId: "msg-2" });
  });

  it("waits until the thread snapshot belongs to this bot", () => {
    expect(nextAutoSpeakAction({ ...base, snapshotReady: false })).toEqual({ action: "wait" });
  });

  it("seeds when autoSpeak is off so enabling later does not dump the last reply", () => {
    expect(nextAutoSpeakAction({ ...base, autoSpeak: false })).toEqual({
      action: "seed",
      messageId: "msg-2",
    });
  });

  it("waits while the thread is not focused instead of speaking in the background", () => {
    expect(nextAutoSpeakAction({ ...base, focused: false })).toEqual({ action: "wait" });
  });

  it("waits while a run is still in flight", () => {
    expect(nextAutoSpeakAction({ ...base, runStatus: "running" })).toEqual({ action: "wait" });
    expect(nextAutoSpeakAction({ ...base, runStatus: "queued" })).toEqual({ action: "wait" });
    expect(nextAutoSpeakAction({ ...base, runStatus: "leased" })).toEqual({ action: "wait" });
  });

  it("speaks a finished reply that has not been spoken yet", () => {
    expect(nextAutoSpeakAction(base)).toEqual({
      action: "speak",
      messageId: "msg-2",
      text: "Hello from the bot.",
    });
  });

  it("does not speak the same reply twice", () => {
    expect(nextAutoSpeakAction({ ...base, lastSpokenMessageId: "msg-2" })).toEqual({
      action: "wait",
    });
  });

  it("marks an empty reply spoken without playing it", () => {
    expect(
      nextAutoSpeakAction({
        ...base,
        messages: [textMessage("msg-2", "   ")],
      }),
    ).toEqual({ action: "seed", messageId: "msg-2" });
  });
});
