import { randomUUID } from "node:crypto";
import type { PrivateCreditModel } from "@mycellios/contracts";
import type { PrivateModelAccess } from "./lanes.js";

/**
 * A Private Mico's model calls paid with Mycellios Credits (specs/private-mico/spec.md,
 * Credits). Only a Mico whose person allowed Credits in Desktop's dialog gets here. Each model
 * call is one request to `/api/desktop-relay/private-model` with the main window's own session;
 * the server holds, settles and keeps only usage. The conversation stays in the local store and
 * every tool still runs on this PC. A failed or lost call is never sent again.
 */

/** Errors shown in the chat, translated by the page. */
export const CREDITS_UNAVAILABLE = "Mycellios Credits are not available for Private Micos yet.";
export const CREDITS_REQUIRED = "Add Mycellios Credits in Billing to use them here.";
export const CREDITS_ACCOUNT_UNAVAILABLE = "Your Mycellios Credits are unavailable right now.";
export const CREDITS_MODEL_UNAVAILABLE = "This Credits model is not available for your account.";
export const CREDITS_SIGN_IN = "Sign in again to use Mycellios Credits.";
export const CREDITS_UNCERTAIN = "A Credits model call may have run without an answer, so it was not sent again.";

const MODELS_TTL_MS = 2 * 60_000;
/** One NDJSON line holds one batch; the server bounds batches at 2 MiB. */
const MAX_LINE_BYTES = 4 * 1024 * 1024;

type Entry = PrivateCreditModel & { descriptor: Record<string, unknown> };
type Listing = { available: true; models: Entry[] } | { available: false; reason: string } | null;
type Batch = { events: unknown[]; done: boolean; result?: unknown };

export interface PrivateCreditsDeps {
  /** POSTs JSON to the private model route with the main window's session (native headers). */
  post(body: unknown, signal?: AbortSignal): Promise<Response>;
  now?(): number;
}

function refusal(reason: string) {
  return reason === "credits_required" ? CREDITS_REQUIRED : reason === "credits_off" ? CREDITS_UNAVAILABLE : CREDITS_ACCOUNT_UNAVAILABLE;
}

async function errorText(response: Response) {
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  const message = typeof body?.error === "string" ? body.error : "";
  return message && message.length <= 300 ? message : "The Credits model could not answer.";
}

/** Reads one NDJSON line at a time from a streamed body. */
function lineReader(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return async (): Promise<string | null> => {
    for (;;) {
      const end = buffered.indexOf("\n");
      if (end >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 1);
        if (line.trim()) return line;
        continue;
      }
      const { value, done } = await reader.read();
      if (done) {
        const rest = buffered.trim();
        buffered = "";
        return rest || null;
      }
      buffered += decoder.decode(value, { stream: true });
      if (buffered.length > MAX_LINE_BYTES) throw new Error("The Credits model stream is too large.");
    }
  };
}

export function createPrivateCredits(deps: PrivateCreditsDeps) {
  const now = deps.now ?? Date.now;
  let cached: { at: number; listing: Listing } | undefined;

  /** The account's Credits models; null when this server has no route for them (older API). */
  async function listing(): Promise<Listing> {
    if (cached && now() - cached.at < MODELS_TTL_MS) return cached.listing;
    const response = await deps.post({ op: "models" }, AbortSignal.timeout(15_000));
    if (response.status === 404) {
      await response.body?.cancel();
      cached = { at: now(), listing: null };
      return null;
    }
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw new Error(CREDITS_SIGN_IN);
    }
    if (!response.ok) throw new Error(await errorText(response));
    const body = await response.json() as { privateModel?: unknown; available?: unknown; reason?: unknown; models?: unknown };
    let value: Listing = null;
    if (body?.privateModel === 1 && body.available === true && Array.isArray(body.models)) {
      const models = body.models.flatMap((item): Entry[] => {
        const entry = item as Partial<Entry> | null;
        return entry && typeof entry.id === "string" && typeof entry.label === "string" && entry.descriptor && typeof entry.descriptor === "object"
          ? [{ id: entry.id, label: entry.label, descriptor: entry.descriptor as Record<string, unknown> }]
          : [];
      });
      value = { available: true, models };
    } else if (body?.privateModel === 1) {
      value = { available: false, reason: typeof body.reason === "string" ? body.reason : "unavailable" };
    }
    cached = { at: now(), listing: value };
    return value;
  }

  async function entries() {
    const value = await listing();
    if (!value) throw new Error(CREDITS_UNAVAILABLE);
    if (!value.available) throw new Error(refusal(value.reason));
    return value.models;
  }

  /** One turn's transport. After a call whose outcome is unknown, it makes no further call. */
  function transport(entry: Entry) {
    let uncertain = false;
    return {
      model: entry.descriptor,
      async open(context: unknown, options: Record<string, unknown>) {
        if (uncertain) throw new Error(CREDITS_UNCERTAIN);
        const given = (context ?? {}) as { systemPrompt?: unknown; messages?: unknown; tools?: unknown };
        const controller = new AbortController();
        // A new id per call: the server refuses a repeated one instead of paying twice.
        const response = await deps.post({
          op: "call",
          callId: randomUUID(),
          model: entry.id,
          ...(typeof options.maxTokens === "number" ? { maxTokens: options.maxTokens } : {}),
          context: {
            ...(typeof given.systemPrompt === "string" ? { systemPrompt: given.systemPrompt } : {}),
            messages: given.messages,
            ...(Array.isArray(given.tools) && given.tools.length ? { tools: given.tools } : {}),
          },
        }, controller.signal).catch((error: unknown) => {
          // The request may have reached the server: its call is not made again in this turn.
          uncertain = true;
          throw error;
        });
        if (!response.ok || !response.body) {
          if (response.status === 404) cached = undefined;
          throw new Error(response.ok ? "The Credits model could not answer." : await errorText(response));
        }
        const next = lineReader(response.body);
        let finished = false;
        return {
          async read(): Promise<Batch> {
            try {
              const line = await next();
              if (line === null) throw new Error("The Credits model stream ended early.");
              const batch = JSON.parse(line) as Batch | { failed: true };
              if ("failed" in batch || !Array.isArray(batch.events) || typeof batch.done !== "boolean")
                throw new Error("The Credits model stream was interrupted.");
              if (batch.done) finished = true;
              return batch;
            } catch (error) {
              uncertain = true;
              throw error;
            }
          },
          async cancel() {
            if (finished) return;
            // Stopped mid-answer: the call ran and is settled by the server; none follows it.
            uncertain = true;
            controller.abort();
          },
        };
      },
    };
  }

  return {
    /** Ids and labels only, for the picker of a Mico that allowed Credits. */
    async models(): Promise<PrivateCreditModel[]> {
      return (await entries()).map(({ id, label }) => ({ id, label }));
    },
    /** The model access for one turn; refuses before the turn when the server cannot serve it. */
    async model(modelId: string): Promise<PrivateModelAccess> {
      const entry = (await entries()).find((item) => item.id === modelId);
      if (!entry) throw new Error(CREDITS_MODEL_UNAVAILABLE);
      const provider = typeof entry.descriptor.provider === "string" ? entry.descriptor.provider : "mycellios-credits";
      return { model: { provider, id: entry.id, desktopTransport: transport(entry), thinkingLevel: null } };
    },
    forget() {
      cached = undefined;
    },
  };
}

export type PrivateCredits = ReturnType<typeof createPrivateCredits>;
