import { TransientModelError } from "@mycellios/adapter-kit";
import { expect, it } from "vitest";
import { AUTO_RECOVERY_DELAYS_MS, autoRecoveryDelayMs, isSelfClearingRunFailure } from "./run-auto-recovery.js";

const crash = "Native agent exited before completion (1)";

it("retries failures that clear by themselves, waiting longer each time and then stopping", () => {
  const delays = [1, 2, 3, 4, 5].map(attempts => autoRecoveryDelayMs({ error: new Error(crash), message: crash, trigger: "delegated_task", attempts }));
  expect(delays).toEqual([...AUTO_RECOVERY_DELAYS_MS, undefined]);
  expect(AUTO_RECOVERY_DELAYS_MS).toEqual([...AUTO_RECOVERY_DELAYS_MS].sort((a, b) => a - b));
  const pending = new TransientModelError("503: managed_pending_reconciliation");
  expect(isSelfClearingRunFailure(pending, pending.message)).toBe(false);
  const outage = new TransientModelError("overloaded");
  expect(autoRecoveryDelayMs({ error: outage, message: "The model provider is busy.", trigger: "user", attempts: 1 })).toBe(AUTO_RECOVERY_DELAYS_MS[0]);
});

it("recognizes the self-clearing failures seen in production and nothing that needs the person", () => {
  for (const message of [crash, "Native agent exited before completion (signal)", "sandbox provision failed: 500 {\"error\":\"no such image\"}", "Internal server error"])
    expect(isSelfClearingRunFailure(new Error(message), message)).toBe(true);
  for (const message of [
    "The native agent needs you to sign in again. Check its account connection.",
    "Install and sign in to claude on the computer running this server first.",
    "The native agent account has reached its usage limit. Check its plan or wait for the allowance to reset.",
    "Your PC did not answer in time. Check that Mycellios Desktop is open and online, then try again.",
    "The provider result or charge is still being checked. Do not submit a new paid request.",
    "sandbox provision failed: 404 no such image", "This model's context window is too small. Choose another model.",
  ]) expect(isSelfClearingRunFailure(new Error(message), message)).toBe(false);
});

it("leaves routines and channel messages to their own recovery and rejects bad counts", () => {
  for (const trigger of ["routine", "messaging"])
    expect(autoRecoveryDelayMs({ error: new Error(crash), message: crash, trigger, attempts: 1 })).toBeUndefined();
  for (const attempts of [0, -1, 1.5, Number.NaN])
    expect(autoRecoveryDelayMs({ error: new Error(crash), message: crash, trigger: "user", attempts })).toBeUndefined();
});
