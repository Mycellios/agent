import { expect, it } from "vitest";
import { appContract } from "./rpc.js";

const schema = appContract.approvalRules.set["~orpc"].inputSchema!;
const ask = { matchKind: "tool", effect: "require_approval", matchValue: "admin_update" };

it("accepts an exact ask rule for either settings scope", () => {
  for (const scope of ["space", "account"]) {
    expect(schema.parse({ ...ask, scope })).toEqual({ ...ask, scope });
  }
});

it("keeps ask rules tool-only and requires one identifier", () => {
  for (const matchKind of ["connector", "site", "category"]) {
    expect(schema.safeParse({ ...ask, matchKind }).success).toBe(false);
  }
  for (const matchValue of [" ", "two tools", "x".repeat(257)]) {
    expect(schema.safeParse({ ...ask, matchValue }).success).toBe(false);
  }
  expect(schema.safeParse({ ...ask, matchKind: "connector", effect: "deny" }).success).toBe(true);
});
