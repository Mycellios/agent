import { describe, expect, it } from "vitest";
import type { ModelRoleChoice } from "@mycellios/contracts";
import { sameOrder, suggestBackupOrder } from "./suggest-backup-order";

const choice = (provider: string, modelId = "m"): ModelRoleChoice => ({ provider, modelId });
const costOf = (c: ModelRoleChoice) =>
  c.provider === "claude" ? "included" : c.provider === "opencode-go" ? "metered" : "credits";

describe("suggestBackupOrder", () => {
  it("keeps the main model first and puts included routes before pay per use", () => {
    const rows = [choice("opencode-go"), choice("mycellios"), choice("claude")];
    const next = suggestBackupOrder({ rows, hasPrimary: true, options: [], costOf });
    expect(next.map((c) => c.provider)).toEqual(["opencode-go", "claude", "mycellios"]);
  });

  it("adds one model for each connection that has none, cheapest first", () => {
    const rows = [choice("opencode-go")];
    const options = [choice("opencode-go", "other"), choice("mycellios"), choice("claude", "a"), choice("claude", "b")];
    const next = suggestBackupOrder({ rows, hasPrimary: true, options, costOf });
    expect(next.map((c) => `${c.provider}/${c.modelId}`)).toEqual([
      "opencode-go/m",
      "claude/a",
      "mycellios/m",
    ]);
  });

  it("keeps the current order when the cost is equal", () => {
    const rows = [choice("claude", "x"), choice("claude", "z"), choice("claude", "y")];
    const next = suggestBackupOrder({ rows, hasPrimary: false, options: [], costOf });
    expect(sameOrder(next, rows)).toBe(true);
  });
});
