import type { ModelRoleChoice } from "@mycellios/contracts";
import { canonicalPiProviderId, compareCostClass, MAX_MODEL_BACKUPS, modelRoleChoiceKey } from "@mycellios/contracts";
import type { RouteCostClass } from "@mycellios/contracts";

type Input = {
  /** The current list: the first row is the main model when `hasPrimary`. */
  rows: ModelRoleChoice[];
  hasPrimary: boolean;
  /** Models of connected providers, one or more per connection. */
  options: ModelRoleChoice[];
  costOf: (choice: ModelRoleChoice) => RouteCostClass;
};

const connectionKey = (choice: ModelRoleChoice) =>
  choice.credentialId ?? canonicalPiProviderId(choice.provider);

/**
 * Keeps the main model first, then orders the backups with what the user already pays for
 * before pay-per-use and Credits. Adds one model for each connection that has none yet.
 * Equal cost keeps the current order, so a suggestion never shuffles a list that is fine.
 */
export function suggestBackupOrder({ rows, hasPrimary, options, costOf }: Input): ModelRoleChoice[] {
  const primary = hasPrimary ? rows.slice(0, 1) : [];
  const backups = hasPrimary ? rows.slice(1) : rows;
  const used = new Set([...primary, ...backups].map(connectionKey));
  const added: ModelRoleChoice[] = [];
  for (const option of options) {
    const key = connectionKey(option);
    if (used.has(key)) continue;
    used.add(key);
    added.push({
      provider: option.provider,
      modelId: option.modelId,
      ...(option.credentialId ? { credentialId: option.credentialId } : {}),
    });
  }
  const ranked = [...backups, ...added]
    .map((choice, index) => ({ choice, index, cost: costOf(choice) }))
    .sort((a, b) => compareCostClass(a.cost, b.cost) || a.index - b.index)
    .map((entry) => entry.choice);
  return [...primary, ...ranked].slice(0, (hasPrimary ? 1 : 0) + MAX_MODEL_BACKUPS);
}

export const sameOrder = (left: ModelRoleChoice[], right: ModelRoleChoice[]) =>
  left.length === right.length &&
  left.every((item, index) => modelRoleChoiceKey(item) === modelRoleChoiceKey(right[index]!));
