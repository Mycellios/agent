import { isDeepStrictEqual } from "node:util";
import type { Delivery } from "./deliveries.js";

const prose = new Set(["motivo", "siguiente_paso", "borrador", "visual"]);

function matches(field: string, expected: unknown, received: unknown) {
  if (prose.has(field) && typeof expected === "string") {
    return typeof received === "string" && received.trim().length > 0 && received.length <= 1600;
  }
  if (Array.isArray(expected)) {
    return (
      Array.isArray(received) &&
      received.every((value) => typeof value === "string") &&
      isDeepStrictEqual([...expected].sort(), [...received].sort())
    );
  }
  return expected === received;
}

/** Compare structured fields only. Never echo candidate content or grant an approval. */
export function grade(reference: Delivery, candidate: unknown) {
  const errors: string[] = [];
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
    errors.push("formato");
  } else {
    const values = candidate as Record<string, unknown>;
    if (Object.keys(values).some((key) => !Object.hasOwn(reference, key)))
      errors.push("claves_extra");
    for (const [field, expected] of Object.entries(reference)) {
      if (!Object.hasOwn(values, field) || !matches(field, expected, values[field]))
        errors.push(field);
    }
  }
  return {
    empresa: reference.empresa,
    caso: reference.caso,
    perfil: reference.perfil,
    contrato: errors.length ? "fallido" : "conforme",
    errores: errors,
    significado: "sin_evaluar",
    revision_humana: "pendiente",
  };
}
