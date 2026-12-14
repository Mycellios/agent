// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CallSpeechSettings } from "../components/call-speech-settings";

const mocks = vi.hoisted(() => ({
  preference: "", speak: vi.fn(async (_text: string, _options: unknown) => true),
  listen: vi.fn(), t: (s: string) => s,
}));
vi.mock("./secure-store", () => ({
  getItemAsync: async () => mocks.preference,
  setItemAsync: async (_key: string, id: string) => { mocks.preference = id; },
  deleteItemAsync: async () => { mocks.preference = ""; },
}));
vi.mock("./bot-voices", () => ({
  deviceVoices: async () => [{ language: "es-ES", identifier: "local-es" }],
  voiceLabel: () => "Carmen (es-ES)",
}));
vi.mock("./i18n", () => ({ useI18n: () => ({ t: mocks.t }) }));
vi.mock("./native", () => ({ useMobileTokens: () => ({}) }));
vi.mock("./voice", () => ({ speakText: mocks.speak, getVoicePlaybackState: () => ({}) }));
vi.mock("./dictation", () => ({ available: async () => true, listen: mocks.listen }));
vi.mock("./call-session", () => ({ useCallSession: () => null }));
vi.mock("expo-router", async () => {
  const { useEffect } = await import("react");
  return { useFocusEffect: (callback: () => () => void) => useEffect(callback, [callback]) };
});
vi.mock("expo-localization", () => ({ getLocales: () => [{ languageTag: "en-US" }] }));
vi.mock("react-native", () => {
  const Box = ({ children }: { children: ReactNode }) => <div>{children}</div>;
  return { Text: Box, View: Box };
});
vi.mock("@expo/ui/community/menu", () => ({
  MenuView: ({ onPressAction, children }: any) =>
    <button onClick={() => onPressAction({ nativeEvent: { event: "local-es" } })}>{children}</button>,
}));
vi.mock("../components/native-action-button", () => ({
  NativeActionButton: ({ label, onPress, disabled }: any) => <button disabled={disabled} onClick={onPress}>{label}</button>,
}));

it("uses the chosen language for the offline sample and mic test, and releases recognition", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div");
  const root = createRoot(host);
  const click = (text: string) => act(async () => {
    [...host.querySelectorAll("button")].find(b => b.textContent?.includes(text))!.click();
  });
  try {
    await act(async () => root.render(<CallSpeechSettings disabled={false} />));
    expect(mocks.listen).not.toHaveBeenCalled();
    await click("Default");
    expect(mocks.preference).toBe("local-es");
    await click("Hear a sample");
    expect(mocks.speak).toHaveBeenCalledWith(expect.stringContaining("Hola"), expect.objectContaining({ deviceOnly: true, deviceVoice: "local-es" }));
    await click("Test microphone");
    const request = mocks.listen.mock.calls[0]![0];
    expect(request.lang).toBe("es-ES");
    await act(async () => request.onFinal("Hola"));
    expect(request.signal.aborted).toBe(true);
    expect(host.textContent).toContain("Hola");
    await click("Test microphone");
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
  expect(mocks.listen.mock.calls[1]![0].signal.aborted).toBe(true);
});
