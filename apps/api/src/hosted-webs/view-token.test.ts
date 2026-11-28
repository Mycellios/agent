import { describe, expect, it } from "vitest";
import {
  hostedWebPersonId,
  hostedWebPersonKey,
  readHostedWebView,
  signHostedWebView,
} from "./view-token.js";

const claim = {
  siteId: "00000000-0000-4000-8000-000000000001",
  revisionId: "00000000-0000-4000-8000-000000000002",
  userId: "user-a",
  spaceId: "space-a",
  expiresAt: Date.now() + 60_000,
};

describe("hosted web view tokens", () => {
  it("round-trips a signed claim and rejects tampering, other secrets and expiry", () => {
    const token = signHostedWebView("secret-one", claim);
    expect(readHostedWebView("secret-one", token)).toEqual(claim);
    expect(readHostedWebView("secret-two", token)).toBeNull();
    const [body, mac] = token.split(".");
    const forged = Buffer.from(
      JSON.stringify([claim.siteId, claim.revisionId, "user-b", claim.spaceId, claim.expiresAt]),
    ).toString("base64url");
    expect(readHostedWebView("secret-one", `${forged}.${mac}`)).toBeNull();
    expect(readHostedWebView("secret-one", `${body}.${mac}.x`)).toBeNull();
    expect(readHostedWebView("secret-one", "garbage")).toBeNull();
    expect(readHostedWebView("secret-one", token, claim.expiresAt + 1)).toBeNull();
  });
  it("derives opaque per-app person ids that are stable, distinct per app and not the account id", () => {
    const a = hostedWebPersonId("secret", "site-1", "user-a");
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(hostedWebPersonId("secret", "site-1", "user-a")).toBe(a);
    expect(hostedWebPersonId("secret", "site-2", "user-a")).not.toBe(a);
    expect(hostedWebPersonId("secret", "site-1", "user-b")).not.toBe(a);
    expect(a).not.toContain("user-a");
  });
});

describe("hosted web person secret", () => {
  it("derives a stable secret from the encryption key, never the key itself or the view secret", () => {
    const key = hostedWebPersonKey("encryption-key-material");
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(hostedWebPersonKey("encryption-key-material")).toBe(key);
    expect(hostedWebPersonKey("other-key")).not.toBe(key);
    expect(key).not.toContain("encryption-key-material");
    // Person ids and view signatures use separate purpose labels.
    expect(hostedWebPersonId(key, "site-1", "user-a")).not.toBe(
      hostedWebPersonId("encryption-key-material", "site-1", "user-a"),
    );
  });
});
