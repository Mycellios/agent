import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { summarizeTaskCost } from "../../packages/core/src/task-cost.js";
import { measureCalls, validatePricing } from "../../packages/testkit/src/evals/measurement.js";
import type { Job, Profile } from "./pilot.js";

// Synthetic planning assumptions, not provider prices, invoices or observed usage.
const pricing = validatePricing({
  source: "Hipótesis ficticia por millón de tokens, sin caché",
  version: "coworkers-v1",
  input: 2,
  output: 8,
  cacheRead: 0,
  cacheWrite: 0,
});
const assumptions = {
  comercial: { entrada: 1800, salida: 400, minutos_revision: 4 },
  administracion: { entrada: 1400, salida: 300, minutos_revision: 3 },
  redes: { entrada: 2200, salida: 600, minutos_revision: 7 },
} satisfies Record<Profile, object>;

export const sampleBatch = {
  trabajos: 100,
  reintentos: 10,
  aceptados: 90,
  usd_hora_revision: 24,
  usd_fijos_lote: 30,
};
const batchSchema = z
  .strictObject({
    trabajos: z.int().positive(),
    reintentos: z.int().nonnegative(),
    aceptados: z.int().nonnegative(),
    usd_hora_revision: z.number().nonnegative(),
    usd_fijos_lote: z.number().nonnegative(),
  })
  .refine((batch) => batch.aceptados <= batch.trabajos);
const usd = (value: number) => Number(value.toFixed(6));

export function estimate(profile: Profile, batch = sampleBatch) {
  const lot = batchSchema.parse(batch);
  const work = assumptions[profile];
  const usage = measureCalls(
    [
      {
        id: "intento-ficticio",
        inputTokens: work.entrada,
        outputTokens: work.salida,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      },
    ],
    pricing,
  );
  if (usage.costUsd === null) throw Error("Falta el coste del escenario.");
  const review = (work.minutos_revision * lot.usd_hora_revision) / 60;
  const attempts = lot.trabajos + lot.reintentos;
  const total = (usage.costUsd + review) * attempts + lot.usd_fijos_lote;
  if (!Number.isFinite(total)) throw Error("Coste fuera de rango.");
  return {
    perfil: profile,
    modelo: pricing,
    por_intento: work,
    lote: lot,
    usd_modelo_intento: usd(usage.costUsd),
    usd_revision_intento: usd(review),
    usd_total_lote: usd(total),
    usd_por_trabajo: usd(total / lot.trabajos),
    usd_por_aceptado: lot.aceptados ? usd(total / lot.aceptados) : null,
  };
}

const identifier = z.string().min(1).max(64);
const tokens = z.int().nonnegative().nullable();
const receipt = z.strictObject({
  empresa: identifier,
  caso: identifier,
  perfil: identifier,
  datos: z.literal("ficticios"),
  duracion_ms: z.int().nonnegative(),
  revision_minutos: z.number().nonnegative().nullable(),
  usd_hora_revision: z.number().nonnegative().nullable(),
  usd_otros: z.number().nonnegative().nullable(),
  llamadas: z
    .array(
      z.strictObject({
        id: identifier,
        inputTokens: tokens,
        outputTokens: tokens,
        totalTokens: tokens,
        costSource: z.enum(["provider-reported", "pi-catalog-estimate"]).nullable(),
        costUsd: z.number().nonnegative().nullable(),
        costPending: z.boolean(),
      }),
    )
    .max(100),
});

/** One pre-scoped synthetic job, including any retries. No provider or database access. */
export function account(job: Job, raw: unknown) {
  const log = receipt.parse(raw);
  if (log.empresa !== job.empresa || log.caso !== job.caso || log.perfil !== job.perfil)
    throw Error("El recibo no corresponde al caso.");
  const byId = new Map(log.llamadas.map((call) => [call.id, call]));
  if (log.llamadas.some((call) => !isDeepStrictEqual(call, byId.get(call.id))))
    throw Error("Recibos contradictorios.");
  const calls = [...byId.values()];
  const metered = measureCalls(calls);
  const cost = summarizeTaskCost(
    job.caso,
    "completed",
    calls.map((call) => ({
      ...call,
      costUsd: call.costPending ? null : call.costUsd,
      runId: job.caso,
      parentRunId: null,
      usageSource: null,
    })),
  );
  const review =
    log.revision_minutos === null || log.usd_hora_revision === null
      ? null
      : (log.revision_minutos * log.usd_hora_revision) / 60;
  const total =
    cost.amountUsd === null || review === null || log.usd_otros === null
      ? null
      : cost.amountUsd + review + log.usd_otros;
  if ((total !== null && !Number.isFinite(total)) || (review !== null && !Number.isFinite(review)))
    throw Error("Coste fuera de rango.");
  return {
    datos: log.datos,
    empresa: job.empresa,
    caso: job.caso,
    perfil: job.perfil,
    duracion_ms: log.duracion_ms,
    llamadas: cost.modelCalls,
    tokens_entrada: metered.inputTokens,
    tokens_salida: metered.outputTokens,
    tokens_totales: metered.totalTokens,
    estado_modelo: cost.state,
    usd_modelo: cost.amountUsd,
    usd_revision: review === null ? null : usd(review),
    usd_otros: log.usd_otros,
    usd_total: total === null ? null : usd(total),
  };
}
