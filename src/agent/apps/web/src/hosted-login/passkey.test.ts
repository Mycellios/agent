// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { prepareSettingsPasskey, sendEnrollmentCode, verifyEnrollmentCode, registerPasskey, loadAuthProviders, signInWithPasskey, storedAuthSession } from "./auth";

const config = { enabled: true, url: "https://accounts.example.test", anonKey: "public", turnstileSiteKey: "site" };
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("requires provider support before requesting a passkey", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  await expect(signInWithPasskey(await loadAuthProviders(config), "token")).rejects.toThrow("unavailable");
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("sends the signed assertion to the authority and saves only a verified session", async () => {
  class Key {
    static parseRequestOptionsFromJSON = vi.fn(value => value);
    toJSON() { return { id: "key" }; }
  }
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", Key);
  const get = vi.fn().mockResolvedValue(new Key());
  vi.stubGlobal("navigator", { credentials: { get } });
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ passkeys_enabled: true }))
    .mockResolvedValueOnce(Response.json({ challenge_id: "id", options: { challenge: "fixture" } }))
    .mockResolvedValueOnce(Response.json({ access_token: "access", refresh_token: "refresh", user: { id: "user" } }));
  vi.stubGlobal("fetch", fetch);
  const enabled = await loadAuthProviders(config);
  await expect(signInWithPasskey(enabled, "")).rejects.toThrow();
  expect(get).not.toHaveBeenCalled();
  await signInWithPasskey(enabled, "token");
  expect(JSON.parse(fetch.mock.calls[1]![1].body)).toEqual({ gotrue_meta_security: { captcha_token: "token" } });
  expect(get).toHaveBeenCalledOnce();
  expect(JSON.parse(fetch.mock.calls[2]![1].body)).toEqual({ challenge_id: "id", credential: { id: "key" } });
  expect(storedAuthSession()?.user.id).toBe("user");
});

it("does not finish registration after the signed-in account changes", async () => {
  class Key {
    static parseCreationOptionsFromJSON = vi.fn(value => value);
    static parseRequestOptionsFromJSON = vi.fn();
    toJSON() { return { id: "key" }; }
  }
  const session = { accessToken: "first", refreshToken: "refresh", expiresAt: Date.now() + 60000, user: { id: "one", email: null } };
  localStorage.setItem("mycellios.auth.session", JSON.stringify(session));
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", Key);
  const create = vi.fn(async () => {
    localStorage.removeItem("mycellios.auth.session");
    return new Key();
  });
  vi.stubGlobal("navigator", { credentials: { get: vi.fn(), create } });
  const fetch = vi.fn().mockResolvedValue(Response.json({ challenge_id: "id", options: {} }));
  vi.stubGlobal("fetch", fetch);
  await expect(registerPasskey({ ...config, passkeysEnabled: true }, session)).rejects.toThrow("Sign-in changed");
  expect(create).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
});

it("requests an existing-account code with the captcha", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({}));
  vi.stubGlobal("fetch", fetch);
  const enabled = { ...config, emailCodeEnabled: true };
  await expect(sendEnrollmentCode(enabled, "one@example.test", "")).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  await sendEnrollmentCode(enabled, "one@example.test", "captcha");
  expect(JSON.parse(fetch.mock.calls[0]![1].body)).toEqual({
    email: "one@example.test", create_user: false, gotrue_meta_security: { captcha_token: "captcha" },
  });
});

it("keeps the OTP proof in memory and rejects a different authority subject", async () => {
  const identity = { subject: "one", email: "one@example.test" };
  const payload = { access_token: "temporary", refresh_token: "discarded", user: { id: "one", email: identity.email } };
  localStorage.setItem("mycellios.auth.session", "original");
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(payload)));
  const proof = await verifyEnrollmentCode(config, identity, "123456");
  expect(proof.accessToken).toBe("temporary");
  expect(proof).not.toHaveProperty("refreshToken");
  expect(proof.expiresAt).toBeLessThanOrEqual(Date.now() + 300_000);
  await expect(verifyEnrollmentCode(config, { ...identity, subject: "two" }, "123456")).rejects.toThrow("Sign-in changed");
  expect(localStorage.getItem("mycellios.auth.session")).toBe("original");
});

it("rechecks the Agent account after the authenticator returns before submitting the registration", async () => {
  class Key {
    static parseCreationOptionsFromJSON = vi.fn(value => value);
    static parseRequestOptionsFromJSON = vi.fn();
    toJSON() { return { id: "key" }; }
  }
  vi.stubGlobal("isSecureContext", true);
  vi.stubGlobal("PublicKeyCredential", Key);
  const create = vi.fn().mockResolvedValue(new Key());
  vi.stubGlobal("navigator", { credentials: { get: vi.fn(), create } });
  const fetch = vi.fn().mockResolvedValue(Response.json({ challenge_id: "id", options: {} }));
  vi.stubGlobal("fetch", fetch);
  const checkAccount = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Sign-in changed"));
  const identity = { subject: "one", email: "one@example.test" };
  const proof = { accessToken: "otp-token", expiresAt: Date.now() + 60000, user: { id: identity.subject, email: identity.email } };
  const finish = await prepareSettingsPasskey({ ...config, passkeysEnabled: true }, proof, identity, checkAccount, new AbortController().signal);
  expect(create).not.toHaveBeenCalled();
  await expect(finish()).rejects.toThrow("Sign-in changed");
  expect(checkAccount).toHaveBeenCalledTimes(2);
  expect(create).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[0]![1].headers.authorization).toBe("Bearer otp-token");
});
