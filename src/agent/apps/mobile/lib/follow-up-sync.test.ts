import { DEFAULT_FOLLOW_UP_SETTINGS } from "@mycellios/contracts";
import { beforeEach, expect, it, vi } from "vitest";
import { startFollowUpSync, syncFollowUpProfile } from "./follow-up-sync";

const state = vi.hoisted(() => ({
  base: "",
  generation: 0,
  token: true,
  email: "",
  userId: "",
  stored: "",
  online: true,
  reconnect: () => {},
  session: () => {},
  foreground: (_state: string) => {},
  rpc: vi.fn(),
  removed: vi.fn(),
}));
vi.mock("react-native", () => ({
  AppState: {
    addEventListener: (_: string, fn: typeof state.foreground) => {
      state.foreground = fn;
      return { remove: state.removed };
    },
  },
}));
vi.mock("./api", () => ({
  captureApiRequestContext: async () => ({
    apiBase: state.base,
    sessionGeneration: state.generation,
    headers: state.token ? { authorization: "Bearer fake" } : {},
  }),
  currentApiBase: () => state.base,
  isServerReachable: () => state.online,
  subscribeServerReachable: (fn: () => void) => {
    state.reconnect = fn;
    return state.removed;
  },
  rpc: state.rpc,
}));
vi.mock("./session", () => ({
  currentSessionGeneration: () => state.generation,
  currentReadySessionGeneration: () => state.generation,
  subscribeSessionGeneration: (fn: () => void) => {
    state.session = fn;
    return state.removed;
  },
  readFollowUpSnapshot: async () => state.stored,
  writeFollowUpSnapshot: async (_generation: number, value: string) => {
    state.stored = value;
  },
}));

const settings = { ...DEFAULT_FOLLOW_UP_SETTINGS, enabled: false };
const profile = { at: 200, zone: "UTC", alerts: false, startHour: 9, endHour: 19, settings };
let target: unknown;
beforeEach(() => {
  Object.assign(state, {
    generation: 1,
    token: true,
    base: "https://a.example",
    email: "owner@example.org",
    userId: "first",
    stored: "",
    online: true,
  });
  target = profile;
  state.rpc.mockReset().mockImplementation(async (method) => {
    if (method === "me") return { userId: state.userId, email: state.email };
    if (method === "preferences/followUpProfile")
      return { userId: state.userId, revision: 9, ...(target as object) };
    if (method === "preferences/updateAssistance") target = profile;
  });
});
function switchServer() {
  state.generation++;
  state.base = "https://b.example";
  state.userId = "second";
  target = { ...profile, at: 0, alerts: true, settings: DEFAULT_FOLLOW_UP_SETTINGS };
  state.rpc.mockClear();
}
const writes = () =>
  state.rpc.mock.calls.filter(([method]) => method === "preferences/updateAssistance");

it("carries only the settings across authenticated servers and never replays an applied clock", async () => {
  await syncFollowUpProfile();
  expect(state.stored).not.toMatch(/Bearer|first|revision|authorization/);
  switchServer();
  await syncFollowUpProfile();
  await syncFollowUpProfile();
  expect(writes()).toHaveLength(1);
  expect(writes()[0]?.[1]).toEqual({
    revision: 9,
    change: { kind: "syncProfile", userId: "second", ...profile },
  });
  for (const [method, input, options] of state.rpc.mock.calls) {
    expect(options.requestContext.apiBase).toBe(state.base);
    expect(options.skipSpaceAuthRecovery).toBe(true);
    if (method === "preferences/followUpProfile") expect(input).toEqual({ v: 2 });
  }
});
it("drops an old account even if the new server lacks the profile protocol", async () => {
  await syncFollowUpProfile();
  switchServer();
  state.email = "other@example.org";
  target = { ...profile, settings: undefined };
  await syncFollowUpProfile();
  expect(state.stored).toBe("");
  expect(writes()).toHaveLength(0);
});
it("ignores older protocols, mismatched users, private data and implausible clocks", async () => {
  await syncFollowUpProfile();
  const saved = state.stored;
  switchServer();
  for (const extra of [
    { settings: undefined },
    { userId: "someone" },
    { draft: "private" },
    { at: Date.now() + 360_000 },
  ]) {
    target = { ...profile, at: 1, ...extra };
    await syncFollowUpProfile();
  }
  expect(state.stored).toBe(saved);
  expect(writes()).toHaveLength(0);
});
it("discards late reads after a session replacement, even on the same origin", async () => {
  await syncFollowUpProfile();
  switchServer();
  state.rpc
    .mockResolvedValueOnce({ userId: state.userId, email: state.email })
    .mockImplementationOnce(async () => {
      state.generation++;
      return { ...profile, at: 0, userId: state.userId, revision: 1 };
    });
  await syncFollowUpProfile();
  expect(writes()).toHaveLength(0);
});
it("resumes when authenticated, reachable and foregrounded, without querying inactive origins", async () => {
  state.token = false;
  const stop = startFollowUpSync();
  await syncFollowUpProfile();
  expect(state.rpc).not.toHaveBeenCalled();
  state.token = true;
  state.session();
  await vi.waitFor(() => expect(state.stored).toContain("UTC"));
  switchServer();
  state.rpc.mockRejectedValueOnce(Error("offline"));
  state.foreground("active");
  await vi.waitFor(() => expect(state.rpc).toHaveBeenCalledOnce());
  state.reconnect();
  await vi.waitFor(() => expect(writes()).toHaveLength(1));
  stop();
  expect(state.removed).toHaveBeenCalledTimes(3);
});

it("does not call the synchronization RPCs over a LAN HTTP connection", async () => {
  state.base = "http://localhost:4000";
  await syncFollowUpProfile();
  expect(state.rpc).not.toHaveBeenCalled();
});

it("takes a fresh profile after editing and keeps it through an offline retry", async () => {
  await syncFollowUpProfile();
  target = { ...profile, at: 300, zone: "Asia/Tokyo" };
  await syncFollowUpProfile(true);
  switchServer();
  state.rpc.mockRejectedValueOnce(Error("offline"));
  await syncFollowUpProfile();
  expect(writes()).toHaveLength(0);
  await syncFollowUpProfile();
  expect(writes()[0]?.[1].change).toMatchObject({ at: 300, zone: "Asia/Tokyo" });
});
