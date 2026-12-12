import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { checkAppUpdate, validateAppBundle } from "../../../scripts/apps/bundle.js";

const agent = fileURLToPath(new URL("../../../", import.meta.url));
const template = resolve(agent, "skills/create-mycellios-app/assets/template");
const temporary: string[] = [];
afterEach(() => {
  for (const dir of temporary.splice(0)) {
    if (dirname(resolve(dir)) !== resolve(tmpdir()) || !/^mycellios-app-(test|outside)-/.test(basename(dir))) throw Error("Unsafe test cleanup target");
    rmSync(dir, { recursive: true, force: true });
  }
});
function copy() {
  const dir = mkdtempSync(join(tmpdir(), "mycellios-app-test-")); temporary.push(dir);
  cpSync(template, dir, { recursive: true });
  return join(dir, "app.json");
}
function edit(file: string, mutate: (app: any) => void) {
  const app = JSON.parse(readFileSync(file, "utf8")); mutate(app);
  writeFileSync(file, JSON.stringify(app));
}
function cli(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "scripts/apps/validate.ts", ...args], {
    cwd: agent, encoding: "utf8", timeout: 30_000, env: { ...process.env, NODE_OPTIONS: "" },
  });
}

it("validates actual template files and canonical identity without executing them", async () => {
  const checked = await validateAppBundle(join(template, "app.json"));
  expect(checked.ok).toBe(true);
  const copied = copy();
  expect(await validateAppBundle(copied)).toEqual(checked);
});

it("detects a changed skill even when the definition remains unchanged", async () => {
  const file = copy();
  writeFileSync(join(dirname(file), "skills/protocol.md"), "Changed procedure");
  expect(await validateAppBundle(file)).toMatchObject({ ok: false, issues: [{ path: "assets.project-protocol" }] });
});

it("rejects missing and oversized resources", async () => {
  const file = copy();
  rmSync(join(dirname(file), "prompts/studio.md"));
  expect((await validateAppBundle(file)).ok).toBe(false);
  writeFileSync(join(dirname(file), "prompts/studio.md"), Buffer.alloc(8 * 1024 * 1024 + 1));
  expect((await validateAppBundle(file)).ok).toBe(false);
});

it("rejects a symlink escape even if its declared hash is correct", async () => {
  const file = copy();
  const outside = mkdtempSync(join(tmpdir(), "mycellios-app-outside-")); temporary.push(outside);
  writeFileSync(join(outside, "secret.md"), "outside scope");
  symlinkSync(outside, join(dirname(file), "prompts/linked"), "junction");
  edit(file, app => {
    app.assets[0].path = "prompts/linked/secret.md";
    app.assets[0].sha256 = createHash("sha256").update("outside scope").digest("hex");
  });
  expect(await validateAppBundle(file)).toMatchObject({ ok: false, issues: [{ message: "Asset resolves outside its bundle" }] });
});

it("bounds manifest parsing and does not echo invalid JSON contents", async () => {
  const file = copy();
  writeFileSync(file, "not-json-private-token-123");
  const result = cli([file, "--json"]);
  expect(result.status).toBe(1);
  expect(result.stdout + result.stderr).not.toContain("private-token-123");
  writeFileSync(file, " ".repeat(1024 * 1024 + 1));
  expect((await validateAppBundle(file)).ok).toBe(false);
});

it("checks prior bundle integrity as well as immutable-version rules", async () => {
  const previous = copy(), nextFile = copy();
  edit(nextFile, app => { app.name = "Updated app"; });
  const next = await validateAppBundle(nextFile);
  if (!next.ok) throw Error("Fixture invalid");
  expect(await checkAppUpdate(previous, next)).not.toEqual([]);
  writeFileSync(join(dirname(previous), "skills/protocol.md"), "corrupted previous version");
  expect(await checkAppUpdate(previous, next)).toMatchObject([{ path: "previous.assets.project-protocol" }]);
});

it("does not interpret terminal controls from hostile definition keys", () => {
  const file = copy();
  edit(file, app => { app.workflow.steps[0].bindings["bad\u001b[31m"] = { source: "input", field: "topic" }; });
  const result = cli([file]);
  expect(result.status).toBe(1);
  expect(result.stdout + result.stderr).not.toContain("\u001b");
  expect(result.stderr).toContain("\\u001b");
});

it("CLI exposes limits honestly and validates updates with meaningful exit codes", () => {
  const previous = copy(), next = copy();
  const result = cli([next, "--json"]);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, runtimeQualification: "not-run", authorization: "not-run", publication: "not-run" });
  edit(next, app => { app.description = "Changed"; });
  expect(cli([next, "--previous", previous, "--json"]).status).toBe(1);
  edit(next, app => { app.version = "1.0.1"; });
  expect(cli([next, "--previous", previous, "--json"]).status).toBe(0);
  expect(cli(["--unknown"]).status).toBe(2);
});

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
/** The template plus a chat launch card whose one option carries a bundled thumbnail. */
function withThumbnail(bytes: Buffer) {
  const file = copy();
  mkdirSync(join(dirname(file), "assets"), { recursive: true });
  writeFileSync(join(dirname(file), "assets/style-2d.png"), bytes);
  edit(file, app => {
    app.inputs.push({ id: "style", label: "Estilo", required: true, type: "choice", options: ["2D", "3D"] });
    app.screens[0].blocks.push({ id: "style-field", component: "field", field: "style" });
    app.assets.push({ id: "style-2d", path: "assets/style-2d.png", sha256: createHash("sha256").update(bytes).digest("hex") });
    app.launch = {
      version: "1", summary: "Crea un vídeo corto.", primary: "topic",
      sections: [{ id: "look", label: "Estilo", collapsed: false, fields: ["style"] }],
      presentation: { style: { options: { "2D": { thumbnail: "style-2d" } } } },
      quote: { step: "render", inputs: [] }, submit: { label: "Crear", step: "script" },
    };
  });
  return file;
}

it("admits a launch thumbnail that is a small bundled PNG", async () => {
  expect(await validateAppBundle(withThumbnail(PNG))).toMatchObject({ ok: true });
});

it("rejects a launch thumbnail over 200 KB or that is not really an image", async () => {
  const big = Buffer.concat([PNG, Buffer.alloc(200 * 1024)]);
  expect(await validateAppBundle(withThumbnail(big))).toMatchObject({ ok: false, issues: [{ path: "assets.style-2d", message: "Launch thumbnail exceeds 200 KB" }] });
  expect(await validateAppBundle(withThumbnail(Buffer.from("<svg onload=steal()></svg>")))).toMatchObject({
    ok: false, issues: [{ path: "assets.style-2d", message: "Launch thumbnail content is not PNG or WebP" }],
  });
});

it("exports the launch block in the structural schema as a closed object", () => {
  const schema = JSON.parse(cli(["--schema"]).stdout);
  expect(schema.properties.launch.additionalProperties).toBe(false);
  expect(schema.required).not.toContain("launch");
});

it("exports structural JSON Schema without suggesting it includes semantic checks", () => {
  const result = cli(["--schema"]);
  expect(result.status, result.stderr).toBe(0);
  const schema = JSON.parse(result.stdout);
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties.schemaVersion.const).toBe("mycellios.app/1");
});
