import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import "./zod-config";

describe("zod config", () => {
  it("sets the installed Zod configuration before the first production chunk", () => {
    // Pin the early bootstrap to the shared object used by this version of Zod.
    expect(Reflect.get(globalThis, "__zod_globalConfig")).toBe(z.config());
    const script = readFileSync(
      fileURLToPath(new URL("../../public/theme.js", import.meta.url)),
      "utf8",
    );
    const existing = { customError: () => undefined };
    for (const previous of [undefined, existing]) {
      const window = { __zod_globalConfig: previous };
      runInNewContext(script, {
        window,
        document: { documentElement: { dataset: {}, style: {} }, querySelector: () => null },
      });
      expect(window.__zod_globalConfig).toMatchObject({ jitless: true });
      if (previous) expect(window.__zod_globalConfig).toBe(previous);
    }
  });

  it("keeps Zod from compiling parsers with eval", () => {
    expect(z.config().jitless).toBe(true);
    expect(z.object({ a: z.string() }).parse({ a: "x" })).toEqual({ a: "x" });
  });
});
