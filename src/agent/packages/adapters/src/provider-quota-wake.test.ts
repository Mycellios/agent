import { describe, expect, it } from "vitest";
import { explicitQuotaReset, providerQuotaReset, quotaBackupChoice, quotaBackupReceipt, quotaBackupScope, quotaWakeAt } from "./provider-quota-wake.js";

describe("Codex quota wake", () => {
  it("waits until after the reset time provided by Codex", () => {
    const now = Date.UTC(2026, 10, 29);
    const reset = providerQuotaReset("openai-codex", "You have hit your ChatGPT usage limit (plus plan). Try again in ~158 min.", now);
    expect(reset).toBe(now + 158 * 60_000);
    expect(quotaWakeAt(reset!)).toEqual(new Date(now + 159 * 60_000));
  });

  it.each([
    "429 Too many requests. Try again in 5 minutes.",
    "You have hit your ChatGPT usage limit. Try again later.",
    "Your credit balance is too low to continue.",
  ])("keeps manual recovery when no quota reset is known: %s", (message) => {
    expect(providerQuotaReset("openai-codex", message, 0)).toBeUndefined();
  });
});

describe("explicit quota boundaries", () => {
  const now = Date.UTC(2026, 11, 3, 12);
  const reset = now + 5 * 60_000;

  it("accepts explicit absolute values and refuses ambiguous, expired and excessive resets", () => {
    expect(providerQuotaReset("anthropic", "You've hit your limit · resets 2026-12-03T12:05:00Z", now)).toBe(reset);
    expect(explicitQuotaReset(reset / 1000, now)).toBe(reset);
    expect(providerQuotaReset("anthropic", "You've hit your limit · resets 4pm (Europe/Madrid)", now)).toBeUndefined();
    expect(providerQuotaReset("anthropic", "429 rate limit; resets 2026-12-03T12:05:00Z", now)).toBeUndefined();
    expect(explicitQuotaReset("2026-12-03T12:00:00Z", now)).toBeUndefined();
    expect(explicitQuotaReset("2026-12-11T12:00:00Z", now)).toBeUndefined();
  });

  it("binds a receipt to the primary route and the configured backup list", () => {
    const primary = ["openai-codex", "codex", "owner-sign-in"];
    const backup = { provider: "anthropic", modelId: "claude", credentialId: "backup-sign-in" };
    const scope = quotaBackupScope(primary, [backup]);
    const execution = { quotaBackup: quotaBackupReceipt(scope, backup, backup.credentialId, reset) };
    expect(quotaBackupChoice(execution, scope, [backup], now)).toEqual({ choice: backup, credentialId: backup.credentialId });
    expect(quotaBackupChoice(execution, scope, [backup], reset)).toBeUndefined();
    expect(quotaBackupChoice(execution, scope, [{ ...backup, credentialId: "new-sign-in" }], now)).toBeUndefined();
    expect(quotaBackupChoice(execution, quotaBackupScope(["other-primary"], [backup]), [backup], now)).toBeUndefined();
    expect(quotaBackupChoice(null, scope, [backup], now)).toBeUndefined();
  });
});
