// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, MorningBriefState } from "@mycellios/contracts";
import type { RpcClient } from "../../lib/rpc";
const mocked = vi.hoisted(() => ({ client: {} as RpcClient }));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => mocked.client }));
vi.mock("../../lib/auth", () => ({ authClient: { $store: { notify: vi.fn() } } }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (value: boolean) => void }) => <button {...props} role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} />,
  OptionSelect: ({ options, value, onValueChange, ...props }: Record<string, unknown> & { options: { value: string; label: string }[]; value: string; onValueChange: (value: string) => void }) => <select {...props} value={value} onChange={event => onValueChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
vi.mock("../../components/SettingsRows", () => ({ SettingsGroup: ({ title, children }: { title?: ReactNode; children: ReactNode }) => <section>{title}{children}</section>, SettingsRow: ({ label, description, control }: { label: ReactNode; description: ReactNode; control: ReactNode }) => <div>{label}{description}{control}</div> }));
import { MorningBriefSettings } from "./MorningBriefSettings";
let root: Root, el: HTMLDivElement;
const bots = [{ id: "one", name: "Mico One", color: "green" }, { id: "two", name: "Mico Two", color: "purple" }] as Bot[];
const state = (patch: Partial<MorningBriefState> = {}): MorningBriefState => ({
  available: true, enabled: false, botId: null, hour: 8, days: "weekdays", timezone: "Europe/Madrid", pausedReason: null, nextRunAt: null, lastBriefAt: null, unreadable: false, ...patch,
});
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); el = document.createElement("div"); document.body.append(el); root = createRoot(el); });
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
async function render() { await act(async () => root.render(<MorningBriefSettings bots={bots} />)); }
const control = (label: string) => el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
async function choose(label: string, value: string) {
  const select = control(label) as HTMLSelectElement;
  await act(async () => { select.value = value; select.dispatchEvent(new Event("change", { bubbles: true })); });
}

it("keeps the choices on screen until the brief is turned on, then sends them together", async () => {
  const update = vi.fn(async (input: Record<string, unknown>) => state({ enabled: true, botId: String(input.botId), hour: Number(input.hour), days: input.days as "every_day" }));
  mocked.client = { morningBrief: { status: vi.fn(async () => state()), update } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Time zone: Europe/Madrid");
  await choose("Sent by", "two");
  await choose("Time", "9");
  await choose("Days", "every_day");
  expect(update).not.toHaveBeenCalled();
  await act(async () => control("Send a morning brief").click());
  expect(update).toHaveBeenCalledWith({ botId: "two", hour: 9, days: "every_day", enabled: true });
  expect(control("Send a morning brief").getAttribute("aria-checked")).toBe("true");
});

it("sends each change at once once the brief exists, including moving it to another Mico", async () => {
  let current = state({ enabled: true, botId: "one" });
  const update = vi.fn(async (input: Record<string, unknown>) => (current = { ...current, ...input } as MorningBriefState));
  mocked.client = { morningBrief: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
  await render();
  await choose("Time", "7");
  expect(update).toHaveBeenLastCalledWith({ hour: 7 });
  await choose("Sent by", "two");
  expect(update).toHaveBeenLastCalledWith({ botId: "two" });
  expect((control("Sent by") as HTMLSelectElement).value).toBe("two");
});

it("cannot be turned on without a time zone and says how to fix it", async () => {
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ timezone: null })), update: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Save your time zone in your profile");
  expect((control("Send a morning brief") as HTMLButtonElement).disabled).toBe(true);
});

it("explains a pause for inactivity and stays as it is", async () => {
  const update = vi.fn();
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ enabled: true, botId: "one", pausedReason: "inactive" })), update } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("It starts again after your next message.");
  expect(update).not.toHaveBeenCalled();
});

it("disables everything and says why while the server has it off", async () => {
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ available: false })), update: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("The morning brief is turned off on this server.");
  expect((control("Send a morning brief") as HTMLButtonElement).disabled).toBe(true);
  expect((control("Time") as HTMLSelectElement).disabled).toBe(true);
});

it("keeps the screen and shows an error when saving fails", async () => {
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ enabled: true, botId: "one" })), update: vi.fn(() => Promise.reject(new Error("x"))) } } as unknown as RpcClient;
  await render();
  await choose("Days", "every_day");
  expect(el.textContent).toContain("Could not save the morning brief. Try again.");
});

it("shows nothing for a client without the procedures", async () => {
  mocked.client = {} as RpcClient;
  await render();
  expect(el.textContent).toBe("");
});

it("hides itself, with the real client, when an older server answers NOT_FOUND (no lasting error)", async () => {
  // The real oRPC client always has `morningBrief`; an older server answers its unknown procedure 404.
  const fetch = vi.fn(async () => Response.json(
    { json: { defined: false, code: "NOT_FOUND", status: 404, message: "Not found" } },
    { status: 404 },
  ));
  vi.stubGlobal("fetch", fetch);
  try {
    const { createSpaceRpc } = await import("../../lib/rpc");
    mocked.client = createSpaceRpc("space-a");
    expect(typeof mocked.client.morningBrief.status).toBe("function");
    await render();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    expect(el.textContent).not.toContain("Could not load the morning brief.");
    expect(el.textContent).toBe("");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("can still be turned off (never on) while the server has it off", async () => {
  const update = vi.fn(async () => state({ available: false, enabled: false, botId: "one" }));
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ available: false, enabled: true, botId: "one" })), update } } as unknown as RpcClient;
  await render();
  const toggle = control("Send a morning brief") as HTMLButtonElement;
  expect(toggle.disabled).toBe(false);
  await act(async () => toggle.click());
  expect(update).toHaveBeenCalledWith({ enabled: false });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  // Off now, and the server still has it off: it cannot be turned back on.
  expect((control("Send a morning brief") as HTMLButtonElement).disabled).toBe(true);
  expect((control("Time") as HTMLSelectElement).disabled).toBe(true);
});

it("offers only Micos that answer with a model on the server, and says why when there is none", async () => {
  // Before: any Mico could send it, also one on a CLI engine, where the brief's output ceiling is not enforced.
  const mixed = [{ id: "cli", name: "Mico CLI", color: "green", agentEngine: "codex" }, { id: "pi", name: "Mico Pi", color: "purple", agentEngine: "pi" }, { id: "default", name: "Mico Default", color: "ink" }] as Bot[];
  const update = vi.fn(async (input: Record<string, unknown>) => state({ enabled: true, botId: String(input.botId) }));
  mocked.client = { morningBrief: { status: vi.fn(async () => state()), update } } as unknown as RpcClient;
  await act(async () => root.render(<MorningBriefSettings bots={mixed} />));
  expect([...(control("Sent by") as HTMLSelectElement).options].map((option) => option.value)).toEqual(["pi", "default"]);
  await act(async () => control("Send a morning brief").click());
  expect(update).toHaveBeenCalledWith(expect.objectContaining({ botId: "pi", enabled: true }));

  // With only CLI Micos there is nobody to send it: it cannot be turned on, and the screen says why.
  mocked.client = { morningBrief: { status: vi.fn(async () => state()), update: vi.fn() } } as unknown as RpcClient;
  await act(async () => root.unmount());
  root = createRoot(el);
  await act(async () => root.render(<MorningBriefSettings bots={[mixed[0]!]} />));
  expect(el.textContent).toContain("The morning brief needs a Mico that answers with a model on the server");
  expect((control("Send a morning brief") as HTMLButtonElement).disabled).toBe(true);
});

it("explains a brief paused because its Mico moved to a CLI engine, and can still turn it off", async () => {
  const mixed = [{ id: "cli", name: "Mico CLI", color: "green", agentEngine: "codex" }, { id: "pi", name: "Mico Pi", color: "purple", agentEngine: "pi" }] as Bot[];
  let current = state({ enabled: true, botId: "cli", pausedReason: "engine" });
  const update = vi.fn(async (input: Record<string, unknown>) => (current = { ...current, ...input, pausedReason: null } as MorningBriefState));
  mocked.client = { morningBrief: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
  await act(async () => root.render(<MorningBriefSettings bots={mixed} />));
  expect(el.textContent).toContain("Paused: this Mico now answers with a CLI on a computer.");
  // The current sender stays listed so the move to a server Mico is one choice.
  expect([...(control("Sent by") as HTMLSelectElement).options].map((option) => option.value)).toEqual(["cli", "pi"]);
  await choose("Sent by", "pi");
  expect(update).toHaveBeenLastCalledWith({ botId: "pi" });
  await act(async () => control("Send a morning brief").click());
  expect(update).toHaveBeenLastCalledWith({ enabled: false });
});

it("locks the time and days while the sending Mico answers with a CLI, and says how to change them", async () => {
  // Before: the time and days stayed editable and the server refused the change for its engine.
  const mixed = [{ id: "cli", name: "Mico CLI", color: "green", agentEngine: "codex" }, { id: "pi", name: "Mico Pi", color: "purple", agentEngine: "pi" }] as Bot[];
  for (const current of [state({ enabled: true, botId: "cli", pausedReason: "engine" }), state({ enabled: false, botId: "cli" })]) {
    const update = vi.fn(async () => current);
    mocked.client = { morningBrief: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
    await act(async () => root.render(<MorningBriefSettings bots={mixed} />));
    expect((control("Time") as HTMLSelectElement).disabled).toBe(true);
    expect((control("Days") as HTMLSelectElement).disabled).toBe(true);
    expect(el.textContent).toContain("Pick a Mico that answers with a model on the server to change the time or days.");
    // Moving the brief to a Mico on the server stays possible.
    expect((control("Sent by") as HTMLSelectElement).disabled).toBe(false);
    await act(async () => root.unmount());
    root = createRoot(el);
  }
  // On a Mico on the server they stay open, without the hint.
  mocked.client = { morningBrief: { status: vi.fn(async () => state({ enabled: true, botId: "pi" })), update: vi.fn() } } as unknown as RpcClient;
  await act(async () => root.render(<MorningBriefSettings bots={mixed} />));
  expect((control("Time") as HTMLSelectElement).disabled).toBe(false);
  expect(el.textContent).not.toContain("to change the time or days");
});

it("does not repeat the alert zone unless the morning brief follows another clock", async () => {
  mocked.client = {
    morningBrief: { status: async () => state({ timezone: "Europe/Madrid" }) },
  } as unknown as RpcClient;
  await act(async () =>
    root.render(<MorningBriefSettings bots={bots} compact alertZone="Europe/Madrid" />),
  );
  expect(el.textContent).not.toContain("Time zone: Europe/Madrid");
  await act(async () =>
    root.render(<MorningBriefSettings bots={bots} compact alertZone="America/Mexico_City" />),
  );
  expect(el.textContent).toContain("Time zone: Europe/Madrid");
});
