import { readFileSync } from "node:fs";
import { formatSkillsCatalogInstruction, parseSkillMd } from "@mycellios/core";
import { admitStaticBundle } from "@mycellios/core/node/hosted-web-bundle";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_AGENT_SKILLS, HOSTED_WEB_SKILL_NAME } from "./builtin-skills.js";
import { hostedAppTools } from "./hosted-app-tools.js";
import hostedWebSkillFiles from "./hosted-web-skill.json" with { type: "json" };
import { listAgentSkillRecords, skillReadFromTool } from "./skill-tools.js";

const skillDir = new URL("../../../skills/build-hosted-web/", import.meta.url);
const readSkillFile = (path: string) =>
  readFileSync(new URL(path, skillDir), "utf8").replace(/\r\n/g, "\n");

const emptySkillDb = {
  agentSkill: { findMany: vi.fn(async () => []) },
  botSkillPin: { findMany: vi.fn(async () => []) },
};
const owner = { userId: "user-1", spaceId: "space-1", botId: "bot-1" };

describe("Build hosted web skill", () => {
  it("ships the same SKILL.md and starter as skills/build-hosted-web", () => {
    // Regenerate with: node scripts/build-hosted-web-skill.mjs
    expect(hostedWebSkillFiles.skillMd).toBe(readSkillFile("SKILL.md"));
    expect(hostedWebSkillFiles.starter.map((file) => file.path)).toEqual([
      "index.html",
      "styles.css",
      "app.js",
    ]);
    for (const file of hostedWebSkillFiles.starter)
      expect(file.content).toBe(readSkillFile(`assets/starter/${file.path}`));
  });

  it("is a valid read-only built-in skill with its starter inline", async () => {
    const skill = BUILTIN_AGENT_SKILLS.find((entry) => entry.name === HOSTED_WEB_SKILL_NAME);
    expect(skill).toBeDefined();
    expect(skill!.description.length).toBeLessThanOrEqual(72);
    expect(parseSkillMd(skill!.content)).toMatchObject({
      name: HOSTED_WEB_SKILL_NAME,
      description: skill!.description,
    });
    for (const file of hostedWebSkillFiles.starter) {
      expect(skill!.content).toContain(`### ${file.path}`);
      expect(skill!.content).toContain(file.content.trimEnd());
    }

    const records = await listAgentSkillRecords(emptySkillDb as never, owner);
    expect(records.find((row) => row.name === HOSTED_WEB_SKILL_NAME)).toMatchObject({
      id: `builtin:${HOSTED_WEB_SKILL_NAME}`,
      source: "builtin",
      readOnly: true,
    });
    expect(formatSkillsCatalogInstruction(records)).toContain(`- ${HOSTED_WEB_SKILL_NAME}:`);
    const read = await skillReadFromTool(emptySkillDb as never, owner, {
      name: HOSTED_WEB_SKILL_NAME.toLowerCase(),
    });
    expect(JSON.stringify(read)).toContain("mycellios.use");
  });

  it("points app_write at the skill", () => {
    const write = hostedAppTools.find((tool) => tool.name === "app_write");
    expect(write?.description).toContain(`"${HOSTED_WEB_SKILL_NAME}"`);
  });

  it("starter passes hosted bundle admission with the storage grant", () => {
    const files = hostedWebSkillFiles.starter.map(({ path, content }) => ({
      path,
      base64: Buffer.from(content, "utf8").toString("base64"),
    }));
    const { bundle, bytes } = admitStaticBundle({ capabilities: ["storage"], files });
    expect(bundle.capabilities).toEqual(["storage"]);
    expect(bundle.files.map((file) => file.path).sort()).toEqual([
      "app.js",
      "index.html",
      "styles.css",
    ]);
    expect(bytes).toBeLessThan(64 * 1024);
  });

  it("starter loads the host runtime and keeps the platform rules", () => {
    const html = readSkillFile("assets/starter/index.html");
    const css = readSkillFile("assets/starter/styles.css");
    const js = readSkillFile("assets/starter/app.js");
    expect(html).toContain('<script src="_mycellios/runtime.js"></script>');
    expect(js).toContain('mycellios.use("storage")');
    expect(js).toMatch(/if \(!store\)/);
    // Flat fills only, and no browser storage the opaque sandbox lacks.
    for (const source of [html, css, js, readSkillFile("SKILL.md")])
      expect(source).not.toMatch(/(?:linear|radial|conic)-gradient\(/);
    expect(js).not.toMatch(/localStorage|sessionStorage|indexedDB|innerHTML/);
    // Every element the script looks up exists in the page.
    for (const [, id] of js.matchAll(/\$\("([a-z-]+)"\)/g)) expect(html).toContain(`id="${id}"`);
  });
});
