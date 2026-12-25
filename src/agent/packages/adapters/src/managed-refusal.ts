/**
 * Expected managed-gateway refusals (free allowance, Credits, one running request).
 * They are answers, not failures: each one says what happened and what to do next.
 * Codes, not remote text, choose the sentence so a seller or proxy cannot rewrite it.
 */
const SENTENCES: Record<string, string> = {
  managed_free_daily_limit_reached:
    "You have used today's free Mycellios messages. They renew at 00:00 UTC, or choose another model.",
  managed_free_tier_exhausted:
    "This free model is busy right now. Try again in a few minutes or choose another model.",
  insufficient_contribution_credits:
    "You do not have enough Credits for this request. Add Credits or choose the free model.",
  managed_user_budget_exceeded:
    "This request would cost more Credits than the limit you set for it. Choose another model or raise the limit.",
  managed_submission_in_progress:
    "Another Mycellios request is still running on this account. Wait for it to finish, then try again.",
};

/** The sentence for a refusal code the person can act on; undefined for anything unexpected. */
export function managedRefusalText(code: unknown): string | undefined {
  return typeof code === "string" && Object.hasOwn(SENTENCES, code) ? SENTENCES[code] : undefined;
}

// The managed gateway sends these exact sentences only when it can prove nothing was submitted or charged.
const UNSENT_REFUSALS = new Set([
  "Mycellios reached its spending limit. No request was submitted.",
  "The model provider is temporarily unavailable. No request was submitted.",
]);

/** Whether a managed Mycellios model refused a call before anything was sent, so it cannot have a charge. */
export function isUnsentManagedRefusal(modelId: string, message: string): boolean {
  return modelId.startsWith("mycellios/managed/") && UNSENT_REFUSALS.has(message.trim());
}

/** The code our stream error frame carries, if any. */
export function managedRefusalCode(frame: unknown): unknown {
  const error = frame && typeof frame === "object" && "error" in frame ? frame.error : undefined;
  return error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
}

/** Read only the code of a bounded error body, leaving the caller's response untouched. */
export async function managedResponseRefusalCode(response: Response): Promise<unknown> {
  const text = await boundedText(response.clone(), 16_384);
  if (text === undefined) return undefined;
  try {
    const body: unknown = JSON.parse(text);
    const error = body && typeof body === "object" && "error" in body ? body.error : undefined;
    return error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  } catch {
    return undefined;
  }
}

async function boundedText(response: Response, maxBytes: number): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } catch {
    return undefined;
  }
}
