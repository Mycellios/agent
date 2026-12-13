import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { buildNativeSourceProvenance, NATIVE_BUILD_PROVENANCE_FILE } from "./native-build-provenance.mjs";

test("web binds the approved Engine and rejects missing, stale or altered evidence", t => {
  const root = mkdtempSync(join(tmpdir(), "engine-pin-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const pin = JSON.parse(readFileSync("engine-inputs.json", "utf8"));
  const save = (name, data) => writeFileSync(join(root, name), JSON.stringify(data));
  const load = () => buildNativeSourceProvenance(root);
  save("engine-inputs.json", pin);
  assert.throws(load, /ENOENT/);
  const manifest = buildNativeSourceProvenance(".");
  save(NATIVE_BUILD_PROVENANCE_FILE, manifest);
  assert.equal(load().sourceId, pin.sourceId);
  save("engine-inputs.json", { ...pin, sourceId: "sha256:" + "0".repeat(64) });
  assert.throws(load, /Unexpected Engine/);
  save("engine-inputs.json", pin);
  manifest.files[0].bytes++;
  save(NATIVE_BUILD_PROVENANCE_FILE, manifest);
  assert.throws(load, /sourceId/);
});
