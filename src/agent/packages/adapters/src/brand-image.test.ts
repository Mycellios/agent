import { describe, expect, it } from "vitest";
import { projectBrandImage, takeBrandImage } from "./brand-image.js";

describe("brand MCP image receipts", () => {
  const tool = "jarvis_brand_resource";
  const image = { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" };

  it("leaves other tools and text resources alone", async () => {
    const text = { content: [{ type: "text", text: "Palette" }] };
    const other = { content: [image] };
    expect(await projectBrandImage(tool, text)).toBe(text);
    expect(await projectBrandImage("other", other)).toBe(other);
  });

  it("rejects incomplete, oversized, mixed and error responses without echoing any bytes", async () => {
    for (const response of [
      { content: [image] },
      { content: [{ ...image, data: "A".repeat(1_398_108) }] },
      { content: [image, { type: "text", text: "unexpected" }] },
      { content: [image], isError: true },
    ]) {
      expect(await projectBrandImage(tool, response)).toEqual({
        error: "Brand image unavailable or invalid.",
      });
    }
  });

  it("does not restore bytes from a persisted or forged receipt", async () => {
    const { default: sharp } = await import("sharp");
    const data = (
      await sharp({ create: { width: 4, height: 4, channels: 3, background: "blue" } })
        .png()
        .toBuffer()
    ).toString("base64");
    const receipt = await projectBrandImage("jarvis_brand_logo", { content: [{ ...image, data }] });
    expect(takeBrandImage(structuredClone(receipt))).toBeUndefined();
    expect(takeBrandImage(receipt)?.data).toBe(data);
    expect(takeBrandImage(receipt)).toBeUndefined();
  });
});
