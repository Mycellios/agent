import { readFileSync, existsSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The web bundle imports `@mycellios/core` and `@mycellios/contracts` through their barrels. A
 * server module reachable from either (node:crypto, pg, Prisma, the db package) does not fail
 * typecheck or the unit tests: Vite swaps it for a browser stub that throws at module load (the
 * app stays on its loading screen) or fails the production build (see `hasValidBearerToken` in
 * secrets-guard.ts). Server-only helpers live under `src/node/` and a `./node/*` export instead.
 * This walks every value import reachable from both barrels and fails on such a module.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const packages = path.resolve(here, "../..");
const BARRELS = [path.join(packages, "core/src/index.ts"), path.join(packages, "contracts/src/index.ts")];
/** Workspace packages followed into their own barrel (the web gets them the same way). */
const FOLLOWED: Record<string, string> = { "@mycellios/contracts": path.join(packages, "contracts/src/index.ts") };
const SERVER_PACKAGES = ["pg", "@prisma/client", "prisma", "@mycellios/db", "@mycellios/adapters", "@mycellios/adapter-kit", "@mycellios/auth"];
const NODE_BUILTINS = new Set(builtinModules.flatMap((name) => [name, name.split("/")[0]!]));

function isServerModule(specifier: string) {
  if (specifier.startsWith("node:")) return true;
  if (NODE_BUILTINS.has(specifier) || NODE_BUILTINS.has(specifier.split("/")[0]!)) return true;
  return SERVER_PACKAGES.some((name) => specifier === name || specifier.startsWith(`${name}/`));
}

/** `import`/`export … from` and dynamic `import()` specifiers; `import type`/`export type` are erased. */
function valueImports(source: string): string[] {
  const found: string[] = [];
  const statement = /(?:^|\n)\s*(import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+)?["']([^"']+)["']/g;
  for (const match of source.matchAll(statement)) if (!match[2]) found.push(match[3]!);
  for (const match of source.matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)) found.push(match[1]!);
  return found;
}

function resolveRelative(from: string, specifier: string): string {
  const target = path.resolve(path.dirname(from), specifier);
  const candidates = specifier.endsWith(".js")
    ? [target.replace(/\.js$/, ".ts"), target.replace(/\.js$/, ".tsx"), target]
    : [target, `${target}.ts`, `${target}.tsx`, path.join(target, "index.ts")];
  const hit = candidates.find((candidate) => existsSync(candidate));
  if (!hit) throw new Error(`cannot resolve ${specifier} from ${path.relative(packages, from)}`);
  return hit;
}

/** Every server module reachable from `entries`, with the file that imports it. */
function serverImports(entries: string[]): Array<{ file: string; specifier: string }> {
  const seen = new Set<string>();
  const offenders: Array<{ file: string; specifier: string }> = [];
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const specifier of valueImports(readFileSync(file, "utf8"))) {
      if (specifier.startsWith(".")) visit(resolveRelative(file, specifier));
      else if (FOLLOWED[specifier]) visit(FOLLOWED[specifier]!);
      else if (isServerModule(specifier)) offenders.push({ file: path.relative(packages, file), specifier });
    }
  };
  for (const entry of entries) visit(entry);
  return offenders;
}

describe("the barrels the web imports", () => {
  it("reach no server module (node builtins, pg, Prisma, the db or adapters packages)", () => {
    expect(serverImports(BARRELS)).toEqual([]);
  });

  it("would catch one: the server-only morning brief hash imports node:crypto", () => {
    expect(serverImports([path.join(packages, "core/src/node/morning-brief-hash.ts")]))
      .toEqual([{ file: "core/src/node/morning-brief-hash.ts", specifier: "node:crypto" }]);
    expect(valueImports(`import type { A } from "pg";\nexport type { B } from "node:fs";\nimport {\n  c,\n} from "node:crypto";`)).toEqual(["node:crypto"]);
  });
});
