// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthServiceError, EmailConfirmationRequired, signUp } from "./auth";

const config = { enabled: true, url: "https://authority.example.test", anonKey: "public-fixture" };
const email = "person@example.test";
const password = "a-strong-fixture-password";
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

it("registers without an invitation and still requires email confirmation", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ user: { id: "public-account", email } }));
  await expect(signUp(config, email, password)).rejects.toBeInstanceOf(EmailConfirmationRequired);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://authority.example.test/auth/v1/signup");
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ email, password });
});

it("preserves errors from the identity service", async () => {
  fetchMock.mockResolvedValueOnce(Response.json({ msg: "Database error saving new user" }, { status: 500 }));
  const failure = await signUp(config, email, password).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(AuthServiceError);
  expect(failure).toMatchObject({ status: 500 });
});

it("sends the Turnstile token in the identity service security field", async () => {
  const protectedConfig = { ...config, turnstileSiteKey: "fixture-site-key" };
  await expect(signUp(protectedConfig, email, password)).rejects.toThrow("Human verification is required");
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(Response.json({ user: { id: "public-account", email } }));
  await expect(signUp(protectedConfig, email, password, "fixture-token")).rejects.toBeInstanceOf(EmailConfirmationRequired);
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    email,
    password,
    gotrue_meta_security: { captcha_token: "fixture-token" },
  });
});
