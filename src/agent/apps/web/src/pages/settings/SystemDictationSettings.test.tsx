// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (s: TemplateStringsArray, ...v: unknown[]) =>
      s.reduce((out, part, i) => out + part + (v[i] ?? ""), ""),
  }),
}));
const native = vi.hoisted(() => ({ bridge: undefined as any }));
vi.mock("../../lib/desktop", () => ({ desktopBridge: () => native.bridge }));

import { pressedShortcut } from "../../lib/system-dictation-shortcut";
import { SystemDictationSettings } from "./SystemDictationSettings";

let cleanup: (() => Promise<void>) | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});
afterEach(async () => {
  await cleanup?.();
  cleanup = undefined;
  vi.unstubAllGlobals();
});
async function mount(state: object) {
  let current = {
    enabled: true,
    shortcut: "Control+Alt+D",
    status: "ready",
    hold: true,
    inserts: true,
    ...state,
  };
  const systemDictation = {
    state: vi.fn(async () => current),
    capture: vi.fn(async () => undefined),
    update: vi.fn(async (patch: object) => (current = { ...current, ...patch })),
  };
  native.bridge = { platform: "win32", systemDictation };
  const div = document.createElement("div");
  document.body.append(div);
  const root = createRoot(div);
  cleanup = async () => {
    await act(async () => root.unmount());
    div.remove();
  };
  await act(async () => root.render(<SystemDictationSettings model={<p>Download the model</p>} />));
  return { div, systemDictation };
}
const press = (target: Element, init: KeyboardEventInit) =>
  act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
    );
  });

it("records another shortcut with the current one released, ignoring plain typing", async () => {
  const { div, systemDictation } = await mount({});
  const button = div.querySelector<HTMLButtonElement>('button[aria-label^="Change shortcut"]')!;
  expect(button.textContent).toBe("CtrlAltD");
  await act(async () => button.click());
  expect(systemDictation.capture).toHaveBeenCalledWith(true);
  await press(button, { code: "KeyA", key: "a" });
  expect(systemDictation.update).not.toHaveBeenCalled();
  await press(button, { code: "F9", key: "F9" });
  expect(systemDictation.update).toHaveBeenCalledWith({ shortcut: "F9" });
  expect(button.textContent).toBe("F9");
});

it("Escape leaves the shortcut as it was", async () => {
  const { div, systemDictation } = await mount({});
  const button = div.querySelector<HTMLButtonElement>('button[aria-label^="Change shortcut"]')!;
  await act(async () => button.click());
  await press(button, { code: "Escape", key: "Escape" });
  expect(systemDictation.capture).toHaveBeenLastCalledWith(false);
  expect(systemDictation.update).not.toHaveBeenCalled();
});

it("shows only the switch while off, and what is missing while on", async () => {
  const off = await mount({ enabled: false, status: "off" });
  expect(off.div.textContent).not.toMatch(/Shortcut|Download the model/);
  await cleanup!();
  const taken = await mount({ status: "taken" });
  expect(taken.div.textContent).toContain("Another app uses this shortcut");
  expect(taken.div.textContent).toContain("Download the model");
  await cleanup!();
  expect((await mount({ status: "permission", inserts: false })).div.textContent).toContain(
    "Accessibility",
  );
});

it("reads physical keys, so another keyboard layout keeps the same shortcut", () => {
  const keys = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
  expect(pressedShortcut({ ...keys, code: "KeyD", ctrlKey: true, altKey: true }, "win32")).toBe(
    "Control+Alt+D",
  );
  expect(pressedShortcut({ ...keys, code: "Space", metaKey: true }, "darwin")).toBe(
    "Command+Space",
  );
  expect(pressedShortcut({ ...keys, code: "ControlLeft", ctrlKey: true }, "win32")).toBeNull();
  expect(pressedShortcut({ ...keys, code: "KeyC", ctrlKey: true }, "win32")).toBeNull();
});
