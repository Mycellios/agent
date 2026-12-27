// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { loadAuthProviders, signInWithPasskey, storedAuthSession } from "./auth";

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
