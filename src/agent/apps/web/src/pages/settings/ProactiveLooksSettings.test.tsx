// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Bot, ProactiveLookState } from "@mycellios/contracts";
import type { RpcClient } from "../../lib/rpc";
const mocked = vi.hoisted(() => ({ client: {} as RpcClient }));
vi.mock("../../lib/space-rpc", () => ({ useSpaceRpc: () => mocked.client }));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: (strings: TemplateStringsArray, ...values: unknown[]) => strings.reduce((out, text, i) => out + text + (values[i] ?? ""), "") }) }));
vi.mock("@mycellios/ui-web", () => ({
  Button: ({ children, variant: _, size: __, ...props }: Record<string, unknown> & { children: ReactNode }) => <button {...props}>{children}</button>,
  Disclosure: ({ summary, children }: { summary: ReactNode; children: ReactNode }) => <details><summary>{summary}</summary>{children}</details>,
  Textarea: (props: Record<string, unknown>) => <textarea {...props} />,
  Input: (props: Record<string, unknown>) => <input {...props} />,
  Switch: ({ checked, onCheckedChange, ...props }: Record<string, unknown> & { checked: boolean; onCheckedChange: (value: boolean) => void }) => <button {...props} role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} />,
  OptionSelect: ({ options, value, onValueChange, ...props }: Record<string, unknown> & { options: { value: string; label: string }[]; value: string; onValueChange: (value: string) => void }) => <select {...props} value={value} onChange={event => onValueChange(event.target.value)}>{options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select>,
}));
vi.mock("../../components/SettingsRows", () => ({ SettingsGroup: ({ title, children }: { title?: ReactNode; children: ReactNode }) => <section>{title}{children}</section>, SettingsRow: ({ label, description, control, help }: { label: ReactNode; description: ReactNode; control: ReactNode; help?: { description: string } }) => <div>{label}{description}{help?.description}{control}</div> }));
import { MicoChecks } from "./MicoChecks";
import { ProactiveLooksSettings } from "./ProactiveLooksSettings";
let root: Root, el: HTMLDivElement;
const bots = [{ id: "one", name: "Mico One", color: "green" }, { id: "two", name: "Mico Two", color: "purple" }] as Bot[];
const state = (patch: Partial<ProactiveLookState> = {}): ProactiveLookState => ({
  available: true, enabled: false, every: "daily", focus: "", pausedReason: null, looksToday: 3, dailyLimit: 24, routineId: null, nextRunAt: null, unreadable: false, ...patch,
});
beforeEach(() => { Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true }); el = document.createElement("div"); document.body.append(el); root = createRoot(el); });
afterEach(async () => { await act(async () => root.unmount()); el.remove(); });
async function render() { await act(async () => root.render(<ProactiveLooksSettings bots={bots} />)); }
const control = (label: string) => el.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;
const button = (text: string) => [...el.querySelectorAll("button")].find(item => item.textContent === text)!;

it("turns the look on for the chosen Mico and shows the daily use", async () => {
  let current = state();
  const update = vi.fn(async (input: { botId: string; enabled?: boolean }) => (current = { ...current, enabled: Boolean(input.enabled), routineId: "r1" }));
  mocked.client = { proactive: { status: vi.fn(async () => current), update, runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("3 of 24 looks used in the last 24 hours");
  expect(control("Look on its own").getAttribute("aria-checked")).toBe("false");
  await act(async () => control("Look on its own").click());
  expect(update).toHaveBeenCalledWith({ botId: "one", enabled: true });
  expect(control("Look on its own").getAttribute("aria-checked")).toBe("true");
});

it("switches Mico, changes the frequency and saves the focus only when edited", async () => {
  const status = vi.fn(async ({ botId }: { botId: string }) => state({ focus: botId === "two" ? "my inbox" : "", routineId: "r" }));
  const update = vi.fn(async (input: { focus?: string; every?: string }) => state({ focus: input.focus ?? "", every: (input.every as "hourly") ?? "daily", routineId: "r" }));
  mocked.client = { proactive: { status, update, runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  const pick = control("Choose a Mico") as HTMLSelectElement;
  await act(async () => { pick.value = "two"; pick.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(status).toHaveBeenLastCalledWith({ botId: "two" });
  expect((control("What to watch (optional)") as HTMLTextAreaElement).value).toBe("my inbox");
  expect(button("Save")).toBeUndefined();
  const every = control("How often") as HTMLSelectElement;
  await act(async () => { every.value = "hourly"; every.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(update).toHaveBeenLastCalledWith({ botId: "two", every: "hourly" });
  const input = control("What to watch (optional)") as HTMLTextAreaElement;
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(input, "customers");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Save").disabled).toBe(false);
  await act(async () => button("Save").click());
  expect(update).toHaveBeenLastCalledWith({ botId: "two", focus: "customers" });
});

it("runs a look now through its own procedure", async () => {
  const runNow = vi.fn(async () => ({ runId: "run1" }));
  mocked.client = { proactive: { status: vi.fn(async () => state({ enabled: true, routineId: "r1" })), update: vi.fn(), runNow } } as unknown as RpcClient;
  await render();
  await act(async () => button("Run now").click());
  expect(runNow).toHaveBeenCalledWith(expect.objectContaining({ botId: "one" }));
  expect(el.textContent).toContain("Look started");
});

it("disables everything and says why while the operator has looks off", async () => {
  mocked.client = { proactive: { status: vi.fn(async () => state({ available: false, enabled: false, routineId: "r1" })), update: vi.fn(), runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Proactive looks are turned off on this server.");
  expect((control("Look on its own") as HTMLButtonElement).disabled).toBe(true);
  expect((control("How often") as HTMLSelectElement).disabled).toBe(true);
  expect(button("Run now").disabled).toBe(true);
});

it("explains a pause and leaves turning it back on to the person", async () => {
  const update = vi.fn();
  mocked.client = { proactive: { status: vi.fn(async () => state({ pausedReason: "unanswered", routineId: "r1" })), update, runNow: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(el.textContent).toContain("Paused: the last two messages got no answer");
  expect(control("Look on its own").getAttribute("aria-checked")).toBe("false");
  expect(update).not.toHaveBeenCalled();
});

it("shows nothing for an older server without the procedures", async () => {
  mocked.client = {} as RpcClient;
  await render();
  expect(el.textContent).toBe("");
});


it("requires explicit source selection and saves the filter separately", async () => {
  let current = state({ enabled: true, routineId: "r", eventSources: [], recentEvents: [
    { at: "2026-12-20T10:00:00Z", source: "calendar", outcome: "baseline" },
  ] });
  const update = vi.fn(async (patch: Partial<ProactiveLookState>) => (current = { ...current, ...patch }));
  mocked.client = { proactive: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
  await render();
  expect(update).not.toHaveBeenCalled();
  expect(control("Gmail").getAttribute("aria-checked")).toBe("false");
  expect(control("Outlook · Mail")).toBeNull();
  const activity = el.querySelectorAll("details")[1];
  expect(activity?.open).toBe(false);
  expect(activity?.textContent).toContain("Starting point recorded");
  await act(async () => control("Gmail").click());
  expect(update).toHaveBeenLastCalledWith({ botId: "one", eventSources: ["gmail"] });
  const filter = el.querySelector<HTMLInputElement>("input[maxlength='200']")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(filter, "invoice");
    filter.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save filter").click());
  expect(update).toHaveBeenLastCalledWith({ botId: "one", eventFilter: "invoice" });
});

it("keeps event sources unavailable on older servers and paused until looks resume", async () => {
  mocked.client = { proactive: { status: vi.fn(async () => state()), update: vi.fn() } } as unknown as RpcClient;
  await render();
  expect(control("Gmail")).toBeNull();
  expect(control("JMail")).toBeNull();
  expect(control("JChat")).toBeNull();
  const update = vi.fn();
  mocked.client = { proactive: { status: vi.fn(async () => state({ eventSources: ["calendar"], pausedReason: "inactive" })), update } } as unknown as RpcClient;
  await render();
  expect((control("Google Calendar") as HTMLButtonElement).disabled).toBe(true);
  expect(el.textContent).toContain("Event checks are paused");
  expect(update).not.toHaveBeenCalled();
});

it("shows the next run and keeps edits after failures without running a stale focus", async () => {
  const current = state({
    enabled: true,
    routineId: "r",
    nextRunAt: "2027-01-01T09:00Z",
    timezone: "Asia/Tokyo",
    eventSources: ["gmail"],
  });
  const update = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ ...current, focus: "Bookings" });
  const dirty = vi.fn();
  mocked.client = { proactive: { status: async () => current, update } } as unknown as RpcClient;
  await act(async () => root.render(<ProactiveLooksSettings bots={bots} onDirtyChange={dirty} />));
  expect(el.textContent).toContain("Next check ·");
  const inTokyo = new Intl.DateTimeFormat(undefined, {
    timeZone: "Asia/Tokyo",
    dateStyle: "medium",
    timeStyle: "short",
  });
  expect(el.textContent).toContain(inTokyo.format(new Date("2027-01-01T09:00Z")));
  const input = control("What to watch (optional)") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "Bookings",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(button("Run now").disabled).toBe(true);
  await act(async () => button("Save").click());
  expect(input.value).toBe("Bookings");
  expect(el.querySelector('[role="alert"]')).toBeTruthy();
  await act(async () => button("Save").click());
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(button("Run now").disabled).toBe(false);
});

it("offers the advertised Outlook sources, allows four together and routes reconnection to Outlook", async () => {
  let current = state({
    enabled: true,
    routineId: "r",
    eventSources: ["gmail", "outlook_mail"],
    supportedEventSources: ["gmail", "calendar", "outlook_mail", "outlook_calendar"],
    recentEvents: [{ at: "2026-12-20T10:00:00Z", source: "outlook_mail", outcome: "unavailable" }],
  });
  const update = vi.fn(
    async (patch: Partial<ProactiveLookState>) => (current = { ...current, ...patch }),
  );
  const onConnect = vi.fn();
  mocked.client = { proactive: { status: async () => current, update } } as unknown as RpcClient;
  await act(async () => root.render(<ProactiveLooksSettings bots={bots} onConnect={onConnect} />));
  expect(el.querySelector("summary")?.textContent).toContain("Source unavailable");
  expect((control("Outlook · Calendar") as HTMLButtonElement).disabled).toBe(false);
  await act(async () => button("Connect").click());
  expect(onConnect).toHaveBeenCalledWith("outlook");
  expect(update).not.toHaveBeenCalled();
  await act(async () => control("Outlook · Calendar").click());
  await act(async () => control("Google Calendar").click());
  expect(update).toHaveBeenLastCalledWith({
    botId: "one",
    eventSources: expect.arrayContaining(["gmail", "calendar", "outlook_mail", "outlook_calendar"]),
  });
});

it("shows Jarvis choices only for the selected Mico with a connection or a saved source", async () => {
  const status = vi.fn(async ({ botId }: { botId: string }) => botId === "one"
    ? state({ enabled: true, eventSources: [], jarvisName: "My Jarvis", jarvisAvailable: ["jmail", "jchat"] })
    : state({ enabled: true, eventSources: [], jarvisSources: [], jarvisAvailable: [] }));
  const update = vi.fn();
  mocked.client = { proactive: { status, update } } as unknown as RpcClient;
  await render();
  expect(el.querySelector("fieldset legend")?.textContent).toContain("My Jarvis");
  for (const source of ["JMail", "JChat"]) {
    expect(control(source).getAttribute("aria-checked")).toBe("false");
    expect((control(source) as HTMLButtonElement).disabled).toBe(false);
  }
  const pick = control("Choose a Mico") as HTMLSelectElement;
  await act(async () => { pick.value = "two"; pick.dispatchEvent(new Event("change", { bubbles: true })); });
  expect(status).toHaveBeenLastCalledWith({ botId: "two" });
  expect(control("JMail")).toBeNull();
  expect(control("JChat")).toBeNull();
  expect(control("Gmail")).not.toBeNull();
  expect(update).not.toHaveBeenCalled();
});

it("keeps confirmed Jarvis choices while saving and allows retrying a failed save", async () => {
  const current = state({
    enabled: true, routineId: "r", eventSources: ["gmail"], jarvisName: "Jarvis", jarvisSources: ["jchat"], jarvisAvailable: ["jmail", "jchat"],
    recentEvents: [
      { at: "2026-12-20T10:00:00Z", source: "jmail", outcome: "changed" },
      { at: "2026-12-20T10:00:00Z", source: "jchat", outcome: "unchanged" },
    ],
  });
  let rejectSave!: (reason: Error) => void;
  const update = vi.fn()
    .mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }))
    .mockResolvedValueOnce({ ...current, jarvisSources: ["jchat", "jmail"] });
  mocked.client = { proactive: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
  await render();
  await act(async () => control("JMail").click());
  expect(update).toHaveBeenCalledWith({ botId: "one", jarvisSources: ["jchat", "jmail"] });
  expect((control("Choose a Mico") as HTMLSelectElement).disabled).toBe(true);
  expect((control("JChat") as HTMLButtonElement).disabled).toBe(true);
  expect(control("JMail").getAttribute("aria-checked")).toBe("false");
  await act(async () => rejectSave(new Error("offline")));
  expect(el.querySelector('[role="alert"]')?.textContent).toContain("Could not save");
  expect(control("JMail").getAttribute("aria-checked")).toBe("false");
  await act(async () => control("JMail").click());
  expect(control("JMail").getAttribute("aria-checked")).toBe("true");
  expect(control("JChat").getAttribute("aria-checked")).toBe("true");
  expect(control("Gmail").getAttribute("aria-checked")).toBe("true");
  expect(el.querySelector('[role="alert"]')).toBeNull();
  expect(el.querySelectorAll("details")[1]?.textContent).toContain("JMail · Change detected");
  expect(el.querySelectorAll("details")[1]?.textContent).toContain("JChat · No change");
});

it("allows removing a revoked selection while blocking additions and respecting pauses", async () => {
  const current = state({ enabled: true, eventSources: [], jarvisSources: ["jchat"], jarvisAvailable: [] });
  const update = vi.fn(async () => ({ ...current, jarvisSources: [] }));
  mocked.client = { proactive: { status: vi.fn(async () => ({ ...current, pausedReason: "inactive" })), update } } as unknown as RpcClient;
  await render();
  expect((control("JChat") as HTMLButtonElement).disabled).toBe(true);
  expect(control("JChat").getAttribute("aria-checked")).toBe("true");
  mocked.client = { proactive: { status: vi.fn(async () => current), update } } as unknown as RpcClient;
  await render();
  expect((control("JMail") as HTMLButtonElement).disabled).toBe(true);
  const descriptionId = control("JChat").getAttribute("aria-describedby")!;
  expect(document.getElementById(descriptionId)?.textContent).toBe("Check read access in Jarvis.");
  expect((control("JChat") as HTMLButtonElement).disabled).toBe(false);
  await act(async () => control("JChat").click());
  expect(update).toHaveBeenCalledExactlyOnceWith({ botId: "one", jarvisSources: [] });
  expect(control("JChat")).toBeNull();
});


it("keeps connected accounts while granting Jarvis read access in Connections", async () => {
  const current = state({
    eventSources: [],
    eventsOnly: true,
    jarvisName: "My Jarvis",
    jarvisAvailable: ["jmail", "jchat"],
    accountOptions: [{ source: "gmail", accountId: "personal", label: "Personal", checked: false, available: true }],
  });
  const update = vi.fn(async () => ({ ...current, enabled: true, routineId: "r", jarvisSources: ["jmail"] }));
  const status = vi.fn(async () => current);
  mocked.client = { proactive: { status, update } } as unknown as RpcClient;
  await act(async () => root.render(<MicoChecks bots={bots} chosen="one" onChoose={vi.fn()}
    disabled={false} onRefresh={vi.fn()} onBusyChange={vi.fn()} />));
  expect(status).toHaveBeenCalledWith({ botId: "one", includeAccounts: true });
  expect(update).not.toHaveBeenCalled();
  expect(control("Gmail · Personal").getAttribute("aria-checked")).toBe("false");
  await act(async () => control("JMail").click());
  expect(update).toHaveBeenCalledExactlyOnceWith({ botId: "one", jarvisSources: ["jmail"], includeAccounts: true });
  expect(control("JMail").getAttribute("aria-checked")).toBe("true");
  expect(control("Gmail · Personal").getAttribute("aria-checked")).toBe("false");
});
