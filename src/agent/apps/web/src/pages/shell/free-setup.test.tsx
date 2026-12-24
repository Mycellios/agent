// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { hasFreeSetup, markFreeSetup, useFreeSetup } from "./free-setup";

vi.mock("@lingui/react/macro", () => ({ Trans: () => null }));
vi.mock("@mycellios/ui-web", () => ({ Button: () => null }));

const team = { userId: "user", spaceId: "space", leadId: "lead" };
afterEach(() => {
  localStorage.clear();
  vi.useRealTimers();
});

it("resumes only the new team after a reload", () => {
  markFreeSetup(team);
  expect(hasFreeSetup(team)).toBe(true);
  for (const key of Object.keys(team)) expect(hasFreeSetup({ ...team, [key]: "other" })).toBe(false);
});

it("bounds retries, cools down on focus and online, and cleans up after recovery", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  const ready = vi.fn();
  const connect = vi.fn().mockRejectedValue(new Error("offline"));
  const me = vi.fn().mockResolvedValue({ ...team, needsModel: true });
  const rpc = { me, models: { connectFreeMycellios: connect } } as unknown as RpcClient;
  function Setup() {
    useFreeSetup(rpc, team, false, ready);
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
