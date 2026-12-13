// @vitest-environment jsdom
import type { ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AndroidAppLockSettings } from "./AndroidAppLockSettings";

const bridge = vi.hoisted(() => ({ android: vi.fn(), request: vi.fn() }));
vi.mock("../../lib/android-host", () => ({ isAndroidHost: bridge.android, androidHostRequest: bridge.request }));
vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({ t: (strings: TemplateStringsArray) => strings.join("") }),
}));
vi.mock("../../components/SettingsRows", () => ({
  SettingsRow: ({ label, description, control }: Record<string, ReactNode>) => <div>{label}{description}{control}</div>,
}));
vi.mock("@mycellios/ui-web", () => ({
  Label: ({ htmlFor, children }: { htmlFor: string; children: ReactNode }) => <label htmlFor={htmlFor}>{children}</label>,
  Switch: ({ id, checked, disabled, onCheckedChange }: {
    id: string; checked: boolean; disabled: boolean; onCheckedChange: (value: boolean) => void;
  }) => <button id={id} role="switch" aria-checked={checked} disabled={disabled} onClick={() => onCheckedChange(!checked)} />,
}));

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  bridge.android.mockReset().mockReturnValue(true);
  bridge.request.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});
const status = (enabled: boolean, available = true, confirmed = true) => JSON.stringify({ enabled, available, confirmed });
const render = () => act(async () => root.render(<AndroidAppLockSettings />));
const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"]');

it("shows the control only when the native host reports the capability", async () => {
  bridge.android.mockReturnValue(false);
  await render();
  expect(bridge.request).not.toHaveBeenCalled();
  expect(toggle()).toBeNull();
});

it("keeps the switch off until Android confirms the change", async () => {
  bridge.request.mockResolvedValueOnce(status(false)).mockResolvedValueOnce(status(false, true, false))
    .mockResolvedValueOnce(status(true));
  await render();
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle()?.click());
  expect(bridge.request).toHaveBeenLastCalledWith("app-lock-set", { enabled: 1 }, "app-lock-result", 90_000);
  expect(toggle()?.getAttribute("aria-checked")).toBe("false");
  expect(container.querySelector('[role="status"]')?.textContent).toContain("not changed");
  await act(async () => toggle()?.click());
  expect(toggle()?.getAttribute("aria-checked")).toBe("true");
  expect(container.querySelector('[role="status"]')).toBeNull();
});

it("explains when the phone has no configured screen lock", async () => {
  bridge.request.mockResolvedValueOnce(status(false, false));
  await render();
  expect(toggle()?.disabled).toBe(true);
  expect(container.textContent).toContain("Set a screen lock in Android Settings");
});
