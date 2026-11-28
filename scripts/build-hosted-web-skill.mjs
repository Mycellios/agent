#!/usr/bin/env node
// Copy skills/build-hosted-web (SKILL.md and its starter files) into the JSON module that
// the built-in skill list imports. Server bundles cannot read the skills folder at run time,
// so the JSON travels inside them. Run after editing the skill; a test fails while they differ.
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const skill = new URL("skills/build-hosted-web/", root);
const output = new URL("packages/adapters/src/hosted-web-skill.json", root);
export const HOSTED_WEB_STARTER_FILES = ["index.html", "styles.css", "app.js"];

export function readHostedWebSkill() {
  const read = (path) => readFileSync(new URL(path, skill), "utf8").replace(/\r\n/g, "\n");
  return {
    skillMd: read("SKILL.md"),
    starter: HOSTED_WEB_STARTER_FILES.map((path) => ({
      path,
      content: read(`assets/starter/${path}`),
    })),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(output, `${JSON.stringify(readHostedWebSkill(), null, 2)}\n`);
  console.log(`Wrote ${fileURLToPath(output)}`);
}
