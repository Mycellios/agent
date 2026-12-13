import { describe, expect, it } from "vitest";
import { toWhatsAppAgentText, whatsappAgentOutboundParts } from "./format.js";

describe("toWhatsAppAgentText", () => {
  it("rewrites Markdown emphasis into WhatsApp's", () => {
    expect(toWhatsAppAgentText("**bold** and *italic* and ~~gone~~ and __also bold__")).toBe(
      "*bold* and _italic_ and ~gone~ and *also bold*",
    );
  });

  it("turns headings into bold and bullets into dashes", () => {
    expect(toWhatsAppAgentText("# Title\n## Sub **x**\n* one\n+ two\n  * nested")).toBe(
      "*Title*\n*Sub x*\n- one\n- two\n  - nested",
    );
  });

  it("writes links as text (url) and images as their link", () => {
    expect(toWhatsAppAgentText("see [docs](https://a.test/x_y_z) now")).toBe(
      "see docs (https://a.test/x_y_z) now",
    );
    expect(toWhatsAppAgentText("[https://a.test](https://a.test)")).toBe("https://a.test");
    expect(toWhatsAppAgentText("![chart](https://a.test/c.png)")).toBe(
      "chart (https://a.test/c.png)",
    );
    expect(toWhatsAppAgentText("![](https://a.test/c.png)")).toBe("https://a.test/c.png");
  });

  it("leaves URLs, inline code and fenced code untouched", () => {
    expect(toWhatsAppAgentText("go to https://a.test/*x*/_y_ then `**not bold**`")).toBe(
      "go to https://a.test/*x*/_y_ then `**not bold**`",
    );
    const fenced = "```ts\nconst a = **b**; # not a heading\n* not a bullet\n```";
    expect(toWhatsAppAgentText(fenced)).toBe(fenced);
  });

  it("puts tables in a code block and drops horizontal rules", () => {
    expect(toWhatsAppAgentText("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBe(
      "```\n| a | b |\n| --- | --- |\n| 1 | 2 |\n```",
    );
    expect(toWhatsAppAgentText("one\n\n---\n\ntwo")).toBe("one\n\n\n\ntwo");
  });
});

describe("whatsappAgentOutboundParts", () => {
  it("keeps a short reply whole", () => {
    expect(whatsappAgentOutboundParts("**hi**")).toEqual(["*hi*"]);
  });

  it("splits long text into parts of at most 4096 units", () => {
    const parts = whatsappAgentOutboundParts(`${"word ".repeat(2_000)}end`);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(4096);
    expect(parts.join(" ").replace(/\s+/g, " ")).toContain("end");
  });

  it("never splits a surrogate pair", () => {
    const parts = whatsappAgentOutboundParts("😀".repeat(5_000));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.length).toBeLessThanOrEqual(4096);
      expect(part).not.toMatch(/[\uD800-\uDBFF]$/);
      expect(part).not.toMatch(/^[\uDC00-\uDFFF]/);
    }
    expect(parts.join("")).toBe("😀".repeat(5_000));
  });

  it("reopens a code block cut in two", () => {
    const parts = whatsappAgentOutboundParts(`\`\`\`\n${"line\n".repeat(1_500)}\`\`\``);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) {
      expect(part.startsWith("```")).toBe(true);
      expect(part.trimEnd().endsWith("```")).toBe(true);
    }
  });
});
