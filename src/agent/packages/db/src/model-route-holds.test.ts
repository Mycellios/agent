import { describe, expect, it } from "vitest";
import { activeRouteHold, holdCoversConnection, holdDurationMs, releaseRouteHolds, type RouteHold } from "./model-route-holds.js";

const HOUR = 3_600_000;
const MINUTE = 60_000;

describe("holdDurationMs", () => {
  it("rests a balance problem 5 hours, doubling up to a day", () => {
    expect([1, 2, 3, 4, 9].map((failures) => holdDurationMs("billing", failures, 0))).toEqual([5 * HOUR, 10 * HOUR, 20 * HOUR, 24 * HOUR, 24 * HOUR]);
  });

  it("waits for a known usage reset, otherwise an hour", () => {
    expect(holdDurationMs("usage", 1, 1_000, 1_000 + 3 * HOUR)).toBe(3 * HOUR);
    expect(holdDurationMs("usage", 1, 1_000)).toBe(HOUR);
    expect(holdDurationMs("usage", 1, 1_000, 500)).toBe(HOUR);
  });

  it("rests a rate limit 5 minutes and an outage 2 doubling to 30", () => {
    expect(holdDurationMs("rate", 4, 0)).toBe(5 * MINUTE);
    expect([1, 2, 3, 4, 5, 6].map((failures) => holdDurationMs("unavailable", failures, 0))).toEqual([2, 4, 8, 16, 30, 30].map((minutes) => minutes * MINUTE));
  });
});

describe("activeRouteHold", () => {
  const hold = (patch: Partial<RouteHold> = {}): RouteHold => ({
    provider: "opencode-go", credentialId: "c1", modelId: "", cause: "billing",
    until: new Date(10 * HOUR), failures: 1, updatedAt: new Date(0), ...patch,
  });

  it("covers every model of a held connection until it expires", () => {
    expect(activeRouteHold([hold()], { provider: "opencode-go", modelId: "deepseek", credentialId: "c1" }, HOUR)).toBeDefined();
    expect(activeRouteHold([hold()], { provider: "opencode-go", modelId: "deepseek", credentialId: "c1" }, 11 * HOUR)).toBeUndefined();
    expect(activeRouteHold([hold()], { provider: "opencode-go", modelId: "deepseek", credentialId: "other" }, HOUR)).toBeUndefined();
    expect(activeRouteHold([hold()], { provider: "anthropic", modelId: "x", credentialId: "c1" }, HOUR)).toBeUndefined();
  });

  it("covers only the model for an outage hold", () => {
    const one = hold({ cause: "unavailable", modelId: "deepseek" });
    expect(activeRouteHold([one], { provider: "opencode-go", modelId: "deepseek", credentialId: "c1" }, HOUR)).toBeDefined();
    expect(activeRouteHold([one], { provider: "opencode-go", modelId: "other", credentialId: "c1" }, HOUR)).toBeUndefined();
  });

  it("trusts a connection that was saved again after the hold", () => {
    expect(activeRouteHold([hold()], { provider: "opencode-go", modelId: "m", credentialId: "c1", credentialUpdatedAt: new Date(HOUR) }, 2 * HOUR)).toBeUndefined();
  });

  it("holds the whole connection for balance, sign-in and limits only", () => {
    expect(["billing", "usage", "auth"].every((cause) => holdCoversConnection(cause as never))).toBe(true);
    expect(holdCoversConnection("rate")).toBe(false);
    expect(holdCoversConnection("unavailable")).toBe(false);
  });
});

describe("releaseRouteHolds", () => {
  const fake = () => {
    const calls: unknown[] = [];
    return { calls, client: { modelRouteHold: { deleteMany: async (args: unknown) => void calls.push(args) } } as never };
  };
  it("clears every hold of the user when no route is named", async () => {
    const { calls, client } = fake();
    await releaseRouteHolds(client, { userId: "u" });
    expect(calls).toEqual([{ where: { userId: "u" } }]);
  });
  it("clears one exact route, never a sibling", async () => {
    const { calls, client } = fake();
    await releaseRouteHolds(client, { userId: "u", provider: "opencode-go", credentialId: "c" });
    expect(calls).toEqual([{ where: { userId: "u", provider: "opencode-go", credentialId: "c", modelId: "" } }]);
  });
  it("does not fail where the table does not exist yet", async () => {
    const client = { modelRouteHold: { deleteMany: async () => { throw new Error("no table"); } } } as never;
    await expect(releaseRouteHolds(client, { userId: "u" })).resolves.toBeUndefined();
  });
});
