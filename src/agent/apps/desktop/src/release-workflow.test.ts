import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { readEngineWorkflow } from "../../../scripts/engine-workflow.mjs";

// Publication belongs to the canonical repository; Desktop preview upgrades are manual.
const repository = path.resolve(import.meta.dirname, "../../../../..");
const agent = path.join(repository, "src/agent");
const read = (name: string) => readFileSync(path.join(repository, name), "utf8");
const quality = readEngineWorkflow("agent-quality.yml");
const desktop = JSON.parse(readFileSync(path.join(agent, "apps/desktop/package.json"), "utf8"));
const windows = read("src/agent/apps/desktop/scripts/windows-installer.mjs");

describe("canonical Desktop preview release boundaries", () => {
  it("checks both owned dependency graphs with read-only CI credentials", () => {
    expect(quality).toContain("permissions:\n  contents: read");
    expect(quality).toContain("npm ci --ignore-scripts --no-audit --no-fund");
    expect(quality).toContain("npm ci --prefix src/agent");
    expect(quality).not.toContain("secrets.");
    expect(quality).not.toMatch(/--publish|gh release|npm publish/);
  });

  it("pins every third-party quality action to an immutable commit", () => {
    const actions = [...quality.matchAll(/uses:\s+([^\s#]+)/g)].map(match => match[1]);
    expect(actions.length).toBeGreaterThan(0);
    for (const action of actions) expect(action).toMatch(/@[0-9a-f]{40}$/);
  });

  it("gates ordinary and unified packaging on current source receipts", () => {
    expect(desktop.build.beforePack).toBe("./scripts/verify-release.cjs");
    expect(windows).toContain("scripts/verify-release.cjs");
    const continuity = read("src/agent/apps/desktop/scripts/release-continuity.mjs");
    expect(continuity).toContain("['desktop', 'web', 'local-server']");
    expect(continuity).toContain("Stale ${surface} build");
    expect(continuity).toContain("Modified ${surface} bundle");
  });

  it("keeps per-user upgrades and requires signature verification for an update", () => {
    expect(desktop.build.appId).toBe("com.mycellios.agent.desktop");
    expect(windows).toContain("perMachine: false");
    expect(windows).toContain("deleteAppDataOnUninstall: false");
    expect(windows).toContain("verifyUpdateCodeSignature: true");
    expect(windows).toContain("https://www.mycellios.com/downloads/desktop/updates/windows");
    expect(read("src/agent/apps/desktop/scripts/package-windows.mjs")).toContain("publish: 'never'");
  });

  it("builds current Mac sources while retaining pinned contribution runtime integrity", () => {
    const workflow = readEngineWorkflow("desktop-macos.yml");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toMatch(/^\s*pull_request:/m);
    expect(workflow).not.toContain("macos-build-input.tar.gz");
    expect(workflow).toContain("package-macos.mjs");
    expect(workflow).toContain("Build current source and qualify its packaged local server");
    expect(workflow).toContain("shasum -a 256 -c");
    expect(workflow).toContain("permissions:\n  contents: read");
  });
});
