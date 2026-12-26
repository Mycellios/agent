import { isDeviceModelProvider } from "./device-models.js";
import { canonicalPiProviderId } from "./model-provider.js";

/**
 * What using a route costs the person (specs/model-failover/spec.md):
 * - `included`: a subscription or sign-in, the person's own PC, or the exact-zero free route.
 * - `metered`: an API key or balance that bills per use. Also any route we cannot classify.
 * - `credits`: Mycellios Credits through a deployment-managed route.
 */
export type RouteCostClass = "included" | "metered" | "credits";

/** The coordinator accepted a managed request but cannot yet confirm its outcome. */
export function pendingManagedCharge(message: string): boolean {
  return /\bmanaged_pending_reconciliation\b|Mycellios is checking the previous paid request\. Do not start another paid request\.|The provider result or charge is still being checked\. Do not submit a new paid request\./i.test(message);
}

/** Model id of the exact-zero managed route; it never spends Credits. */
export const MANAGED_FREE_MODEL_ID = "mycellios/managed/free";

/** Providers whose saved key bills against a balance even though the person pays a plan. */
const BALANCE_PROVIDERS = new Set(["opencode-go", "opencode"]);

export type RouteCostInput = {
  provider: string;
  modelId?: string | null;
  /** Stored secret kind of the connection; absent for a managed route or an unreadable secret. */
  authKind?: "api_key" | "oauth" | "openai_compatible" | null;
  /** A deployment-managed route (no connection of the person's). */
  managed?: boolean;
};

export function routeCostClass(route: RouteCostInput): RouteCostClass {
  if (isDeviceModelProvider(route.provider)) return "included";
  if (route.managed) return route.modelId === MANAGED_FREE_MODEL_ID ? "included" : "credits";
  if (BALANCE_PROVIDERS.has(canonicalPiProviderId(route.provider))) return "metered";
  return route.authKind === "oauth" ? "included" : "metered";
}

/**
 * What Automatic model mode may use as the person's own subscription. Beyond the included routes,
 * OpenCode Go is a flat monthly plan the person pays, billed through a key. Every other key or
 * balance, OpenCode Zen included, stays metered.
 */
export function automaticSubscriptionRoute(route: RouteCostInput): boolean {
  return canonicalPiProviderId(route.provider) === "opencode-go" || routeCostClass(route) === "included";
}

/** Automatic switching without asking is only for routes the person already pays for. */
export function switchesWithoutAsking(costClass: RouteCostClass): boolean {
  return costClass === "included";
}

/** Order for a suggested list: included first, then pay-per-use, then Credits. */
const COST_RANK: Record<RouteCostClass, number> = { included: 0, metered: 1, credits: 2 };
export function compareCostClass(a: RouteCostClass, b: RouteCostClass): number {
  return COST_RANK[a] - COST_RANK[b];
}
