import { describe, expect, it } from "vitest";
import { failoverCandidates, failoverRouteKey, movesWithoutChoice, serverFailoverReason } from "./server-failover.js";

describe("serverFailoverReason", () => {
  it("fails over on provider limits, balance, outages and rejected keys", () => {
    expect(serverFailoverReason('402: {"type":"invalid_request_error","message":"Your OpenCode Go limit is used up. Use balance is on, but the workspace balance is empty."}')).toBe("limit");
    expect(serverFailoverReason("429: rate limit exceeded")).toBe("limit");
    expect(serverFailoverReason("503: Service Unavailable")).toBe("unavailable");
    expect(serverFailoverReason("socket hang up")).toBe("unavailable");
    expect(serverFailoverReason("401: invalid api key")).toBe("unavailable");
  });

  it("keeps every other error", () => {
    expect(serverFailoverReason("WORK_INCOMPLETE: stopped")).toBeNull();
    expect(serverFailoverReason("This run was interrupted on your PC")).toBeNull();
    expect(serverFailoverReason("The model returned an unusable response.")).toBeNull();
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
});
