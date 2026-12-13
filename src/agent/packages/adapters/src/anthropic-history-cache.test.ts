import { describe, expect, it } from "vitest";
import { withStableHistoryCacheMark } from "./anthropic-history-cache.js";

const mark = { type: "ephemeral", ttl: "1h" };
const text = (value: string, cache = false) => ({ type: "text", text: value, ...(cache ? { cache_control: mark } : {}) });

function payload(extra: Record<string, unknown> = {}) {
  return {
    system: [text("You are helpful.", true)],
    tools: [{ name: "a" }, { name: "b", cache_control: mark }],
    messages: [
      { role: "user", content: [text("first question")] },
      { role: "assistant", content: [text("first answer")] },
      { role: "user", content: [text("memory + time + second question", true)] },
    ],
    ...extra,
  };
}

const marks = (value: unknown) => JSON.stringify(value).split('"cache_control"').length - 1;

describe("stable history cache mark", () => {
  it("marks the message just before the turn's prompt with the same cache control", () => {
    const next = withStableHistoryCacheMark(payload()) as ReturnType<typeof payload>;
    expect(next.messages[1]!.content).toEqual([{ ...text("first answer"), cache_control: mark }]);
    expect(marks(next)).toBe(4);
  });

  it("keeps the same history mark through the turn's tool calls", () => {
    const looped = payload();
    looped.messages[2]!.content = [text("memory + time + second question")];
    looped.messages.push(
      { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "a", input: {} }] as never },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "ok", cache_control: mark }] as never },
    );
    const next = withStableHistoryCacheMark(looped) as ReturnType<typeof payload>;
    expect(next.messages[1]!.content).toEqual([{ ...text("first answer"), cache_control: mark }]);
  });

  it("gives up OAuth's first system mark to stay within four marks", () => {
    const oauth = payload({ system: [text("identity", true), text("instructions", true)] });
    const next = withStableHistoryCacheMark(oauth) as { system: Array<Record<string, unknown>> };
    expect(next.system[0]!.cache_control).toBeUndefined();
    expect(next.system[1]!.cache_control).toEqual(mark);
    expect(marks(next)).toBe(4);
    // The input is not changed in place.
    expect((oauth.system as Array<Record<string, unknown>>)[0]!.cache_control).toEqual(mark);
  });

  it("changes nothing when caching is off, there is no history, or four marks are fixed", () => {
    const off = payload();
    for (const message of off.messages) message.content = (message.content as Array<Record<string, unknown>>).map(({ cache_control: _drop, ...block }) => block) as never;
    off.system = [text("You are helpful.")];
    expect(withStableHistoryCacheMark(off)).toBeUndefined();
    expect(withStableHistoryCacheMark(payload({ messages: [{ role: "user", content: [text("only", true)] }] }))).toBeUndefined();
    const full = payload({ tools: [{ name: "a", cache_control: mark }, { name: "b", cache_control: mark }], system: [text("s", true), text("t")] });
    expect(withStableHistoryCacheMark(full)).toBeUndefined();
  });

  it("skips thinking blocks and accepts plain string content", () => {
    const thinking = payload();
    thinking.messages[1]!.content = [text("answer"), { type: "thinking", thinking: "…", signature: "x" }] as never;
    const next = withStableHistoryCacheMark(thinking) as ReturnType<typeof payload>;
    expect((next.messages[1]!.content as Array<Record<string, unknown>>)[0]!.cache_control).toEqual(mark);
    expect((next.messages[1]!.content as Array<Record<string, unknown>>)[1]!.cache_control).toBeUndefined();
    const plain = payload();
    plain.messages[1]!.content = "first answer" as never;
    const marked = withStableHistoryCacheMark(plain) as ReturnType<typeof payload>;
    expect(marked.messages[1]!.content).toEqual([{ ...text("first answer"), cache_control: mark }]);
  });
});
