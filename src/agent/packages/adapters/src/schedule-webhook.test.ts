import { describe, expect, it, vi } from "vitest";
import { createWebhookRoutineFromChat } from "./schedule-webhook.js";

const actor = { runId: "run-1", botId: "mico-1", spaceId: "space-1", userId: "user-1" };
const context = { ...actor, operationId: "operation-1", traceId: "trace-1", signal: new AbortController().signal };

function fixture() {
  const create = vi.fn();
  const tx = {
    $queryRaw: vi.fn(async () => [{ id: actor.botId }]),
    routine: { create, findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []) },
  };
  const prisma = {
    user: { findUnique: vi.fn(async () => ({ timezone: "UTC" })) },
    $transaction: vi.fn((run: (client: typeof tx) => unknown) => run(tx)),
  } as unknown as Parameters<typeof createWebhookRoutineFromChat>[0];
  const secrets = {
    put: vi.fn(async () => ({ id: "secret-id", ciphertext: "encrypted-fixture" })),
  } as unknown as Parameters<typeof createWebhookRoutineFromChat>[1];
  const persistCard = vi.fn(async () => "card");
  return { prisma, secrets, create, persistCard };
}

describe("signed routine source presets", () => {
  it.each([
    ["email_reply", "email.reply"],
    ["gmail_new_message", "email.received"],
    ["stripe_invoice_paid", "invoice.paid"],
  ])("configures %s with a fixed event type and signals that connection is still required", async (source, eventType) => {
    const deps = fixture();
    const result = await createWebhookRoutineFromChat(
      deps.prisma, deps.secrets, context, actor, "tool-1",
      { name: "Follow up", prompt: "Record the event", source },
      deps.persistCard,
    );
    expect(result.result).toMatchObject({ ok: true, source, eventType, connectionRequired: true });
    expect(deps.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ crons: [], webhookEnabled: true, webhookEventType: eventType }),
    }));
    expect(deps.persistCard).toHaveBeenCalledOnce();
  });

  it("rejects a conflicting event type before changing any state", async () => {
    const deps = fixture();
    const result = await createWebhookRoutineFromChat(
      deps.prisma, deps.secrets, context, actor, "tool-1",
      { name: "Follow up", prompt: "Record the event", source: "email_reply", eventType: "invoice.paid" },
      deps.persistCard,
    );
    expect(result.result).toEqual({ error: "The email_reply source requires event type email.reply." });
    expect(deps.create).not.toHaveBeenCalled();
  });
});
