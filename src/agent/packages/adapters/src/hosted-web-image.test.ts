import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeHostedWebImage } from "./hosted-web-image.js";

describe("normalizeHostedWebImage", () => {
  it("decodes an uploaded raster and produces standalone WebP bytes", async () => {
    const png = await sharp({
      create: { width: 2, height: 2, channels: 4, background: "#448844ff" },
    }).png().toBuffer();

    const image = await normalizeHostedWebImage(png, 1024);
    expect(image?.mimeType).toBe("image/webp");
    expect(await sharp(image!.bytes).metadata()).toMatchObject({
      format: "webp", width: 2, height: 2,
    });
    expect(await normalizeHostedWebImage(png, png.length - 1)).toBeNull();
  });

  it("rejects SVG and invalid image bytes", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>');
    expect(await normalizeHostedWebImage(svg, 1024)).toBeNull();
    expect(await normalizeHostedWebImage(Buffer.from("invalid"), 1024)).toBeNull();
  });
});
