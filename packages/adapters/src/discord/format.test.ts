import { describe, expect, it } from "vitest";
import { splitOutboundBody } from "../messaging-platforms.js";
import { DISCORD_MESSAGE_LIMIT, splitDiscordMessage, toDiscordMarkdown } from "./format.js";

describe("Discord Markdown", () => {
  it("keeps what Discord renders", () => {
    const text = "# Title\n**bold** _it_ `code`\n- item\n> quote\n[link](https://example.com)";
    expect(toDiscordMarkdown(text)).toBe(text);
  });

  it("rewrites deep headings, tables, images and rules", () => {
    expect(
      toDiscordMarkdown(
        [
          "#### Details",
          "| a | b |",
          "| --- | --- |",
          "| 1 | 2 |",
          "",
          "![chart](https://example.com/c.png) and ![](https://example.com/x.png)",
          "---",
          "end",
        ].join("\n"),
      ),
    ).toBe(
      [
        "**Details**",
        "```",
        "| a | b |",
        "| --- | --- |",
        "| 1 | 2 |",
        "```",
        "",
        "[chart](https://example.com/c.png) and https://example.com/x.png",
        "",
        "end",
      ].join("\n"),
    );
  });

  it("leaves code blocks untouched", () => {
    const text = "```md\n#### not a heading\n| a |\n|---|\n```";
    expect(toDiscordMarkdown(text)).toBe(text);
  });
});

describe("Discord message splitting", () => {
  it("returns a short reply as one part", () => {
    expect(splitDiscordMessage("hello")).toEqual(["hello"]);
    expect(splitOutboundBody("discord", "#### hi")).toEqual(["**hi**"]);
  });

  it("splits at paragraph boundaries within the limit", () => {
    const paragraph = "word ".repeat(150).trim();
    const parts = splitDiscordMessage(Array(6).fill(paragraph).join("\n\n"));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(DISCORD_MESSAGE_LIMIT);
      expect(part.startsWith("word") && part.endsWith("word")).toBe(true);
    }
    expect(parts.join(" ").split(/\s+/).length).toBe(6 * 150);
  });

  it("closes and reopens a code block cut between parts", () => {
    const code = Array.from({ length: 400 }, (_, index) => `const value${index} = ${index};`);
    const parts = splitDiscordMessage(`Intro\n\n\`\`\`ts\n${code.join("\n")}\n\`\`\`\nDone`);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(DISCORD_MESSAGE_LIMIT);
      // Every part has balanced fences, so each renders on its own.
      expect((part.match(/^```/gm) ?? []).length % 2).toBe(0);
    }
    expect(parts[1]!.startsWith("```ts\n")).toBe(true);
    const lines = parts.join("\n").split("\n");
    for (const line of code) expect(lines).toContain(line);
  });

  it("never separates a surrogate pair on a hard cut", () => {
    const parts = splitDiscordMessage("😀".repeat(1_500));
    expect(parts.length).toBe(2);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(DISCORD_MESSAGE_LIMIT);
      expect(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/.test(part)).toBe(false);
    }
    expect(parts.join("")).toBe("😀".repeat(1_500));
  });
});
