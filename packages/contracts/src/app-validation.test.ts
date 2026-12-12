import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { canonicalAppJson, type AppManifest } from "./app-manifest.js";
import { validateAppManifest, validateAppVersionChange } from "./app-validation.js";

const template = JSON.parse(readFileSync(new URL("../../../skills/create-mycellios-app/assets/template/app.json", import.meta.url), "utf8"));
const fresh = (): AppManifest => structuredClone(template);

it("admits the complete video studio's typed, review-gated local/Cloud definition", () => {
  expect(validateAppManifest(fresh())).toMatchObject({ ok: true });
});

const invalid: Array<[string, (app: any) => void]> = [
  ["an embedded login", app => { app.session = "custom-login"; }],
  ["arbitrary HTML", app => { app.screens[0].blocks[0] = { id: "injected", component: "html", html: "<script>steal()</script>" }; }],
  ["an event handler hidden in a known block", app => { app.screens[0].blocks[0].onclick = "steal()"; }],
  ["an unregistered shell action", app => { app.workflow.steps[0].action = "computer.shell"; }],
  ["an unsupported action version", app => { app.workflow.steps[0].actionVersion = "2.0.0"; }],
  ["missing required permissions", app => { app.permissions = ["media.voice", "media.render"]; }],
  ["unused capability expansion", app => { app.workflow.steps = [app.workflow.steps[0]]; app.screens = [app.screens[0], app.screens[1]]; }],
  ["a dependency cycle", app => { app.workflow.steps[1].dependsOn = ["render"]; }],
  ["an unknown dependency", app => { app.workflow.steps[1].dependsOn = ["missing"]; }],
  ["a disconnected step", app => { app.workflow.steps[1].dependsOn = []; }],
  ["a nonexistent entry", app => { app.workflow.entry = "missing"; }],
  ["duplicate steps", app => { app.workflow.steps.push(structuredClone(app.workflow.steps[0])); }],
  ["an output read before its producer", app => { app.workflow.steps[0].bindings.prompt = { source: "step", step: "voice", output: "audio" }; }],
  ["an image used as a voice", app => { app.workflow.steps[5].bindings.voice = { source: "step", step: "preview", output: "image" }; }],
  ["a nonexistent action output", app => { app.workflow.steps[1].bindings.text.output = "missing"; }],
  ["a missing action input", app => { app.workflow.steps[0].bindings = {}; }],
  ["a hidden required input", app => { app.screens[0].blocks = [app.screens[0].blocks[0]]; }],
  ["a hidden review", app => { app.screens[2].blocks.pop(); }],
  ["approval from an ordinary task", app => { app.workflow.steps[5].approvalStep = "script"; }],
  ["a review without its producer dependency", app => { app.workflow.steps[4].dependsOn = ["script"]; }],
  ["an undeclared target", app => { app.execution.environments = [app.execution.environments[0]]; }],
  ["paid fallback without consent", app => { app.execution.cloudFallback = "automatic"; }],
  ["automatic effect replay", app => { app.workflow.steps[0].automaticRetries = 1; }],
  ["fractional monetary microunits", app => { app.billing.maxMicrounitsPerRun = 0.5; }],
  ["negative resources", app => { app.execution.environments[0].memoryMb = -1; }],
  ["an inline secret field", app => { app.credentials = { token: "never-include-this" }; }],
  ["mutable project upgrades", app => { app.updates.existingProjects = "latest"; }],
  ["a missing instruction asset", app => { app.workflow.steps[0].instructions = ["missing"]; }],
];
it.each(invalid)("rejects %s", (_name, mutate) => {
  const app = fresh();
  mutate(app);
  expect(validateAppManifest(app).ok).toBe(false);
});

it.each(["../outside.md", "prompts/../../outside.md", "prompts/./a.md", "prompts//a.md", "C:/secret.md", "prompts\\a.md", "prompts/%2e%2e/a.md", "prompts/CON.md", "prompts/a./b.md", "prompts/a.js"])("rejects nonportable or executable asset paths: %s", path => {
  const app = fresh(); app.assets[0]!.path = path;
  expect(validateAppManifest(app).ok).toBe(false);
});

it("rejects case-colliding paths across Linux and Windows", () => {
  const app = fresh(); app.assets[1]!.path = app.assets[0]!.path.replace("studio", "Studio");
  expect(validateAppManifest(app).ok).toBe(false);
});

it("enforces immutable versions independently of JSON key order", () => {
  const original = fresh();
  const reordered = Object.fromEntries(Object.entries(original).reverse()) as AppManifest;
  expect(canonicalAppJson(reordered)).toBe(canonicalAppJson(original));
  expect(validateAppVersionChange(original, reordered)).toEqual([]);
  const changed = fresh(); changed.name = "Changed interface";
  expect(validateAppVersionChange(original, changed)).not.toEqual([]);
  changed.version = "1.0.1";
  expect(validateAppVersionChange(original, changed)).toEqual([]);
});

it("rejects identity changes and rollbacks while comparing versions numerically", () => {
  const prior = fresh(); prior.version = "1.10.0";
  const next = fresh(); next.version = "1.9.99";
  expect(validateAppVersionChange(prior, next)).not.toEqual([]);
  next.version = "2.0.0";
  expect(validateAppVersionChange(prior, next)).toEqual([]);
  next.id = "io.example.different";
  expect(validateAppVersionChange(prior, next)).not.toEqual([]);
});

const sha = (n: number) => String(n).padStart(64, "a");
/** The video studio plus a chat launch card with a style choice, a duration and a collapsed group. */
const withLaunch = (): any => {
  const app: any = fresh();
  app.inputs.push(
    { id: "style", label: "Estilo", required: true, type: "choice", options: ["2D", "3D", "Cartoon"] },
    { id: "seconds", label: "Duración", required: true, type: "number", min: 5, max: 60 },
    { id: "loud", label: "Música alta", required: false, type: "boolean" },
  );
  app.screens[0].blocks.push(
    { id: "style-field", component: "field", field: "style" },
    { id: "seconds-field", component: "field", field: "seconds" },
    { id: "loud-field", component: "field", field: "loud" },
  );
  app.assets.push({ id: "style-2d", path: "assets/style-2d.png", sha256: sha(1) });
  app.launch = {
    version: "1", summary: "Crea un vídeo corto con un estilo a elegir.", primary: "topic",
    sections: [
      { id: "look", label: "Estilo", collapsed: false, fields: ["style"] },
      { id: "more", label: "Más ajustes", collapsed: true, fields: ["seconds", "loud"] },
    ],
    presentation: {
      style: { auto: true, default: { auto: true }, options: { "2D": { description: "Dibujo plano", thumbnail: "style-2d" } } },
      seconds: { default: 30, unit: "s", step: 5 },
      loud: { default: false },
    },
    quote: { step: "render", inputs: ["style", "seconds"] },
    submit: { label: "Crear vídeo", step: "script" },
    locales: { en: { summary: "Make a short video.", submit: "Create video", sections: { look: "Style" }, inputs: { style: "Style" }, options: { style: { "2D": "2D" } } } },
  };
  return app;
};

it("admits a complete chat launch card and leaves apps without one unchanged", () => {
  expect(validateAppManifest(withLaunch())).toMatchObject({ ok: true });
  expect(validateAppManifest(fresh())).toMatchObject({ ok: true });
});

const invalidLaunch: Array<[string, (app: any) => void]> = [
  ["an unknown key in the block", app => { app.launch.html = "<b>x</b>"; }],
  ["an unknown key in a hint", app => { app.launch.presentation.style.onclick = "x()"; }],
  ["another card protocol version", app => { app.launch.version = "2"; }],
  ["an unknown main field", app => { app.launch.primary = "missing"; }],
  ["a main field that is not text or choice", app => { app.launch.primary = "seconds"; app.launch.sections[1].fields = ["loud"]; }],
  ["a field listed twice", app => { app.launch.sections[1].fields.push("style"); }],
  ["the main field repeated in a section", app => { app.launch.sections[0].fields.push("topic"); }],
  ["an unknown field in a section", app => { app.launch.sections[0].fields.push("missing"); }],
  ["duplicate sections", app => { app.launch.sections[1].id = "look"; }],
  ["too many sections", app => { app.launch.sections = Array.from({ length: 5 }, (_, i) => ({ id: `s${i}`, label: "S", collapsed: true, fields: [`f${i}`] })); }],
  ["too many visible fields", app => {
    for (let i = 0; i < 12; i++) {
      app.inputs.push({ id: `extra${i}`, label: "E", required: false, type: "boolean" });
      app.screens[0].blocks.push({ id: `extra${i}-field`, component: "field", field: `extra${i}` });
    }
    app.launch.sections[0].fields.push(...Array.from({ length: 12 }, (_, i) => `extra${i}`));
  }],
  ["an artifact input on the card", app => {
    app.inputs.push({ id: "clip", label: "Clip", required: false, type: "artifact", mediaTypes: ["video"] });
    app.screens[0].blocks.push({ id: "clip-field", component: "field", field: "clip" });
    app.launch.sections[1].fields.push("clip");
  }],
  ["automatic on a number", app => { app.launch.presentation.seconds.auto = true; }],
  ["a unit on a choice", app => { app.launch.presentation.style.unit = "s"; }],
  ["a step larger than the range", app => { app.launch.presentation.seconds.step = 100; }],
  ["a default outside the number bounds", app => { app.launch.presentation.seconds.default = 90; }],
  ["a default that is not an option", app => { app.launch.presentation.style.default = "Anime"; }],
  ["an automatic default without auto enabled", app => { delete app.launch.presentation.style.auto; }],
  ["a text default over its bound", app => { app.launch.presentation.topic = { default: "x".repeat(1001) }; }],
  ["details for an unknown option", app => { app.launch.presentation.style.options.Anime = { description: "x" }; }],
  ["a thumbnail that is not an asset", app => { app.launch.presentation.style.options["2D"].thumbnail = "missing"; }],
  ["a thumbnail outside assets/", app => { app.assets[app.assets.length - 1].path = "prompts/style.png"; }],
  ["a thumbnail that is not an image", app => { app.launch.presentation.style.options["2D"].thumbnail = "studio-directions"; }],
  ["an over-long description", app => { app.launch.presentation.style.options["2D"].description = "x".repeat(121); }],
  ["a required input missing from the card without a default", app => { app.launch.sections[1].fields = ["loud"]; delete app.launch.presentation.seconds; }],
  ["a priced step that does not exist", app => { app.launch.quote.step = "missing"; }],
  ["a priced step that is a review", app => { app.launch.quote.step = "review-voice"; }],
  ["a quote input that does not exist", app => { app.launch.quote.inputs.push("missing"); }],
  ["an input bound to the priced step but left out of the quote", app => { app.launch.quote = { step: "script", inputs: ["style"] }; }],
  ["a submit label that is too long", app => { app.launch.submit.label = "x".repeat(41); }],
  ["a submit step that is not the entry", app => { app.launch.submit.step = "render"; }],
  ["a locale for an unknown section", app => { app.launch.locales.en.sections.ghost = "Ghost"; }],
  ["a locale option that does not exist", app => { app.launch.locales.en.options.style.Anime = "Anime"; }],
  ["a locale for an unsupported language", app => { app.launch.locales.fr = { summary: "x" }; }],
];
it.each(invalidLaunch)("rejects a launch card with %s", (_name, mutate) => {
  const app = withLaunch();
  mutate(app);
  const result = validateAppManifest(app);
  expect(result.ok).toBe(false);
  if (!result.ok) {
    // The rejection must come from the launch card, not from an unrelated fixture slip.
    expect(result.issues.filter(issue => /^launch|^inputs\./.test(issue.path))).not.toEqual([]);
    expect(result.issues.filter(issue => issue.path === "screens")).toEqual([]);
  }
});

it("accepts a required input that is off the card when it has a default", () => {
  const app = withLaunch();
  app.launch.sections[1].fields = ["loud"];
  app.launch.presentation.seconds = { default: 30 };
  expect(validateAppManifest(app)).toMatchObject({ ok: true });
});

it("requires every input bound to the priced step to feed the quote", () => {
  const app = withLaunch();
  app.launch.quote = { step: "script", inputs: ["topic"] };
  expect(validateAppManifest(app)).toMatchObject({ ok: true });
});

it("includes the card in the immutable manifest identity", () => {
  const original = withLaunch();
  const edited = withLaunch(); edited.launch.submit.label = "Lanzar";
  expect(canonicalAppJson(original)).not.toBe(canonicalAppJson(edited));
  expect(validateAppVersionChange(original, edited)).not.toEqual([]);
  edited.version = "1.0.1";
  expect(validateAppVersionChange(original, edited)).toEqual([]);
});
