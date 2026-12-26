import { describe, expect, it } from "vitest";
import { isFarewell } from "./farewell.js";

describe("isFarewell", () => {
  it.each([
    "That's all",
    "ok thanks, bye!",
    "Goodbye",
    "Gracias, cuelga.",
    "Vale, cuelga la llamada, por favor.",
    "¡Adiós!",
    "Adios, gracias.",
    "Hasta luego, muchas gracias.",
    "Finaliza la llamada",
    "Termina la llamada.",
    "Eso es todo, gracias.",
    "Nada más por hoy",
    "Nos vemos",
    "Eso es todo, adiós.",
    "Adiós, hasta luego",
    "Vale, nos vemos, adiós",
    "Nada más, gracias, adiós",
    "Vale, gracias, nada más por hoy, muchas gracias",
    "that'll be all for now",
    "hang up",
    "End the call.",
    "alright, I'm done, thanks",
  ])("hears %j as the end of the call", (text) => {
    expect(isFarewell(text)).toBe(true);
  });

  it.each([
    "No cuelgues.",
    "Vale, gracias, nada más por hoy, muchas gracias, vale",
    "No, hasta luego no.",
    "¿Cuelga la llamada?",
    "Cuelga cuando te lo diga",
    "Antes de colgar repite las órdenes",
    "¿Eso es todo?",
    "Dijo adiós",
    "Adiós y publica el mensaje",
    "Vale, gracias",
    "Sí, confirmo",
    "Cuelga y compra dos",
    "bye the way, can you check the deploy",
    "that's all wrong, redo it",
    "tell me about goodbye songs",
    "I'm done with the draft, what's next",
    "",
    "before we wrap up that's all I had on the deploy today",
  ])("keeps the call going for %j", (text) => {
    expect(isFarewell(text)).toBe(false);
  });
});
