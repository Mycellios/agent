import type { AgentRunModel } from "@mycellios/adapter-kit";
import { readBoundedJsonResponse } from "@mycellios/core";
import { z } from "zod";

// A different gateway, account, vendor or funding source is never a cheaper variant.
const family =
  /^mycellios\/managed\/antseed\/(deepseek|gpt|claude|gemini|qwen|llama|mistral|grok|glm|kimi)(?:-|\d)/;
const decimal = z
  .string()
  .regex(/^(0|[1-9]\d{0,8})(\.\d{1,18})?$/)
  .transform((v) => {
    const [a, b = ""] = v.split(".");
    return BigInt(a + b.padEnd(18, "0"));
  });
const entry = z.object({
  id: z.string().regex(/^mycellios\/managed\/antseed\/[\w.-]{1,128}$/),
  processing: z.literal("external"),
  modality: z.literal("text"),
  available: z.boolean().optional(),
  creditEligible: z.boolean().optional(),
  task: z.enum(["chat", "text", "text-generation", "text_generation", "model"]).optional(),
  pricing: z.object({
    unit: z.literal("token"),
    currency: z.literal("credits"),
    serviceFeeBasisPoints: z.literal(400),
    input: decimal,
    output: decimal,
    request: decimal.optional(),
  }),
});

// Catalog prices only rank candidates. The ordinary quote and transactional cap
// still authorize the exact request. Never switch routes after a paid submission.
export async function followUpModel(model: AgentRunModel, base: string, transport: typeof fetch = fetch) {
  const vendor = family.exec(model.id)?.[1];
  if (!vendor || !model.apiKey) return model.id;
  const signal = AbortSignal.timeout(5000);
  try {
    const response = await transport(base + "/models", {
      method: "GET",
      signal,
      redirect: "error",
      headers: { ...model.headers, authorization: "Bearer " + model.apiKey, accept: "application/json" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return model.id;
    }
    const body = await readBoundedJsonResponse<{ data?: unknown }>(response, 4194304, signal);
    if (!Array.isArray(body.data)) return model.id;
    const candidates = body.data.flatMap((raw) => {
      const parsed = entry.safeParse(raw);
      if (!parsed.success) return [];
      const row = parsed.data;
      if (family.exec(row.id)?.[1] !== vendor || row.available === false || row.creditEligible === false)
        return [];
      return [
        { id: row.id, input: row.pricing.input, output: row.pricing.output, request: row.pricing.request ?? 0n },
      ];
    });
    const current = candidates.find((row) => row.id === model.id);
    if (!current) return model.id;
    return candidates.reduce((best, row) => {
      if (row.input > current.input || row.output > current.output || row.request > current.request) return best;
      const cost = (x: typeof row) => x.input * 2000n + x.output * 850n + x.request;
      return cost(row) < cost(best) ? row : best;
    }, current).id;
  } catch {
    return model.id;
  }
}
