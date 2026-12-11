// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ refresh: vi.fn(), bridge: undefined as any }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (s: TemplateStringsArray) => s.join("") }), Trans: ({children}: {children: ReactNode}) => children }));
vi.mock("../../lib/computer-sandbox", () => ({ refreshSandboxFromServer: mocks.refresh, sandboxProviderLabel: (p: string) => p }));
vi.mock("../../lib/desktop", () => ({ desktopBridge: () => mocks.bridge }));
vi.mock("../../components/ComputersUnavailableHint", () => ({ ComputersUnavailableHint: () => <p data-testid="setup-guidance">Setup guidance</p> }));
import { ComputerSettingsPanel, computerSetupPhase } from "./ComputerUseSettings";
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => { vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); vi.clearAllMocks(); mocks.bridge = undefined;
  mocks.refresh.mockResolvedValue({ sandboxProvider: "docker" }); host = document.createElement("div"); document.body.append(host); root = createRoot(host); });
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
async function render(provider = "docker", change = vi.fn(), technical = false) { await act(async () => root.render(<ComputerSettingsPanel sandboxProvider={provider} onSandboxProviderChange={change} showTechnicalDetails={technical} />)); }
it("never promotes missing, test or unknown providers to configured", () => {
  for (const value of [null, undefined, "fake", "future-provider"]) expect(computerSetupPhase(value)).toBe("unknown");
  expect(computerSetupPhase("none")).toBe("unavailable"); expect(computerSetupPhase("desktop")).toBe("configured");
});
it("checks fresh server status and separates web-device access from the work environment", async () => {
  await render(); expect(mocks.refresh).toHaveBeenCalledOnce();
  expect(host.querySelector('[data-phase="configured"]')).not.toBeNull();
  expect(host.textContent).toContain("This page does not grant access");
  expect(host.textContent).toContain("Screen access and each Mico’s connection are checked separately");
  expect(host.querySelector('[data-testid="setup-guidance"]')).toBeNull();
});
it("clears a cached configured status on failure and retries through the real check", async () => {
  mocks.refresh.mockRejectedValueOnce(Error("private server detail")); await render();
  expect(host.querySelector('[data-phase="error"]')).not.toBeNull(); expect(host.textContent).not.toContain("private server detail");
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Check again")!.click());
  expect(mocks.refresh).toHaveBeenCalledTimes(2); expect(host.querySelector('[data-phase="configured"]')).not.toBeNull();
});
it("does not request native access while reading settings", async () => {
  const requestAccess = vi.fn(); mocks.bridge = { computer: { requestAccess } }; await render();
  expect(requestAccess).not.toHaveBeenCalled(); expect(host.textContent).toContain("Mycellios Desktop");
});
it("shows setup guidance only when the fresh provider is unavailable and notifies recovery", async () => {
  const change = vi.fn(); mocks.refresh.mockResolvedValueOnce({ sandboxProvider: "none" }); await render("none", change, true);
  expect(host.querySelector('[data-testid="setup-guidance"]')).not.toBeNull();
  await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Check again")!.click());
  expect(change).toHaveBeenCalledWith("docker"); expect(host.querySelector('[data-testid="setup-guidance"]')).toBeNull();
});
it("does not allow repeated checks or accept a late result after the environment changes", async () => {
  let finish!: (value: any) => void; mocks.refresh.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render(); expect(host.querySelector<HTMLButtonElement>("button")?.disabled).toBe(true);
  await render("none"); expect(host.querySelector('[data-phase="configured"]')).not.toBeNull();
  await act(async () => finish({ sandboxProvider: "none" })); expect(host.querySelector('[data-phase="configured"]')).not.toBeNull();
});

it("keeps server setup instructions out of ordinary settings", async () => {
  mocks.refresh.mockResolvedValueOnce({ sandboxProvider: "none" }); await render("none");
  expect(host.querySelector('[data-testid="setup-guidance"]')).toBeNull();
  expect(host.textContent).toContain("Computer tools need setup");
});
it("offers the app control switch only when Desktop ships it, and changes it only on request", async () => {
  const setAppControl = vi.fn(async (enabled: boolean) => ({ available: true, enabled }));
  mocks.bridge = { computer: { appControl: vi.fn(async () => ({ available: true, enabled: false })), setAppControl } };
  await render();
  expect(host.textContent).toContain("Use apps on this PC");
  expect(setAppControl).not.toHaveBeenCalled();
  await act(async () => (host.querySelector('[aria-label="Use apps on this PC"]') as HTMLElement).click());
  expect(setAppControl).toHaveBeenCalledWith(true);
});
it("hides app control when the component is not available", async () => {
  mocks.bridge = { computer: { appControl: vi.fn(async () => ({ available: false, enabled: false })) } };
  await render();
  expect(host.textContent).not.toContain("Use apps on this PC");
});
it("offers the command sandbox only when Desktop reports it available, and shows only confirmed states", async () => {
  mocks.bridge = { computer: { commandSandbox: vi.fn(async () => ({ available: false, enabled: false, network: "allow" })) } };
  await render();
  expect(host.textContent).not.toContain("Restrict commands");
  await act(async () => root.unmount()); root = createRoot(host);
  let fail = true;
  const setCommandSandbox = vi.fn(async (value: { enabled: boolean; network: string }) => {
    if (fail) throw Error("native detail");
    return { available: true, networkControl: true, ...value };
  });
  mocks.bridge = { computer: { commandSandbox: vi.fn(async () => ({ available: true, enabled: false, network: "allow", networkControl: true })), setCommandSandbox } };
  await render("desktop");
  const toggle = () => host.querySelector('[aria-label="Restrict commands"]') as HTMLElement;
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle().click());
  expect(setCommandSandbox).toHaveBeenCalledWith({ enabled: true, network: "allow" });
  // A failed save never shows the requested choice as selected.
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not save this setting");
  expect(host.textContent).not.toContain("native detail");
  fail = false;
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelector('[aria-label="Block network for commands"]')).not.toBeNull();
});
it("hides the network switch where the PC cannot block the network, unless a stored block must be turned off", async () => {
  mocks.bridge = { computer: { commandSandbox: vi.fn(async () => ({ available: true, enabled: true, network: "allow", networkControl: false })), setCommandSandbox: vi.fn() } };
  await render("desktop");
  expect(host.textContent).toContain("Restrict commands");
  expect(host.textContent).toContain("PowerShell");
  expect(host.querySelector('[aria-label="Block network for commands"]')).toBeNull();
  await act(async () => root.unmount()); root = createRoot(host);
  mocks.bridge = { computer: { commandSandbox: vi.fn(async () => ({ available: true, enabled: true, network: "deny", networkControl: false })), setCommandSandbox: vi.fn() } };
  await render("desktop");
  expect(host.textContent).toContain("no command runs while this is on");
});
it("reports a pending native save so the settings page blocks navigation", async () => {
  let finish!: (value: unknown) => void;
  const setPasswordManager = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  mocks.bridge = { computer: { passwordManager: vi.fn(async () => ({ available: true, enabled: false, managers: ["bitwarden"] })), setPasswordManager } };
  const busy = vi.fn();
  await act(async () => root.render(<ComputerSettingsPanel sandboxProvider="desktop" onBusyChange={busy} />));
  const toggle = () => host.querySelector('[aria-label="Passwords from your password manager"]') as HTMLElement;
  await act(async () => toggle().click());
  expect(setPasswordManager).toHaveBeenCalledWith(true);
  expect(busy).toHaveBeenLastCalledWith(true);
  expect(toggle().hasAttribute("data-disabled")).toBe(true);
  await act(async () => finish({ available: true, enabled: true, managers: ["bitwarden"] }));
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(toggle().getAttribute("aria-checked")).toBe("true");
});
it("hides the password switch without an installed password manager", async () => {
  mocks.bridge = { computer: { passwordManager: vi.fn(async () => ({ available: false, enabled: false, managers: [] })) } };
  await render();
  expect(host.textContent).not.toContain("Passwords from your password manager");
});
it("guides the owner to unlock Bitwarden or open 1Password and shows the state Desktop returns", async () => {
  const passwordManagerAction = vi.fn(async (_manager: string) => ({
    available: true, enabled: true, managers: ["1password", "bitwarden"],
    statuses: { "1password": "signed_out", bitwarden: "ready" },
  }));
  mocks.bridge = { computer: {
    passwordManager: vi.fn(async () => ({ available: true, enabled: true, managers: ["1password", "bitwarden"], statuses: { "1password": "signed_out", bitwarden: "locked" } })),
    passwordManagerAction,
  } };
  await render("desktop");
  expect(host.textContent).toContain("Integrate with 1Password CLI");
  expect(host.textContent).toContain("Bitwarden is locked");
  const button = (label: string) => [...host.querySelectorAll("button")].find(b => b.textContent === label);
  await act(async () => button("Unlock Bitwarden")!.click());
  expect(passwordManagerAction).toHaveBeenCalledWith("bitwarden");
  expect(host.textContent).not.toContain("Bitwarden is locked");
  await act(async () => button("Open 1Password")!.click());
  expect(passwordManagerAction).toHaveBeenLastCalledWith("1password");
});
it("offers T3 Code only when Desktop finds it, and shows what Desktop confirms", async () => {
  const setT3Code = vi.fn(async () => ({ available: true, enabled: false }));
  mocks.bridge = { computer: { t3Code: vi.fn(async () => ({ available: true, enabled: false })), setT3Code } };
  await render("desktop");
  const toggle = () => host.querySelector('[aria-label="T3 Code on this PC"]') as HTMLElement;
  await act(async () => toggle().click());
  expect(setT3Code).toHaveBeenCalledWith(true);
  // The owner cancelled the native confirmation: the switch stays off.
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  await act(async () => root.unmount());
  root = createRoot(host);
  mocks.bridge = { computer: { t3Code: vi.fn(async () => ({ available: false, enabled: false })) } };
  await render("desktop");
  expect(host.textContent).not.toContain("T3 Code on this PC");
});
