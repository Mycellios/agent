import { describe, expect, it } from "vitest";
import { MicoApiKeyCreateInputSchema } from "./mico-api-keys.js";
import { isReservedCredentialName, MicoRoutineTokenLimitsSchema } from "./mico-routine-api.js";

// A routine created through a credential keeps the credential's name as its provenance, so a name like
// a managed routine's ("mycellios:morning-brief") could pass for the brief, a look or a review.
describe("Mico credential names", () => {
  it.each(["mycellios:morning-brief", "  mycellios:proactive-look", "MYCELLIOS:Pending-Review", "mycellios:"])("refuses %j for a key and for a routine token", (name) => {
    expect(isReservedCredentialName(name)).toBe(true);
    expect(MicoApiKeyCreateInputSchema.safeParse({ botId: "bot1", name, permissions: ["micos.routines"] }).success).toBe(false);
    expect(MicoRoutineTokenLimitsSchema.safeParse({ name }).success).toBe(false);
  });

  it("still accepts ordinary names, including ones that only mention Mycellios", () => {
    for (const name of ["Home Assistant", "Mycellios sync", "my mycellios: key"]) {
      expect(isReservedCredentialName(name)).toBe(false);
      expect(MicoApiKeyCreateInputSchema.safeParse({ botId: "bot1", name, permissions: ["micos.routines"] }).success).toBe(true);
      expect(MicoRoutineTokenLimitsSchema.safeParse({ name }).success).toBe(true);
    }
  });
});
