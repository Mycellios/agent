// @vitest-environment jsdom

import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@mycellios/ui-web", () => ({
  Checkbox: ({
    checked,
    onCheckedChange,
    ...props
  }: { checked: boolean; onCheckedChange: (checked: boolean) => void } & ComponentProps<"input">) => (
    <input type="checkbox" checked={checked} onChange={(event) => onCheckedChange(event.target.checked)} {...props} />
  ),
}));
vi.mock("../../components/ProviderLogo", () => ({
  ProviderLogo: ({ providerId }: { providerId: string }) => <span data-provider={providerId} />,
}));

import { FirstRunPreferences } from "./FirstRunPreferences";

const host = document.createElement("div");
let root: Root;

beforeEach(() => {
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  localStorage.clear();
});

it("keeps terms, privacy and optional analytics independent of provider setup", () => {
  act(() => root.render(<FirstRunPreferences />));
  expect([...host.querySelectorAll("a")].map(link => link.href))
    .toEqual(["https://www.mycellios.com/terms", "https://www.mycellios.com/privacy"]);
  const box = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  expect(box.checked).toBe(false);
  act(() => box.click());
  expect(box.checked).toBe(true);
});
