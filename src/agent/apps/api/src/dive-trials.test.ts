import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { reserveDiveTrial } from "./dive-trials.js";

it("reserves before use, persists across restarts and fails closed on storage errors", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dive-limit-"));
  try {
    for (let n = 0; n < 10; n++) expect(reserveDiveTrial(dir)).toBe(true);
    vi.resetModules();
    expect((await import("./dive-trials.js")).reserveDiveTrial(dir)).toBe(false);
    expect(reserveDiveTrial(join(dir, "missing"))).toBe(false);
  } finally { rmSync(dir, { recursive:true, force:true }); }
});
