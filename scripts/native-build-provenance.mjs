// The standalone web client targets a specific verified Engine. Only Engine
// computes native provenance. Never infer that identity from Agent files.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NATIVE_BUILD_PROVENANCE_FILE, verifyNativeBuildProvenanceDocument } from "./engine-provenance.mjs";
export * from "./engine-provenance.mjs";

export function buildNativeSourceProvenance(root) {
  const pin = JSON.parse(readFileSync(join(root, "engine-inputs.json"), "utf8"));
  const document = verifyNativeBuildProvenanceDocument(
    JSON.parse(readFileSync(join(root, NATIVE_BUILD_PROVENANCE_FILE), "utf8")),
  );
  if (document.sourceId !== pin.sourceId) throw new Error("Unexpected Engine source identity");
  return document;
}
