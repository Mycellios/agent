import { describe, expect, it } from "vitest";
import { MessageBlock } from "./events.js";

describe("model_switch block", () => {
  const block = { kind: "model_switch", fromModel: "anthropic/opus", toModel: "openai-codex/gpt-6", reason: "limit", costClass: "included" };

  it("accepts a switch with its reason and cost class", () => {
    expect(MessageBlock.parse(block)).toEqual(block);
  });

  it("rejects an unknown reason or cost class", () => {
    expect(MessageBlock.safeParse({ ...block, reason: "other" }).success).toBe(false);
    expect(MessageBlock.safeParse({ ...block, costClass: "free" }).success).toBe(false);
  });
});
