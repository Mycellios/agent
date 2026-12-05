// @vitest-environment jsdom
import type { DesktopBehaviorSettings } from "@mycellios/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

const { tag, bridge } = vi.hoisted(() => ({
  tag: (strings: TemplateStringsArray, ...values: unknown[]) =>
    strings.reduce((text, part, index) => text + part + (index < values.length ? String(values[index]) : ""), ""),
  bridge: { current: undefined as undefined | { settings?: { state: () => Promise<DesktopBehaviorSettings>; update: (patch: unknown) => Promise<DesktopBehaviorSettings> } } },
}));
vi.mock("@lingui/react/macro", () => ({ useLingui: () => ({ t: tag }) }));
vi.mock("../lib/desktop", () => ({ desktopBridge: () => bridge.current }));
import { KeepAwakeGroup, KeepAwakeOffer } from "./KeepAwake";

const settings = (patch: Partial<DesktopBehaviorSettings> = {}): DesktopBehaviorSettings => ({
  launchAtLogin: null, keepRunningInBackground: false, keepRemoteSessions: false, keepAwake: false,
  keepAwakeOnBattery: false, externalLinkTarget: "system", ...patch,
});

afterEach(() => { document.body.innerHTML = ""; bridge.current = undefined; });

async function render(node: React.ReactNode) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div"); document.body.append(el); const root = createRoot(el);
  await act(async () => root.render(node));
  return { el, root };
}

it("offers keeping the PC awake in a routine and hides once it is on", async () => {
  let saved = settings();
  const update = vi.fn(async (patch: unknown) => (saved = { ...saved, ...(patch as object) }));
  bridge.current = { settings: { state: async () => saved, update } };
  const { el, root } = await render(<KeepAwakeOffer />);
  try {
    expect(el.querySelector("[data-testid=keep-awake-offer]")).not.toBeNull();
    await act(async () => el.querySelector<HTMLButtonElement>("[role=switch]")!.click());
    expect(update).toHaveBeenCalledWith({ keepAwake: true });
    expect(el.querySelector("[data-testid=keep-awake-offer]")).toBeNull();
  } finally { await act(async () => root.unmount()); }
});

it("shows nothing on the web or on a computer that cannot stay awake", async () => {
  const web = await render(<><KeepAwakeOffer /><KeepAwakeGroup /></>);
  expect(web.el.textContent).toBe("");
  await act(async () => web.root.unmount());
  bridge.current = { settings: { state: async () => settings({ keepAwake: null }), update: vi.fn() } };
  const linux = await render(<><KeepAwakeOffer /><KeepAwakeGroup /></>);
  expect(linux.el.textContent).toBe("");
  await act(async () => linux.root.unmount());
});

it("keeps the battery switch off limits until the PC stays awake", async () => {
  bridge.current = { settings: { state: async () => settings({ keepAwake: false }), update: vi.fn() } };
  const { el, root } = await render(<KeepAwakeGroup />);
  try {
    const switches = [...el.querySelectorAll<HTMLElement>("[role=switch]")];
    expect(switches).toHaveLength(2);
    expect(switches[0]!.hasAttribute("data-disabled")).toBe(false);
    expect(switches[1]!.hasAttribute("data-disabled")).toBe(true);
  } finally { await act(async () => root.unmount()); }
});

it("offers waking for routines only where Desktop reports wake timers", async () => {
  let saved = settings({ wakeForRoutines: false });
  const update = vi.fn(async (patch: unknown) => (saved = { ...saved, ...(patch as object) }));
  bridge.current = { settings: { state: async () => saved, update } };
  const { el, root } = await render(<KeepAwakeGroup />);
  try {
    const switches = [...el.querySelectorAll<HTMLElement>("[role=switch]")];
    expect(switches).toHaveLength(3);
    await act(async () => switches[2]!.click());
    expect(update).toHaveBeenCalledWith({ wakeForRoutines: true });
  } finally { await act(async () => root.unmount()); }
  bridge.current = { settings: { state: async () => settings({ wakeForRoutines: null }), update: vi.fn() } };
  const mac = await render(<KeepAwakeGroup />);
  expect(mac.el.querySelectorAll("[role=switch]")).toHaveLength(2);
  await act(async () => mac.root.unmount());
});
