import { afterEach, beforeEach, expect, it, vi } from "vitest";
const session = vi.hoisted(() => vi.fn());
const prepareAudio = vi.hoisted(() => vi.fn());
const readiness = vi.hoisted(() => vi.fn(async (..._args: unknown[]): Promise<string | null> => null));
vi.mock("./auth", () => ({ authClient: { getSession: session } }));
vi.mock("./transcription-audio", () => ({ prepareNetworkTranscriptionAudio: prepareAudio }));
// Readiness checks have their own tests; here the recorder must see only its own requests.
vi.mock("./dictation-readiness", () => ({
  MICROPHONE_SILENT: "silent",
  microphoneDeliversSignal: async () => undefined,
  transcriptionProblem: (...args: unknown[]) => readiness(...args),
}));
import { Dictation } from "./dictation";
import { GENERAL_PREFERENCES_KEY, getGeneralPreferences, networkDictationByDefault, setGeneralPreferences } from "./general-preferences";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal("navigator", { userAgent: "test", language: "es-ES" });
  vi.stubGlobal("window", {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); session.mockReset(); prepareAudio.mockReset(); readiness.mockReset(); readiness.mockResolvedValue(null); });
it("cannot start capture after account confirmation resolves into a cancelled dictation", async () => {
  localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ networkTranscriptionAccount: "owner" }));
  let resolve!: (value: unknown) => void;
  session.mockReturnValue(new Promise(r => { resolve = r; }));
  const getUserMedia = vi.fn(); Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  const dictation = new Dictation(); const listening = dictation.listen({ mode: "hold", spaceId: null, botId: "mico", onFinal: vi.fn() });
  dictation.stop("cancel"); resolve({ data: { user: { id: "owner" } } }); await listening;
  expect(getUserMedia).not.toHaveBeenCalled(); expect(dictation.state.status).toBe("idle");
});
it("never inherits another account's network-audio consent", async () => {
  localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ networkTranscriptionAccount: "other" }));
  session.mockResolvedValue({ data: { user: { id: "owner" } } });
  const getUserMedia = vi.fn(); Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
  const dictation = new Dictation(); await dictation.listen({ mode: "hold", spaceId: null, botId: "mico", onFinal: vi.fn() });
  expect(getUserMedia).not.toHaveBeenCalled(); expect(dictation.state.error).toContain("this account");
});
it("does not upload a recording after network dictation is turned off for the account", async () => {
  localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ networkTranscriptionAccount: "owner" }));
  const upload = vi.fn();
  vi.stubGlobal("fetch", upload);
  prepareAudio.mockImplementation(async () => {
    // The owner turns the opt-in off while the recording is being prepared.
    localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify({ networkTranscriptionAccount: "" }));
    return new Blob(["audio"], { type: "audio/wav" });
  });
  session.mockResolvedValue({ data: { user: { id: "owner" } } });
  const dictation = new Dictation();
  const recorder = dictation as unknown as {
    chunks: Blob[];
    networkTarget: { accountId: string; botId: string };
    transcribeChunks: (token: number, spaceId: null) => Promise<void>;
  };
  recorder.chunks = [new Blob(["recording"], { type: "audio/webm" })];
  recorder.networkTarget = { accountId: "owner", botId: "mico" };
  await recorder.transcribeChunks(0, null);
  expect(prepareAudio).toHaveBeenCalledOnce();
  expect(upload).not.toHaveBeenCalled();
  expect(dictation.state.error).toContain("this account");
});

const PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/130 Mobile Safari/537.36";
function phone(agent = PHONE) {
  vi.stubGlobal("navigator", { userAgent: agent, language: "es-ES" });
  vi.stubGlobal("document", { documentElement: { style: { setProperty() {}, removeProperty() {} }, dataset: {} } });
}
function microphone() { const getUserMedia = vi.fn().mockRejectedValue(new Error("denied")); Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true }); return getUserMedia; }
it("a phone with nothing chosen records for the network after a free availability check", async () => {
  phone(); session.mockResolvedValue({ data: { user: { id: "owner" } } });
  const getUserMedia = microphone();
  const dictation = new Dictation(); await dictation.listen({ mode: "hold", spaceId: null, botId: "mico", transcribe: false, onFinal: vi.fn() });
  expect(readiness).toHaveBeenCalledWith(expect.objectContaining({ local: false, network: { accountId: "owner", botId: "mico" } }));
  expect(getUserMedia).toHaveBeenCalled();
  expect((dictation as unknown as { networkTarget: unknown }).networkTarget).toEqual({ accountId: "owner", botId: "mico", byDefault: true });
  dictation.stop("cancel");
});
it("a phone whose network check is refused keeps the device path and never records for the network", async () => {
  phone(); session.mockResolvedValue({ data: { user: { id: "owner" } } });
  readiness.mockResolvedValue("You do not have enough Mycellios credits for dictation.");
  const getUserMedia = microphone();
  // The answer for another Mico may be remembered for a few minutes, so this one is its own.
  const dictation = new Dictation(); await dictation.listen({ mode: "hold", spaceId: null, botId: "mico-without-credits", transcribe: false, onFinal: vi.fn() });
  expect(getUserMedia).not.toHaveBeenCalled();
  expect((dictation as unknown as { networkTarget: unknown }).networkTarget).toBeNull();
});
it.each([
  ["a person who chose the device", { networkTranscriptionChosen: true }, PHONE],
  ["a person who chose another dictation engine", { dictationEngine: "device" }, PHONE],
  ["a language the network does not transcribe", { dictationLanguage: "fr" }, PHONE],
  ["a computer", {}, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130"],
])("does not use the network by default for %s", async (_name, saved, agent) => {
  phone(agent); localStorage.setItem(GENERAL_PREFERENCES_KEY, JSON.stringify(saved));
  session.mockResolvedValue({ data: { user: { id: "owner" } } });
  const dictation = new Dictation(); await dictation.listen({ mode: "hold", spaceId: null, botId: "mico", onFinal: vi.fn() });
  expect(readiness).not.toHaveBeenCalled();
  expect((dictation as unknown as { networkTarget: unknown }).networkTarget).toBeNull();
});
it("does not upload a default network recording after the person chooses the device while recording", async () => {
  phone(); const upload = vi.fn(); vi.stubGlobal("fetch", upload);
  prepareAudio.mockImplementation(async () => {
    setGeneralPreferences({ networkTranscriptionAccount: "" });
    return new Blob(["audio"], { type: "audio/wav" });
  });
  session.mockResolvedValue({ data: { user: { id: "owner" } } });
  const dictation = new Dictation();
  const recorder = dictation as unknown as { chunks: Blob[]; networkTarget: unknown; transcribeChunks: (token: number, spaceId: null) => Promise<void> };
  recorder.chunks = [new Blob(["recording"], { type: "audio/webm" })];
  recorder.networkTarget = { accountId: "owner", botId: "mico", byDefault: true };
  await recorder.transcribeChunks(0, null);
  expect(upload).not.toHaveBeenCalled();
  expect(dictation.state.error).toContain("this account");
});
it("saving where dictation is processed counts as a choice and ends the phone default", () => {
  phone();
  const fresh = getGeneralPreferences();
  expect(networkDictationByDefault(fresh, true)).toBe(true);
  expect(networkDictationByDefault(fresh, false)).toBe(false);
  setGeneralPreferences({ networkTranscriptionAccount: "" });
  expect(getGeneralPreferences().networkTranscriptionChosen).toBe(true);
  expect(networkDictationByDefault(getGeneralPreferences(), true)).toBe(false);
});
