// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import type { RpcClient } from "../../lib/rpc";
import { WorkflowVideoApprovalCard } from "./WorkflowVideo";

vi.mock("@lingui/react/macro", () => ({
  useLingui: () => ({
    t: (message: TemplateStringsArray | { message: string }, ...values: unknown[]) =>
      "message" in message ? message.message : String.raw(message, ...values),
    i18n: { locale: "en" },
  }),
}));

it("shows the live maximum before enabling generation and submits the approved quote", async () => {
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
  const button = (label: string) =>
    Array.from(container.querySelectorAll("button")).find(node => node.textContent === label)!;
  try {
    await act(async () => root.render(<WorkflowVideoApprovalCard
      client={{ workflows: { videoQuote } } as unknown as RpcClient}
      executionId="execution" stepId="video" video={{ approvalId, model: "Model", duration: 5, prompt: "Waves at dusk" }}
      busy={false} onDecision={onDecision}
    />));
    expect(button("Generate video").disabled).toBe(true);
    await act(async () => finishQuote(quote));
    expect(container.textContent).toContain("Maximum price: 0.12 Credits");
    expect(button("Generate video").disabled).toBe(true);
    await act(async () => button("Refresh price").click());
    expect(button("Generate video").disabled).toBe(false);
    expect(onDecision).not.toHaveBeenCalled();
    await act(async () => button("Generate video").click());
    expect(onDecision).toHaveBeenCalledExactlyOnceWith("approved", { approvalId, quoteId: "quote", maximumMicrounits: 120_000 });
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});
