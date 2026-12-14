import type { ProductEvent } from "@mycellios/contracts";
import { expect, it, vi } from "vitest";
import { firstVoiceSentence, followVoiceOpening } from "./voice-opening";

const scope = { after: 10, runId: "run", botId: "mico", signal: new AbortController().signal };

function events(...input: Array<Partial<ProductEvent>>) {
  return async function* () {
    for (const [index, update] of input.entries()) {
      yield { seq: 11 + index, type: "thread.progress", runId: "run", botId: "mico", ...update } as ProductEvent;
    }
  };
}

it("prepares one complete sentence from the submitted Mico's display stream", async () => {
  const prepare = vi.fn();
  await followVoiceOpening(async () => events(
    { seq: 7, payload: { streaming: true, text: "No leas una respuesta anterior." } },
    { runId: "other", payload: { streaming: true, text: "No leas otro turno." } },
    { type: "thread.message.created", payload: { role: "user" } },
    { payload: { text: "Actividad interna que no debe sonar." } },
    { payload: { streaming: true, text: "Confirma que recibiste" } },
    { payload: { streaming: true, delta: " la solicitud. El resto" } },
    { payload: { streaming: true, delta: "puede esperar." } },
  )(), scope, prepare);
  expect(prepare).toHaveBeenCalledExactlyOnceWith("Confirma que recibiste la solicitud.");
});

it("does not prepare after an approval pause or from marked-up output", async () => {
  const prepare = vi.fn();
  await followVoiceOpening(async () => events(
    { type: "run.waiting_input", payload: {} },
    { payload: { streaming: true, text: "No leas la petición." } },
  )(), scope, prepare);
  await followVoiceOpening(async () => events(
    { payload: { streaming: true, text: "La clave es [redacted]." } },
  )(), scope, prepare);
  expect(prepare).not.toHaveBeenCalled();
  expect(firstVoiceSentence("En total son 1.240,50 euros. Sigue leyendo.")).toBe("En total son 1.240,50 euros.");
});


it("wakes the authoritative snapshot even when a matching run already prepared its first sentence", async () => {
  const prepare = vi.fn();
  const durable = vi.fn();
  await followVoiceOpening(async () => events(
    { payload: { streaming: true, text: "La respuesta empieza aquí." } },
    { runId: "other", type: "thread.message.created", payload: { role: "bot" } },
    { payload: { streaming: true, delta: " Más texto que no abre otro clip." } },
    { type: "thread.message.created", payload: { role: "bot" } },
  )(), scope, prepare, durable);
  expect(prepare).toHaveBeenCalledExactlyOnceWith("La respuesta empieza aquí.");
  expect(durable).toHaveBeenCalledOnce();
});

it("keeps the stream for committed messages and completion after a long or formatted draft", async () => {
  const durable = vi.fn();
  const prepare = vi.fn();
  await followVoiceOpening(async () => events(
    { payload: { streaming: true, text: "**No leas borradores.**" } },
    { type: "thread.message.created", payload: { role: "bot" } },
    { type: "run.completed", payload: {} },
  )(), scope, prepare, durable);
  expect(prepare).not.toHaveBeenCalled();
  expect(durable).toHaveBeenCalledTimes(2);
});
