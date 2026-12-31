// @vitest-environment jsdom
import { FIRST_MICO_SPAWN_KEY } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { OnboardingPage } from "./Onboarding";

const api = vi.hoisted(() => ({
  me: vi.fn(),
  list: vi.fn(),
  createProfile: vi.fn(),
  forSpace: vi.fn(),
}));
vi.mock("../lib/rpc", () => ({
  rpc: { me: api.me, bots: { list: api.list } },
  rpcForSpace: api.forSpace,
}));
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }),
}));

it("times out the team read and resumes a partial signup without replaying saved profiles", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const deadline = new AbortController();
    setTimeout(() => deadline.abort(), ms);
    return deadline.signal;
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    api.me.mockResolvedValue({ userId: "owner", spaceId: "home", needsModel: false });
    api.forSpace.mockReturnValue({ bots: { list: api.list, createProfile: api.createProfile } });
    const saved = [
      { id: "lead", spawnKey: FIRST_MICO_SPAWN_KEY },
      { id: "writer", spawnKey: "onboarding:team:operations-process" },
    ];
    api.list
      .mockResolvedValueOnce([]) // Initial account read.
      .mockImplementationOnce(
        (_, { signal }: { signal: AbortSignal }) =>
          new Promise((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
      )
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce(saved);
    api.createProfile
      .mockResolvedValueOnce({ id: "lead" })
      .mockRejectedValueOnce(new Error("response lost after save"))
      .mockResolvedValueOnce({ id: "tracker" });

    await act(async () =>
      root.render(
        <MemoryRouter initialEntries={["/onboarding"]}>
          <Routes>
            <Route path="/onboarding" element={<OnboardingPage />} />
            <Route path="/app/lead" element={<p>Lead chat</p>} />
          </Routes>
        </MemoryRouter>,
      ),
    );
    const retry = async () => {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
      const button = host.querySelector("button")!;
      await act(async () => {
        button.click();
        button.click();
      });
    };
    expect(api.list).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(host.querySelector('[role="alert"]')).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(api.list.mock.calls[1]![1].signal.aborted).toBe(true);
    expect(api.createProfile).not.toHaveBeenCalled();
    await retry();
    expect(api.createProfile).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(api.createProfile.mock.calls[0]![1].signal.aborted).toBe(false);
    await retry();
    expect(api.list).toHaveBeenCalledTimes(4);
    expect(api.forSpace.mock.calls.map(([space]) => space)).toEqual(["home", "home", "home"]);
    expect(
      api.createProfile.mock.calls.map(([input]) => [input.expectedUserId, input.spawnKey]),
    ).toEqual([
      ["owner", FIRST_MICO_SPAWN_KEY],
      ["owner", "onboarding:team:operations-process"],
      ["owner", "onboarding:team:operations-tracker"],
    ]);
    expect(host.textContent).toBe("Lead chat");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
