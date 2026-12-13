import { describe, expect, it, vi } from "vitest";
vi.mock("electron", () => ({ BrowserWindow: class {}, ipcMain: {}, screen: {} }));
import { parseVoiceOverlayState, voiceOverlayBounds, voiceOverlayWanted } from "./voice-overlay";

const state = {
  name: "Ana", color: "#2f6b4f", phase: "listening", status: "Listening", caption: "Hola", muted: false, level: 0.4,
  labels: { mute: "Mute", unmute: "Unmute", end: "End", open: "Open" },
};

describe("voice overlay", () => {
  it("accepts only bounded plain state", () => {
    expect(parseVoiceOverlayState(state)).toEqual(state);
    expect(parseVoiceOverlayState({ ...state, level: 7 })?.level).toBe(1);
    expect(parseVoiceOverlayState({ ...state, color: "red; background:url(x)" })).toBeNull();
    expect(parseVoiceOverlayState({ ...state, phase: "hacking" })).toBeNull();
    expect(parseVoiceOverlayState({ ...state, name: "x".repeat(121) })).toBeNull();
    expect(parseVoiceOverlayState({ ...state, labels: undefined })).toBeNull();
    expect(parseVoiceOverlayState("nope")).toBeNull();
    expect(parseVoiceOverlayState({ ...state, caption: "x".repeat(241) })).toBeNull();
    expect(parseVoiceOverlayState({ ...state, caption: undefined })?.caption).toBe("");
  });

  it("sits at the bottom centre of the work area", () => {
    expect(voiceOverlayBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({ x: 790, y: 960, width: 340, height: 64 });
  });

  it("grows upwards for the caption and stays where it was dragged, inside the area", () => {
    const area = { x: 0, y: 0, width: 1920, height: 1040 };
    expect(voiceOverlayBounds(area, true)).toEqual({ x: 790, y: 902, width: 340, height: 122 });
    expect(voiceOverlayBounds(area, false, { x: 100, bottom: 300 })).toEqual({ x: 100, y: 236, width: 340, height: 64 });
    expect(voiceOverlayBounds(area, false, { x: 5000, bottom: -50 })).toEqual({ x: 1580, y: 0, width: 340, height: 64 });
  });

  it("shows only while the app is out of sight", () => {
    const main = (focused: boolean, minimized = false, visible = true) =>
      ({ isDestroyed: () => false, isVisible: () => visible, isMinimized: () => minimized, isFocused: () => focused });
    expect(voiceOverlayWanted(main(true))).toBe(false);
    expect(voiceOverlayWanted(main(false))).toBe(true);
    expect(voiceOverlayWanted(main(true, true))).toBe(true);
    expect(voiceOverlayWanted(main(true, false, false))).toBe(true);
  });
});
