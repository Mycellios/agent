import { explicitQuotaReset, providerQuotaReset } from "./provider-quota-wake.js";

const NATIVE_USAGE_LIMIT = "The native agent account has reached its usage limit. Check its plan or wait for the allowance to reset.";
const NATIVE_BILLING_REFUSAL = "402: The native agent subscription could not be used. Check the provider's billing settings.";
const RESET_MARKER = " Provider reset at ";

export function isNativeUsageLimit(error: unknown): error is Error {
  // The Desktop relay preserves the sanitized message across the process boundary.
  return error instanceof Error && (error.message === NATIVE_USAGE_LIMIT ||
    error.message.startsWith(NATIVE_USAGE_LIMIT + RESET_MARKER));
}

export function nativeQuotaResetAt(error: unknown, now: number): number | undefined {
  if (!isNativeUsageLimit(error)) return;
  return explicitQuotaReset(error.message.slice((NATIVE_USAGE_LIMIT + RESET_MARKER).length), now);
}

export function withNativeQuotaReset(error: Error, resetAt: number | undefined): Error {
  return isNativeUsageLimit(error) && resetAt !== undefined
    ? new Error(NATIVE_USAGE_LIMIT + RESET_MARKER + new Date(resetAt).toISOString()) : error;
}

/**
 * Some OpenCode releases log a quota refusal of the primary model (`small=false`, not
 * the title model) and leave the ACP prompt pending. Recognize only that diagnostic and
 * answer with the fixed usage-limit error; the CLI line never reaches the chat.
 */
export function openCodeQuotaDiagnostic(line: string): Error | undefined {
  if (/\bmessage="?stream error"?\s/.test(line) && /\bsmall=false\b/.test(line) &&
      /free usage limit reached|FreeUsageLimitError|GoUsageLimitError/i.test(line))
    return new Error(NATIVE_USAGE_LIMIT);
}

/** Classify structured provider refusals without exposing prompts, paths or credentials. */
export function nativeAgentProtocolError(value: unknown, fallback = "Native agent rejected the protocol request"): Error {
  if (value && typeof value === "object" && "code" in value && value.code === -32601)
    return new Error("The native agent does not support this protocol method.");
  const observations: string[] = [];
  const visit = (item: unknown, depth: number) => {
    if (depth > 4 || observations.length >= 24) return;
    if (typeof item === "string") {
      const text = item.slice(0, 8192);
      observations.push(text);
      if (text.startsWith("{")) {
        try { visit(JSON.parse(text), depth + 1); } catch { /* An ordinary provider message. */ }
      }
    } else if (typeof item === "number") observations.push(String(item));
    else if (item && typeof item === "object" && !Array.isArray(item)) {
      const fields = item as Record<string, unknown>;
      for (const key of ["code", "status", "type", "message", "details", "detail", "error", "data", "errors"])
        visit(fields[key], depth + 1);
    } else if (Array.isArray(item)) {
      for (const child of item.slice(0, 4)) visit(child, depth + 1);
    }
  };
  visit(value, 0);
  const details = observations.join("\n").toLowerCase();
  if (observations.includes("402") ||
      /\bbilling_error\b|claude code can(?:not|['’]t) use your claude subscription/.test(details)) {
    return new Error(NATIVE_BILLING_REFUSAL);
  }
  const message = /insufficient_quota|free-usage-exhausted|quota.{0,30}(exhaust|exceed)|usage limit|subscription.{0,30}limit|you(?:['’]ve| have) hit your limit\b/.test(details)
    ? NATIVE_USAGE_LIMIT
    : /rate.?limit|too many requests|\b429\b/.test(details)
      ? "The native agent provider is rate limiting requests. Wait before retrying."
      : /unauthenticated|authentication|invalid.{0,15}(api.?key|token)|not logged in|sign.?in required|\b401\b/.test(details)
        ? "The native agent needs you to sign in again. Check its account connection."
        : /model_not_found|model.{0,40}(unavailable|not found|not supported)|unknown model/.test(details)
          ? "The configured native agent model is unavailable for this account. Select an available model."
          : /permission.?denied|access.?denied|not authorized|forbidden|\b403\b/.test(details)
            ? "The native agent refused access. Check the account and tool permissions."
            : /context.{0,25}(window|length|limit)|maximum.{0,15}tokens|input.{0,15}too long/.test(details)
              ? "The native agent request exceeds the model context limit."
              : fallback;
  const resetAt = observations.reduce<number | undefined>((latest, observation) => {
    const reset = providerQuotaReset("openai-codex", observation, Date.now());
    return reset === undefined ? latest : Math.max(latest ?? 0, reset);
  }, undefined);
  return withNativeQuotaReset(new Error(message), resetAt);
}
