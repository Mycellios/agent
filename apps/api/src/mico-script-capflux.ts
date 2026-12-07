import { createHash } from "node:crypto";
import type { MicoScriptCapFluxImage } from "@mycellios/contracts";
import { AttachmentValidationError } from "@mycellios/core";
import { cancelBody, readBoundedBytes } from "./http-body.js";

export const CAPFLUX_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export function capFluxImageMime(path: string) {
  if (path.endsWith(".png")) return "image/png";
  if (path.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
}

function matchesImageType(bytes: Buffer, mimeType: ReturnType<typeof capFluxImageMime>) {
  if (mimeType === "image/png") return bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a";
  if (mimeType === "image/jpeg") return bytes.subarray(0, 3).toString("hex") === "ffd8ff";
  return bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
}

/** The caller already authenticated the allowed token and validated the CapFlux path. */
export async function readCapFluxImage(origin: URL, image: MicoScriptCapFluxImage) {
  const invalid = () => new AttachmentValidationError("Could not verify the CapFlux image");
  const mimeType = capFluxImageMime(image.path);
  try {
    const response = await fetch(origin.origin + image.path, {
      redirect: "error",
      signal: AbortSignal.timeout(1_900),
      headers: { accept: mimeType },
    });
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== mimeType
    ) {
      cancelBody(response.body);
      throw invalid();
    }
    const bytes = await readBoundedBytes(response, CAPFLUX_IMAGE_MAX_BYTES);
    if (!bytes || !matchesImageType(bytes, mimeType) ||
      createHash("sha256").update(bytes).digest("hex") !== image.sha256) throw invalid();
    return bytes;
  } catch {
    throw invalid();
  }
}
