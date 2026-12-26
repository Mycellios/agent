import { createHash } from "node:crypto";
import { MANAGED_FREE_MODEL_ID, MAX_MODEL_CONTEXT_WINDOW, MAX_MODEL_MAX_TOKENS } from "@mycellios/contracts";
import { readBoundedJsonResponse } from "@mycellios/core";
import { createOpenAiCompatibleFetch } from "./pi-openai-compatible-provider.js";

/** Limits that one Mycellios catalog route publishes for admission planning. */
export interface MycelliosModelLimits {
  contextWindow: number;
  maxTokens?: number;
}

const TTL_MS = 5 * 60_000;
interface MycelliosCatalogRead {
  limits: Map<string, MycelliosModelLimits>;
  /** Every id the account catalog lists, with or without published limits. */
  ids: Set<string>;
  backupIds: string[];
}
const cache = new Map<string, { expiresAt: number; limits: Promise<MycelliosCatalogRead> }>();
/** The coordinator can answer slowly under load; a run keeps the last good read instead. */
const READ_TIMEOUT_MS = 15_000;
const LAST_GOOD_MAX_AGE_MS = 6 * 60 * 60_000;
const lastGood = new Map<string, { at: number; read: MycelliosCatalogRead }>();
/** How old a good read may be to answer a turn at once while it is refreshed. */
const STALE_SERVE_MS = 30 * 60_000;
const refreshing = new Set<string>();

const tokenCount = (value: unknown, max: number): number | undefined =>
  Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max
    ? (value as number)
    : undefined;

/** Per-model limits from the canonical catalog; models without them are omitted. */
export function parseMycelliosModelLimits(body: unknown): Map<string, MycelliosModelLimits> {
  const limits = new Map<string, MycelliosModelLimits>();
  const aliases = new Map<string, MycelliosModelLimits | null>();
  const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
  if (!Array.isArray(data)) return limits;
  for (const item of data) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const contextWindow = tokenCount(row.context_length, MAX_MODEL_CONTEXT_WINDOW);
    if (typeof row.id !== "string" || contextWindow === undefined) continue;
    const maxTokens = tokenCount(row.max_output_tokens, MAX_MODEL_MAX_TOKENS);
    const entry = {
      contextWindow,
      ...(maxTokens !== undefined && maxTokens < contextWindow ? { maxTokens } : {}),
    };
    limits.set(row.id, entry);
    if (row.available === false || !row.id.startsWith("mycellios/managed/antseed/") || !Array.isArray(row.aliases)) continue;
    for (const alias of row.aliases) {
      if (typeof alias === "string" && alias.startsWith("mycellios/managed/antseed/") && alias !== row.id)
        aliases.set(alias, aliases.has(alias) ? null : entry);
    }
  }
  for (const [id, entry] of aliases) if (entry && !limits.has(id)) limits.set(id, entry);
  return limits;
}

/**
 * Read-only catalog lookup, cached briefly per endpoint and key. Failures yield
 * no limits so the saved connection values still apply; this never calls a model.
 */
export async function readMycelliosModelLimits(
  baseUrl: string,
  apiKey: string,
  modelId: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal; now?: number } = {},
): Promise<MycelliosModelLimits | undefined> {
  try {
    const limits = (await readMycelliosCatalog(baseUrl, apiKey, options)).limits.get(modelId);
    if (limits || !modelId.startsWith("mycellios/managed/")) return limits;
    return (await readMycelliosCatalog(baseUrl, apiKey, options, true)).limits.get(modelId);
  } catch {
    return undefined;
  }
}

/**
 * Whether the account catalog currently lists `modelId`. A saved enabled id can outlive the
 * route that served it; undefined means the catalog could not be read, so nothing is inferred.
 */
export async function mycelliosCatalogServes(
  baseUrl: string,
  apiKey: string,
  modelId: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal; now?: number } = {},
): Promise<boolean | undefined> {
  try {
    return (await readMycelliosCatalog(baseUrl, apiKey, options)).ids.has(modelId);
  } catch {
    return undefined;
  }
}

/** Compare catalog identities, including AntSeed aliases, before choosing another model. */
export async function managedBackupIds(baseUrl: string, apiKey: string, current: string,
  options: { fetch?: typeof fetch } = {}) {
  let catalog = await readMycelliosCatalog(baseUrl, apiKey, options);
  if (!catalog.backupIds.length) catalog = await readMycelliosCatalog(baseUrl, apiKey, options, true);
  const active = catalog.limits.get(current);
  return catalog.backupIds.filter(id => id !== current && catalog.limits.get(id) !== active);
}

/**
 * The managed routes Automatic may fall back to: whether the exact-zero free route is listed,
 * and the paid ids. An unreadable catalog offers only the free route, which cannot charge.
 */
export async function managedAutomaticIds(baseUrl: string, apiKey: string,
  options: { fetch?: typeof fetch } = {}): Promise<{ free: boolean; paid: string[] }> {
  try {
    let catalog = await readMycelliosCatalog(baseUrl, apiKey, options);
    if (!catalog.backupIds.length) catalog = await readMycelliosCatalog(baseUrl, apiKey, options, true);
    return { free: catalog.ids.has(MANAGED_FREE_MODEL_ID), paid: catalog.backupIds };
  } catch {
    return { free: true, paid: [] };
  }
}

function readMycelliosCatalog(
  baseUrl: string,
  apiKey: string,
  options: { fetch?: typeof fetch; signal?: AbortSignal; now?: number },
  refreshManaged = false,
): Promise<MycelliosCatalogRead> {
  const now = options.now ?? Date.now();
  const key = `${baseUrl}\n${createHash("sha256").update(apiKey).digest("hex")}\n${refreshManaged}`;
  let entry = cache.get(key);
  if (!entry || entry.expiresAt <= now) {
    // An expired read with a recent good one: the turn takes the good one at once and one
    // refresh replaces it behind the turn (specs/warm-turn-context), instead of every turn
    // after expiry waiting up to READ_TIMEOUT_MS for the coordinator.
    const previous = lastGood.get(key);
    const stale = previous && Date.now() - previous.at < STALE_SERVE_MS ? previous.read : undefined;
    if (stale && refreshing.has(key)) return Promise.resolve(stale);
    // A refresh behind the turn must not end with the turn that started it.
    const signal = AbortSignal.any([
      AbortSignal.timeout(READ_TIMEOUT_MS),
      ...(options.signal && !stale ? [options.signal] : []),
    ]);
    const limits = (async () => {
      const fetcher = createOpenAiCompatibleFetch(options.fetch);
      const base = baseUrl.replace(/\/+$/, "");
      const init = {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        signal,
        headers: {
          authorization: `Bearer ${apiKey}`,
          accept: "application/json",
          "x-mycellios-funding": "contribution-credits",
        },
      } satisfies RequestInit;
      if (refreshManaged) {
        // The canonical catalog does not wait for external discovery to finish.
        const refreshed = await fetcher(`${base}/managed/catalog`, init);
        await refreshed.body?.cancel();
        if (!refreshed.ok) throw new Error("Mycellios managed model catalog is temporarily unavailable.");
      }
      const response = await fetcher(`${base}/models`, init);
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Mycellios model catalog is temporarily unavailable.");
      }
      const body = await readBoundedJsonResponse(response, 4_194_304, signal);
      const data = body && typeof body === "object" ? (body as { data?: unknown }).data : undefined;
      const ids = new Set(
        (Array.isArray(data) ? data : []).flatMap((row) =>
          row && typeof row === "object" && typeof (row as { id?: unknown }).id === "string"
            ? [(row as { id: string }).id]
            : [],
        ),
      );
      const limits = parseMycelliosModelLimits(body);
      for (const id of limits.keys()) ids.add(id);
      const backupIds = (Array.isArray(data) ? data : []).flatMap(row =>
        row?.available !== false && typeof row?.id === "string" && row.id.startsWith("mycellios/managed/") &&
        row.id !== "mycellios/managed/free" && limits.has(row.id) ? [row.id as string] : []);
      const read = { limits, ids, backupIds };
      lastGood.set(key, { at: Date.now(), read });
      return read;
    })();
    if (stale) {
      cache.delete(key);
      refreshing.add(key);
      limits
        .then(
          (read) => { cache.set(key, { expiresAt: now + TTL_MS, limits: Promise.resolve(read) }); },
          // A failed refresh is not kept; the next turn asks again.
          () => undefined,
        )
        .finally(() => refreshing.delete(key));
      return Promise.resolve(stale);
    }
    // A slow or failed read falls back to the last good one, so a coordinator hiccup cannot
    // shrink every model to the connection-wide default window and fail the turn.
    const guarded = limits.catch((error: unknown) => {
      const previous = lastGood.get(key);
      if (previous && Date.now() - previous.at < LAST_GOOD_MAX_AGE_MS) return previous.read;
      throw error;
    });
    entry = { expiresAt: now + TTL_MS, limits: guarded };
    cache.set(key, entry);
    // A failed read is retried on the next run instead of being cached.
    limits.catch(() => {
      if (cache.get(key) === entry) cache.delete(key);
    });
  }
  return entry.limits;
}

/** Test seam: forget cached catalog reads. */
export function clearMycelliosModelLimits(): void {
  cache.clear();
  lastGood.clear();
  refreshing.clear();
}
