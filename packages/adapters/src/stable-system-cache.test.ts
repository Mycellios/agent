import { describe, expect, it } from "vitest";
import {
  splitCachedSystemBlock,
  splitVolatileSystem,
  VOLATILE_SYSTEM_HEADER,
  withStableSystemCache,
} from "./stable-system-cache.js";

const cc = { type: "ephemeral", ttl: "1h" };
const instructions = [
  "You are Mico.",
  "Durable memory follows.\n\n<durable_memory>\n- likes tea\n</durable_memory>",
  "Use tools well.",
  "<routine_handoff>\nEarlier runs: sent the report.\n</routine_handoff>",
].join("\n\n");

describe("splitVolatileSystem", () => {
  it("keeps the stable text with empty tags and returns the blocks in order", () => {
    const { stable, volatile } = splitVolatileSystem(instructions);
    expect(stable).toBe("You are Mico.\n\nDurable memory follows.\n\n<durable_memory/>\n\nUse tools well.\n\n<routine_handoff/>");
    expect(volatile).toEqual([
      "<durable_memory>\n- likes tea\n</durable_memory>",
      "<routine_handoff>\nEarlier runs: sent the report.\n</routine_handoff>",
    ]);
  });

  it("gives the same stable text whatever the volatile blocks hold", () => {
    const other = instructions.replace("likes tea", "likes coffee").replace("sent the report", "nothing yet");
    expect(splitVolatileSystem(other).stable).toBe(splitVolatileSystem(instructions).stable);
  });
});

describe("splitCachedSystemBlock", () => {
  const payload = {
    tools: [{ name: "a" }, { name: "b", cache_control: cc }],
    system: [{ type: "text", text: instructions, cache_control: cc }],
    messages: [{ role: "user", content: [{ type: "text", text: "hi", cache_control: cc }] }],
  };

  it("moves the volatile blocks behind a breakpoint of their own", () => {
    const next = splitCachedSystemBlock(payload) as typeof payload;
    expect(next.system).toEqual([
      { type: "text", text: splitVolatileSystem(instructions).stable, cache_control: cc },
      {
        type: "text",
        text: `${VOLATILE_SYSTEM_HEADER}\n\n<durable_memory>\n- likes tea\n</durable_memory>\n\n<routine_handoff>\nEarlier runs: sent the report.\n</routine_handoff>`,
        cache_control: cc,
      },
    ]);
    expect(next.tools).toBe(payload.tools);
    expect(next.messages).toBe(payload.messages);
  });

  it("stays within four breakpoints when an identity block already has one", () => {
    const oauth = { ...payload, system: [{ type: "text", text: "Identity.", cache_control: cc }, ...payload.system] };
    const next = splitCachedSystemBlock(oauth) as typeof payload;
    expect(next.system[0]).toEqual({ type: "text", text: "Identity." });
    expect(next.system.filter((block) => "cache_control" in block)).toHaveLength(2);
  });

  it("drops the volatile breakpoint rather than exceed the limit", () => {
    const crowded = {
      ...payload,
      messages: [
        { role: "user", content: [{ type: "text", text: "a", cache_control: cc }] },
        { role: "user", content: [{ type: "text", text: "b", cache_control: cc }] },
      ],
    };
    const next = splitCachedSystemBlock(crowded) as typeof payload;
    expect(next.system[0]).toHaveProperty("cache_control");
    expect(next.system[1]).not.toHaveProperty("cache_control");
  });

  it("leaves other payloads alone", () => {
    expect(splitCachedSystemBlock({ messages: [{ role: "system", content: instructions }] })).toBeUndefined();
    expect(splitCachedSystemBlock({ system: [{ type: "text", text: instructions }] })).toBeUndefined();
    expect(splitCachedSystemBlock({ system: [{ type: "text", text: "no blocks", cache_control: cc }] })).toBeUndefined();
  });
});

describe("withStableSystemCache", () => {
  it("runs after an earlier hook and keeps its result", async () => {
    const options = withStableSystemCache({
      onPayload: async (body: unknown) => ({ ...(body as object), relabelled: true }),
    });
    const next = (await options.onPayload({ system: [{ type: "text", text: instructions, cache_control: cc }] }, undefined as never)) as {
      relabelled: boolean;
      system: unknown[];
    };
    expect(next.relabelled).toBe(true);
    expect(next.system).toHaveLength(2);
  });
});
