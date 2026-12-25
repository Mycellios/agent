import { pendingManagedCharge } from "@mycellios/contracts";

/** A model call failed for a reason that should clear on its own, such as an overloaded provider. */
export class TransientModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientModelError";
  }
}

/**
 * The user's model provider rejected the key, hit a credit or usage limit, or no longer serves
 * the model. The user fixes it in their provider account or connection settings; not a server fault.
 */
export class ModelAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelAccountError";
  }
}

/**
 * The model returned nothing usable: an empty reply, a malformed tool call, or output cut off
 * by its limit. The provider and the runtime worked; another try or another model fixes it.
 */
export class ModelOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelOutputError";
  }
}

function errorFacts(value: unknown) {
  const text: string[] = [];
  const statuses = new Set<number>();
  const seen = new Set<object>();
  const visit = (item: unknown, depth: number) => {
    if (depth > 4 || item == null) return;
    if (typeof item === "string") {
      text.push(item);
      return;
    }
    if (typeof item !== "object" || seen.has(item)) return;
    seen.add(item);
    const record = item as Record<string, unknown>;
    for (const key of ["message", "errorMessage", "name", "code", "type"]) {
      if (typeof record[key] === "string") text.push(record[key] as string);
    }
    for (const key of ["status", "statusCode", "httpStatus"]) {
      if (typeof record[key] === "number") statuses.add(record[key] as number);
    }
    for (const key of ["response", "cause", "details", "diagnostics", "data", "error"]) {
      visit(record[key], depth + 1);
    }
    if (Array.isArray(item)) for (const child of item) visit(child, depth + 1);
  };
  visit(value, 0);
  for (const detail of text) {
    for (const match of detail.matchAll(
      /(?:\b(?:http(?:\s+status(?:\s+code)?)?|status(?:\s+code)?|error\s+code)\s*[:=]?\s*|^\s*)([45]\d{2})\b/gi,
    )) {
      statuses.add(Number(match[1]));
    }
    // Pi's OpenAI-compatible provider writes the status in brackets: "[model] [402]: …".
    for (const match of detail.matchAll(/\[([45]\d{2})\]:/g)) statuses.add(Number(match[1]));
  }
  // Some gateways wrap a concurrency refusal in their authentication error.
  // Ignore only that wrapper; genuine credential failures still take precedence.
  const normalized = text.join(" ").replace(
    /\bauthentication failed\s*(?=\(\s*status\s*:\s*503\s*\)\s*:\s*\{\s*"error"\s*:\s*"too many concurrent requests"\s*\})/gi,
    "",
  );
  return { text: normalized.toLowerCase(), statuses };
}

/** Transport timeouts may expire before the model request's overall budget. */
export function isProviderTimeout(error: unknown): boolean {
  return /timed? out|timeout/.test(errorFacts(error).text);
}

/** Only provider availability failures may advance the user's explicit chain. */
export function isRetryableProviderUnavailable(error: unknown): boolean {
  const { text, statuses } = errorFacts(error);
  if (pendingManagedCharge(text)) return false;
  // The OpenCode Go gateway reports its own malformed upstream reply as a 400.
  // That is a transport failure before any effect, not the caller's request, and
  // it can clear on the next attempt. Keep every other 400 permanent.
  if (
    statuses.has(400) &&
    /upstream response was not valid json|upstream request failed[^.]*invalid json/.test(text)
  )
    return true;
  // OpenCode (Zen/Go) reports an empty balance as HTTP 401 `CreditsError`. The key is fine; the
  // account is out of credit, so a backup on another connection can serve the turn. A genuinely
  // rejected key never says this, and keeps failing as before.
  if (
    statuses.has(401) &&
    /\bcreditserror\b|insufficient (?:balance|credits?|funds)|no credits remaining|out of credits/.test(text) &&
    !/invalid[_ ]api[_ ]key|invalid (?:credential|token)|(?:expired|revoked|missing) (?:api )?(?:key|credential|token)/.test(text)
  )
    return true;
  if (statuses.has(400) || statuses.has(401)) return false;
  // Kimi For Coding reports an exhausted usage window as HTTP 403. errorFacts lowercases text.
  if (
    statuses.has(403) &&
    /you['\u2019]ve reached your (?:5-hour usage limit|weekly \(7-day\) usage limit|monthly usage limit|usage limit for this billing cycle)/.test(
      text,
    )
  ) {
    return true;
  }
  // The ChatGPT subscription (Codex) runtime reports an exhausted usage window without a status.
  if (/you have hit your chatgpt usage limit/.test(text)) return true;
  // The Mycellios free allowance (managed-refusal.ts): another model can still answer.
  if (/used today's free mycellios messages|this free model is busy right now/.test(text)) return true;
  if (
    [400, 401, 403].some((status) => statuses.has(status)) ||
    /\b(?:http(?:\s+status(?:\s+code)?)?|status(?:\s+code)?|error\s+code)\s*[:=]?\s*(?:400|401|403)\b/.test(
      text,
    )
  ) {
    return false;
  }
  if (
    /\b(abort(?:ed)?|cancel(?:lation|led|ed)?|unauthori[sz]ed|forbidden|permission(?: is)? (?:denied|refused|declined)|access denied|consent(?: is)? (?:required|denied|refused|declined|not granted)|user (?:refused|declined)|invalid api key|invalid credential|(?:expired|revoked|missing) (?:api )?(?:key|credential|token)|(?:api )?key (?:expired|revoked|missing)|authentication (?:failed|failure|denied|expired|invalid)|authorization (?:failed|failure|denied|expired|invalid)|bad request|invalid request|invalid input|invalid argument|context length|model not found|unsupported parameter)\b/.test(
      text,
    )
  ) {
    return false;
  }
  // Fetch refused a key that is not a valid header value; the quoted key can read like anything.
  if (
    /\bheaders\.append: "[\s\S]*" is an invalid header value\.|\bcannot convert argument to a bytestring because\b/.test(
      text,
    )
  )
    return false;
  // Some providers label payment failures with a generic invalid_request_error code.
  // Their explicit balance error still means a configured backup can serve the call.
  // OpenCode Go labels an exhausted plan limit with an empty balance the same way
  // ("limit is used up ... balance is empty"), so a payment refusal that says so is a balance error too.
  const insufficientBalance =
    statuses.has(402) &&
    /\binsufficient_balance_error\b|\blimit is used up\b|\bbalance is empty\b|insufficient (?:funds|balance|credits?)/.test(text);
  if (
    /context[ _-](?:length|window)|too many tokens|maximum context|token limit|request too large|invalid_api_key|authentication_error|permission_error|bad_request/.test(
      text,
    ) ||
    (!insufficientBalance && /invalid_request/.test(text))
  )
    return false;
  if (statuses.has(402)) {
    return /quota|billing|credit|payment limit|insufficient (?:funds|balance)|insufficient_balance_error/.test(
      text,
    );
  }
  if (
    [408, 429].some((status) => statuses.has(status)) ||
    [...statuses].some((status) => status >= 500 && status < 600)
  )
    return true;
  if ([...statuses].some((status) => status >= 400 && status < 600)) return false;
  return /rate.?limit|too many requests|resource.?exhausted|request limit reached|quota|overload|capacity|temporarily unavailable|service unavailable|retry[- ](?:after|delay)|server error|upstream error|gateway timeout|timed? out|timeout|connection (?:error|reset|refused)|network[ _]error|max retries exceeded|stream ended without finish_reason|incomplete json segment at the end|\bterminated\b|fetch failed|socket hang up|econnreset|econnrefused|etimedout|websocket closed/.test(
    text,
  );
}

/**
 * Overload, rate limit, 5xx, timeout or dropped connection. Quota, billing, auth and input
 * errors are permanent. Runtimes often expose only a message, so this reads text as well as
 * structured status fields.
 */
export function isTransientModelError(error: unknown): boolean {
  const { text, statuses } = errorFacts(error);
  // Payment required never clears during a retry.
  if (statuses.has(402)) return false;
  // The daily free allowance renews at midnight, so repeating the call cannot help.
  if (text.includes("free mycellios messages")) return false;
  // Short rate windows can reset during a retry; subscription and billing limits cannot.
  const shortWindow =
    /\bper[- ](?:second|minute)\b|\b(?:rpm|tpm)\b|retry[- ]after[: ]+\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\b/.test(
      text,
    );
  return (
    isRetryableProviderUnavailable(error) &&
    !/insufficient_quota|exceeded your current quota|quota exhausted|(?:chatgpt|5-hour|weekly(?: \(7-day\))?|monthly) usage limit|billing|credit balance|insufficient (?:funds|balance|credits)|payment|out of budget/.test(
      text,
    ) &&
    !(text.includes("usage limit") && !shortWindow)
  );
}
