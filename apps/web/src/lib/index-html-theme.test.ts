import { runInNewContext } from "node:vm";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { webDarkTokens, webLightTokens } from "@mycellios/ui-tokens";
import { describe, expect, it } from "vitest";

// index.html sets theme-color before any module loads, so it cannot import the
// tokens; this pins its fallbacks to the web palette instead.
describe("index.html theme bootstrap", () => {
  const read = (relative: string) =>
    readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
  const html = read("../../index.html");
  const script = read("../../public/theme.js");

  it("uses the web background tokens for theme-color", () => {
    expect(html).toContain(
      `<meta name="theme-color" content="${webLightTokens.background.toLowerCase()}" />`,
    );
    expect(script).toContain(
      `theme === "light" ? "${webLightTokens.background.toLowerCase()}" : "${webDarkTokens.background.toLowerCase()}"`,
    );
  });

  it("declares both schemes for Android WebView", () => {
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
  });

  it("loads the bootstrap as a file so the CSP needs no inline scripts", () => {
    expect(html).toContain('<script src="/theme.js"></script>');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
  });
  it.each([
    [null, true, "dark"],
    [null, false, "light"],
    ["invalid", true, "dark"],
    ["dark", false, "dark"],
    ["light", true, "light"],
    ["system", true, "dark"],
    ["system", false, "light"],
  ])("bootstraps preference %s with system dark %s as %s", (stored, systemDark, expected) => {
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
    runInNewContext(script, {
      localStorage: { getItem: () => stored },
      matchMedia: (query: string) => ({ matches: query === "(prefers-color-scheme: dark)" && systemDark }),
      document: { documentElement: root, querySelector: () => null },
    });
    expect(root.dataset.theme).toBe(expected);
    expect(root.style.colorScheme).toBe(expected);
  });

  it("still follows the system when browser storage is unavailable", () => {
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
    runInNewContext(script, {
      localStorage: { getItem: () => { throw new Error("blocked"); } },
      matchMedia: () => ({ matches: true }),
      document: { documentElement: root, querySelector: () => null },
    });
    expect(root.dataset.theme).toBe("dark");
  });

  it("starts light when the system appearance is unavailable", () => {
    const root = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
    runInNewContext(script, {
      localStorage: { getItem: () => null },
      document: { documentElement: root, querySelector: () => null },
    });
    expect(root.dataset.theme).toBe("light");
  });


  it.each([
    ["MacIntel", 0, "mac"],
    ["MacIntel", 5, undefined],
    ["Win32", 0, undefined],
    ["Linux x86_64", 0, undefined],
  ] as const)("flags macOS (%s, %i touch points) for its regular weight", (platform, touch, os) => {
    const root = { dataset: {} as Record<string, string>, style: {} as Record<string, string> };
    const run = new Function("document", "navigator", "localStorage", "matchMedia", script);
    run(
      { documentElement: root, querySelector: () => null },
      { platform, maxTouchPoints: touch },
      { getItem: () => null },
      () => ({ matches: false }),
    );
    expect(root.dataset.os).toBe(os);
  });

  it("raises regular text to 420 only on macOS", () => {
    const css = read("../../../../packages/ui-web/src/styles.css");
    expect(css).toMatch(/:root\[data-os="mac"\] \{\s*--font-weight-normal: 420;\s*\}/);
    expect(read("../styles.css")).toContain("font-weight: var(--font-weight-normal);");
  });
});
