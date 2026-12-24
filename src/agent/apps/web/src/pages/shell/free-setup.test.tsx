// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FIRST_MICO_SPAWN_KEY, type Bot, type Me } from "@mycellios/contracts";
import type { RpcClient } from "../../lib/rpc";
import { failedFreeModel, useDeviceSetup, beginFreeSetup, defaultTeamLead, useChatWelcome, usesMainModel, useFreeSetup } from "./free-setup";

vi.mock("@lingui/react/macro", () => ({ Trans: () => null }));
vi.mock("@mycellios/ui-web", () => ({ Button: () => null }));

const team = { userId: "user", spaceId: "space", leadId: "lead" };
afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.useRealTimers();
});

const lead = { id: "lead", spawnKey: FIRST_MICO_SPAWN_KEY, modelProvider: null, modelId: null, agentEngine: "pi" as const };
const member = { ...lead, id: "member", spawnKey: "onboarding:team:operations-process" };

it("recognizes a default team without browser state, but never infers one from a lone import", () => {
  expect(defaultTeamLead([member, lead])).toBe(lead);
  expect(defaultTeamLead([lead])).toBeUndefined();
  expect(defaultTeamLead([member])).toBeUndefined();
  expect(defaultTeamLead([lead, { ...member, spawnKey: "onboarding:team:seo-editor" }])).toBeUndefined();
  for (const custom of [{ ...lead, agentEngine: "codex" as const }, { ...lead, modelProvider: "own", modelId: "model" }]) {
    expect(usesMainModel(custom)).toBe(false);
    expect(defaultTeamLead([custom, member])).toBeUndefined();
  }
});

it("keeps manual profiles unprovisioned and requests one real welcome after Settings recovers", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const connect = vi.fn();
  const welcome = vi.fn().mockResolvedValue({ queued: true });
  const refresh = vi.fn();
  const missing = { ...team, needsModel: true } as unknown as Me;
  const me = vi.fn().mockResolvedValue(missing);
  const rpc = { me, models: { connectFreeMycellios: connect }, bots: { welcome } } as unknown as RpcClient;
  function Chat({ paused }: { paused: boolean }) {
    const [current, ready] = useState(missing);
    useFreeSetup(rpc, current.needsModel ? team : null, paused, ready, false, current);
    useChatWelcome(rpc, current, lead, true, refresh);
    return null;
  }
  try {
    await act(async () => root.render(<Chat paused={false} />));
    expect(welcome).not.toHaveBeenCalled();
    await act(async () => root.render(<Chat paused />));
    me.mockResolvedValue({ ...missing, needsModel: false, defaultModel: "own" });
    await act(async () => root.render(<Chat paused={false} />));
    await act(async () => root.render(<Chat paused={false} />));
    expect(connect).not.toHaveBeenCalled();
    expect(welcome).toHaveBeenCalledExactlyOnceWith({ botId: lead.id });
    expect(refresh).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); }
});

it("bounds retries, cools down on focus and online, and cleans up after recovery", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const ready = vi.fn();
  const connect = vi.fn().mockRejectedValue(new Error("offline"));
  const me = vi.fn().mockResolvedValue({ ...team, needsModel: true });
  const rpc = { me, models: { connectFreeMycellios: connect } } as unknown as RpcClient;
  beginFreeSetup(team);
  function Setup() {
    useFreeSetup(rpc, team, false, ready, true, { ...team, needsModel: true });
    return null;
  }
  const wake = () => {
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("focus"));
  };
  try {
    await act(async () => root.render(<Setup />));
    await act(async () => vi.advanceTimersByTimeAsync(44_000));
    await act(async () => wake());
    expect(connect).toHaveBeenCalledTimes(4);
    expect(ready).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    await act(async () => wake());
    expect(connect).toHaveBeenCalledTimes(5);
    me.mockResolvedValue({ ...team, needsModel: false, defaultModel: "subscription" });
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    await act(async () => wake());
    expect(ready).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledTimes(5);
  } finally { act(() => root.unmount()); }
  await vi.advanceTimersByTimeAsync(60_000);
  wake();
  expect(me).toHaveBeenCalledTimes(6);
});

it("retires signup retries when another device connects before a later disconnect", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot(document.createElement("div"));
  const connect = vi.fn().mockRejectedValue(new Error("offline"));
  const me = vi.fn().mockResolvedValue({ ...team, needsModel: true });
  const rpc = { me, models: { connectFreeMycellios: connect } } as unknown as RpcClient;
  const ready = vi.fn();
  beginFreeSetup(team);
  function Chat({ needsModel }: { needsModel: boolean }) {
    useFreeSetup(rpc, needsModel ? team : null, false, ready, true, { ...team, needsModel });
    return null;
  }
  try {
    await act(async () => root.render(<Chat needsModel />));
    expect(connect).toHaveBeenCalledOnce();
    await act(async () => root.render(<Chat needsModel={false} />));
    await act(async () => root.render(<Chat needsModel />));
    expect(connect).toHaveBeenCalledOnce();
  } finally { act(() => root.unmount()); }
});


it("offers recovery only while the failed Free route is still selected", () => {
  const free = "mycellios/managed/free";
  expect(failedFreeModel(lead, free, free)).toBe(true);
  expect(failedFreeModel(lead, free, null)).toBe(true);
  expect(failedFreeModel(lead, "other", null)).toBe(false);
  expect(failedFreeModel(lead, "other", free)).toBe(false);
  expect(failedFreeModel(lead, free, "other")).toBe(false);
  expect(failedFreeModel({ ...lead, modelProvider: "device", modelId: "local" }, free, free)).toBe(false);
  expect(failedFreeModel({ ...lead, modelProvider: "openai-compatible", modelId: free }, null, free)).toBe(true);
});

it.each(["ready", "cancel", "switch", "offline", "slow", "recovered"])("binds only a ready recommendation to the active Mico (%s)", async scenario => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const bot = { ...member, spaceId: team.spaceId, computerMode: "isolated" } as Bot;
  const account = { ...team, needsModel: true, defaultModel: null } as unknown as Me;
  const model = { id: "qwen3.5-2b", fit: "fast", installed: false, speed: { measured: false } };
  let finish!: () => void;
  const installed = new Promise<void>(resolve => { finish = resolve; });
  let inspected = false;
  const bridge = {
    status: vi.fn(async () => ({ supported: true, inspected, recommended: model.id, models: [model],
      loaded: model.installed ? model.id : undefined })),
    inspect: vi.fn(async () => { inspected = true; }),
    install: vi.fn(async () => {
      await installed;
      model.installed = true;
      model.speed.measured = true;
      if (scenario === "slow") model.fit = "slower";
    }),
    cancel: vi.fn(async () => finish()),
  };
  const connect = vi.fn(async () => ({ here: scenario !== "offline" }));
  vi.stubGlobal("mycelliosDesktop", { localModels: bridge, computer: { requestAccess: async () => true, connect } });
  const setComputer = vi.fn(async () => ({ ...bot, computerMode: "dedicated" }));
  const rpc = { me: async () => scenario === "recovered" ? { ...account, needsModel: false } : account,
    bots: { list: async () => [bot], setComputer } } as unknown as RpcClient;
  const save = vi.fn();
  let setup!: ReturnType<typeof useDeviceSetup>;
  function Chat({ active }: { active: Bot }) {
    setup = useDeviceSetup(rpc, account, active, save);
    return null;
  }
  try {
    await act(async () => root.render(<Chat active={bot} />));
    expect(bridge.status).not.toHaveBeenCalled();
    await act(async () => { void setup.start(); });
    expect(bridge.inspect).toHaveBeenCalledOnce();
    expect(bridge.install).toHaveBeenCalledExactlyOnceWith(model.id);
    expect(save).not.toHaveBeenCalled();
    if (scenario === "switch") await act(async () => root.render(<Chat active={{ ...bot, id: "other" }} />));
    if (scenario === "cancel") await act(async () => setup.cancel());
    await act(async () => finish());
    if (scenario === "ready") {
      expect(connect).toHaveBeenCalledExactlyOnceWith(member.id, undefined);
      expect(setComputer).toHaveBeenCalledExactlyOnceWith({ botId: member.id, mode: "dedicated" });
      expect(save).toHaveBeenCalledExactlyOnceWith(member.id, expect.objectContaining({ modelProvider: "device", modelId: model.id }));
    } else {
      expect(save).not.toHaveBeenCalled();
      expect(setComputer).not.toHaveBeenCalled();
      if (scenario === "cancel") expect(bridge.cancel).toHaveBeenCalledOnce();
    }
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});

it.each([
  ["weak PC with a standard recommendation", "weak", true, false, "ready", "magnitude"],
  ["no standard recommendation", "integrated", false, false, "ready", "magnitude"],
  ["reuses an installed fast standard model", "weak", true, true, "ready", "standard"],
  ["keeps the standard route on a capable PC", "strong", true, false, "ready", "standard"],
  ["rejects an unmeasured Magnitude model", "weak", true, false, "unmeasured", null],
  ["rejects a Magnitude model that measures too slow", "weak", true, false, "too-slow", null],
  ["rejects a changed automatic recommendation", "weak", true, false, "changed", null],
  ["rejects a model unloaded during Desktop consent", "weak", true, false, "unloaded", null],
] as const)("%s", async (_label, tier, recommended, existing, outcome, expected) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const bot = { ...member, spaceId: team.spaceId, computerMode: "isolated" } as Bot;
  const account = { ...team, needsModel: true, defaultModel: null } as unknown as Me;
  const standard = { id: "qwen3.5-0.8b", fit: "fast", installed: existing, speed: { measured: existing } };
  const magnitude = { id: "magnitude-lfm2.5-350m", engine: "magnitude", fit: "slower",
    installed: false, speed: { measured: false } };
  let loaded: string | undefined;
  const install = vi.fn(async (id: string) => {
    const model = id === standard.id ? standard : magnitude;
    model.installed = true;
    model.speed.measured = outcome !== "unmeasured";
    if (outcome === "too-slow") model.fit = "very-slow";
    loaded = id;
  });
  const warm = vi.fn(async (id: string) => { loaded = id; });
  const status = vi.fn(async () => ({
    supported: true, inspected: true, hardware: { tier, memoryMiB: 32102 }, loaded,
    recommended: recommended ? standard.id : undefined,
    models: [standard, magnitude],
    magnitudeAuto: {
      modelId: outcome === "changed" && loaded ? "magnitude-lfm2.5-1.2b" : magnitude.id,
      downloadBytes: magnitude.installed ? 0 : 400_000_000,
    },
  }));
  const connect = vi.fn(async () => {
    if (outcome === "unloaded") loaded = undefined;
    return { here: true };
  });
  vi.stubGlobal("mycelliosDesktop", {
    localModels: { status, install, warm },
    computer: { requestAccess: async () => true, connect },
  });
  const setComputer = vi.fn(async () => ({ ...bot, computerMode: "dedicated" }));
  const rpc = { me: async () => account, bots: { list: async () => [bot], setComputer } } as unknown as RpcClient;
  const save = vi.fn();
  let setup!: ReturnType<typeof useDeviceSetup>;
  function Chat() {
    setup = useDeviceSetup(rpc, account, bot, save);
    return null;
  }
  try {
    await act(async () => root.render(<Chat />));
    await act(async () => setup.start());
    const id = expected === "standard" ? standard.id : magnitude.id;
    if (existing) {
      expect(warm).toHaveBeenCalledExactlyOnceWith(id);
      expect(install).not.toHaveBeenCalled();
    } else {
      expect(install).toHaveBeenCalledExactlyOnceWith(id);
      expect(warm).not.toHaveBeenCalled();
    }
    if (expected) {
      expect(save).toHaveBeenCalledExactlyOnceWith(bot.id, expect.objectContaining({ modelProvider: "device", modelId: id }));
    } else {
      expect(setup.phase).toBe("error");
      expect(setComputer).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
      if (outcome === "unloaded") expect(connect).toHaveBeenCalledOnce();
      else expect(connect).not.toHaveBeenCalled();
    }
  } finally { act(() => root.unmount()); vi.unstubAllGlobals(); }
});
