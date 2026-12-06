import { runStalledError } from "@mycellios/core";
import { describe, expect, it } from "vitest";
import { endedWithoutReply } from "./ended-without-reply";

const asked = [{ role: "bot" as const, runId: "earlier" }, { role: "user" as const }];
const run = (status: string, error: string | null = null, trigger = "user") =>
  ({ id: "run-1", status, trigger, error }) as Parameters<typeof endedWithoutReply>[0];

describe("ended without reply", () => {
  it("marks a person's turn that stopped, stalled or failed before writing anything", () => {
    expect(endedWithoutReply(run("cancelled"), asked)).toBe("stopped");
    expect(endedWithoutReply(run("failed", runStalledError(15)), asked)).toBe("stalled");
    expect(endedWithoutReply(run("failed", "The model provider returned an error."), asked)).toBe("failed");
  });

  it("stays away from finished, running and answered turns", () => {
    expect(endedWithoutReply(run("completed"), asked)).toBeUndefined();
    expect(endedWithoutReply(run("running"), asked)).toBeUndefined();
    expect(endedWithoutReply(run("failed"), [...asked, { role: "bot", runId: "run-1" }])).toBeUndefined();
    // A status line after the message (an expired wait leaves one) already says how it ended.
    expect(endedWithoutReply(run("cancelled"), [...asked, { role: "system" }])).toBeUndefined();
    expect(endedWithoutReply(null, asked)).toBeUndefined();
  });

  it("leaves background and Mico-to-Mico turns that end quietly on purpose alone", () => {
    for (const trigger of ["routine", "task_return", "bot_message", "delegated_task", "webhook"])
      expect(endedWithoutReply(run("failed", null, trigger), asked)).toBeUndefined();
  });
});
