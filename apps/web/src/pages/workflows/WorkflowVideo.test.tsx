// @vitest-environment jsdom
import { setupI18n, type Messages } from "@lingui/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { messages as english } from "../../locales/en/messages.po";
import { messages as spanish } from "../../locales/es/messages.po";
import { WorkflowVideoApprovalCard } from "./WorkflowVideo";

const i18n = setupI18n({ messages: { en: english as Messages, es: spanish as Messages } });

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (message: TemplateStringsArray | { id: string; message: string }, ...values: unknown[]) =>
      "message" in message ? i18n._(message) : String.raw(message, ...values),
    i18n,
  }),
}));

it.each([
  { locale: "en", priceLabel: "Maximum price: 0.12 Credits", generateLabel: "Generate video" },
  { locale: "es", priceLabel: "Precio máximo: 0,12 Créditos", generateLabel: "Generar vídeo" },
])("shows the live maximum before enabling generation in $locale", async ({ locale, priceLabel, generateLabel }) => {
  i18n.activate(locale);
  expect(i18n.messages["workflow.video.price"]).toBeDefined();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const approvalId = "45a48678-d5bd-4e00-9695-d3e56b6e767d";
  const quote = { approvalId, quoteId: "quote", maximumMicrounits: 120_000, availableMicrounits: 50_000, expiresAt: Date.now() + 120_000 };
  let finishQuote!: (value: typeof quote) => void;
  const videoQuote = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishQuote = resolve; }))
    .mockResolvedValueOnce({ ...quote, availableMicrounits: 200_000 });
  const onDecision = vi.fn();
  try {
    await act(async () => root.render(<WorkflowVideoApprovalCard
      client={{ workflows: { videoQuote } } as unknown as RpcClient}
      executionId="execution" stepId="video" video={{ approvalId, model: "Model", duration: 5, prompt: "Waves at dusk" }}
      busy={false} onDecision={onDecision}
    />));
    const generate = container.querySelector("button")!;
    expect(generate.textContent).toBe(generateLabel);
    expect(generate.disabled).toBe(true);
    await act(async () => finishQuote(quote));
    expect(container.textContent).toContain(priceLabel);
    expect(container.textContent).not.toContain("{price}");
    expect(generate.disabled).toBe(true);
    const refresh = container.querySelectorAll("button").item(1);
    await act(async () => refresh.click());
    expect(videoQuote).toHaveBeenCalledTimes(2);
    expect(generate.disabled).toBe(false);
    expect(container.textContent).toContain(priceLabel);
    expect(onDecision).not.toHaveBeenCalled();
    await act(async () => generate.click());
    expect(onDecision).toHaveBeenCalledExactlyOnceWith("approved", { approvalId, quoteId: "quote", maximumMicrounits: 120_000 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
