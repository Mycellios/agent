import type { MessageBlock } from "@mycellios/contracts";
import { describe, expect, it } from "vitest";
import { selectBuiltinToolsForRun } from "./executor.js";
import { QUICK_CHAT_REACTION_TOOL, quickChatReactionReply, quickChatReactionTarget } from "./quick-chat-reaction.js";

function offersReaction(overrides: Partial<Parameters<typeof selectBuiltinToolsForRun>[0]> = {}) {
  return selectBuiltinToolsForRun({
    graphicalToolsAllowed: false,
    groupId: null,
    trigger: "user",
    semanticMemoryEnabled: false,
    messagingChannelRun: false,
    ...overrides,
  }).some((tool) => tool.name === QUICK_CHAT_REACTION_TOOL);
}

function user(id: string, text: string) {
  return { id, role: "user", blocks: [{ kind: "text", text }] as MessageBlock[] };
}

const reaction = {
  id: "reaction", role: "bot", blocks: [{ kind: "text", text: "❤️", reaction: true }] as MessageBlock[],
};

describe("occasional chat reactions", () => {
  it("offers the reaction tool only for a turn with a reaction target", () => {
    expect(offersReaction()).toBe(false);
    expect(offersReaction({ quickReactionEnabled: true })).toBe(true);
    expect(offersReaction({ quickReactionEnabled: true, disabledBuiltinTools: [QUICK_CHAT_REACTION_TOOL] })).toBe(false);
  });

  it("offers reactions for standalone social messages on the source turn", () => {
    expect(quickChatReactionTarget("a", [user("a", "¡Muchas gracias!")])).toBe("a");
    expect(quickChatReactionTarget("b", [user("b", "Hahaha!")])).toBe("b");
    expect(quickChatReactionTarget("c", [user("a", "¡Muchas gracias!")])).toBeUndefined();
  });

  it("keeps questions, requests, neutral messages, attachments and replies on the ordinary path", () => {
    for (const text of ["¿Gracias?", "Gracias, sube la actualización", "¿Todo bien?", "test", "hola", "👍"]) {
      expect(quickChatReactionTarget("a", [user("a", text)])).toBeUndefined();
    }
    expect(quickChatReactionTarget("a", [{ ...user("a", "gracias"), replyToMessageId: "earlier" }])).toBeUndefined();
    expect(quickChatReactionTarget("a", [{
      ...user("a", "gracias"),
      blocks: [{ kind: "text", text: "gracias" }, { kind: "context_reset" }],
    }])).toBeUndefined();
  });

  it("leaves two human turns between Mico reactions", () => {
    const current = user("current", "Genial");
    expect(quickChatReactionTarget(current.id, [current, reaction])).toBeUndefined();
    expect(quickChatReactionTarget(current.id, [current, user("one", "thanks"), reaction])).toBeUndefined();
    expect(quickChatReactionTarget(current.id, [current, user("two", "hola"), user("one", "thanks"), reaction])).toBe(current.id);
  });

  it("uses the reaction only when the assistant provides no ordinary reply", () => {
    expect(quickChatReactionReply("❤️", "NO_RESPONSE", [])).toEqual([{ kind: "text", text: "❤️", reaction: true }]);
    expect(quickChatReactionReply("❤️", "", [])).toEqual([{ kind: "text", text: "❤️", reaction: true }]);
    expect(quickChatReactionReply("❤️", "De nada", [])).toBeUndefined();
    expect(quickChatReactionReply("❤️", "", [{ kind: "text", text: "De nada" }])).toBeUndefined();
    expect(quickChatReactionReply("❤️", "", [{ kind: "context_reset" }])).toBeUndefined();
  });
});
