// @vitest-environment jsdom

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
const { media, account } = vi.hoisted(() => ({ media: vi.fn(), account: vi.fn() }));
vi.mock("../lib/rpc", () => ({ rpc: { models: { mycelliosMedia: media, mycelliosAccount: account } } }));

import type { AskBlock } from "./AskCard";
import { AskCard } from "./AskCard";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  media.mockReset();
  account.mockReset();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const card = (overrides: Partial<NonNullable<AskBlock["media"]>> = {}, block: Partial<AskBlock> = {}): AskBlock => ({
  kind: "ask",
  text: "Generate a video with your Credits?",
  approvalEffectId: "effect",
  status: "pending",
  actions: [
    { id: "allow", label: "Allow once" },
    { id: "deny", label: "Deny" },
  ],
  media: {
    kind: "video",
    prompt: "Waves at dusk",
    models: [
      { id: "mycellios/media/a", name: "Video A", durations: [4, 8], maximumCreditsMicrounits: 400_000 },
      { id: "mycellios/media/b", name: "Video B", durations: [5], maximumCreditsMicrounits: 900_000 },
    ],
    model: "mycellios/media/a",
    duration: 4,
    quote: { maximumMicrounits: 120_000 },
    availableMicrounits: 1_000_000,
    ...overrides,
  },
  ...block,
});

async function render(block: AskBlock, onAnswer = vi.fn(async () => undefined), isRunUser = true) {
  await act(async () =>
    root.render(
      <AskCard block={block} canAnswer canDismiss={false} isRunUser={isRunUser} onAnswer={onAnswer} onDismiss={vi.fn()} />,
    ),
  );
  return onAnswer;
}
const button = (label: string) =>
  [...container.querySelectorAll("button")].find((item) => item.textContent === label) as HTMLButtonElement;

it("shows the model, quoted price and prompt and approves exactly that selection", async () => {
  const onAnswer = await render(card());
  expect(container.querySelector("[data-testid=media-approval-card]")).not.toBeNull();
  expect(container.textContent).toContain("Waves at dusk");
  expect(container.querySelector("[data-testid=media-approval-price]")?.textContent).toBe("Up to 0.12 Credits");
  await act(async () => button("Allow once").click());
  expect(onAnswer).toHaveBeenCalledWith(
    JSON.stringify({ media: { model: "mycellios/media/a", duration: 4, maximumMicrounits: 120_000 } }),
    undefined,
  );
  expect(media).not.toHaveBeenCalled();
});

it("re-quotes a new model before it can be approved", async () => {
  media.mockImplementation(async (input: { action: string; payload?: string }) =>
    input.action === "models" ? { viewer: "owner" } : { maximumMicrounits: 300_000, token: "t" },
  );
  account.mockResolvedValue({ balanceMicrounits: 2_000_000, availableMicrounits: 2_000_000 });
  const onAnswer = await render(card());
  const select = container.querySelector("select") as HTMLSelectElement;
  await act(async () => {
    select.value = "mycellios/media/b";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const quoteCall = media.mock.calls.find(([input]) => input.action === "quote")![0];
  expect(quoteCall.expectedUserId).toBe("owner");
  expect(JSON.parse(quoteCall.payload)).toEqual({
    model: "mycellios/media/b",
    kind: "video",
    prompt: "Waves at dusk",
    duration: 5,
  });
  expect(media.mock.calls.some(([input]) => input.action === "execute")).toBe(false);
  expect(container.querySelector("[data-testid=media-approval-price]")?.textContent).toBe("Up to 0.3 Credits");
  await act(async () => button("Allow once").click());
  expect(onAnswer).toHaveBeenCalledWith(
    JSON.stringify({ media: { model: "mycellios/media/b", duration: 5, maximumMicrounits: 300_000 } }),
    undefined,
  );
});

it("waits with a top-up when Credits run short and cannot be approved", async () => {
  media.mockImplementation(async (input: { action: string }) =>
    input.action === "models" ? { viewer: "owner" } : { url: "https://checkout.stripe.com/c/fixture" },
  );
  const onAnswer = await render(card({ availableMicrounits: 50_000 }));
  expect(container.querySelector("[data-testid=media-approval-short]")?.textContent).toContain("0.05 available");
  expect(button("Allow once").disabled).toBe(true);
  await act(async () => button("Add 5 Credits · 5 USD").click());
  const checkout = media.mock.calls.find(([input]) => input.action === "checkout")![0];
  expect(checkout).toMatchObject({ expectedUserId: "owner", payload: JSON.stringify({ dollars: 5 }) });
  expect(checkout.key).toMatch(/^[0-9a-f-]{36}$/);
  expect(container.querySelector("a")?.getAttribute("href")).toBe("https://checkout.stripe.com/c/fixture");
  expect(onAnswer).not.toHaveBeenCalled();
});

it("never approves while the price is unavailable", async () => {
  const onAnswer = await render(card({ quote: undefined }));
  expect(container.textContent).toContain("Price unavailable right now");
  expect(button("Allow once").disabled).toBe(true);
  await act(async () => button("Deny").click());
  expect(onAnswer).toHaveBeenCalledWith("deny", undefined);
});

it("lets only the run user spend their Credits", async () => {
  await render(card(), undefined, false);
  expect(button("Allow once").disabled).toBe(true);
  expect(button("Deny").disabled).toBe(false);
});

it("shows what was approved once answered", async () => {
  await render(
    card(
      { approved: { model: "mycellios/media/b", duration: 5, maximumMicrounits: 300_000 } },
      { status: "answered", answer: "allow" },
    ),
  );
  expect(container.querySelector("[data-testid=media-approval-outcome]")?.textContent).toBe(
    "Allowed: Video B, up to 0.3 Credits",
  );
  expect(container.querySelector("button")).toBeNull();
});

const demoCard = (overrides: Partial<NonNullable<AskBlock["media"]>> = {}) =>
  card(
    {
      kind: "demo_video",
      prompt: "Record a demo of https://app.example.com/\n2 scenes · 16x9 · no voiceover",
      models: [{ id: "mycellios/demo-video", name: "Demo video", durations: [], maximumCreditsMicrounits: 52_000 }],
      model: "mycellios/demo-video",
      duration: undefined,
      quote: { maximumMicrounits: 52_000 },
      ...overrides,
    },
    { text: "Record a demo video with your Credits?" },
  );

it("shows a demo-video recording and its quote without a model or duration choice, and approves exactly that", async () => {
  const onAnswer = await render(demoCard());
  expect(container.textContent).toContain("Record a demo video with your Credits?");
  expect(container.textContent).toContain("Record a demo of https://app.example.com/");
  expect(container.querySelector("select")).toBeNull();
  expect(container.querySelector("[data-testid=media-approval-price]")?.textContent).toBe("Up to 0.052 Credits");
  await act(async () => button("Allow once").click());
  expect(onAnswer).toHaveBeenCalledWith(
    JSON.stringify({ media: { model: "mycellios/demo-video", maximumMicrounits: 52_000 } }),
    undefined,
  );
  expect(media).not.toHaveBeenCalled();
});

it("never re-quotes a demo-video recording through the media proxy when Credits run short", async () => {
  account.mockResolvedValue({ balanceMicrounits: 90_000, availableMicrounits: 90_000 });
  const onAnswer = await render(demoCard({ availableMicrounits: 10_000 }));
  expect(container.querySelector("[data-testid=media-approval-short]")).not.toBeNull();
  await act(async () => button("Check again").click());
  expect(media.mock.calls.some(([input]) => input.action === "quote")).toBe(false);
  expect(container.querySelector("[data-testid=media-approval-short]")).toBeNull();
  expect(container.querySelector("[data-testid=media-approval-price]")?.textContent).toBe("Up to 0.052 Credits");
  await act(async () => button("Allow once").click());
  expect(onAnswer).toHaveBeenCalledTimes(1);
});

it("keeps insufficient balance protection without offering a store top-up", async () => {
  vi.stubEnv("VITE_STORE_PACKAGE", "android");
  try {
    await render(card({ availableMicrounits: 50_000 }));
    expect(container.textContent).toContain("0.05");
    expect(container.textContent).not.toMatch(/Add 5 Credits|payment|until you add/i);
    expect(button("Allow once").disabled).toBe(true);
    expect(media.mock.calls.some(([input]) => input.action === "checkout")).toBe(false);
  } finally { vi.unstubAllEnvs(); }
});
