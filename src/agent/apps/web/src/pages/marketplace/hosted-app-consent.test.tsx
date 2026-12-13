// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CapabilityConsent } from "./app-storage-bridge";
import { rememberedConsent, useHostedAppConsent } from "./hosted-app-consent";

// The macro is a compile-time transform in the app build; here it is rendered as its source text.
vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children?: ReactNode }) => <>{children}</>,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => parts.reduce((text, part, i) => text + part + (i < values.length ? String(values[i]) : ""), ""),
    i18n: { locale: "en" },
  }),
}));
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let current: CapabilityConsent;
function Harness() {
  const { consent, dialog } = useHostedAppConsent("site-a", "viewer", "Demo Studio");
  current = consent;
  return <>{dialog}</>;
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  window.localStorage.clear();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const dialogText = () => document.body.querySelector('[role="alertdialog"]')?.textContent ?? "";
const press = async (label: string) => {
  const button = [...document.body.querySelectorAll("button")].find((item) => item.textContent === label);
  await act(async () => button!.click());
};

it("asks once per app for video and remembers the answer on this device", async () => {
  await act(async () => root.render(<Harness />));
  let answer!: Promise<boolean>;
  await act(async () => {
    answer = current.ask("video");
  });
  expect(dialogText()).toContain("Let Demo Studio record demo videos with your Credits?");
  expect(dialogText()).toContain("This device remembers your answer.");
  await press("Allow");
  expect(await answer).toBe(true);
  expect(rememberedConsent("viewer", "site-a")).toEqual(["video"]);
  expect(current.remembered("video")).toBe(true);
});

it("shows the price card for every recording and never remembers it", async () => {
  await act(async () => root.render(<Harness />));
  const card = { maximumMicrounits: 520_000, seconds: 180, serviceFeeBasisPoints: 400 };
  for (const round of [1, 2]) {
    let answer!: Promise<boolean>;
    await act(async () => {
      answer = current.confirmRecording!(card);
    });
    expect(dialogText(), `round ${round}`).toContain("Record this demo with Demo Studio?");
    expect(dialogText()).toContain("Up to 0.52 Credits");
    expect(dialogText()).toContain("Includes the 4% Mycellios service fee");
    expect(dialogText()).not.toContain("This device remembers your answer.");
    await press("Create and use Credits");
    expect(await answer).toBe(true);
  }
  expect(rememberedConsent("viewer", "site-a")).toEqual([]);
  let declined!: Promise<boolean>;
  await act(async () => {
    declined = current.confirmRecording!(card);
  });
  await press("Not now");
  expect(await declined).toBe(false);
});

it("removes a price card when its signal aborts, answering no", async () => {
  await act(async () => root.render(<Harness />));
  const abort = new AbortController();
  let answer!: Promise<boolean>;
  await act(async () => {
    answer = current.confirmRecording!({ maximumMicrounits: 520_000, seconds: 180, serviceFeeBasisPoints: 400 }, abort.signal);
  });
  expect(dialogText()).toContain("Record this demo with Demo Studio?");
  await act(async () => abort.abort());
  expect(await answer).toBe(false);
  expect(dialogText()).toBe("");
});
