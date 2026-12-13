// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const { tag, moveHome, homes, alerts } = vi.hoisted(() => ({
  tag: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
  moveHome: vi.fn(),
  homes: vi.fn(),
  alerts: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: tag }),
  Trans: ({ children }: { children: unknown }) => children,
}));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    computer: {
      homes: {
        queryOptions: ({ input }: { input: { botId: string } }) => ({ queryKey: ["homes", input.botId], queryFn: () => homes(input.botId) }),
        queryKey: ({ input }: { input: { botId: string } }) => ["homes", input.botId],
      },
      homeAlerts: { queryOptions: () => ({ queryKey: ["homeAlerts"], queryFn: () => alerts() }) },
    },
  }),
}));
vi.mock("../lib/space-rpc", () => ({ useSpaceRpc: () => ({ computer: { moveHome } }) }));
import { MicoHomePc } from "./MicoHomePc";

const mac = "a".repeat(64);
const windows = "b".repeat(64);

afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

it("moves the Micos waiting for the same offline PC only when the owner asks, one move each", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  homes.mockResolvedValue({
    home: mac, bound: null,
    devices: [
      { deviceKey: mac, name: "MacBook", platform: "macos", online: false, lastSeenAt: null },
      { deviceKey: windows, name: "DESKTOP-1", platform: "windows", online: true, lastSeenAt: null },
    ],
  });
  alerts.mockResolvedValue({
    blocked: [
      { botId: "ops", home: mac, name: "MacBook", lastSeenAt: null },
      { botId: "infra", home: mac, name: "MacBook", lastSeenAt: null },
      { botId: "other", home: "c".repeat(64), name: null, lastSeenAt: null },
    ],
    online: [{ deviceKey: windows, name: "DESKTOP-1", platform: "windows" }],
  });
  moveHome.mockImplementation(async ({ botId }: { botId: string }) => {
    if (botId === "infra") throw new Error("This Mico is working on another PC.");
    return { online: true };
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><MicoHomePc botId="ops" /></QueryClientProvider>));
    await vi.waitFor(() => expect(el.textContent).toContain("Also move the other Mico waiting for MacBook"));
    expect(el.querySelector("[data-testid=mico-home-pc-waiting]")?.textContent)
      .toBe("This Mico cannot work until MacBook is back online, or until you move it to another PC.");
    const moveHere = [...el.querySelectorAll("button")].find((button) => button.textContent === "Move here")!;
    // Unchecked: only this Mico moves.
    await act(async () => moveHere.click());
    expect(moveHome.mock.calls).toEqual([[{ botId: "ops", deviceKey: windows }]]);
    moveHome.mockClear();
    await act(async () => el.querySelector<HTMLButtonElement>("[role=checkbox]")!.click());
    await act(async () => moveHere.click());
    expect(moveHome.mock.calls).toEqual([[{ botId: "ops", deviceKey: windows }], [{ botId: "infra", deviceKey: windows }]]);
    expect(el.querySelector("[role=alert]")?.textContent).toBe("1 of 2 Micos did not move. This Mico is working on another PC.");
  } finally { await act(async () => root.unmount()); }
});
