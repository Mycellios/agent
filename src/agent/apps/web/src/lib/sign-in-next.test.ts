import { expect, it } from "vitest";
import { signInDestination, signInNextFor } from "./sign-in-next";

it("carries only the Mycellios account deep links through sign-in", () => {
  expect(signInNextFor("/app", "?settings=api-keys")).toBe("api-keys");
  expect(signInNextFor("/app", "?settings=api-plan&apiCheckout=success")).toBe("api-plan");
  expect(signInNextFor("/app", "?settings=api-usage")).toBe("api-usage");
  expect(signInDestination("api-plan")).toBe("/app?settings=api-plan");
  expect(signInDestination("api-usage")).toBe("/app?settings=api-usage");
  expect(signInNextFor("/app", "?settings=models")).toBe("models");
  expect(signInDestination("models")).toBe("/app?settings=models");
  expect(signInNextFor("/app", "?settings=profile")).toBe("profile");
  expect(signInDestination("profile")).toBe("/app?settings=profile");
  expect(signInNextFor("/app", "?settings=billing")).toBeNull();
  expect(signInNextFor("/onboarding", "?settings=api-keys")).toBeNull();
  expect(signInDestination("api-keys")).toBe("/app?settings=api-keys");
  expect(signInDestination("/integrations/setup")).toBe("/integrations/setup");
});

it("never follows an unknown or external destination", () => {
  for (const next of [null, "", "join", "https://evil.example/", "//evil.example", "toString", "__proto__", "/app?settings=api-keys"])
    expect(signInDestination(next)).toBe("/app");
});

it("keeps only the fixed Dev pairing destination across sign-in", () => {
  const next = signInNextFor("/app", "?dev-pair=1&userCode=ABCD1234&settings=models");
  expect(next).toBe("dev-pair");
  expect(signInDestination(next)).toBe("/app?dev-pair=1");
  expect(signInNextFor("/app", "?dev-pair=0")).toBeNull();
  expect(signInNextFor("/app/other", "?dev-pair=1")).toBeNull();
  expect(signInDestination("dev-pair&userCode=ABCD1234")).toBe("/app");
});
