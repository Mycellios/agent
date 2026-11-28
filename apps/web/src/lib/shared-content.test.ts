import { describe, expect, it } from "vitest";
import { hasSharedContent, sharedDraftText, sharedFileName } from "./shared-content";

describe("shared content", () => {
  it("joins title, text and link without repeating what the text already holds", () => {
    expect(sharedDraftText({ title: "Article", text: "Read this", url: "https://example.org" }))
      .toBe("Article\nRead this\nhttps://example.org");
    expect(sharedDraftText({ title: "Article", text: "Article https://example.org", url: "https://example.org" }))
      .toBe("Article https://example.org");
    expect(sharedDraftText({ title: "", text: "", url: "https://example.org" })).toBe("https://example.org");
    expect(sharedDraftText({ title: "  ", text: " ", url: "" })).toBe("");
  });

  it("sanitizes file names and detects empty shares", () => {
    expect(sharedFileName("../a\u0000b.txt")).toBe("..ab.txt");
    expect(sharedFileName("   ")).toBe("shared-file");
    expect(sharedFileName("x".repeat(400))).toHaveLength(255);
    expect(hasSharedContent({ title: "", text: "", url: "", files: [] })).toBe(false);
    expect(hasSharedContent({ title: "", text: "", url: "", files: [new File(["a"], "a.txt")] })).toBe(true);
  });
});
