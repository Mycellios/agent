import { describe, expect, it } from "vitest";
import { buildApprovalAskBlock } from "./approval-ask.js";
import { parsePrivateApprovalTarget, requiresPrivateApproval } from "./private-required-approval.js";

const actor = { userId: "owner", spaceId: "personal", botId: "sender" };
const route = { connectorId: "mcp", resourceId: "managed-mcp", toolName: "mail_confirm_send" };
const target = { ...actor, resourceId: route.resourceId, toolName: route.toolName };

describe("private required MCP approval", () => {
  it("matches only the configured owner, space, bot, connector and action", () => {
    const parsed = parsePrivateApprovalTarget(JSON.stringify(target));
    expect(requiresPrivateApproval(parsed, actor, route)).toBe(true);
    for (const key of Object.keys(actor)) {
      expect(requiresPrivateApproval(parsed, { ...actor, [key]: "other" }, route)).toBe(false);
    }
    for (const key of Object.keys(route)) {
      expect(requiresPrivateApproval(parsed, actor, { ...route, [key]: "other" })).toBe(false);
    }
    expect(requiresPrivateApproval(parsed, actor, undefined)).toBe(false);
    expect(requiresPrivateApproval(parsed, actor, { ...route, toolName: "mail_save_draft" })).toBe(false);
  });

  it("does not apply an unset, invalid or wildcard configuration", () => {
    for (const value of [undefined, "{", "null", JSON.stringify({ ...target, userId: "*" })]) {
      expect(parsePrivateApprovalTarget(value)).toBeUndefined();
      expect(requiresPrivateApproval(parsePrivateApprovalTarget(value), actor, route)).toBe(false);
    }
  });

  it("shows the exact effect and email in a card with only one-time approval", () => {
    const args = { to: "recipient@example.test", subject: "Subject", body: "Exact body" };
    const card = buildApprovalAskBlock("effect-1", target.toolName, args, [], { requireOnce: true });
    expect(card).toMatchObject({
      kind: "ask",
      approvalEffectId: "effect-1",
      detail: "to: recipient@example.test\nsubject: Subject\nbody: Exact body",
      actions: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }],
    });
  });
});

describe("Centinela private opt-in", () => {
  it("requires the latest signed-in owner's original message with a bounded UTC deadline", async () => {
    const { readCentinelaOptIn } = await import("./centinela-owner.js");
    const scope = { ...actor, botId: "cmy4zjjjfpbqaqn1vlt4ehyxu" };
    const createdAt = new Date(Date.now() - 1000);
    const expiresAt = new Date(createdAt.getTime() + 7_200_000);
    const text = `Autorizo a Centinela solo a revisar recuperaciones de DualClean web, Hotel Nordic API y PontPay API y web en Boat, sin firmar ni desplegar, hasta ${expiresAt.toISOString()}`;
    const row = {
      createdAt, seq: 7, authorUserId: null, browserSessionKey: "owner",
      sourceRuns: [{ threadId: "primary" }], blocks: [{ kind: "text", text }],
    };
    function read(changes: Record<string, unknown>, contextStartSeq = 0) {
      const prisma = { thread: { findFirst: async () => ({
        id: "primary", contextStartSeq, messages: [{ ...row, ...changes }],
      }) } };
      return readCentinelaOptIn(prisma as never, scope);
    }
    expect(await read({})).toEqual({ grantedAt: createdAt, expiresAt });
    expect(await read({}, 8)).toBeNull();
    for (const changes of [
      { authorUserId: "other" }, { browserSessionKey: null }, { sourceRuns: [] },
      { sourceRuns: [{ threadId: "other" }] }, { blocks: [{ kind: "text", text: "Cancelo" }] },
      { createdAt: new Date(createdAt.getTime() - 1) },
      { blocks: [{ kind: "text", text: text.replace(expiresAt.toISOString(), createdAt.toISOString()) }] },
    ]) expect(await read(changes)).toBeNull();
  });
});
