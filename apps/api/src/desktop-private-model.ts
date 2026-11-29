import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/pi-ai";
import type { AgentRunModel, ModelCallObserver } from "@mycellios/adapter-kit";
import { listPiCatalog, resolveRuntimeModel } from "@mycellios/adapters";
import type { Actor } from "@mycellios/contracts";
import { canonicalPiProviderId, referencesPrivateMico } from "@mycellios/contracts";
import { getLogger } from "@mycellios/logging";
import { z } from "zod";
import { desktopModelAccess } from "../../../packages/adapters/src/desktop-model-access.js";
import type { ModelBatch } from "../../../packages/adapters/src/desktop-model-batch.js";
import { HostedModelCreditsRequiredError } from "../../../packages/adapters/src/model-credit-observer.js";

/**
 * Model calls for Private Micos paid with the account's Mycellios Credits
 * (specs/private-mico/spec.md, Credits). A Private Mico keeps its conversation on its PC; only a
 * model call it chose to pay with Credits passes through here. Each request is one model call
 * on the deployment's hosted Credits path: the same Credit hold, receipt and settlement as a
 * cloud turn (hostedModelCreditObserver), no retries, and no conversation, thread, message or
 * run row. Nothing here logs content; only the Credit entry and its usage are kept.
 */

/** A Private Mico's window (400k characters) and tool results fit well under this. */
export const PRIVATE_MODEL_MAX_BODY_BYTES = 8 * 1024 * 1024;
export const PRIVATE_MODEL_MAX_OUTPUT_TOKENS = 32_000;
export const PRIVATE_MODEL_MAX_MESSAGES = 2_000;
export const PRIVATE_MODEL_MAX_TOOLS = 160;
export const PRIVATE_MODEL_CALLS_PER_MINUTE = 30;
export const PRIVATE_MODEL_CONCURRENT_CALLS = 2;
const LISTED_MODELS = 100;
/** Fields of a model that the PC may know; never a key, header or endpoint. */
const PUBLIC_MODEL_KEYS = ["id", "name", "api", "provider", "reasoning", "input", "cost", "contextWindow", "maxTokens", "compat"];

export type PrivateModelOpen = (
  config: AgentRunModel,
  context: Context,
  maxTokens: number,
  signal: AbortSignal,
) => Promise<{ read(): Promise<ModelBatch>; cancel(): Promise<void> }>;

export interface PrivateModelDeps {
  /** The deployment's hosted Credits provider and key, or null when Credits are off. */
  deployment(): { provider: string; key?: string } | null;
  /** The account's Credit observer; throws HostedModelCreditsRequiredError when not funded. */
  observer(actor: Pick<Actor, "userId" | "spaceId">): Promise<ModelCallObserver>;
  /** True when a Credit entry already exists for this call id. */
  callSeen(callId: string): Promise<boolean>;
  /** The models offered, as resolved for this provider (tests replace the catalog). */
  catalog?(provider: string): PrivateModelEntry[];
  open?: PrivateModelOpen;
  /** Content capture in telemetry would record the conversation; calls stop while it is on. */
  contentCaptured?(): boolean;
  now?(): number;
}

export interface PrivateModelEntry {
  id: string;
  label: string;
  /** The public part of the model, for the PC's own budgeting. */
  descriptor: Record<string, unknown>;
}

export class PrivateModelRefusal extends Error {
  constructor(readonly status: 400 | 402 | 404 | 409 | 429 | 503, readonly code: string, message: string) {
    super(message);
  }
}

const messageSchema = z
  .object({ role: z.enum(["user", "assistant", "toolResult"]) })
  .passthrough();
const callSchema = z.strictObject({
  op: z.literal("call"),
  /** Chosen once per call by the PC; a repeated id is refused, never run twice. */
  callId: z.string().uuid(),
  model: z.string().min(1).max(200),
  maxTokens: z.number().int().positive().optional(),
  context: z.strictObject({
    systemPrompt: z.string().max(PRIVATE_MODEL_MAX_BODY_BYTES).optional(),
    messages: z.array(messageSchema).min(1).max(PRIVATE_MODEL_MAX_MESSAGES),
    tools: z
      .array(z.object({ name: z.string().min(1).max(128), description: z.string(), parameters: z.unknown() }).passthrough())
      .max(PRIVATE_MODEL_MAX_TOOLS)
      .optional(),
  }),
});

function priced(descriptor: Record<string, unknown>) {
  const cost = descriptor.cost as { input?: unknown; output?: unknown } | undefined;
  return Number(cost?.input) > 0 || Number(cost?.output) > 0;
}

/** Catalog models of the Credits provider with a price a hold can bound; recommended first. */
export function creditsCatalog(provider: string): PrivateModelEntry[] {
  const cached = catalogCache.get(provider);
  if (cached && Date.now() - cached.at < 5 * 60_000) return cached.entries;
  const entries = buildCreditsCatalog(provider);
  catalogCache.set(provider, { at: Date.now(), entries });
  return entries;
}
const catalogCache = new Map<string, { at: number; entries: PrivateModelEntry[] }>();

function buildCreditsCatalog(provider: string): PrivateModelEntry[] {
  const canonical = canonicalPiProviderId(provider);
  const entries: PrivateModelEntry[] = [];
  const rows = listPiCatalog()
    .filter((entry) => entry.provider === canonical)
    .sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));
  for (const entry of rows) {
    const model = resolveRuntimeModel({ provider, id: entry.id }).model as unknown as Record<string, unknown> | undefined;
    if (!model) continue;
    const descriptor = Object.fromEntries(Object.entries(model).filter(([key]) => PUBLIC_MODEL_KEYS.includes(key)));
    if (!priced(descriptor)) continue;
    entries.push({ id: entry.id, label: entry.label, descriptor: { ...descriptor, baseUrl: "https://account-model.invalid" } });
    if (entries.length >= LISTED_MODELS) break;
  }
  return entries;
}

/** One Credit entry per PC call id, kept apart per account so ids never collide. */
export function privateModelCallId(userId: string, callId: string) {
  return `pmodel_${createHash("sha256").update(`${userId}\0${callId}`).digest("hex").slice(0, 40)}`;
}

const defaultOpen: PrivateModelOpen = async (config, context, maxTokens, signal) => {
  const cleanup = new Set<() => void>();
  const transport = desktopModelAccess(config, signal, cleanup, {
    runId: "private-model",
    userId: "private-model",
    operationKind: "answer",
    onUsage: undefined,
    push: () => undefined,
  }, "private").desktopTransport!;
  const remote = await transport.open(context, { maxTokens });
  return { read: remote.read as () => Promise<ModelBatch>, cancel: remote.cancel };
};

export function createPrivateModelService(deps: PrivateModelDeps) {
  const now = deps.now ?? Date.now;
  const accounts = new Map<string, { calls: number[]; active: number }>();
  const inFlight = new Set<string>();
  const catalog = deps.catalog ?? creditsCatalog;

  function admit(userId: string) {
    const current = now();
    const account = accounts.get(userId) ?? { calls: [], active: 0 };
    account.calls = account.calls.filter((at) => current - at < 60_000);
    if (account.active >= PRIVATE_MODEL_CONCURRENT_CALLS || account.calls.length >= PRIVATE_MODEL_CALLS_PER_MINUTE)
      throw new PrivateModelRefusal(429, "private_model_busy", "Too many Credit model calls right now. Try again shortly.");
    account.calls.push(current);
    account.active += 1;
    accounts.set(userId, account);
    return () => {
      account.active -= 1;
      if (!account.active && !account.calls.length) accounts.delete(userId);
    };
  }

  async function funded(actor: Pick<Actor, "userId" | "spaceId">) {
    const deployment = deps.deployment();
    if (!deployment) throw new PrivateModelRefusal(404, "credits_off", "Mycellios Credits are not offered on this server.");
    try {
      return { deployment, observer: await deps.observer(actor) };
    } catch (error) {
      if (error instanceof HostedModelCreditsRequiredError)
        throw new PrivateModelRefusal(402, "credits_required", "Add Mycellios Credits in Billing to use them here.");
      throw new PrivateModelRefusal(402, "credits_unavailable", "Your Mycellios Credits are unavailable right now.");
    }
  }

  return {
    /** What the PC may offer: the Credits models of this account, or why there are none. */
    async models(actor: Pick<Actor, "userId" | "spaceId">) {
      try {
        const { deployment } = await funded(actor);
        return {
          privateModel: 1 as const,
          available: true,
          models: catalog(deployment.provider).map(({ id, label, descriptor }) => ({ id, label, descriptor })),
        };
      } catch (error) {
        if (!(error instanceof PrivateModelRefusal)) throw error;
        return { privateModel: 1 as const, available: false, reason: error.code, models: [] };
      }
    },

    /** One model call, streamed as NDJSON batches; the last line carries the final message. */
    async call(actor: Pick<Actor, "userId" | "spaceId">, input: unknown, signal: AbortSignal): Promise<Response> {
      const parsed = callSchema.safeParse(input);
      // The rejected value is never echoed: it may be the person's private content.
      if (!parsed.success) throw new PrivateModelRefusal(400, "invalid_request", "Invalid model request.");
      const value = parsed.data;
      if (referencesPrivateMico(value.model)) throw new PrivateModelRefusal(400, "invalid_request", "Invalid model request.");
      if (deps.contentCaptured?.() ?? process.env.OTEL_CAPTURE_CONTENT === "true")
        throw new PrivateModelRefusal(503, "private_model_paused", "Credit calls for Private Micos are paused on this server.");
      const { deployment, observer: base } = await funded(actor);
      const entry = catalog(deployment.provider).find((item) => item.id === value.model);
      if (!entry) throw new PrivateModelRefusal(400, "model_unavailable", "This Credits model is not available for your account.");
      const callId = privateModelCallId(actor.userId, value.callId);
      // A call that may already have run (a lost answer, a resent request) is never run again.
      if (inFlight.has(callId) || (await deps.callSeen(callId)))
        throw new PrivateModelRefusal(409, "private_model_repeated", "This model call was already made. Its result is not sent again.");
      const release = admit(actor.userId);
      inFlight.add(callId);
      let reserved = false;
      const observer: ModelCallObserver = {
        beforeCall: (call) => {
          if (reserved) throw new Error("One model call per request.");
          reserved = true;
          // No run, thread or Mico exists for this call: only the account and Space pay for it.
          return base.beforeCall({ ...call, callId, runId: undefined });
        },
        afterCall: (reservation, usage) => base.afterCall(reservation, usage),
        ...(base.onRequestId ? { onRequestId: base.onRequestId.bind(base) } : {}),
      };
      const descriptorMax = Number(entry.descriptor.maxTokens) || PRIVATE_MODEL_MAX_OUTPUT_TOKENS;
      const maxTokens = Math.min(value.maxTokens ?? PRIVATE_MODEL_MAX_OUTPUT_TOKENS, descriptorMax, PRIVATE_MODEL_MAX_OUTPUT_TOKENS);
      const controller = new AbortController();
      const abort = () => controller.abort();
      signal.addEventListener("abort", abort, { once: true });
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        signal.removeEventListener("abort", abort);
        inFlight.delete(callId);
        release();
      };
      let remote: Awaited<ReturnType<PrivateModelOpen>>;
      try {
        remote = await (deps.open ?? defaultOpen)(
          { provider: deployment.provider, id: entry.id, apiKey: deployment.key, callObserver: observer, maxTokens },
          value.context as unknown as Context,
          maxTokens,
          controller.signal,
        );
      } catch (error) {
        finish();
        getLogger().warn("desktop.private_model.failed", { code: "open_failed", error: error instanceof Error ? error.name : "unknown" });
        throw new PrivateModelRefusal(503, "private_model_failed", "The Credits model could not start.");
      }
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        async pull(stream) {
          try {
            const batch = await remote.read();
            stream.enqueue(encoder.encode(`${JSON.stringify(batch)}\n`));
            if (batch.done) {
              finish();
              stream.close();
            }
          } catch {
            // Never retried: the PC reports an interrupted call and checks before asking again.
            await remote.cancel().catch(() => undefined);
            if (!controller.signal.aborted) getLogger().warn("desktop.private_model.failed", { code: "stream_failed" });
            stream.enqueue(encoder.encode(`${JSON.stringify({ failed: true })}\n`));
            finish();
            stream.close();
          }
        },
        async cancel() {
          controller.abort();
          await remote.cancel().catch(() => undefined);
          finish();
        },
      });
      return new Response(body, {
        headers: { "content-type": "application/x-ndjson", "cache-control": "no-store, no-transform", "x-accel-buffering": "no" },
      });
    },
  };
}

export type PrivateModelService = ReturnType<typeof createPrivateModelService>;
