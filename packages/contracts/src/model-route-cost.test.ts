import { describe, expect, it } from "vitest";
import { compareCostClass, MANAGED_FREE_MODEL_ID, routeCostClass, switchesWithoutAsking } from "./model-route-cost.js";

describe("routeCostClass", () => {
  it("treats sign-ins and the person's PC as included", () => {
    expect(routeCostClass({ provider: "openai-codex", authKind: "oauth" })).toBe("included");
    expect(routeCostClass({ provider: "anthropic", authKind: "oauth" })).toBe("included");
    expect(routeCostClass({ provider: "device" })).toBe("included");
  });

  it("treats API keys, balances and unknown routes as metered", () => {
    expect(routeCostClass({ provider: "anthropic", authKind: "api_key" })).toBe("metered");
    expect(routeCostClass({ provider: "openrouter", authKind: "openai_compatible" })).toBe("metered");
    expect(routeCostClass({ provider: "opencode-go", authKind: "api_key" })).toBe("metered");
    expect(routeCostClass({ provider: "opencode-go", authKind: "oauth" })).toBe("metered");
    expect(routeCostClass({ provider: "mistral" })).toBe("metered");
    expect(routeCostClass({ provider: "mistral", authKind: null })).toBe("metered");
  });

  it("charges managed routes to Credits except the exact-zero free route", () => {
    expect(routeCostClass({ provider: "mycellios", modelId: "mycellios/managed/antseed/x", managed: true })).toBe("credits");
    expect(routeCostClass({ provider: "mycellios", modelId: MANAGED_FREE_MODEL_ID, managed: true })).toBe("included");
  });

  it("switches silently only to included routes", () => {
    expect(switchesWithoutAsking("included")).toBe(true);
    expect(switchesWithoutAsking("metered")).toBe(false);
    expect(switchesWithoutAsking("credits")).toBe(false);
  });

  it("orders included before metered before credits", () => {
    expect(["credits", "included", "metered"].sort((a, b) => compareCostClass(a as never, b as never))).toEqual(["included", "metered", "credits"]);
  });
});
