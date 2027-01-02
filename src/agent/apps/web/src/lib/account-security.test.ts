import { afterEach, expect, it, vi } from "vitest";
import { fetchAccountSecurity, requestAccountDeletionCode, requestMycelliosDeletion } from "./account-security";

afterEach(() => vi.unstubAllGlobals());
it("falls back to password account controls on an older server's 404", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("Not found", { status: 404 })),
  );
  await expect(fetchAccountSecurity()).resolves.toEqual({
    hasPassword: true,
    passwordChangeEnabled: true,
    freshOidcAuth: false,
    ssoLinked: false,
    emailDeletion: false,
    sso: null,
  });
});
it.each([401, 500])("refuses account-security HTTP %s", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({}, { status })),
  );
  await expect(fetchAccountSecurity()).rejects.toThrow();
});
it("rejects malformed successful account-security responses", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ hasPassword: true })),
  );
  await expect(fetchAccountSecurity()).rejects.toThrow();
});

it.each([502, 429])("localizes non-JSON deletion-code HTTP %s", async (status) => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("<html>Gateway error</html>", { status })),
  );
  await expect(requestAccountDeletionCode()).rejects.toThrow("Could not continue");
});
it("preserves structured deletion-code errors", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ code: "REAUTHENTICATION_REQUIRED" }, { status: 403 })),
  );
  await expect(requestAccountDeletionCode()).rejects.toThrow("Sign in again");
});

it("localizes non-JSON successful account-security responses", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("<html>Gateway error</html>")),
  );
  await expect(fetchAccountSecurity()).rejects.toThrow("Could not load sign-in options");
});

it.each([200, 403, 503])("requires a confirmed privacy request, status %s", async (status) => {
  const send = vi.fn(async () => Response.json({ success: true }, { status }));
  vi.stubGlobal("fetch", send);
  expect(await requestMycelliosDeletion()).toBe(status === 200);
  expect(send).toHaveBeenCalledWith(expect.stringMatching(/request-mycellios-deletion$/),
    expect.objectContaining({ method: "POST", body: "{}", redirect: "error" }));
});
