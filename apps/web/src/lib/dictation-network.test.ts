import { afterEach, beforeEach, expect, it, vi } from "vitest";
const session = vi.hoisted(() => vi.fn());
const prepareAudio = vi.hoisted(() => vi.fn());
vi.mock("./auth", () => ({ authClient: { getSession: session } }));
vi.mock("./transcription-audio", () => ({ prepareNetworkTranscriptionAudio: prepareAudio }));
// Readiness checks have their own tests; here the recorder must see only its own requests.
vi.mock("./dictation-readiness", () => ({
  MICROPHONE_SILENT: "silent",
  microphoneDeliversSignal: async () => undefined,
  transcriptionProblem: async () => null,
}));
import { Dictation } from "./dictation";
import { GENERAL_PREFERENCES_KEY } from "./general-preferences";

beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  vi.stubGlobal("navigator", { userAgent: "test", language: "es-ES" });
  vi.stubGlobal("window", {});
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); session.mockReset(); prepareAudio.mockReset(); });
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
