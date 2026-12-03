// @vitest-environment jsdom
import type { ContributionUpdates as UpdateStatus } from "@mycellios/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContributionUpdates } from "./ContributionUpdates";

const f = vi.hoisted(() => ({
  bridge: vi.fn(), local: vi.fn(), status: vi.fn(), update: vi.fn(), upgrade: vi.fn(),
  capabilities: vi.fn(), control: vi.fn(),
}));
vi.mock("../../lib/desktop", () => ({ desktopBridge: f.bridge }));
vi.mock("../../lib/auth-capabilities", () => ({ fetchAuthCapabilities: f.capabilities }));
vi.mock("../../lib/rpc", () => ({
  rpc: { models: { contributionStatus: f.status, contributionAutoUpdate: f.update, contributionControl: f.control } },
}));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (parts: TemplateStringsArray) => parts.join("") }) }));

const ownDevice = { supported: true, enrolled: true, installed: true, nodeId: "owned" };
const ready: UpdateStatus = { runtime: "ready", automatic: false, available: true, updating: false, failed: false };
const readNode = (updates = ready) => ({ nodeId: "owned", connected: true, enabled: true, pending: null, rejected: false, updates });
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let client: QueryClient;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  for (const mock of Object.values(f)) mock.mockReset();
  f.bridge.mockReturnValue({ runtime: { status: f.local, upgrade: f.upgrade } });
  f.local.mockResolvedValue(ownDevice);
  f.status.mockResolvedValue(readNode());
  f.capabilities.mockResolvedValue({ sso: { name: "Mycellios" } });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  host.remove();
  vi.unstubAllGlobals();
});
async function render() {
  await act(async () => root.render(<QueryClientProvider client={client}><ContributionUpdates ownerId="owner" /></QueryClientProvider>));
}
function toggle() {
  return host.querySelector<HTMLButtonElement>('[role="switch"]');
}
it("loads verified updates separately and writes account consent only after a click", async () => {
  f.update.mockImplementation(async () => {
    const accepted = readNode({ ...ready, automatic: true });
    f.status.mockResolvedValue(accepted);
    return accepted;
  });
  await render();
  await vi.waitFor(() => expect(toggle()?.getAttribute("aria-checked")).toBe("false"));
  expect(host.textContent).toContain("Updates install when your computers are idle.");
  expect(f.update).not.toHaveBeenCalled();

  await act(async () => toggle()!.click());
  await vi.waitFor(() => expect(toggle()?.getAttribute("aria-checked")).toBe("true"));
  expect(f.update).toHaveBeenCalledExactlyOnceWith({ nodeId: "owned", enabled: true });
  expect(f.control).not.toHaveBeenCalled();
  expect(f.upgrade).not.toHaveBeenCalled();
});
it("reports unknown consent without showing an off switch", async () => {
  f.status.mockResolvedValue(readNode({ ...ready, automatic: null }));
  await render();
  await vi.waitFor(() => expect(host.textContent).toContain("Automatic updates are not available right now."));
  expect(toggle()).toBeNull();
});
it("keeps the verified setting when saving fails", async () => {
  f.update.mockRejectedValue(new Error("unavailable"));
  await render();
  await vi.waitFor(() => expect(toggle()).not.toBeNull());
  await act(async () => toggle()!.click());
  await vi.waitFor(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("could not be changed"));
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
});
it("leaves an older runtime's one-time update as an explicit action", async () => {
  f.local.mockResolvedValue({ ...ownDevice, upgradeAvailable: true });
  f.status.mockResolvedValue(readNode({ ...ready, runtime: "manual" }));
  f.upgrade.mockImplementation(async () => {
    f.local.mockResolvedValue(ownDevice);
    f.status.mockResolvedValue(readNode());
  });
  await render();
  await vi.waitFor(() => expect(host.querySelector("button")?.textContent).toBe("Update"));
  expect(toggle()).toBeNull();
  expect(f.upgrade).not.toHaveBeenCalled();

  await act(async () => host.querySelector("button")!.click());
  await vi.waitFor(() => expect(toggle()).not.toBeNull());
  expect(f.upgrade).toHaveBeenCalledOnce();
  expect(f.update).not.toHaveBeenCalled();
  expect(f.control).not.toHaveBeenCalled();
});
