// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthServiceError, EmailConfirmationRequired, requestEmailCode, signUp, verifyEmailCode } from "./auth";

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

  fetchMock.mockResolvedValueOnce(Response.json({ id: "public-account", email }));
  await expect(signUp(protectedConfig, email, password, "fixture-token")).rejects.toBeInstanceOf(EmailConfirmationRequired);
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    email,
    password,
    gotrue_meta_security: { captcha_token: "fixture-token" },
  });
});

it("issues codes only with Turnstile and verifies the same identity through the normal session store", async () => {
  const enabled = { ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" };
  await expect(requestEmailCode(enabled, email, "")).rejects.toThrow("Human verification is required");
  expect(fetchMock).not.toHaveBeenCalled();

  fetchMock.mockResolvedValueOnce(Response.json({}));
  await requestEmailCode(enabled, email, "captcha-fixture");
  expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://authority.example.test/auth/v1/otp");
  expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({
    email,
    create_user: true,
    gotrue_meta_security: { captcha_token: "captcha-fixture" },
  });
  fetchMock.mockResolvedValueOnce(Response.json({
    access_token: "access-fixture",
    refresh_token: "refresh-fixture",
    user: { id: "same-account", email },
  }));
  await expect(verifyEmailCode(enabled, email, "123456")).resolves.toMatchObject({ user: { id: "same-account" } });
  expect(String(fetchMock.mock.calls[1]?.[0])).toBe("https://authority.example.test/auth/v1/verify");
  expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({ email, token: "123456", type: "email" });
  expect(localStorage.getItem("mycellios.auth.session")).toContain("same-account");
});
