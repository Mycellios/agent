import type { AppLaunch, AppManifest } from "@mycellios/contracts";
import { expect, it } from "vitest";
import { initialLaunchValues, isLaunchValueValid, localizer, missingRequired, quoteInputs } from "./app-launch-card-model";

const inputs: AppManifest["inputs"] = [
  { id: "topic", label: "Tema", required: true, type: "text", maxLength: 40 },
  { id: "style", label: "Estilo", required: true, type: "choice", options: ["2D", "3D"] },
  { id: "seconds", label: "Duración", required: true, type: "number", min: 5, max: 60 },
  { id: "loud", label: "Música alta", required: false, type: "boolean" },
];
const launch: AppLaunch = {
  version: "1", summary: "Crea un vídeo.", primary: "topic",
  sections: [{ id: "look", label: "Estilo", collapsed: false, fields: ["style", "seconds", "loud"] }],
  presentation: { style: { auto: true, default: { auto: true } }, seconds: { default: 30 } },
  quote: { step: "render", inputs: ["style", "seconds"] },
  submit: { label: "Crear vídeo", step: "script" },
  locales: { en: { summary: "Make a video.", submit: "Create video", sections: { look: "Style" }, options: { style: { "2D": "Flat" } }, descriptions: { style: { "3D": "Depth" } } } },
};

it("starts from the manifest defaults and leaves a required field without one empty", () => {
  expect(initialLaunchValues(launch, inputs)).toEqual({ style: { auto: true }, seconds: 30, loud: false });
  expect(missingRequired(launch, inputs, initialLaunchValues(launch, inputs))).toEqual(["topic"]);
});

it("takes a valid suggestion from the conversation and ignores an invalid one", () => {
  const values = initialLaunchValues(launch, inputs, { topic: "El faro", style: "Anime", seconds: 90, loud: true });
  expect(values).toEqual({ topic: "El faro", style: { auto: true }, seconds: 30, loud: true });
  expect(missingRequired(launch, inputs, values)).toEqual([]);
});

it("accepts Automatic only on a choice that enables it", () => {
  const style = inputs[1]!, topic = inputs[0]!;
  expect(isLaunchValueValid(style, { auto: true }, true)).toBe(true);
  expect(isLaunchValueValid(style, { auto: true }, false)).toBe(false);
  expect(isLaunchValueValid(topic, { auto: true }, true)).toBe(false);
});

it("checks each type against its own bounds", () => {
  expect(isLaunchValueValid(inputs[0]!, "   ", false)).toBe(false);
  expect(isLaunchValueValid(inputs[0]!, "x".repeat(41), false)).toBe(false);
  expect(isLaunchValueValid(inputs[2]!, 4, false)).toBe(false);
  expect(isLaunchValueValid(inputs[2]!, Number.NaN, false)).toBe(false);
  expect(isLaunchValueValid(inputs[2]!, 60, false)).toBe(true);
  expect(isLaunchValueValid(inputs[3]!, "yes" as never, false)).toBe(false);
});

it("never reads inherited keys from a hostile suggestion or table", () => {
  const values = initialLaunchValues(launch, inputs, JSON.parse('{"__proto__":{"x":1},"topic":"ok"}'));
  expect(values.topic).toBe("ok");
  expect(localizer(launch, "en").option("__proto__", "toString")).toBe("toString");
});

it("passes only the inputs that feed the price to the quote", () => {
  expect(quoteInputs(launch, { topic: "x", style: "3D", seconds: 20, loud: true })).toEqual({ style: "3D", seconds: 20 });
});

it("localizes by language prefix and falls back to the base text", () => {
  const en = localizer(launch, "en-GB"), es = localizer(launch, "es-MX");
  expect([en.summary, en.submit, en.section("look", "Estilo"), en.option("style", "2D")]).toEqual(["Make a video.", "Create video", "Style", "Flat"]);
  expect(en.description("style", "3D", undefined)).toBe("Depth");
  expect([es.summary, es.submit, es.section("look", "Estilo"), es.option("style", "2D")]).toEqual(["Crea un vídeo.", "Crear vídeo", "Estilo", "2D"]);
  expect(localizer(launch, "fr").summary).toBe("Make a video.");
});
