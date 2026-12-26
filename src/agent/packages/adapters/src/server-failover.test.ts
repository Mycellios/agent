import { describe, expect, it } from "vitest";
import { isRetryableProviderUnavailable, isTransientModelError } from "@mycellios/adapter-kit";
import { managedRefusalText } from "./managed-refusal.js";
import { nativeAgentProtocolError, withNativeQuotaReset } from "./native-agent-errors.js";
import { failoverCandidates, failoverRouteKey, isBackupApprovalMessage, movesWithoutChoice, permitsPendingChargeBackup, serverFailoverCause, serverFailoverReason } from "./server-failover.js";

describe("serverFailoverReason", () => {
  it("recognizes a managed Credits refusal even when the gateway stripped the HTTP status", () => {
    expect(serverFailoverCause("You do not have enough Credits for this request. Add Credits or choose the free model."))
      .toEqual({ cause: "billing", reason: "limit" });
  });

  it("moves on from a spent or busy Mycellios free allowance, resting only that model", () => {
    for (const code of ["managed_free_daily_limit_reached", "managed_free_tier_exhausted"]) {
      expect(serverFailoverCause(managedRefusalText(code)!)).toEqual({ cause: "rate", reason: "limit" });
      expect(isRetryableProviderUnavailable(new Error(managedRefusalText(code)))).toBe(true);
    }
    // Repeating the call cannot renew the daily allowance.
    expect(isTransientModelError(new Error(managedRefusalText("managed_free_daily_limit_reached")))).toBe(false);
  });

  it("fails over on provider limits, balance, outages and rejected keys", () => {
    expect(serverFailoverReason('402: {"type":"invalid_request_error","message":"Your OpenCode Go limit is used up. Use balance is on, but the workspace balance is empty."}')).toBe("limit");
    expect(serverFailoverReason("429: rate limit exceeded")).toBe("limit");
    expect(serverFailoverReason("503: Service Unavailable")).toBe("unavailable");
    expect(serverFailoverReason("socket hang up")).toBe("unavailable");
    expect(serverFailoverReason("401: invalid api key")).toBe("unavailable");
  });

  it("restricts pending settlements to included backups even under a 503 wrapper", () => {
    const message = '503: {"code":"managed_pending_reconciliation"}';
    expect(serverFailoverCause(message)).toEqual({ cause: "unavailable", reason: "unavailable", pendingCharge: true });
    expect(serverFailoverReason(message)).toBeNull();
    expect(permitsPendingChargeBackup("included", true)).toBe(true);
    expect(permitsPendingChargeBackup("metered", true)).toBe(false);
    expect(permitsPendingChargeBackup("credits", true)).toBe(false);
    expect(permitsPendingChargeBackup("credits", true, true)).toBe(true);
    expect(permitsPendingChargeBackup("metered", true, true)).toBe(false);
    expect(serverFailoverCause("Mycellios is checking the previous paid request. Do not start another paid request.")?.pendingCharge).toBe(true);
  });

  it("keeps every other error", () => {
    expect(serverFailoverReason("WORK_INCOMPLETE: stopped")).toBeNull();
    expect(serverFailoverReason("This run was interrupted on your PC")).toBeNull();
    expect(serverFailoverReason("The model returned an unusable response.")).toBeNull();
  });

  it("recognizes a Claude subscription refusal as a billing failure without copying the diagnostic", () => {
    const refusal = nativeAgentProtocolError({
      errors: ["Claude Code can't use your Claude subscription. Pay or renew at a private billing URL."],
    });
    expect(refusal.message).not.toContain("private billing URL");
    expect(serverFailoverCause(refusal.message)).toEqual({ cause: "billing", reason: "limit" });
  });

  it("keeps the provider reset when a native account runs out of usage", () => {
    const now = Date.UTC(2026, 11, 18, 12);
    const resetAt = now + 60_000;
    const refusal = withNativeQuotaReset(nativeAgentProtocolError({ message: "usage limit" }), resetAt);
    expect(serverFailoverCause(refusal.message, now)).toEqual({ cause: "usage", reason: "limit", resetAt });
  });
});

describe("failoverCandidates", () => {
  const chain = [
    { provider: "anthropic", modelId: "sonnet", credentialId: "a" },
    { provider: "opencode-go", modelId: "deepseek", credentialId: "b" },
  ];

  it("skips routes already tried and keeps the person's order", () => {
    const tried = new Set([failoverRouteKey("anthropic", "sonnet", "a")]);
    expect(failoverCandidates(chain, tried)).toEqual([chain[1]]);
    expect(failoverCandidates(chain, new Set())).toEqual(chain);
  });
});

describe("movesWithoutChoice", () => {
  const route = { provider: "opencode-go", modelId: "deepseek", credentialId: "b" };

  it("uses a saved route whatever it costs, since the person chose it", () => {
    expect(movesWithoutChoice(route, [route], "metered")).toBe(true);
    expect(movesWithoutChoice(route, [route], "credits")).toBe(true);
  });

  it("uses an automatic route only when it is already paid for", () => {
    expect(movesWithoutChoice(route, [], "included")).toBe(true);
    expect(movesWithoutChoice(route, [], "metered")).toBe(false);
    expect(movesWithoutChoice(route, [], "credits")).toBe(false);
  });

  it("uses any route without asking once the person allows paid backups", () => {
    expect(movesWithoutChoice(route, [], "metered", true)).toBe(true);
    expect(movesWithoutChoice(route, [], "credits", true)).toBe(true);
  });
});

describe("isBackupApprovalMessage", () => {
  const ask = { kind: "ask", status: "answered", text: "Continue?", actions: [{ id: "allow-backup", label: "Continue" }] };
  it("recognizes the card that asks before paying for a backup", () => {
    expect(isBackupApprovalMessage([ask])).toBe(true);
  });
  it("leaves every other message alone", () => {
    expect(isBackupApprovalMessage([])).toBe(false);
    expect(isBackupApprovalMessage([{ kind: "text", text: "hi" }])).toBe(false);
    expect(isBackupApprovalMessage([ask, { kind: "text", text: "hi" }])).toBe(false);
    expect(isBackupApprovalMessage([{ ...ask, actions: [{ id: "allow" }] }])).toBe(false);
    expect(isBackupApprovalMessage(null)).toBe(false);
  });
});
