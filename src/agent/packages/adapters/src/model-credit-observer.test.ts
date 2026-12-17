import type { ModelCallObserver } from "@mycellios/adapter-kit";
import { productBrand } from "@mycellios/contracts";
import {
  assertSharedMicoAllowanceLeft,
  creditAccount,
  organizationForMember,
  reserveModelCredits,
  sharedMicoAllowance,
  sharedChannelMembership,
  sharedMicoAccess,
} from "@mycellios/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hostedModelCreditObserver, mycelliosFreeChannelObserver } from "./model-credit-observer.js";

vi.mock("@mycellios/db", () => ({
  organizationForMember: vi.fn(),
  assertSharedMicoAllowanceLeft: vi.fn(),
  creditAccount: vi.fn(),
  reserveModelCredits: vi.fn(),
  recordModelCreditReceipt: vi.fn(),
  sharedMicoAllowance: vi.fn(),
  sharedChannelMembership: vi.fn(),
  sharedMicoAccess: vi.fn(),
  RunLeaseLostError: class extends Error {
    constructor() {
      super("This run is no longer held by this worker; no Credits were reserved.");
    }
  },
  SharedMicoUnavailableError: class extends Error {
    constructor() {
      super("This Mico is no longer shared with you.");
    }
  },
}));

const scope = { userId: "user-1", spaceId: "space-1" };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(organizationForMember).mockResolvedValue({ organizationId: "org-1" } as never);
});

describe("hosted model credit gate", () => {
  it("passes a run's lease to the reservation, so a replaced worker reserves nothing (evening check)", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "credits" } as never);
    vi.mocked(reserveModelCredits).mockResolvedValue("hold-1" as never);
    const lease = { runId: "run-1", leaseOwner: "worker-1", leaseFence: 3 };
    const observer = await hostedModelCreditObserver({} as never, scope, undefined, undefined, lease);
    await observer.beforeCall({ callId: "call-1", runId: "run-1", provider: "openrouter", modelId: "fixture", maxCostUsd: 0.01 } as never);
    expect(reserveModelCredits).toHaveBeenCalledWith(expect.anything(), "org-1", 0.01, expect.objectContaining({ runId: "run-1", runLease: lease }));
    // Another run's call never borrows this lease.
    await expect(observer.beforeCall({ callId: "call-2", runId: "run-2", provider: "openrouter", modelId: "fixture", maxCostUsd: 0.01 } as never))
      .rejects.toThrow("no longer");
  });
  it("refuses BYOK accounts even if old owner and subscription records exist", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "byok" } as never);
    const findUnique = vi.fn(async () => ({ ownerUserId: scope.userId, status: "active" }));
    await expect(
      hostedModelCreditObserver(
        { deploymentSettings: { findUnique }, billingAccount: { findUnique } } as never,
        scope,
      ),
    ).rejects.toThrow("Connect your own API key");
    expect(findUnique).not.toHaveBeenCalled();
    expect(reserveModelCredits).not.toHaveBeenCalled();
  });
  it("requires a reservation before a funded-mode account may use the server key", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "credits" } as never);
    vi.mocked(reserveModelCredits).mockRejectedValue(new Error("Not enough model credits"));
    const observer = await hostedModelCreditObserver({} as never, scope);
    const call = {
      callId: "call-1",
      maxCostUsd: 0.02,
      provider: "test-provider",
      modelId: "test-model",
      runId: "run-1",
    } as Parameters<ModelCallObserver["beforeCall"]>[0];
    await expect(observer.beforeCall(call)).rejects.toThrow("Not enough model credits");
    expect(reserveModelCredits).toHaveBeenCalledWith({}, "org-1", 0.02, {
      ...scope,
      callId: "call-1",
      runId: "run-1",
      provider: "test-provider",
      model: "test-model",
    });
  });

  it("admits a Space member's call on a shared Mico against their allowance, on the owner's account", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "credits" } as never);
    const allowance = { memberUserId: "ben", botId: "bot-1", limitMicros: 1_000_000n, since: new Date(0) };
    vi.mocked(sharedMicoAllowance).mockResolvedValue(allowance);
    vi.mocked(reserveModelCredits).mockResolvedValue("hold-1");
    const prisma = {} as never;
    const observer = await hostedModelCreditObserver(prisma, scope, {
      userId: "ben",
      botId: "bot-1",
      runId: "run-9",
    });
    const call = {
      callId: "call-2",
      maxCostUsd: 0.05,
      provider: "test-provider",
      modelId: "test-model",
    } as Parameters<ModelCallObserver["beforeCall"]>[0];
    await expect(observer.beforeCall(call)).resolves.toBe("hold-1");
    expect(sharedMicoAllowance).toHaveBeenCalledWith(prisma, {
      spaceId: "space-1",
      memberUserId: "ben",
      botId: "bot-1",
    });
    expect(reserveModelCredits).toHaveBeenCalledWith(
      prisma,
      "org-1",
      0.05,
      {
        ...scope,
        callId: "call-2",
        runId: "run-9",
        provider: "test-provider",
        model: "test-model",
        requestedByUserId: "ben",
      },
      undefined,
      allowance,
    );
  });

  it("rechecks channel access before the owner's next paid call", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "credits" } as never);
    vi.mocked(sharedChannelMembership)
      .mockResolvedValueOnce({ ownerUserId: scope.userId, lastReadSeq: 0 })
      .mockResolvedValueOnce(null);
    vi.mocked(reserveModelCredits).mockResolvedValue("hold-channel");
    const observer = await hostedModelCreditObserver({} as never, scope, {
      userId: scope.userId, botId: "bot-1", runId: "run-1", channelThreadId: "channel-1",
    });
    const call = {
      callId: "channel-first", provider: "test", modelId: "test", runId: "run-1", maxCostUsd: 0.01,
    } as Parameters<ModelCallObserver["beforeCall"]>[0];
    await expect(observer.beforeCall(call)).resolves.toBe("hold-channel");
    expect(sharedChannelMembership).toHaveBeenCalledWith({}, {
      spaceId: scope.spaceId, userId: scope.userId, threadId: "channel-1",
    });
    expect(sharedMicoAllowance).not.toHaveBeenCalled();
    await expect(observer.beforeCall({ ...call, callId: "channel-second" })).rejects.toThrow("no longer shared");
    expect(reserveModelCredits).toHaveBeenCalledTimes(1);
  });

  it("refuses a member's call once the Mico is no longer shared with them, before any hold", async () => {
    vi.mocked(creditAccount).mockResolvedValue({ mode: "credits" } as never);
    vi.mocked(sharedMicoAllowance).mockResolvedValue(null);
    const observer = await hostedModelCreditObserver({} as never, scope, {
      userId: "ben",
      botId: "bot-1",
      runId: "run-9",
    });
    await expect(
      observer.beforeCall({
        callId: "call-3",
        maxCostUsd: 0.01,
        provider: "test-provider",
        modelId: "test-model",
      } as Parameters<ModelCallObserver["beforeCall"]>[0]),
    ).rejects.toThrow("no longer shared");
    expect(reserveModelCredits).not.toHaveBeenCalled();
  });
});

describe("Mycellios Free in shared channels", () => {
  const route = {
    provider: "openai-compatible",
    modelId: "mycellios/managed/free",
    baseUrl: productBrand.apiBaseUrl as string,
  };
  const requester = { userId: "guest", botId: "bot", runId: "run", channelThreadId: "channel" };
  const call = { ...route, callId: "call", inputTokensEstimate: 40, maxOutputTokens: 200 };

  it("admits only the first-party free alias and an explicit shared channel", () => {
    const observer = (overrides: Partial<typeof route>) =>
      mycelliosFreeChannelObserver({} as never, scope, { ...route, ...overrides }, requester);
    expect(observer({})).toBeDefined();
    expect(observer({ baseUrl: "https://other.test/v1" })).toBeUndefined();
    expect(observer({ modelId: "mycellios/managed/paid" })).toBeUndefined();
    expect(observer({ provider: "openai" })).toBeUndefined();
    expect(mycelliosFreeChannelObserver({} as never, scope, route, {
      ...requester, channelThreadId: undefined,
    })).toBeUndefined();
  });

  it("rechecks the guest allowance on each call and creates no Agent Credit hold", async () => {
    vi.mocked(sharedChannelMembership).mockResolvedValue({ ownerUserId: scope.userId, lastReadSeq: -1 });
    const access = { dailyAllowanceMicros: 20_000n } as never;
    vi.mocked(sharedMicoAccess).mockResolvedValue(access);
    const observer = mycelliosFreeChannelObserver({} as never, scope, route, requester)!;
    const receipt = await observer.beforeCall(call);
    await observer.afterCall(receipt, null);
    expect(assertSharedMicoAllowanceLeft).toHaveBeenCalledWith({}, access);
    expect(reserveModelCredits).not.toHaveBeenCalled();
    expect(creditAccount).not.toHaveBeenCalled();
    vi.mocked(assertSharedMicoAllowanceLeft).mockRejectedValueOnce(new Error("Paused"));
    await expect(observer.beforeCall(call)).rejects.toThrow("Paused");
    vi.mocked(sharedMicoAccess).mockResolvedValueOnce(null);
    await expect(observer.beforeCall(call)).rejects.toThrow("no longer shared");
  });

  it("refuses a route change or revoked channel access even for an owner turn", async () => {
    vi.mocked(sharedChannelMembership)
      .mockResolvedValueOnce({ ownerUserId: scope.userId, lastReadSeq: -1 })
      .mockResolvedValueOnce(null);
    const observer = mycelliosFreeChannelObserver({} as never, scope, route, {
      ...requester, userId: scope.userId,
    })!;
    await expect(observer.beforeCall({ ...call, modelId: "different-model" })).rejects.toThrow("no longer shared");
    await expect(observer.beforeCall(call)).resolves.toBe("coordinator-free");
    expect(assertSharedMicoAllowanceLeft).not.toHaveBeenCalled();
    await expect(observer.beforeCall(call)).rejects.toThrow("no longer shared");
  });
});
