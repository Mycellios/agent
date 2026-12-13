// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const { tag, devices, bots, createServerClaim, revokeDevice } = vi.hoisted(() => ({
  tag: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
  devices: vi.fn(),
  bots: vi.fn(),
  createServerClaim: vi.fn(),
  revokeDevice: vi.fn(),
}));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: tag, i18n: { locale: "en" } }) }));
vi.mock("../lib/relative-time", () => ({ formatRelativeTime: (iso: string) => `at ${iso.slice(0, 10)}` }));
vi.mock("../lib/query", () => ({
  useSpaceQueries: () => ({
    computer: {
      devices: {
        queryOptions: () => ({ queryKey: ["devices"], queryFn: () => devices() }),
        queryKey: () => ["devices"],
      },
    },
    bots: { list: { queryOptions: () => ({ queryKey: ["bots"], queryFn: () => bots() }) } },
  }),
}));
vi.mock("../lib/space-rpc", () => ({
  useSpaceRpc: () => ({
    computer: {
      createServerClaim: () => createServerClaim(),
      revokeDevice: (input: { deviceKey: string }) => revokeDevice(input),
    },
  }),
}));
import { PcDevices } from "./PcDevices";

const device = (overrides: Record<string, unknown>) => ({
  deviceKey: "a".repeat(64), name: "MAC", platform: "macos", state: "online", reason: null, since: null,
  lastSeenAt: null, nextWakeAt: null, micos: [], waiting: 0, ...overrides,
});

afterEach(() => { document.body.innerHTML = ""; vi.clearAllMocks(); });

async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(<QueryClientProvider client={client}><PcDevices /></QueryClientProvider>));
  return { el, root };
}

it("shows each PC's state, why it left, its Micos and what waits for it", async () => {
  devices.mockResolvedValue({
    devices: [
      device({ micos: [{ botId: "writer", waiting: 0 }] }),
      device({
        deviceKey: "b".repeat(64), name: "Desk", state: "offline", reason: "sleep", since: "2026-12-04T22:00:00.000Z",
        micos: [{ botId: "ops", waiting: 2 }, { botId: "archived", waiting: 0 }], waiting: 3,
      }),
      device({ deviceKey: "c".repeat(64), name: null, state: "offline", reason: "update", since: "2026-12-05T09:00:00.000Z" }),
      device({ deviceKey: "d".repeat(64), name: "Laptop", state: "away", since: null, waiting: 1 }),
    ],
  });
  bots.mockResolvedValue([{ id: "writer", name: "Writer" }, { id: "ops", name: "Ops" }]);
  const { el, root } = await render();
  try {
    await vi.waitFor(() => expect(el.querySelectorAll("[data-testid=pc-device-details]")).toHaveLength(4));
    const rows = [...el.querySelectorAll("[data-testid=pc-device-details]")].map((row) =>
      [...row.children].map((line) => line.textContent));
    expect(rows).toEqual([
      ["Online", "Micos: Writer"],
      // A Mico not in this Space's list (archived) is left out of the names.
      ["Asleep · at 2026-12-04", "Micos: Ops", "3 items wait for it"],
      ["Installing an update · at 2026-12-05", "No Micos live on this PC"],
      ["Away", "No Micos live on this PC", "1 item waits for it"],
    ]);
    expect(el.textContent).toContain("A PC without a name");
  } finally { await act(async () => root.unmount()); }
});

it("offers Add Linux server even with no PCs and displays a one-time stdin command", async () => {
  devices.mockResolvedValue({ devices: [] });
  bots.mockResolvedValue([]);
  const claimCommand =
    "{ echo MYCELLIOS_CLAIM=mcs_claim_test123; curl -fsSL https://www.mycellios.com/agent/api/desktop-relay/install-server.sh; } | sudo bash -s";
  createServerClaim.mockResolvedValue({
    claim: "mcs_claim_test123",
    expiresAt: "2026-12-10T10:15:00.000Z",
    serverUrl: "https://www.mycellios.com/agent",
    installUrl: "https://www.mycellios.com/agent/api/desktop-relay/install-server.sh",
    command: claimCommand,
  });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

  const { el, root } = await render();
  try {
    const addButton = el.querySelector("[data-testid=add-linux-server-button]") as HTMLButtonElement | null;
    expect(addButton).not.toBeNull();
    await act(async () => { addButton!.click(); });
    await vi.waitFor(() => expect(el.querySelector("[data-testid=linux-server-command]")?.textContent).toBe(claimCommand));

    const copyButton = el.querySelector("[data-testid=copy-linux-server-command]") as HTMLButtonElement | null;
    expect(copyButton).not.toBeNull();
    await act(async () => { copyButton!.click(); });
    expect(writeText).toHaveBeenCalledWith(claimCommand);
  } finally { await act(async () => root.unmount()); }
});

it("revokes a headless Linux server after confirmation", async () => {
  const key = "e".repeat(64);
  devices.mockResolvedValue({
    devices: [device({ deviceKey: key, name: "vps-prod", platform: "linux", revocable: true })],
  });
  bots.mockResolvedValue([]);
  revokeDevice.mockResolvedValue({ ok: true, revoked: true });

  const { el, root } = await render();
  try {
    await vi.waitFor(() => expect(el.querySelector("[data-testid=revoke-device-button]")).not.toBeNull());
    await act(async () => {
      (el.querySelector("[data-testid=revoke-device-button]") as HTMLButtonElement).click();
    });
    const confirm = el.querySelector("[data-testid=confirm-revoke-device]") as HTMLButtonElement | null;
    expect(confirm).not.toBeNull();
    await act(async () => { confirm!.click(); });
    expect(revokeDevice).toHaveBeenCalledWith({ deviceKey: key });
  } finally { await act(async () => root.unmount()); }
});
