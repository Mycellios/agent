import sharp from "sharp";

const rasterFormats = new Set(["jpeg", "png", "webp"]);
const maxPixels = 16_000_000;

/** Decode and re-encode media before storing any bytes supplied by an app. */
export async function normalizeHostedWebImage(input: Buffer, maxBytes: number) {
  if (input.length === 0 || input.length > maxBytes) return null;

  try {
    const image = sharp(input, { failOn: "warning", limitInputPixels: maxPixels });
    const metadata = await image.metadata();
    if (!metadata.format || !rasterFormats.has(metadata.format) || (metadata.pages ?? 1) > 1) {
      return null;
    }

    const bytes = await image.rotate().webp().toBuffer();
    if (bytes.length > maxBytes) return null;
    return { bytes, mimeType: "image/webp" as const };
  } catch {
    return null;
  }
}
