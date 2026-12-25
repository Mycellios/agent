import { describe, expect, it } from "vitest";
import { isCommandPaletteHotkey, isNewChatHotkey } from "./command-palette-hotkey";

function keyEvent(partial: Partial<KeyboardEvent> & Pick<KeyboardEvent, "key">): KeyboardEvent {
  return {
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    shiftKey: false,
    ...partial,
  } as KeyboardEvent;
}

describe("isCommandPaletteHotkey", () => {
  it("matches Cmd/Ctrl-K", () => {
    expect(isCommandPaletteHotkey(keyEvent({ key: "k", metaKey: true }))).toBe(true);
    expect(isCommandPaletteHotkey(keyEvent({ key: "K", ctrlKey: true }))).toBe(true);
  });

  it("rejects other chords", () => {
    expect(isCommandPaletteHotkey(keyEvent({ key: "k" }))).toBe(false);
    expect(isCommandPaletteHotkey(keyEvent({ key: "k", metaKey: true, shiftKey: true }))).toBe(
      false,
    );
    expect(isCommandPaletteHotkey(keyEvent({ key: "k", metaKey: true, altKey: true }))).toBe(false);
    expect(isCommandPaletteHotkey(keyEvent({ key: "k", metaKey: true, repeat: true }))).toBe(false);
    expect(isCommandPaletteHotkey(keyEvent({ key: "j", metaKey: true }))).toBe(false);
  });
});

describe("isNewChatHotkey", () => {
  it("matches Cmd/Ctrl-N only", () => {
    expect(isNewChatHotkey(keyEvent({ key: "n", metaKey: true }))).toBe(true);
    expect(isNewChatHotkey(keyEvent({ key: "N", ctrlKey: true }))).toBe(true);
    expect(isNewChatHotkey(keyEvent({ key: "n", metaKey: true, shiftKey: true }))).toBe(false);
    expect(isNewChatHotkey(keyEvent({ key: "k", metaKey: true }))).toBe(false);
  });
});
