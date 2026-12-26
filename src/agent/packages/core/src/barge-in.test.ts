import { afterEach, describe, expect, it } from "vitest";
import { isCallBargeIn, isInterimCallBargeIn } from "./barge-in.js";
import { spokenMemory } from "./echo.js";

const SPOKEN = "I'm here and hearing you";

describe("call barge-in", () => {
  afterEach(() => {
    spokenMemory.clear();
  });

  it.each(["stop", "Stop!", "WAIT", "hold on", "Hold on.", "pause", "no"])(
    "lets the interruption %j cut a reply short",
    (text) => {
      expect(isCallBargeIn(text)).toBe(true);
    },
  );

  it.each(["¡Espera!", "ALTO", "pausa", "detente", "cuelga", "Adiós", "adios"])(
    "cuts playback only for the final Spanish interruption %j",
    (text) => {
      expect(isInterimCallBargeIn(text)).toBe(false);
      expect(isCallBargeIn(text)).toBe(true);
    },
  );

  it.each(["vale", "sí", "gracias", "confirmo", "¡Para!", "¿Cuelga?", "¿Para?"])(
    "keeps playing through %j",
    (text) => expect(isCallBargeIn(text)).toBe(false),
  );

  it("ignores Spanish commands heard in the speaker output", () => {
    spokenMemory.remember("Espera para continuar. Si dices cuelga, me despido. Adiós.");
    for (const text of ["espera", "para", "cuelga", "adios"]) {
      expect(isCallBargeIn(text)).toBe(false);
    }
    expect(isCallBargeIn("pausa")).toBe(true);
  });

  it("guards the current reply even when playback lasts longer than the echo window", () => {
    spokenMemory.remember("Al terminar di cuelga.", Date.now() - 20_000);
    expect(isCallBargeIn("cuelga")).toBe(false);
    spokenMemory.remember("Otra respuesta.");
    expect(isCallBargeIn("cuelga")).toBe(true);
  });

  it("lets a sentence cut a reply short", () => {
    expect(isCallBargeIn("wait, what about the deploy")).toBe(true);
    expect(isInterimCallBargeIn("what about the deploy")).toBe(true);
  });

  it("keeps playing through a one-word backchannel", () => {
    expect(isCallBargeIn("yeah")).toBe(false);
    expect(isInterimCallBargeIn("yeah")).toBe(false);
    expect(isInterimCallBargeIn("stop")).toBe(false);
  });

  it("ignores the reply leaking back at the playback threshold", () => {
    spokenMemory.remember(SPOKEN);
    expect(isCallBargeIn("I am here what about that")).toBe(false);
    expect(isInterimCallBargeIn("I am here and hearing")).toBe(false);
  });

  it("ignores an empty transcript", () => {
    expect(isCallBargeIn("   ")).toBe(false);
    expect(isInterimCallBargeIn("")).toBe(false);
  });
});
