// @vitest-environment jsdom

import type { AppLaunchAsk } from "@mycellios/contracts";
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
vi.mock("@mycellios/chat-ui/web", () => ({
  ChatMarkdown: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../lib/rpc", () => ({ rpc: {} }));

import type { AskBlock } from "./AskCard";
import { AskCard } from "./AskCard";
import { launchSample, launchVoiceSample } from "./app-launch-thumbnails";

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

const offer: AppLaunchAsk = {
  appId: "io.mycellios.demo.video-studio", version: "0.1.0", digest: "c".repeat(64), name: "Video studio",
  inputs: [
    { id: "topic", label: "Topic", required: true, type: "text", maxLength: 100 },
    { id: "seconds", label: "Length", required: true, type: "number", min: 10, max: 90 },
  ],
  launch: {
    version: "1", summary: "Make a video.", primary: "topic",
    sections: [{ id: "look", label: "Look", collapsed: false, fields: ["seconds"] }],
    presentation: { seconds: { default: 30, unit: "s" } },
    quote: { step: "render", inputs: ["seconds"] }, submit: { label: "Create video", step: "script" },
  },
  suggestions: { topic: "A lighthouse" },
  demo: { priceInput: "seconds", perUnitMicrounits: 5_200 },
};
const block = (extra: Partial<AskBlock> = {}): AskBlock =>
  ({ kind: "ask", text: "Make a video.", status: "pending", appLaunch: offer, ...extra }) as AskBlock;

async function render(next: AskBlock, { isRunUser = true, canAnswer = true } = {}) {
  const onAnswer = vi.fn(async (_text: string) => undefined);
  await act(async () =>
    root.render(<AskCard block={next} canAnswer={canAnswer} canDismiss={false} isRunUser={isRunUser} onAnswer={onAnswer} onDismiss={async () => undefined} />),
  );
  return onAnswer;
}
const button = (name: string) => [...container.querySelectorAll("button")].find((b) => b.textContent === name) as HTMLButtonElement | undefined;
const click = (element: Element | undefined) =>
  act(async () => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
const q = (id: string) => container.querySelector(`[data-testid="${id}"]`);

it("draws the offered app as a card with the demo note and the simulated price", async () => {
  await render(block());
  expect(q("app-launch-card")).not.toBeNull();
  expect(q("app-launch-demo")?.textContent).toContain("nothing is launched or charged");
  expect(q("app-launch-price")?.textContent).toContain("0.156");
  expect(button("Create video")).toBeUndefined();
  expect(button("Try demo")?.disabled).toBe(false);
});

it("sends exactly the card values with the price ceiling that was shown", async () => {
  const onAnswer = await render(block());
  await click(button("Try demo"));
  expect(onAnswer).toHaveBeenCalledTimes(1);
  expect(JSON.parse(onAnswer.mock.calls[0]![0])).toEqual({
    appLaunch: { values: { topic: "A lighthouse", seconds: 30 }, maximumMicrounits: 156_000 },
  });
  expect(q("app-launch-outcome")?.textContent).toContain("No video was created or Credits charged.");
});

it("sends the decline token when the person dismisses the card", async () => {
  const onAnswer = await render(block());
  await click(button("Dismiss"));
  expect(onAnswer.mock.calls[0]?.[0]).toBe("app-launch-declined");
  expect(q("app-launch-outcome")?.textContent).toContain("Dismissed");
});

it("shows an answered card as a settled outcome without controls", async () => {
  await render(block({ status: "answered", answer: "", appLaunch: { ...offer, approved: { values: { topic: "x", seconds: 32 }, maximumMicrounits: 166_400 } } }));
  expect(q("app-launch-outcome")?.textContent).toContain("Up to 32 s");
  expect(button("Try demo")).toBeUndefined();
});

it("keeps launching for the person whose turn asked and marks old cards inactive", async () => {
  await render(block(), { isRunUser: false });
  expect(button("Try demo")?.disabled).toBe(true);
  expect(button("Dismiss")?.disabled).toBe(true);
  await render(block(), { canAnswer: false });
  expect(q("app-launch-inactive")).not.toBeNull();
});

it("for the local engine says it is made on this computer, free, and never calls it a demo", async () => {
  const local = { ...offer, engine: "local-animation" as const, demo: { priceInput: "seconds", perUnitMicrounits: 0 } };
  const onAnswer = await render(block({ appLaunch: local }));
  expect(q("app-launch-local")?.textContent).toContain("Local rendering is free. Your usual chat rates apply.");
  expect(q("app-launch-demo")).toBeNull();
  expect(q("app-launch-price")?.textContent).toContain("Free");
  await click(button("Create video"));
  expect(JSON.parse(onAnswer.mock.calls[0]![0]).appLaunch.maximumMicrounits).toBe(0);
  expect(q("app-launch-outcome")?.textContent).toContain("Approved for creation on this computer");
});

it("does not reuse a previous approval or its draft when the offered declaration changes", async () => {
  await render(block());
  await click(button("Try demo"));
  expect(q("app-launch-outcome")).not.toBeNull();
  await render(block({ appLaunch: { ...offer, digest: "d".repeat(64), suggestions: { topic: "The next idea", seconds: 42 } } }));
  expect(q("app-launch-outcome")).toBeNull();
  expect(container.querySelector("textarea")?.value).toBe("The next idea");
  expect(container.querySelector("input")?.value).toBe("42");
});

it("never presents a non-zero local quote as free or actionable", async () => {
  await render(block({ appLaunch: { ...offer, engine: "local-animation" } }));
  expect(button("Create video")?.disabled).toBe(true);
  expect(q("app-launch-local")).toBeNull();
  expect(q("app-launch-price")?.textContent).toContain("Price unavailable");
});

it("only exposes motion samples for built-in thumbnail ids on the host's own studio", () => {
  expect(launchSample("io.example.other", "style-paper", "1:1")).toBeUndefined();
  expect(launchSample(offer.appId, "style-paper", "9:16")?.src).toBe("/app-launch/video-studio/style-paper-9x16.webm");
  expect(launchSample(offer.appId, "https://example.org/sample.webm", "1:1")).toBeUndefined();
  expect(launchSample(offer.appId, "style-paper", "../../other")).toBeUndefined();
  expect(launchVoiceSample("io.example.other", "Grave")).toBeUndefined();
  expect(launchVoiceSample(offer.appId, "../Grave")).toBeUndefined();
  expect(launchVoiceSample(offer.appId, "Grave")).toBe("/app-launch/video-studio/voice-grave.mp3");
});

it("shows the built-in style pictures by id and never loads a picture the offer names itself", async () => {
  const withTiles = { ...offer, inputs: [...offer.inputs, { id: "style", label: "Style", required: true, type: "choice" as const, options: ["2D"] }],
    launch: { ...offer.launch, sections: [{ id: "look", label: "Look", collapsed: false, fields: ["style", "seconds"] }],
      presentation: { ...offer.launch.presentation, style: { options: { "2D": { thumbnail: "style-2d" } } } } },
    appId: "io.mycellios.demo.video-studio" };
  await render(block({ appLaunch: withTiles }));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("/app-launch/video-studio/style-2d.webp");
  const foreign = { ...withTiles, appId: "io.example.other" };
  await render(block({ appLaunch: foreign }));
  expect(container.querySelector("img")).toBeNull();
});

it("requests a price without treating it as a purchase or a local render", async () => {
  const local = {
    ...offer, engine: "local-animation" as const, creditVideo: true as const,
    launch: { ...offer.launch, sections: [{ id: "more", label: "More settings", collapsed: true, fields: ["seconds"] }] },
    demo: { priceInput: "seconds", perUnitMicrounits: 0 },
  };
  const onAnswer = await render(block({ appLaunch: local }));
  await click(q("launch-section-more")?.querySelector("button") ?? undefined);
  const quote = button("Check AI video price");
  expect(quote?.disabled).toBe(false);
  await click(quote);
  expect(JSON.parse(onAnswer.mock.calls[0]![0])).toEqual({
    appLaunch: { values: { topic: "A lighthouse", seconds: 30 }, maximumMicrounits: 0, requestVideoQuote: true },
  });
  expect(q("app-launch-outcome")?.textContent).toContain("Price requested");
  expect(q("app-launch-outcome")?.textContent).not.toContain("Approved");
});
