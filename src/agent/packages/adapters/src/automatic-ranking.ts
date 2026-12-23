import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { activeRouteHold, type RouteHold } from "@mycellios/db";
import { z } from "zod";

const list = z.array(z.string().min(1).max(256)).min(1).max(10_000)
  .refine(rows => new Set(rows).size === rows.length);
const snapshot = z.object({
  version: z.literal(1),
  generatedAt: z.number().int().positive(),
  sourceUpdatedAt: z.number().int().positive(),
  rankings: z.object({ intelligence: list, coding: list, agentic: list }),
});
type Snapshot = z.infer<typeof snapshot>;
export type Specialty = keyof Snapshot["rankings"];
const hour = 3_600_000;

export function taskSpecialty(text: string, trigger: string): Specialty {
  const prompt = text.slice(0, 4096).normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/```|\b(?:codigo|programar|programa en|implementa|implement|compila|compile|depura\w*|refactor\w*|bug[s]?|pull request|typescript|javascript|python|sql|code|coding|debug\w*|unit tests?|pruebas unitarias|repositorio|codebase|github|stack trace|error de compilacion|fix the tests)\b/.test(prompt)) return "coding";
  if (["routine", "bot_message", "task_return", "delegation"].includes(trigger) ||
      /\b(?:automatiza\w*|automate|automation|workflow[s]?|flujo de trabajo|agentes?|agents?|agenda|calendario|calendar|schedule|envia|send|comprueba|busca y|search and|herramientas?|tools?)\b/.test(prompt)) return "agentic";
  return "intelligence";
}

// Only this operator-mounted file is read. Never fetch, or send a prompt to a ranking service.
let cache: { path: string; checked: number; value?: Snapshot } | undefined;
export async function readRankings(now = Date.now()) {
  const path = process.env.MYCELLIOS_MODEL_RANKINGS_PATH?.trim();
  if (!path || !isAbsolute(path)) return;
  if (!cache || cache.path !== path || now - cache.checked >= 60_000 || now < cache.checked) {
    const previous = cache?.path === path ? cache.value : undefined;
    let value = previous;
    try {
      const file = await open(path, "r");
      try {
        const stat = await file.stat();
        if (!stat.isFile() || stat.size > 4_194_304) throw new Error();
        const next = snapshot.parse(JSON.parse(await file.readFile("utf8")));
        if (next.sourceUpdatedAt <= next.generatedAt && next.generatedAt <= now + 60_000 &&
            next.sourceUpdatedAt >= (previous?.sourceUpdatedAt ?? 0) &&
            next.generatedAt >= (previous?.generatedAt ?? 0)) value = next;
      } finally {
        await file.close();
      }
    } catch {
      // A failed mount or malformed replacement cannot disable chat.
    }
    cache = { path, checked: now, value };
  }
  const data = cache.value;
  if (!data || now - data.sourceUpdatedAt > 48 * hour || now - data.generatedAt > 24 * hour) return;
  return data.rankings;
}

// Explicit aliases for variants whose benchmark slug differs from the catalog ID.
function aliases() {
  try {
    return z.record(z.string(), z.string().min(1).max(256))
      .parse(JSON.parse(process.env.MYCELLIOS_MODEL_RANKING_ALIASES || "{}"));
  } catch {
    return {};
  }
}

export type Candidate = { provider: string; credentialId: string; modelId: string; credentialUpdatedAt: Date; images?: boolean; recommended: boolean };
export function orderSubscriptions<T extends Candidate>(
  candidates: T[], ranking: readonly string[], holds: readonly RouteHold[], now = Date.now(), images = false,
): T[] {
  const ids: Record<string, string> = {
    "openai-codex:gpt-6.3-astra": "gpt-6-3-astra",
    "openai-codex:gpt-6.2-sol": "gpt-6-2-sol",
    "openai-codex:gpt-6.1-terra": "gpt-6-1-terra",
    ...aliases(),
  };
  const slugOf = (m: Candidate) => ids[m.provider + ":" + m.modelId] ?? m.modelId;
  const available = new Set(candidates.map(slugOf));
  const matches = ranking.filter(slug => available.has(slug));
  // One match alone gives no comparative evidence. Count positions among eligible models only.
  const positions = new Map((matches.length >= 2 ? matches : []).map((slug, index) => [slug, index]));
  const ranked = candidates.flatMap(candidate => {
    const { provider, modelId, credentialId, credentialUpdatedAt } = candidate;
    const position = positions.get(slugOf(candidate));
    if (position === undefined && !candidate.recommended) return [];
    const held = Boolean(activeRouteHold(holds, candidate, now));
    // Repeated real failures lower priority after cooldown. A successful retry clears the hold.
    const recent = holds.filter(h => h.provider === provider && (!h.credentialId || h.credentialId === credentialId) &&
      (!h.modelId || h.modelId === modelId) && h.updatedAt >= credentialUpdatedAt && now - h.updatedAt.getTime() < 12 * hour);
    const penalty = Math.min(5, recent.reduce((total, h) => total + h.failures, 0));
    return [{ candidate, held, score: (position ?? positions.size) + penalty }];
  });
  const compatible = images ? ranked.filter(({ candidate }) => candidate.images) : ranked;
  return (compatible.length ? compatible : ranked).sort((a, b) => Number(a.held) - Number(b.held) || a.score - b.score).map(r => r.candidate);
}
