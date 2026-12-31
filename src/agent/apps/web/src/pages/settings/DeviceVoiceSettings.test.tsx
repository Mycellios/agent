// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ i18n: { locale: "es" }, t: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((out, part, i) => out + part + (v[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ variant: _variant, size: _size, ...p }: React.ComponentProps<"button"> & { variant?: string; size?: string }) => <button {...p} />,
  Label: ({ htmlFor, children, ...p }: React.ComponentProps<"label">) => <label htmlFor={htmlFor} {...p}>{children}</label>,
  Switch: ({ id, checked, onCheckedChange }: { id: string; checked: boolean; onCheckedChange: (on: boolean) => void }) =>
    <input id={id} type="checkbox" checked={checked} onChange={e => onCheckedChange(e.target.checked)} />,
  OptionSelect: ({ value, options, onValueChange, ...p }: { value: string; options: { value: string; label: string }[]; onValueChange: (v: string) => void }) => <select {...p} value={value} onChange={e => onValueChange(e.target.value)}>{options.map(v => <option key={v.value} value={v.value}>{v.label}</option>)}</select>,
}));
const nativeMock = vi.hoisted(() => ({ bridge: undefined as any }));
vi.mock("../../lib/desktop", () => ({ desktopBridge: () => nativeMock.bridge }));
const speech = vi.hoisted(() => ({ state: { messageId: "" }, speak: vi.fn(), stop: vi.fn() }));
vi.mock("../../lib/tts", () => ({ speaker: speech, browserSpeechAvailable: () => true }));
import { getGeneralPreferences, setGeneralPreferences } from "../../lib/general-preferences";
import { DeviceVoiceSettings } from "./DeviceVoiceSettings";
let cleanup: () => Promise<void>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear(); nativeMock.bridge = undefined;
  speech.speak.mockReset(); speech.stop.mockReset();
  setGeneralPreferences({ networkSpeechAccount: "owner", dictationLanguage: "es" });
});
afterEach(async () => { await cleanup?.(); vi.unstubAllGlobals(); });
async function mount(node: ReactNode) {
  const div = document.createElement("div"); document.body.append(div); const root = createRoot(div);
  cleanup = async () => { await act(async () => root.unmount()); div.remove(); };
  await act(async () => root.render(node));
  return { div, rerender: async (next: ReactNode) => { await act(async () => root.render(next)); } };
}
const preview = <DeviceVoiceSettings accountId="owner" previewBotId="mico" spaceId="space" />;
it("stops its pending preview and ignores its late error after switching away from the network", async () => {
  let settle: (value?: string) => void = () => {};
  speech.speak.mockImplementation((_text, options) => { speech.state.messageId = options.messageId; return new Promise(resolve => { settle = resolve; }); });
  const { div } = await mount(preview);
  await act(async () => [...div.querySelectorAll("button")].find(b => b.textContent === "Listen")!.click());
  expect(speech.speak).toHaveBeenCalledOnce();
  const select = div.querySelector<HTMLSelectElement>('select[aria-label="Voice conversation output"]')!;
  await act(async () => { select.value = "provider"; select.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(speech.stop).toHaveBeenCalledOnce();
  await act(async () => settle("Late account error"));
  expect(div.textContent).not.toContain("Late account error");
});
it("clears preview state and ignores old-account results when the scope changes", async () => {
  let settle: (value?: string) => void = () => {};
  speech.speak.mockImplementation((_text, options) => { speech.state.messageId = options.messageId; return new Promise(resolve => { settle = resolve; }); });
  const { div, rerender } = await mount(preview);
  await act(async () => [...div.querySelectorAll("button")].find(b => b.textContent === "Listen")!.click());
  await rerender(<DeviceVoiceSettings accountId="another-owner" previewBotId="other-mico" spaceId="other-space" />);
  await act(async () => settle("Previous account error"));
  expect(speech.stop).toHaveBeenCalledOnce();
  expect(div.textContent).not.toMatch(/Previous account error|Stop/);
});

it("previews installed device voices without selecting a paid network route", async () => {
  setGeneralPreferences({ networkSpeechAccount: "", speechEngine: "device" });
  vi.stubGlobal("speechSynthesis", { getVoices: () => [{ voiceURI: "local-es", name: "Español", lang: "es-ES", localService: true }], addEventListener: vi.fn(), removeEventListener: vi.fn() });
  const { div } = await mount(preview);
  await act(async () => [...div.querySelectorAll("button")].find(button => button.textContent === "Listen")!.click());
  expect(speech.speak).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ browser: true, networkLanguage: undefined }));
});
it("locks the language hint to automatic for active Parakeet without overwriting a saved provider language", async () => {
  nativeMock.bridge = { localVoice: { status: async () => ({ ready: true, models: { asr: { ready: true }, tts: { ready: true } } }), prepareModel: vi.fn() } };
  setGeneralPreferences({ networkTranscriptionAccount: "", dictationEngine: "local", dictationLanguage: "fr" });
  const { div } = await mount(preview);
  const language = div.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!;
  expect(language.disabled).toBe(true); expect(language.value).toBe("auto");
  expect(JSON.parse(localStorage.getItem("mycellios.general.v1")!).dictationLanguage).toBe("fr");
});

it("offers Cohere only on a native bridge that advertises it and saves its language", async () => {
  nativeMock.bridge = { localVoice: {
    status: async () => ({
      models: { asr: { ready: true }, tts: { ready: true }, cohere: { ready: false } },
    }),
    prepareModel: vi.fn(),
    removeModel: vi.fn(),
  } };
  const { div } = await mount(preview);
  const model = div.querySelector<HTMLSelectElement>('select[aria-label="Dictation model"]')!;
  expect([...model.options].some(option => option.value === "cohere")).toBe(true);
  await act(async () => { model.value = "cohere"; model.dispatchEvent(new Event("change", { bubbles: true })); });
  const language = div.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!;
  expect(language.disabled).toBe(false);
  expect(language.value).toBe("es");
  expect(JSON.parse(localStorage.getItem("mycellios.general.v1")!).dictationEngine).toBe("cohere");
  await act(async () => div.querySelector<HTMLButtonElement>('button[aria-label="Download Cohere Transcribe 2 Nano"]')!.click());
  expect(nativeMock.bridge.localVoice.prepareModel).toHaveBeenCalledWith("cohere");
});

it("requires consent for network input and output, then restores device voice in one step", async () => {
  vi.stubGlobal("SpeechRecognition", class {});
  setGeneralPreferences({ speechEngine: "device", dictationEngine: "device", networkSpeechAccount: "", networkTranscriptionAccount: "" });
  const { div } = await mount(preview);
  const source = div.querySelector<HTMLSelectElement>('select[aria-label="Voice source"]')!;
  const choose = (v: string) => act(async () => {
    source.value = v;
    source.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const saved = () => JSON.parse(localStorage.getItem("mycellios.general.v1")!);
  expect(source.value).toBe("device");
  await choose("network");
  expect(saved().networkSpeechAccount).toBe("");
  expect(saved().networkTranscriptionAccount).toBe("");
  await act(async () => [...div.querySelectorAll("button")].find(b => b.textContent === "Cancel")!.click());
  expect(source.value).toBe("device");
  await choose("network");
  await act(async () => [...div.querySelectorAll("button")].find(b => b.textContent === "Use Mycellios credits")!.click());
  expect(saved()).toMatchObject({ networkSpeechAccount: "owner", networkTranscriptionAccount: "owner", dictationLanguage: "es" });
  await choose("device");
  expect(saved()).toMatchObject({ networkSpeechAccount: "", networkTranscriptionAccount: "", dictationEngine: "device", speechEngine: "device", realtimeCalls: false });
  expect(speech.speak).not.toHaveBeenCalled();
});

it("checks audio locally, releases the mic and never speaks or sends a message", async () => {
  const stop = vi.fn();
  const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [{ stop }] });
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const readiness = await import("../../lib/dictation-readiness");
  const probe = vi.spyOn(readiness, "microphoneDeliversSignal").mockResolvedValue(true);
  const { div } = await mount(preview);
  expect(getUserMedia).not.toHaveBeenCalled();
  await act(async () => [...div.querySelectorAll("button")].find(b => b.textContent === "Test")!.click());
  expect(div.textContent).toContain("Sound detected");
  expect(stop).toHaveBeenCalledOnce();
  expect(speech.speak).not.toHaveBeenCalled();
  probe.mockRestore();
});

it("stops a late microphone grant after the person cancels the test", async () => {
  let grant!: (stream: unknown) => void;
  const pending = new Promise(resolve => { grant = resolve; });
  const stop = vi.fn();
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: () => pending } });
  const { div } = await mount(preview);
  const click = (label: string) => act(async () => {
    [...div.querySelectorAll("button")].find(b => b.textContent === label)!.click();
  });
  await click("Test");
  await click("Cancel");
  await act(async () => grant({ getTracks: () => [{ stop }] }));
  expect(stop).toHaveBeenCalledOnce();
  expect(div.textContent).not.toContain("Sound detected");
});

it("offers live voice with its cost outside advanced settings and waits for opt-in", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", maxMinutes: 15 })));
  const { div } = await mount(preview);
  const live = div.querySelector<HTMLInputElement>('input[id$="-realtime"]')!;
  expect(live.closest("details")).toBeNull();
  expect(live.checked).toBe(false);
  expect(div.textContent).toContain("Uses your Credits at cost");
  await act(async () => live.click());
  expect(live.checked).toBe(true);
  expect(div.querySelector<HTMLSelectElement>('select[aria-label="Voice source"]')?.value).toBe("live");
  await act(async () => live.click());
  expect(live.checked).toBe(false);
});

it("shows Qwen and Credits as the default and keeps the opt-out", async () => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true, maxMinutes: 15 })));
  const { div } = await mount(preview);
  const live = div.querySelector<HTMLInputElement>('input[id$="-realtime"]')!;
  expect(live.checked).toBe(true);
  expect(div.textContent).toContain("Qwen · Credits");
  expect(div.textContent).toContain("Credits at cost · up to 15 min per call");
  await act(async () => live.click());
  expect(live.checked).toBe(false);
  expect(getGeneralPreferences()).toMatchObject({ realtimeCallsChosen: true, realtimeCalls: false });
});

it.each([[30, 30], [undefined, 15]])("shows the Omni time and spending limit for a %s minute server", async (maxMinutes, minutes) => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true, omni: true, maxMinutes })));
  const { div } = await mount(preview);
  expect(div.textContent).toContain(`Qwen Omni · Up to ${minutes} min · Up to 0.20 Credits including the 4% fee`);
});

it("previews one local Qwen sample at a time, saves only explicit choices and stops on exit", async () => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true })));
  const samples: FakeAudio[] = [];
  class FakeAudio {
    pause = vi.fn();
    play = vi.fn(async () => {});
    onended?: () => void;
    onerror?: () => void;
    constructor(public src: string) { samples.push(this); }
  }
  vi.stubGlobal("Audio", FakeAudio);
  const { div } = await mount(preview);
  const click = async (selector: string) => act(async () => div.querySelector<HTMLButtonElement>(selector)!.click());
  expect(div.querySelector('[aria-label="Language"]')).toBeNull();
  expect(div.querySelectorAll(".qwen-choice")).toHaveLength(3);
  expect(samples).toHaveLength(0);
  await click('[data-voice="brisa"] .qwen-sample');
  expect(samples[0]!.src).toMatch(/audio\/qwen\/brisa.mp3$/);
  expect(getGeneralPreferences().qwenVoice).toBe("default");
  await click('[data-voice="albor"] .qwen-sample');
  expect(samples[0]!.pause).toHaveBeenCalledOnce();
  await act(async () => samples[0]!.onerror?.());
  expect(div.querySelector('[data-voice="albor"]')?.getAttribute("data-playing")).toBe("true");
  await click('[data-voice="albor"] .qwen-choice');
  expect(getGeneralPreferences().qwenVoice).toBe("albor");
  await click('input[id$="-realtime"]');
  expect(samples[1]!.pause).toHaveBeenCalledOnce();
  expect(div.querySelector(".qwen-choice")).toBeNull();
  expect(div.querySelector('[aria-label="Language"]')).toBeTruthy();
  await click('input[id$="-realtime"]');
  expect(div.querySelector('[data-voice="albor"] .qwen-choice')?.getAttribute("aria-pressed")).toBe("true");
  await click('[data-voice="brisa"] .qwen-sample');
  await act(async () => samples[2]!.onerror?.());
  expect(div.textContent).toContain("Could not play the sound");
  expect(speech.speak).not.toHaveBeenCalled();
});

it("shows only Omni voices and the new limit when the relay supports Omni", async () => {
  localStorage.clear();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ enabled: true, payer: "credits", qwen: true, omni: true })));
  const { div } = await mount(preview);
  expect(div.textContent).toContain("0.20");
  expect([...div.querySelectorAll(".qwen-choice")].map(x=>x.textContent)).toEqual(["Tina","Katerina","Ryan"]);
});

it("shows dictation in any app while the first model check is still reading the disk", async () => {
  nativeMock.bridge = {
    platform: "linux",
    localVoice: { status: () => new Promise(() => {}), prepareModel: vi.fn() },
    systemDictation: {
      state: async () => ({ enabled: false, shortcut: "Control+Alt+D", hold: true, inserts: true, status: "off" }),
    },
  };
  const { div } = await mount(preview);
  expect(div.textContent).toContain("Write with your voice");
});
