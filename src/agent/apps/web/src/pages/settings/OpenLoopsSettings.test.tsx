// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, OpenLoopsState } from "@mycellios/contracts";
import type { RpcClient } from "../../lib/rpc";
const mocked = vi.hoisted(() => ({ client: {} as RpcClient }));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => mocked.client }));
vi.mock("../../lib/auth", () => ({ authClient: { $store: { notify: vi.fn() } } }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ children, variant: _, size: __, ...props }: Record<string, unknown> & { children: ReactNode }) => <button {...props}>{children}</button>,
  Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (value: boolean) => void }) => <button {...props} role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} />,
  OptionSelect: ({ options, value, onValueChange, ...props }: Record<string, unknown> & { options: { value: string; label: string }[]; value: string; onValueChange: (value: string) => void }) => <select {...props} value={value} onChange={event => onValueChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
vi.mock("../../components/SettingsRows", () => ({ SettingsGroup: ({ title, children }: { title?: ReactNode; children: ReactNode }) => <section>{title}{children}</section>, SettingsRow: ({ label, description, control }: { label: ReactNode; description: ReactNode; control: ReactNode }) => <div>{label}{description}{control}</div> }));
import { OpenLoopsSettings } from "./OpenLoopsSettings";
let root: Root, el: HTMLDivElement;
const bots = [{ id: "one", name: "Mico One", color: "green" }, { id: "two", name: "Mico Two", color: "purple", agentEngine: "codex" }] as Bot[];
const state = (patch: Partial<OpenLoopsState> = {}): OpenLoopsState => ({
  available: true, enabled: false, hour: 19, timezone: "Europe/Madrid", pausedReason: null, routineId: null, nextRunAt: null, lastCheckAt: null, unreadable: false, ...patch,
});
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); el = document.createElement("div"); document.body.append(el); root = createRoot(el); });
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
async function render(list: Bot[] = bots) { await act(async () => root.render(<OpenLoopsSettings bots={list} />)); }
const control = (label: string) => el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...el.querySelectorAll("button")].find(item => item.textContent === text)!;
async function choose(label: string, value: string) {
  const select = control(label) as HTMLSelectElement;
  await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}
const SWITCH = "Check open loops in the evening";

it("turns the check on for the chosen Mico, changes its evening hour and says what it costs", async () => {
  let current = state();
  const update = vi.fn(async (input: { botId: string; enabled?: boolean; hour?: number }) =>
    (current = { ...current, ...(input.enabled !== undefined ? { enabled: input.enabled, routineId: "r1" } : {}), ...(input.hour !== undefined ? { hour: input.hour } : {}) }));
  mocked.client = { openLoops: { status: vi.fn(async () => current), update, runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("paid with your Credits");
  expect(el.textContent).toContain("Time zone: Europe/Madrid");
  expect(control(SWITCH).getAttribute("aria-checked")).toBe("false");
  await act(async () => control(SWITCH).click());
  expect(update).toHaveBeenCalledWith({ botId: "one", enabled: true });
  expect(control(SWITCH).getAttribute("aria-checked")).toBe("true");
  // Only evening hours are offered.
  expect([...(control("Evening time") as HTMLSelectElement).options].map((option) => option.value)).toEqual(["16", "17", "18", "19", "20", "21"]);
  await choose("Evening time", "21");
  expect(update).toHaveBeenLastCalledWith({ botId: "one", hour: 21 });
});

it("runs a check now and says when nothing was open (no run, no cost)", async () => {
  const runNow = vi.fn(async () => ({ runId: null, nothing: true }));
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: "r1" })), update: vi.fn(), runNow } } as unknown as RpcClient;
  await render();
  await act(async () => button("Run now").click());
  expect(runNow).toHaveBeenCalledWith({ botId: "one" });
  expect(el.textContent).toContain("Nothing is open right now");
  runNow.mockResolvedValueOnce({ runId: "run-1", nothing: false } as never);
  await act(async () => button("Run now").click());
  expect(el.textContent).toContain("Check started.");
});

it("shows the check on by default before it is made, offers Run now and lets the person turn it off", async () => {
  // Nothing saved yet: the server answers on, with no routine until the first open loop or Run now.
  let current = state({ enabled: true, routineId: null });
  const update = vi.fn(async (input: { botId: string; enabled?: boolean }) => (current = { ...current, enabled: input.enabled ?? current.enabled }));
  const runNow = vi.fn(async () => ({ runId: null, nothing: true }));
  mocked.client = { openLoops: { status: vi.fn(async () => current), update, runNow } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("On by default for every Mico. Turn it off here whenever you want.");
  expect(control(SWITCH).getAttribute("aria-checked")).toBe("true");
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(false);
  expect(button("Run now").disabled).toBe(false);
  await act(async () => button("Run now").click());
  expect(runNow).toHaveBeenCalledWith({ botId: "one" });
  await act(async () => control(SWITCH).click());
  expect(update).toHaveBeenCalledWith({ botId: "one", enabled: false });
  expect(control(SWITCH).getAttribute("aria-checked")).toBe("false");
  expect(button("Run now").disabled).toBe(true);
});

it("needs a time zone before the default check can be made: the hour and Run now wait, turning it off still works", async () => {
  const update = vi.fn(async () => state({ enabled: false, timezone: null }));
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: null, timezone: null, pausedReason: "no_timezone" })), update, runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Save your time zone in your profile");
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
  expect(button("Run now").disabled).toBe(true);
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => control(SWITCH).click());
  expect(update).toHaveBeenCalledWith({ botId: "one", enabled: false });
});

it("keeps Run now off until the check is on", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state()), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(button("Run now").disabled).toBe(true);
});

it("disables the switch, the hour and Run now while the operator has it off", async () => {
  // The only state the server answers with its switch off: nothing on, nothing read.
  const update = vi.fn();
  const runNow = vi.fn();
  mocked.client = { openLoops: { status: vi.fn(async () => state({ available: false, enabled: false, routineId: null })), update, runNow } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("The evening check is turned off on this server.");
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
  expect(button("Run now").disabled).toBe(true);
  await act(async () => (control(SWITCH) as HTMLButtonElement).click());
  expect(update).not.toHaveBeenCalled();
  expect(runNow).not.toHaveBeenCalled();
});

it("says only that the check is off while the server reads nothing for it", async () => {
  // With the switch off the server answers a fixed state without reading the Mico's preferences.
  mocked.client = { openLoops: { status: vi.fn(async () => state({ available: false, enabled: false, timezone: null, routineId: null })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("The evening check is turned off on this server.");
  expect(el.textContent).not.toContain("Save your time zone");
  expect(el.textContent).not.toContain("No time zone saved");
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
});

it("asks for a time zone before it can be turned on (never a UTC guess)", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state({ timezone: null })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Save your time zone in your profile");
  expect(el.textContent).toContain("No time zone saved");
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
});

it("explains a pause for inactivity", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: "r1", pausedReason: "inactive" })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Paused: you have not used Mycellios for two weeks.");
});

it("says the check cannot be set up yet when the Mico has no free routine slot, and offers no hour or Run now", async () => {
  const runNow = vi.fn();
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: null, pausedReason: "routine_limit" })), update: vi.fn(), runNow } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Not set up yet: this Mico has reached its limit of active routines.");
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
  expect((button("Run now") as HTMLButtonElement).disabled).toBe(true);
  // Turning it off still works.
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(false);
});

it("offers no hour or Run now for a Pi Mico whose model lives on its PC (the server reports the engine pause)", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: null, pausedReason: "engine" })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("needs a Mico that answers with a model on the server");
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
  expect((button("Run now") as HTMLButtonElement).disabled).toBe(true);
});

it("refuses a Mico that answers with a CLI on a computer", async () => {
  const status = vi.fn(async () => state());
  mocked.client = { openLoops: { status, update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  await choose("Choose a Mico", "two");
  expect(status).toHaveBeenLastCalledWith({ botId: "two" });
  expect(el.textContent).toContain("needs a Mico that answers with a model on the server");
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
});

it("leaves unreadable preferences alone", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state({ unreadable: true })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("could not be read, so they are not changed");
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
});

it("hides itself when an older server has no such procedure", async () => {
  const missing = Object.assign(new Error("Not found"), { code: "NOT_FOUND" });
  mocked.client = { openLoops: { status: vi.fn(async () => { throw missing; }), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toBe("");
});

it("shows a load error otherwise", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => Promise.reject(new Error("down"))), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Could not load the evening check.");
});

it("offers turning off, but never back on, for a Pi Mico whose model lives on its PC", async () => {
  // The server refuses to turn it on for such a Mico; after off it reports no pause reason.
  let current = state({ enabled: true, pausedReason: "engine" });
  const update = vi.fn(async (input: { botId: string; enabled?: boolean }) => {
    if (input.enabled) throw new Error("engine");
    current = state({ enabled: false, pausedReason: null });
    return current;
  });
  mocked.client = { openLoops: { status: vi.fn(async () => current), update, runNow: vi.fn() } } as unknown as RpcClient;
  await render([{ ...bots[0]!, agentEngine: "pi", modelProvider: "device", modelId: "device-test" } as Bot]);
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(false);
  await act(async () => control(SWITCH).click());
  expect(update).toHaveBeenCalledWith({ botId: "one", enabled: false });
  expect(control(SWITCH).getAttribute("aria-checked")).toBe("false");
  // Off now: the switch is not offered back and the reason stays visible.
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(true);
  expect(el.textContent).toContain("needs a Mico that answers with a model on the server");
  await act(async () => control(SWITCH).click());
  expect(update).toHaveBeenCalledTimes(1);
  expect(el.querySelector("[role=alert]")).toBeNull();
});

it("explains that another routine already has the check's name and offers no hour or Run now", async () => {
  mocked.client = { openLoops: { status: vi.fn(async () => state({ enabled: true, routineId: null, pausedReason: "name_taken" })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain('another active routine of this Mico is already called "Open loops"');
  expect((control("Evening time") as HTMLSelectElement).disabled).toBe(true);
  expect((button("Run now") as HTMLButtonElement).disabled).toBe(true);
  // Turning it off still works.
  expect((control(SWITCH) as HTMLButtonElement).disabled).toBe(false);
});
