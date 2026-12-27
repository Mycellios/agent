// @vitest-environment jsdom

import type { Bot } from "@mycellios/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { notificationPreferences } from "../../lib/notification-preferences";
import { NotificationsPanel } from "./NotificationsPanel";

const api = vi.hoisted(() => ({ status: vi.fn(), save: vi.fn(), show: vi.fn(), android: false, androidRequest: vi.fn(), androidStatus: vi.fn(), native: null as any }));
vi.mock("../../lib/rpc", () => ({ rpc: { notifications: { webStatus: api.status, saveSettings: api.save, androidStatus: api.androidStatus } } }));
vi.mock("../../lib/web-push", () => ({ enableWebPush: vi.fn(), isInstalledWebApp: () => false, notificationClientId: () => "client", pushSupported: () => false }));
vi.mock("../../lib/android-host", () => ({ isAndroidHost: () => api.android, androidNotificationRequest: api.androidRequest }));
vi.mock("../../lib/desktop", () => ({ desktopBridge: () => api.native }));
vi.mock("../../lib/browser-notifications", () => ({ requestBrowserNotificationPermission: vi.fn(async () => "granted"), showSystemNotification: api.show }));
vi.mock("./SoundSettings", () => ({ SoundSettings: () => <div>Sound controls</div> }));
vi.mock("@lingui/react/macro", () => ({ Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({ t: (s: TemplateStringsArray, ...v: unknown[]) => s.reduce((out, part, i) => out + part + (v[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", async importOriginal => ({ ...(await importOriginal<typeof import("@mycellios/ui-web")>()),
  OptionSelect: ({ value, options, onValueChange, disabled, "aria-label": label }: { value: string; options: { value: string; label: string }[]; onValueChange: (value: string) => void; disabled?: boolean; "aria-label"?: string }) =>
    <select aria-label={label} disabled={disabled} value={value} onChange={event => onValueChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
const state = () => ({ configured: false, publicKey: null, registered: false,
  settings: { level: "all", previews: false, mutedUntil: null, bots: {} }, bots: [{ id: "mico", name: "Research", notifyOnFinish: true }] });
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true); localStorage.clear(); vi.clearAllMocks(); api.native = null; api.android = false; api.androidStatus.mockResolvedValue({ configured: true });
  api.androidRequest.mockResolvedValue({ supported: true, configured: true, registered: true, permission: "granted" });
  vi.stubGlobal("Notification", { permission: "granted" });
  api.status.mockResolvedValue(state()); api.save.mockImplementation(async value => value); api.show.mockResolvedValue(undefined);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); });
const render = async (scope = "owner") => { await act(async () => root.render(<NotificationsPanel scope={scope} />)); };
const button = (label: string, within: ParentNode = host) => [...within.querySelectorAll("button")].find(b => b.textContent === label)!;
it("saves a global filter with no optimistic success and preserves it on failure", async () => {
  await render(); const group = host.querySelector('fieldset[aria-label="Server notifications"]')!;
  api.save.mockRejectedValueOnce(Error("offline"));
  await act(async () => button("If I’m needed", group).click());
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining({ level: "needs_me", previews: false }));
  expect(button("All", group).getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Try again");
  await act(async () => button("No alerts", group).click());
  expect(button("No alerts", group).getAttribute("aria-pressed")).toBe("true");
});
it("keeps local switches separate from account filters and reports requested rather than delivered tests", async () => {
  await render(); const control = host.querySelector<HTMLButtonElement>('[data-testid="notification-preview"]')!;
  await act(async () => control.click()); expect(notificationPreferences("owner").preview).toBe(false); expect(api.save).not.toHaveBeenCalled();
  await act(async () => button("Send test").click()); expect(api.show).toHaveBeenCalledOnce();
  expect(host.textContent).toContain("Test requested"); expect(host.textContent).not.toContain("Test delivered");
  expect(host.querySelectorAll('[data-slot="collapsible-trigger"],details')).toHaveLength(0);
});
it("shows a load failure and retries without fabricating account defaults", async () => {
  api.status.mockRejectedValueOnce(Error("offline")); await render();
  expect(host.querySelector('[aria-label="Server notifications"]')).toBeNull();
  await act(async () => button("Retry").click()); expect(host.querySelector('[aria-label="Server notifications"]')).not.toBeNull();
});
it("does not show another account's late settings after switching scope", async () => {
  let finish!: (value: ReturnType<typeof state>) => void;
  api.status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })); await render("old");
  api.status.mockResolvedValueOnce({ ...state(), settings: { ...state().settings, level: "off" } }); await render("new");
  await act(async () => finish(state()));
  const group = host.querySelector('[aria-label="Server notifications"]')!;
  expect(button("No alerts", group).getAttribute("aria-pressed")).toBe("true");
});
it("reports a native settings failure instead of silently accepting a false result", async () => {
  api.native = { notifications: { status: async () => ({ supported: true, settingsAvailable: true }), openSettings: vi.fn(async () => false) } };
  await render(); await act(async () => button("Open system notification settings").click());
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Try again");
});

it("shows the inherited level, saves a Mico exception and restores server inheritance", async () => {
  await render();
  const mico = () => host.querySelector<HTMLSelectElement>('select[aria-label="Notifications: Research"]')!;
  const choose = async (value: string) => { await act(async () => { mico().value = value; mico().dispatchEvent(new Event("change", { bubbles: true })); }); };
  expect([...mico().options].map(option => option.textContent)).toEqual(["Default", "All", "If I’m needed", "No alerts"]);
  expect(mico().value).toBe("inherit");
  expect(host.textContent).toContain("Uses the server setting.");
  await choose("off");
  expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ bots: { mico: "off" } }));
  expect(mico().value).toBe("off");
  expect(host.textContent).not.toContain("Uses the server setting.");
  await choose("inherit");
  expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ bots: {} }));
  expect(mico().value).toBe("inherit");
  const server = host.querySelector('fieldset[aria-label="Server notifications"]')!;
  await act(async () => button("No alerts", server).click());
  expect(mico().disabled).toBe(true);
  expect(mico().value).toBe("off");
  expect(host.textContent).toContain("Server notifications are off.");
});
it("answers a device action beside the device controls and an account save at the end", async () => {
  await render();
  const status = host.querySelector(".rk-notification-status")!;
  await act(async () => button("Send test").click());
  expect(status.textContent).toContain("Test requested");
  api.save.mockRejectedValueOnce(Error("offline"));
  await act(async () => button("If I’m needed", host.querySelector('[aria-label="Server notifications"]')!).click());
  expect(status.querySelector('[role="alert"]')).toBeNull();
  expect(host.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(host.lastElementChild?.lastElementChild?.textContent).toContain("Try again");
});
it("serializes saves and disables conflicting controls until the server confirms", async () => {
  await render(); let finish!: (value: object) => void;
  api.save.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const group = host.querySelector('[aria-label="Server notifications"]')!;
  await act(async () => button("If I’m needed", group).click());
  expect(button("All", group).disabled).toBe(true);
  await act(async () => button("No alerts", group).click()); expect(api.save).toHaveBeenCalledOnce();
  await act(async () => finish({ ...state().settings, level: "needs_me" }));
  expect(button("If I’m needed", group).getAttribute("aria-pressed")).toBe("true");
  expect(button("All", group).disabled).toBe(false);
});

it("keeps native Android tests on the Firebase bridge instead of browser notifications", async () => {
  api.android = true; await render();
  await act(async () => button("Send test").click());
  expect(api.androidRequest).toHaveBeenCalledWith("test", { accountId: "owner" });
  expect(api.show).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Native Android alerts use Firebase");
});
it("requires native registration even when Android system permission is already granted", async () => {
  api.android = true;
  api.androidRequest.mockImplementation(async (type: string) => ({ supported: true, configured: true, registered: type === "enable", permission: "granted" }));
  await render();
  expect(button("Send test").disabled).toBe(true);
  await act(async () => button("Enable notifications").click());
  expect(api.androidRequest).toHaveBeenCalledWith("enable", { accountId: "owner" });
});
it("saves the task-replies switch for all devices and pauses for a chosen length or until resumed", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="notification-task-replies"]')!.click());
  expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ taskReplies: false, level: "all" }));
  const account = host.querySelector<HTMLSelectElement>('select[aria-label="Pause on all devices"]')!;
  expect([...account.options].map(option => option.textContent)).toEqual(["Pause for…", "For 15 minutes", "For 1 hour", "For 3 hours", "For 8 hours", "For 24 hours", "Until I turn it back on"]);
  await act(async () => { account.value = "always"; account.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ mutedUntil: "9999-12-31T23:59:59.999Z" }));
  expect(host.textContent).toContain("Until you turn them back on.");
  await act(async () => button("Resume notifications").click());
  expect(api.save).toHaveBeenLastCalledWith(expect.objectContaining({ mutedUntil: null }));
  const device = host.querySelector<HTMLSelectElement>('select[aria-label="Pause on this device"]')!;
  const before = Date.now();
  await act(async () => { device.value = "180"; device.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(notificationPreferences("owner").mutedUntil).toBeGreaterThanOrEqual(before + 180 * 60_000);
  expect(notificationPreferences("owner").mutedUntil).toBeLessThan(before + 181 * 60_000);
  expect(host.textContent).toContain("Paused on this device");
});
it("folds the device rows away while this device is off and explains each level as it is chosen", async () => {
  await render();
  const enabled = () => host.querySelector<HTMLElement>('[data-testid="notification-enabled"]')!;
  const folded = () => host.querySelector(".rk-collapse")!;
  const title = () => host.querySelector(".rk-notification-status-title")?.textContent;
  expect(title()).toBe("Notifications are on");
  expect(folded().hasAttribute("data-open")).toBe(true);
  await act(async () => enabled().click());
  expect(notificationPreferences("owner").enabled).toBe(false);
  expect(title()).toBe("Notifications are off");
  expect(folded().hasAttribute("data-open")).toBe(false);
  expect(folded().hasAttribute("inert")).toBe(true);
  expect(button("Send test")).toBeUndefined();
  await act(async () => enabled().click());
  expect(folded().hasAttribute("data-open")).toBe(true);
  const group = host.querySelector('fieldset[aria-label="Server notifications"]')!;
  expect(host.querySelector(".rk-level-hint")?.textContent).toContain("Every reply");
  await act(async () => button("If I’m needed", group).click());
  expect(host.querySelector(".rk-level-hint")?.textContent).toContain("Only questions");
});
it("keeps each Mico's level and task alerts in one row", async () => {
  const onUpdate = vi.fn(async () => {});
  const bots = [{ id: "mico", name: "Research", color: "#3366aa", notifyOnFinish: true }] as unknown as Bot[];
  await act(async () => root.render(<NotificationsPanel scope="owner" bots={bots} onUpdate={onUpdate} />));
  const rows = [...host.querySelectorAll(".rk-settings-row")].filter(row => row.textContent?.includes("Research"));
  expect(rows).toHaveLength(1);
  expect(rows[0]!.querySelector('select[aria-label="Notifications: Research"]')).not.toBeNull();
  await act(async () => rows[0]!.querySelector<HTMLElement>('[aria-label="Task alerts: Research"]')!.click());
  expect(onUpdate).toHaveBeenCalledWith("mico", false);
});
it("keeps Space rows stable and loads account controls after an early task toggle", async () => {
  let finish!: (value: ReturnType<typeof state>) => void;
  api.status.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const first = { id: "local", name: "Writing", notifyOnFinish: true };
  const second = state().bots[0]!;
  const bots = [first, second] as unknown as Bot[];
  const onUpdate = vi.fn(async () => {});
  await act(async () => root.render(<NotificationsPanel scope="owner" bots={bots} onUpdate={onUpdate} />));
  const switches = () => [...host.querySelectorAll<HTMLElement>('[aria-label^="Task alerts:"]')];
  const initial = switches()[0]!;
  await act(async () => initial.click());
  expect(onUpdate).toHaveBeenCalledWith("local", false);
  await act(async () => finish({
    ...state(),
    bots: [second, { id: "other", name: "Notes", notifyOnFinish: true }, first],
  }));
  expect(switches()).toHaveLength(2);
  expect(switches()[0]).toBe(initial);
  expect(host.querySelectorAll(".rk-notification-mico")).toHaveLength(3);
  expect(host.querySelector('select[aria-label="Notifications: Notes"]')).not.toBeNull();
  expect(host.querySelector('select[aria-label="Notifications: Writing"]')).not.toBeNull();
});
it("slides the level thumb at once and back when the save fails, while aria-pressed waits for the server", async () => {
  await render(); let fail!: (error: Error) => void;
  api.save.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }));
  const group = host.querySelector<HTMLElement>('fieldset[aria-label="Server notifications"]')!;
  await act(async () => button("No alerts", group).click());
  expect(group.style.getPropertyValue("--level-index")).toBe("2");
  expect(button("All", group).getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector(".rk-level-hint")?.textContent).toContain("No alerts from this server");
  await act(async () => fail(Error("offline")));
  expect(group.style.getPropertyValue("--level-index")).toBe("0");
  expect(host.querySelector(".rk-level-hint")?.textContent).toContain("Every reply");
});

it("filters more than eight Micos without changing notification preferences", async () => {
  const bots = Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: i === 8 ? "Ámbar" : `Ops ${i}` }));
  api.status.mockResolvedValueOnce({ ...state(), bots: bots.slice(0, 8) });
  await render();
  expect(host.querySelector('[aria-label="Search Micos"]')).toBeNull();
  api.status.mockResolvedValueOnce({ ...state(), bots });
  await render("other");
  const search = host.querySelector<HTMLInputElement>('[aria-label="Search Micos"]')!;
  const filter = async (query: string) => act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, query);
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await filter("ambar");
  expect(host.querySelectorAll(".rk-notification-mico")).toHaveLength(1);
  expect(host.textContent).toContain("Ámbar");
  await filter("missing");
  expect(host.textContent).toContain("No Micos match your search.");
  await filter("");
  expect(host.querySelectorAll(".rk-notification-mico")).toHaveLength(9);
  expect(api.save).not.toHaveBeenCalled();
});
