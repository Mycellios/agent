import { existsSync, readFileSync } from "node:fs";

// Integration tests use Engine's live workflow files in the release checkout.
// The standalone checkout verifies the same files as inert, pinned fixtures.
export function readEngineWorkflow(name) {
  const root = new URL("../../../", import.meta.url);
  const directory = existsSync(new URL("engine-inputs.json", root)) ? "scripts/engine-inputs" : ".github/workflows";
  return readFileSync(new URL(directory + "/" + name, root), "utf8");
}
