// @vitest-environment jsdom

import type { AppLaunch, AppManifest } from "@mycellios/contracts";
import type { ReactNode } from "react";
import { act } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@lingui/react/macro", () => ({
  Trans: ({ children }: { children: ReactNode }) => children,
  useLingui: () => ({
    t: (parts: TemplateStringsArray, ...values: unknown[]) => String.raw(parts, ...values),
    i18n: { locale: "en" },
  }),
}));

import { AppLaunchCard, type LaunchOutcome, type LaunchQuote } from "./AppLaunchCard";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const inputs: AppManifest["inputs"] = [
  { id: "topic", label: "What is the video about?", required: true, type: "text", maxLength: 200 },
  { id: "style", label: "Style", required: true, type: "choice", options: ["2D", "3D", "Cartoon"] },
  { id: "seconds", label: "Length", required: true, type: "number", min: 5, max: 60 },
  { id: "loud", label: "Loud music", required: false, type: "boolean" },
];
const launch: AppLaunch = {
  version: "1", summary: "Make a short video in a style you pick.", primary: "topic",
  sections: [
    { id: "look", label: "Style", collapsed: false, fields: ["style"] },
    { id: "more", label: "More settings", collapsed: true, fields: ["seconds", "loud"] },
  ],
  presentation: {
    style: { auto: true, default: { auto: true }, options: { "2D": { description: "Flat drawing", thumbnail: "t-2d" } } },
    seconds: { default: 30, unit: "s", step: 5 },
  },
  quote: { step: "render", inputs: ["style", "seconds"] },
  submit: { label: "Create video", step: "script" },
};

type Props = Partial<Parameters<typeof AppLaunchCard>[0]>;
async function show(props: Props = {}) {
  const spies = { onQuoteRequest: vi.fn(), onLaunch: vi.fn().mockResolvedValue(undefined), onDismiss: vi.fn().mockResolvedValue(undefined) };
  const render = async (next: Props = {}) =>
    act(async () =>
      root.render(
        <AppLaunchCard
          appName="Video studio"
          launch={launch}
          inputs={inputs}
          thumbnails={{ "t-2d": "data:image/png;base64,AAAA" }}
          quote={{ state: "ready", maximumMicrounits: 520_000 } as LaunchQuote}
          availableMicrounits={5_000_000}
          canLaunch
          {...spies}
          {...props}
          {...next}
        />,
      ),
    );
  await render();
  return { ...spies, render };
}
const q = (testId: string) => container.querySelector(`[data-testid="${testId}"]`) as HTMLElement | null;
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
async function type(element: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("draws the declared card: main field, sections, Automatic preselected, thumbnail and one action", async () => {
  await show();
  expect(container.textContent).toContain("Video studio");
  expect(container.textContent).toContain("Make a short video in a style you pick.");
  expect(container.querySelector("textarea")).not.toBeNull();
  expect(q("launch-option-style-auto")?.getAttribute("data-pressed")).not.toBeNull();
  expect(q("launch-option-style-2D")?.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,AAAA");
  expect(container.textContent).toContain("Flat drawing");
  expect(q("launch-section-more")).not.toBeNull();
  expect(button("Create video")).toBeDefined();
});

it("keeps the action off until every required field has a value, then allows exactly that launch", async () => {
  const { onLaunch } = await show();
  expect(button("Create video")!.disabled).toBe(true);
  expect(q("app-launch-price")!.textContent).toContain("Complete the required fields");
  await type(container.querySelector("textarea")!, "The lighthouse");
  expect(button("Create video")!.disabled).toBe(false);
  await act(async () => button("Create video")!.click());
  expect(onLaunch).toHaveBeenCalledWith({ topic: "The lighthouse", style: { auto: true }, seconds: 30, loud: false }, 520_000);
});

it("asks for a price at the start and again only when an input that feeds it changes", async () => {
  const { onQuoteRequest } = await show({ suggestions: { topic: "The lighthouse" } });
  expect(onQuoteRequest).toHaveBeenCalledTimes(1);
  await type(container.querySelector("textarea")!, "The lighthouse, at night");
  expect(onQuoteRequest).toHaveBeenCalledTimes(1);
  await act(async () => q("launch-option-style-3D")!.click());
  expect(onQuoteRequest).toHaveBeenCalledTimes(2);
  expect(onQuoteRequest).toHaveBeenLastCalledWith(expect.objectContaining({ style: "3D" }));
});

it("does not clear a required choice when the selected tile is pressed again", async () => {
  const { onLaunch } = await show({ suggestions: { topic: "x", style: "3D" } });
  await act(async () => q("launch-option-style-3D")!.click());
  await act(async () => button("Create video")!.click());
  expect(onLaunch).toHaveBeenCalledWith(expect.objectContaining({ style: "3D" }), 520_000);
});

it("shows the price states and never offers a launch without a ready price", async () => {
  const { render } = await show({ suggestions: { topic: "x" }, quote: { state: "checking" } });
  expect(q("app-launch-price")!.textContent).toContain("Checking the price");
  expect(button("Create video")!.disabled).toBe(true);
  await render({ quote: { state: "unavailable" } });
  expect(q("app-launch-price")!.textContent).toContain("Price unavailable");
  expect(button("Create video")!.disabled).toBe(true);
  expect(button("Check again")).toBeDefined();
  await render({ quote: { state: "ready", maximumMicrounits: 0 } });
  expect(q("app-launch-price")!.textContent).toBe("Free");
  expect(button("Create video")!.disabled).toBe(false);
});

it("waits on a short balance but treats an unknown balance as unknown, not zero", async () => {
  const { render } = await show({ suggestions: { topic: "x" }, availableMicrounits: 100_000 });
  expect(q("app-launch-short")!.textContent).toContain("Not enough Credits: 0.1 available");
  expect(button("Create video")!.disabled).toBe(true);
  await render({ availableMicrounits: undefined });
  expect(q("app-launch-short")).toBeNull();
  expect(button("Create video")!.disabled).toBe(false);
});

it("lets only the person who started the chat launch", async () => {
  await show({ suggestions: { topic: "x" }, canLaunch: false });
  expect(button("Create video")!.disabled).toBe(true);
  expect(container.textContent).toContain("Only the person who started this chat");
});

it("dismisses without launching and then shows the outcome instead of the controls", async () => {
  const { onDismiss, onLaunch, render } = await show({ suggestions: { topic: "x" } });
  await act(async () => button("Dismiss")!.click());
  expect(onDismiss).toHaveBeenCalledTimes(1);
  expect(onLaunch).not.toHaveBeenCalled();
  await render({ outcome: { kind: "dismissed" } satisfies LaunchOutcome });
  expect(q("app-launch-outcome")!.textContent).toBe("Dismissed");
  expect(container.querySelector("textarea")).toBeNull();
  await render({ outcome: { kind: "launched", maximumMicrounits: 520_000 } });
  expect(q("app-launch-outcome")!.textContent).toBe("Started Video studio, up to 0.52 Credits");
});

it("shows a failed launch and keeps the values for another try", async () => {
  const { render } = await show({ suggestions: { topic: "keep me" } });
  await render({ error: "Could not submit this answer" });
  expect(container.querySelector('[role="alert"]')!.textContent).toBe("Could not submit this answer");
  expect((container.querySelector("textarea") as HTMLTextAreaElement).value).toBe("keep me");
});
