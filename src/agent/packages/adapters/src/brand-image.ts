import { randomUUID } from "node:crypto";

// Only the local connector can associate bytes with its serializable receipt.
// A replayed effect, a checkpoint or a tool returning lookalike JSON cannot.
const images = new WeakMap<object, { id: string; data: string }>();

export function takeBrandImage(result: unknown) {
  if (!result || typeof result !== "object") return;
  const image = images.get(result);
  images.delete(result);
  return image;
}

export async function projectBrandImage(tool: string, result: unknown) {
  if (tool !== "jarvis_brand_resource" && tool !== "jarvis_brand_logo") return result;
  if (!result || typeof result !== "object" || !("content" in result)) return result;
  const parts = result.content;
  if (!Array.isArray(parts) || !parts.some((part) => part?.type === "image")) return result;
  const invalid = { error: "Brand image unavailable or invalid." };
  const [part] = parts;
  if (
    parts.length !== 1 ||
    ("isError" in result && result.isError) ||
    part.mimeType !== "image/png" ||
    typeof part.data !== "string" ||
    part.data.length > 1_398_104
  )
    return invalid;

  const bytes = Buffer.from(part.data, "base64");
  if (
    bytes.length > 1024 * 1024 ||
    bytes.toString("base64") !== part.data ||
    bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a"
  )
    return invalid;
  try {
    const { default: sharp } = await import("sharp");
    await sharp(bytes, { limitInputPixels: 16_777_216, failOn: "warning" }).raw().toBuffer();
  } catch {
    return invalid;
  }

  const id = randomUUID();
  const receipt = { imageId: id, mimeType: "image/png", bytes: bytes.length };
  images.set(receipt, { id, data: part.data });
  return receipt;
}
