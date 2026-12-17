// Refreshes apps/web/src/pages/marketplace/composio-apps.json from Composio's public toolkit directory.
// Usage: node scripts/generate-composio-apps.mjs
// The file is only a directory of names for browsing; connecting an app always goes through the person's own Composio account.
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SOURCE = "https://docs.composio.dev/toolkits";
const OUTPUT = fileURLToPath(new URL("../apps/web/src/pages/marketplace/composio-apps.json", import.meta.url));

const decode = text => text.replace(/&amp;/g, "&").replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const response = await fetch(SOURCE, { signal: AbortSignal.timeout(60_000) });
if (!response.ok) throw new Error(`Composio toolkit directory answered ${response.status}`);
const html = await response.text();
const apps = new Map();
for (const match of html.matchAll(/href="\/toolkits\/([a-z0-9_]+)"[^>]*>[\s\S]*?<span class="truncate[^"]*">([^<]+)<\/span>/g)) {
  const [, slug, name] = match;
  if (!apps.has(slug)) apps.set(slug, decode(name).trim());
}
if (apps.size < 500) throw new Error(`Only ${apps.size} toolkits found; the page layout probably changed.`);
const list = [...apps].sort((a, b) => a[1].localeCompare(b[1], "en", { sensitivity: "base" }));
writeFileSync(OUTPUT, JSON.stringify(list) + "\n");
console.log(`Wrote ${list.length} toolkits to ${OUTPUT}`);
