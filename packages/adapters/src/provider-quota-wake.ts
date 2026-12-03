import { createHash } from "node:crypto";
import type { ModelRoleChoice } from "@mycellios/contracts";

const MINUTE = 60_000;
export const MAX_QUOTA_WINDOW_MS = 7 * 24 * 60 * MINUTE;

export function explicitQuotaReset(value: unknown, now: number): number | undefined {
  const reset = typeof value === "number" && Number.isSafeInteger(value) ? value * 1000
    : typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      ? Date.parse(value) : NaN;
  return reset > now && reset <= now + MAX_QUOTA_WINDOW_MS ? reset : undefined;
}

export function providerQuotaReset(provider: string, message: string, now: number): number | undefined {
  if (provider === "openai-codex" && /\byou have hit your chatgpt usage limit\b/i.test(message)) {
    const match = /\btry again in\s+~?([1-9]\d{0,4})\s*(min(?:ute)?s?|hours?|hrs?)\b/i.exec(message);
    if (match) {
      const delay = Number(match[1]) * (/^m/i.test(match[2]!) ? 1 : 60) * MINUTE;
      if (delay <= MAX_QUOTA_WINDOW_MS) return now + delay;
    }
  } else if (
    (provider === "anthropic" || provider === "kimi-coding") &&
    /\b(?:usage limit|you(?:['’]ve| have) hit your limit)\b/i.test(message)
  ) {
    const iso = /\bresets?(?:\s+at|_at["']?\s*:\s*["']?)?\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d))/i.exec(message);
    return explicitQuotaReset(iso?.[1], now);
  }
  return undefined;
}

/** The provider rounds relative reset times. Leave one minute before retrying the same run. */
export function quotaWakeAt(resetAt: number): Date {
  return new Date(resetAt + MINUTE);
}

const choiceKey = (choice: ModelRoleChoice) =>
  [choice.provider, choice.modelId, choice.credentialId ?? null, choice.thinkingLevel ?? null];

export function quotaBackupScope(primary: readonly unknown[], backups: readonly ModelRoleChoice[]): string {
  return createHash("sha256").update(JSON.stringify([primary, backups.map(choiceKey)])).digest("hex");
}

export function quotaBackupChoice(
  execution: unknown, scope: string, backups: readonly ModelRoleChoice[], now: number,
): { choice: ModelRoleChoice; credentialId: string | null } | undefined {
  if (!execution || typeof execution !== "object" || !("quotaBackup" in execution)) return;
  const window = execution.quotaBackup;
  if (!window || typeof window !== "object" || !("scope" in window) || window.scope !== scope ||
      !("resetAt" in window) || typeof window.resetAt !== "number" ||
      !Number.isSafeInteger(window.resetAt) || window.resetAt <= now || window.resetAt > now + MAX_QUOTA_WINDOW_MS ||
      !("choice" in window) || !("credentialId" in window) ||
      (window.credentialId !== null && typeof window.credentialId !== "string")) return;
  const choice = backups.find((candidate) => JSON.stringify(choiceKey(candidate)) === window.choice);
  if (choice) return { choice, credentialId: window.credentialId };
}

export function quotaBackupReceipt(scope: string, choice: ModelRoleChoice, credentialId: string | null, resetAt: number) {
  return { scope, choice: JSON.stringify(choiceKey(choice)), credentialId, resetAt };
}
