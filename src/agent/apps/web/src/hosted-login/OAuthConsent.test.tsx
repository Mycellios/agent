// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DesktopUpdateState, MycelliosDesktopUpdate } from "@mycellios/contracts";
import {
  AuthServiceError,
  canRegisterPasskey,
  completePasswordReset,
  consumeRecoveryRedirect,
  EmailConfirmationRequired,
  loadAuthConfig,
  registerPasskey,
  requestEmailCode,
  requestPasswordReset,
  restoreAuthSession,
  signIn,
  signUp,
  validAuthSession,
  verifyEmailCode,
} from "./auth";
import { requireInteractiveLogin, interactiveLoginRequested } from "../lib/dev-pair-reauth";
import { rememberSignupIntent, signupIntended } from "../lib/signup-intent";
import { OAuthConsent } from "./OAuthConsent";
import { mountTurnstile } from "../../../../../contracts/browser-turnstile.mjs";
import { decideOAuthAuthorization, getOAuthAuthorization, OAuthConsentError, restartExpiredAuthorization } from "./oauth-consent";

vi.mock("../../../../../contracts/browser-turnstile.mjs", { spy: true });

vi.mock("./auth", async (original) => ({
  ...(await original<typeof import("./auth")>()),
  loadAuthConfig: vi.fn(),
  canRegisterPasskey: vi.fn(),
  registerPasskey: vi.fn(),
  consumeRecoveryRedirect: vi.fn(),
  requestEmailCode: vi.fn(),
  requestPasswordReset: vi.fn(),
  completePasswordReset: vi.fn(),
  restoreAuthSession: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  validAuthSession: vi.fn(),
  verifyEmailCode: vi.fn(),
}));
vi.mock("./first-party", () => ({
  loadFirstPartyClients: vi.fn(async () => []),
  isFirstPartyAuthorization: vi.fn(() => false),
  isFirstPartyReturn: vi.fn(() => false),
}));
vi.mock("./oauth-consent", async (original) => ({
  ...(await original<typeof import("./oauth-consent")>()),
  getOAuthAuthorization: vi.fn(),
  decideOAuthAuthorization: vi.fn(),
  restartExpiredAuthorization: vi.fn(() => true),
}));

const config = {
  enabled: true,
  url: "https://authority.example.test",
  anonKey: "public-fixture",
  providers: { email: true, google: false, twitter: false },
};
const session = {
  accessToken: "fixture-access",
  refreshToken: "fixture-refresh",
  expiresAt: Date.now() + 60_000,
  user: { id: "new-primary-user", email: "new@example.test" },
};
let host: HTMLDivElement, root: ReturnType<typeof createRoot>;
beforeEach(async () => {
  vi.clearAllMocks();
  vi.mocked(mountTurnstile).mockReturnValue(() => {});
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(
    {},
    "",
    "/oauth/consent?authorization_id=fixture-authorization-12345",
  );
  vi.mocked(loadAuthConfig).mockResolvedValue(config);
  vi.mocked(restoreAuthSession).mockResolvedValue(null);
  vi.mocked(consumeRecoveryRedirect).mockResolvedValue(null);
  vi.mocked(requestPasswordReset).mockResolvedValue(undefined);
  vi.mocked(completePasswordReset).mockResolvedValue(session);
  vi.mocked(validAuthSession).mockResolvedValue(session);
  vi.mocked(signIn).mockResolvedValue(session);
  vi.mocked(signUp).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockResolvedValue({
    authorization_id: "fixture-authorization-12345",
    client: { id: "external-client", name: "Client" },
    redirect_uri: "https://client.example.test/callback",
    scope: "openid email",
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete window.mycelliosDesktop;
});
async function render() {
  await act(async () => root.render(<OAuthConsent />));
  expect(host.querySelector('.login-brand')?.textContent).toBe('Mycellios');
}
function mockDesktopUpdate(update: MycelliosDesktopUpdate) {
  window.mycelliosDesktop = {
    platform: "darwin",
    window: { close: vi.fn(), minimize: vi.fn(), toggleMaximize: vi.fn(), state: vi.fn() },
    oauth: { onCallback: vi.fn(() => () => {}) },
    update,
  };
}
async function click(text: string) {
  const b = [...host.querySelectorAll("button")].find((b) => b.textContent === text);
  expect(b).toBeDefined();
  await act(async () => b!.click());
}
async function submit() {
  const email = host.querySelector<HTMLInputElement>('[name="email"]')!;
  const password = host.querySelector<HTMLInputElement>('[name="password"]')!;
  email.value = "new@example.test";
  password.value = "a-strong-fixture-password";
  await act(async () =>
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}

it("offers registration before any login, with English as the first-visit default", async () => {
  await render();
  expect(host.querySelector("h1")?.textContent).toBe("Sign in");
  expect(host.textContent).toContain("New to Mycellios?");
  expect(host.querySelector(".login-switch")?.textContent).toBe("Create account");
  expect(signUp).not.toHaveBeenCalled();
  expect(signIn).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Check for Desktop updates");
});

it("checks, downloads and acknowledges a Desktop restart from hosted sign-in without an account session", async () => {
  vi.mocked(loadAuthConfig).mockResolvedValue({ ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" });
  let prepare: (() => boolean | Promise<boolean>) | undefined;
  let state: DesktopUpdateState = {
    phase: "idle", currentVersion: "0.38.0", availableVersion: null,
    percent: null, message: null, checkedAt: null,
  };
  const restart = vi.fn();
  mockDesktopUpdate({
    state: vi.fn(async () => state),
    onPrepare(listener: () => boolean | Promise<boolean>) {
      prepare = listener;
      return () => { prepare = undefined; };
    },
    check: vi.fn(async () => state = { ...state, phase: "available", availableVersion: "0.61.0" }),
    download: vi.fn(async () => state = { ...state, phase: "ready", percent: 100 }),
    install: vi.fn(async () => {
      expect(await prepare?.()).toBe(true);
      restart();
      state = { ...state, installPending: true };
      return state;
    }),
  });

  await render();
  await click("Continue with email");
  expect(await prepare?.()).toBe(true);
  expect(vi.mocked(mountTurnstile)).not.toHaveBeenCalled();
  await submitField("email", "new@example.test");
  await act(async () => vi.mocked(mountTurnstile).mock.lastCall![3]());
  expect(host.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled).toBe(true);
  expect(restart).not.toHaveBeenCalled();
  await click("Check for Desktop updates");
  await click("Download update");
  expect(restart).not.toHaveBeenCalled();
  await click("Restart to update");
  expect(restart).toHaveBeenCalledOnce();
  expect(requestEmailCode).not.toHaveBeenCalled();
  expect(verifyEmailCode).not.toHaveBeenCalled();
});

it("waits for a sign-in request in flight before acknowledging a Desktop restart", async () => {
  let prepare: (() => boolean | Promise<boolean>) | undefined;
  let rejectSignIn!: (reason: Error) => void;
  vi.mocked(signIn).mockImplementationOnce(() => new Promise((_, reject) => { rejectSignIn = reject; }));
  mockDesktopUpdate({
    state: async () => ({ phase: "idle", currentVersion: "0.38.0", availableVersion: null, percent: null, message: null, checkedAt: null }),
    check: vi.fn(), download: vi.fn(), install: vi.fn(),
    onPrepare(listener) {
      prepare = listener;
      return () => { prepare = undefined; };
    },
  });
  await render();
  await submit();
  expect(await prepare?.()).toBe(false);
  await act(async () => rejectSignIn(new Error("fixture sign-in failure")));
  expect(await prepare?.()).toBe(true);
});
it("uses the primary Mycellios registration and continues the same pending authorization", async () => {
  await render();
  await click("Create account");
  expect(host.querySelector('[name="password"]')?.getAttribute("autocomplete")).toBe(
    "new-password",
  );
  await submit();
  expect(signUp).toHaveBeenCalledWith(config, "new@example.test", "a-strong-fixture-password", "");
  expect(signIn).not.toHaveBeenCalled();
  expect(getOAuthAuthorization).toHaveBeenCalledWith(
    expect.objectContaining({ anonKey: config.anonKey }),
    session,
    "fixture-authorization-12345",
  );
  expect(location.search).toBe("?authorization_id=fixture-authorization-12345");
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
});
it("preserves existing-account sign-in", async () => {
  await render();
  expect(host.querySelector('[name="password"]')?.getAttribute("autocomplete")).toBe(
    "current-password",
  );
  await submit();
  expect(signIn).toHaveBeenCalledWith(config, "new@example.test", "a-strong-fixture-password", "");
  expect(signUp).not.toHaveBeenCalled();
});
it("allows returning to login without losing the email or the authorization", async () => {
  await render();
  host.querySelector<HTMLInputElement>('[name="email"]')!.value = "new@example.test";
  await click("Create account");
  await click("Sign in");
  expect(host.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("new@example.test");
  expect(location.search).toContain("authorization_id=fixture-authorization-12345");
});
it("does not pretend a confirmation-required signup is authenticated", async () => {
  vi.mocked(signUp).mockRejectedValue(new EmailConfirmationRequired());
  await render();
  await click("Create account");
  await submit();
  expect(host.querySelector('[role="status"]')?.textContent).toContain("Check your email");
  expect(host.querySelector("h1")?.textContent).toBe("Sign in");
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
});
it("shows a useful registration error without exposing backend diagnostics", async () => {
  vi.mocked(signUp).mockRejectedValue(new Error("private server detail"));
  await render();
  await click("Create account");
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "Could not create your account",
  );
  expect(host.textContent).not.toContain("private server detail");
  expect(host.querySelector(".login-switch")?.textContent).toBe("Sign in");
});
it("explains duplicate registration and preserves the email for sign-in", async () => {
  vi.mocked(signUp).mockRejectedValue(
    new AuthServiceError("private detail", 422, "user_already_exists"),
  );
  await render();
  await click("Create account");
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain(
    "already has a Mycellios account",
  );
  expect(host.textContent).not.toContain("private detail");
  await click("Sign in");
  expect(host.querySelector<HTMLInputElement>('[name="email"]')!.value).toBe("new@example.test");
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
});
it("says when the identity service rejects a weak password", async () => {
  vi.mocked(signUp).mockRejectedValue(new AuthServiceError("private detail", 422, "weak_password"));
  await render();
  await click("Create account");
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Choose a longer password");
  expect(host.textContent).not.toContain("private detail");
  expect(host.querySelector("h1")?.textContent).toBe("Create your account");
});
it("disables switching and submission while registration is in progress", async () => {
  let reject!: (reason: Error) => void;
  vi.mocked(signUp).mockImplementation(
    () =>
      new Promise((_resolve, r) => {
        reject = r;
      }),
  );
  await render();
  await click("Create account");
  await submit();
  expect(host.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>(".login-switch")!.disabled).toBe(true);
  await act(async () => reject(new Error("fixture failure")));
});
it("respects the saved Spanish choice", async () => {
  localStorage.setItem("mycellios.uiLocale", "es");
  await render();
  expect(host.querySelector(".login-switch")?.textContent).toBe("Crear cuenta");
  await click("Crear cuenta");
  expect(host.querySelector("h1")?.textContent).toBe("Crear tu cuenta");
});

it("shows a centered sign-in transition instead of a plain waiting page", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    vi.mocked(restoreAuthSession).mockResolvedValue(session);
    vi.mocked(getOAuthAuthorization).mockReturnValue(new Promise(() => undefined));
    await act(async () => root.render(<OAuthConsent />));
    const launch = host.querySelector(".brand-launch");
    expect(launch).not.toBeNull();
    expect(launch?.querySelector(".brand-launch-mark.is-busy")).not.toBeNull();
    expect(launch?.querySelector(".brand-launch-wordmark")?.textContent).toContain("Mycellios");
    expect(host.querySelector(".brand-launch-status")?.textContent).toBe("Signing in…");
    expect(host.textContent).not.toContain("One moment");
    expect(host.textContent).not.toContain("This is taking a while.");
    await act(async () => {
      vi.advanceTimersByTime(8000);
    });
    expect(host.textContent).toContain("This is taking a while.");
    const retry = [...host.querySelectorAll("button")].find((button) => button.textContent === "Retry");
    expect(retry).toBeDefined();
    await act(async () => retry!.click());
    expect(getOAuthAuthorization).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each([
  ["es", "Entrando…"],
  ["fr", "Connexion…"],
  ["ja", "サインインしています…"],
] as const)("uses the saved %s locale on the sign-in transition", async (locale, status) => {
  localStorage.setItem("mycellios.uiLocale", locale);
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockReturnValue(new Promise(() => undefined));
  await act(async () => root.render(<OAuthConsent />));
  expect(host.querySelector(".brand-launch")?.getAttribute("lang")).toBe(locale);
  expect(host.querySelector(".brand-launch-status")?.textContent).toBe(status);
});

it("keeps a failed sign-in load on the same transition with retry", async () => {
  vi.mocked(loadAuthConfig).mockRejectedValue(new Error("private server detail"));
  await act(async () => root.render(<OAuthConsent />));
  expect(host.querySelector(".brand-launch [role='alert']")?.textContent).toContain(
    "Could not load sign-in",
  );
  expect(host.textContent).not.toContain("private server detail");
  expect(host.querySelector(".brand-launch-mark img")?.getAttribute("src")).toBe(
    host.querySelector(".brand-launch-wordmark img")?.getAttribute("src"),
  );
  const retry = [...host.querySelectorAll("button")].find((button) => button.textContent === "Retry");
  await act(async () => retry!.click());
  expect(loadAuthConfig).toHaveBeenCalledTimes(2);
});

const pending = {
  authorization_id: "fixture-authorization-12345",
  client: { id: "external-client", name: "Client" },
  redirect_uri: "https://client.example.test/callback",
  scope: "openid email",
};

it("forgets a revoked saved session and offers sign-in with any account instead of looping", async () => {
  localStorage.setItem("mycellios.auth.session", JSON.stringify(session));
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockRejectedValue(new OAuthConsentError(403));
  await render();
  expect(validAuthSession).toHaveBeenCalledWith(config, session, true);
  expect(getOAuthAuthorization).toHaveBeenCalledTimes(2);
  expect(localStorage.getItem("mycellios.auth.session")).toBeNull();
  expect(host.querySelector("[role='alert']")?.textContent).toBe("Your session has ended. Sign in to continue.");
  expect(host.querySelector('[name="email"]')).not.toBeNull();
  expect(host.querySelector('a[href="/agent/sign-in"]')).toBeNull();
  vi.mocked(getOAuthAuthorization).mockResolvedValue(pending);
  await submit();
  expect(signIn).toHaveBeenCalled();
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
});

it("continues the same authorization when renewing the saved session succeeds", async () => {
  const renewed = { ...session, accessToken: "renewed-access" };
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(validAuthSession).mockImplementation(async (_c, s, force) => (force ? renewed : s));
  vi.mocked(getOAuthAuthorization).mockRejectedValueOnce(new OAuthConsentError(401)).mockResolvedValueOnce(pending);
  await render();
  expect(vi.mocked(getOAuthAuthorization).mock.calls[1]?.[1]).toBe(renewed);
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
});

it("keeps the saved session when the authority cannot be reached", async () => {
  localStorage.setItem("mycellios.auth.session", JSON.stringify(session));
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockRejectedValueOnce(new OAuthConsentError(401)).mockRejectedValueOnce(new TypeError("fetch failed"));
  await act(async () => root.render(<OAuthConsent />));
  expect(localStorage.getItem("mycellios.auth.session")).not.toBeNull();
  expect(host.textContent).toContain("Mycellios couldn't finish signing you in.");
  expect(host.textContent).not.toContain("expired");
  expect(host.querySelector('a[href="/agent/sign-in"]')?.textContent).toBe("Sign in again");
  expect(restartExpiredAuthorization).not.toHaveBeenCalled();
  vi.mocked(getOAuthAuthorization).mockResolvedValue(pending);
  await click("Retry");
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
});

it("restarts a bare consent link without submitting the saved session", async () => {
  window.history.replaceState({}, "", "/oauth/consent");
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  await act(async () => root.render(<OAuthConsent />));
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
  expect(restartExpiredAuthorization).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[role='alert']")).toBeNull();
});

it("starts a fresh sign-in by itself when the authorization has expired", async () => {
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockRejectedValue(new OAuthConsentError(404));
  await act(async () => root.render(<OAuthConsent />));
  expect(getOAuthAuthorization).toHaveBeenCalledTimes(1);
  expect(restartExpiredAuthorization).toHaveBeenCalledTimes(1);
  expect(host.querySelector("[role='alert']")).toBeNull();
});

it("offers the explicit restart when a fresh sign-in was just tried", async () => {
  vi.mocked(restartExpiredAuthorization).mockReturnValueOnce(false);
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockRejectedValue(new OAuthConsentError(400));
  await act(async () => root.render(<OAuthConsent />));
  expect(host.querySelector("[role='alert']")?.textContent).toContain("This sign-in request has expired.");
  expect(host.querySelector('a[href="/agent/sign-in"]')?.textContent).toBe("Sign in again");
});

async function submitField(name: string, value: string) {
  host.querySelector<HTMLInputElement>(`[name="${name}"]`)!.value = value;
  await act(async () =>
    host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })),
  );
}
it("sends a reset link without revealing whether the account exists", async () => {
  await render();
  await click("Forgot your password?");
  expect(host.querySelector("h1")?.textContent).toBe("Reset your password");
  expect(host.querySelector('[name="password"]')).toBeNull();
  await submitField("email", "new@example.test");
  expect(requestPasswordReset).toHaveBeenCalledWith(config, "new@example.test", "");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("If an account uses that email");
  expect(signIn).not.toHaveBeenCalled();
  await click("Back to sign in");
  expect(host.querySelector("h1")?.textContent).toBe("Sign in");
});
it("sets the new password from a reset link and then continues the pending authorization", async () => {
  vi.mocked(consumeRecoveryRedirect).mockResolvedValue({ session });
  await render();
  expect(host.querySelector("h1")?.textContent).toBe("Choose a new password");
  expect(host.querySelector('[name="password"]')?.getAttribute("autocomplete")).toBe("new-password");
  expect(restoreAuthSession).not.toHaveBeenCalled();
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
  await submitField("password", "a-new-strong-fixture-password");
  expect(completePasswordReset).toHaveBeenCalledWith(config, { session }, "a-new-strong-fixture-password");
  expect(getOAuthAuthorization).toHaveBeenCalled();
});
it("keeps the reset form and explains a weak new password", async () => {
  vi.mocked(consumeRecoveryRedirect).mockResolvedValue({ session });
  vi.mocked(completePasswordReset).mockRejectedValue(new AuthServiceError("private detail", 422, "weak_password"));
  await render();
  await submitField("password", "short");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Choose a longer password");
  expect(host.textContent).not.toContain("private detail");
  expect(host.querySelector("h1")?.textContent).toBe("Choose a new password");
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
});
it("offers a new link when the reset link has expired", async () => {
  vi.mocked(consumeRecoveryRedirect).mockResolvedValue("expired");
  await render();
  expect(host.querySelector("h1")?.textContent).toBe("Reset your password");
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("expired or was already used");
  expect(host.querySelector('[name="email"]')).not.toBeNull();
});

it("waits for Turnstile and discards the token when it expires", async () => {
  const protectedConfig = { ...config, turnstileSiteKey: "fixture-site-key" };
  vi.mocked(loadAuthConfig).mockResolvedValue(protectedConfig);
  await render();
  await click("Create account");

  const submitButton = host.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submitButton.disabled).toBe(true);
  await submit();
  expect(signUp).not.toHaveBeenCalled();

  const onToken = vi.mocked(mountTurnstile).mock.lastCall?.[2];
  expect(onToken).toBeDefined();
  await act(async () => onToken!("first-token"));
  expect(submitButton.disabled).toBe(false);
  await act(async () => onToken!(""));
  expect(submitButton.disabled).toBe(true);
  await act(async () => onToken!("fresh-token"));
  await submit();
  expect(signUp).toHaveBeenCalledWith(protectedConfig, "new@example.test", "a-strong-fixture-password", "fresh-token");
});

it("uses one email code field and continues the same OAuth authorization", async () => {
  const codeConfig = { ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" };
  vi.mocked(loadAuthConfig).mockResolvedValue(codeConfig);
  vi.mocked(requestEmailCode).mockResolvedValue(undefined);
  vi.mocked(verifyEmailCode).mockResolvedValue(session);
  await render();
  await click("Continue with email");
  expect(host.querySelector('[name="email"]')?.getAttribute("autocomplete")).toBe("username");
  expect(host.querySelector('[name="password"]')).toBeNull();
  await submitField("email", "new@example.test");
  expect(requestEmailCode).not.toHaveBeenCalled();

  const onToken = vi.mocked(mountTurnstile).mock.lastCall?.[2];
  expect(onToken).toBeDefined();
  await act(async () => onToken!("fixture-token"));
  expect(requestEmailCode).toHaveBeenCalledWith(codeConfig, "new@example.test", "fixture-token");
  const code = host.querySelector('[name="code"]');
  expect(code?.getAttribute("autocomplete")).toBe("one-time-code");
  expect(code?.getAttribute("inputmode")).toBe("numeric");
  expect(host.querySelector('[role="status"]')?.textContent).toContain("new@example.test");
  await submitField("code", "123");
  expect(verifyEmailCode).not.toHaveBeenCalled();
  await submitField("code", "123 456");
  expect(verifyEmailCode).toHaveBeenCalledWith(codeConfig, "new@example.test", "123456");
  expect(getOAuthAuthorization).toHaveBeenCalledWith(expect.anything(), session, "fixture-authorization-12345");
});

const enrollmentConfig = { ...config, emailCodeEnabled: true };

async function reachEnrollment() {
  vi.mocked(loadAuthConfig).mockResolvedValue(enrollmentConfig);
  vi.mocked(canRegisterPasskey).mockReturnValueOnce(true);
  vi.mocked(requestEmailCode).mockResolvedValue(undefined);
  vi.mocked(verifyEmailCode).mockResolvedValue(session);
  await render();
  await click("Continue with email");
  await submitField("email", "new@example.test");
  await submitField("code", "123456");
  expect(host.querySelector(".login-options h1")?.textContent).toBe("Create a passkey");
  expect(host.querySelector(".login-scene")).not.toBeNull();
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
  expect(registerPasskey).not.toHaveBeenCalled();
}

it("waits for passkey creation before presenting OAuth consent", async () => {
  let complete!: () => void;
  vi.mocked(registerPasskey).mockImplementationOnce(() => new Promise<void>(resolve => { complete = resolve; }));
  await reachEnrollment();
  await click("Create passkey");
  expect(registerPasskey).toHaveBeenCalledWith(enrollmentConfig, session);
  expect(host.querySelector<HTMLButtonElement>(".login-secondary")?.disabled).toBe(true);
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
  await act(async () => complete());
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
  expect(decideOAuthAuthorization).not.toHaveBeenCalled();
});

it.each(["retry", "skip"])("allows %s after passkey creation is cancelled", async (action) => {
  vi.mocked(registerPasskey).mockRejectedValueOnce(new DOMException("private detail", "NotAllowedError"));
  await reachEnrollment();
  await click("Create passkey");
  expect(host.querySelector("[role='alert']")?.textContent).toContain("Try again");
  expect(host.textContent).not.toContain("private detail");
  expect(getOAuthAuthorization).not.toHaveBeenCalled();
  await click(action === "retry" ? "Create passkey" : "Not now");
  expect(registerPasskey).toHaveBeenCalledTimes(action === "retry" ? 2 : 1);
  expect(verifyEmailCode).toHaveBeenCalledTimes(1);
  expect(getOAuthAuthorization).toHaveBeenCalledWith(expect.anything(), session, "fixture-authorization-12345");
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
  expect(decideOAuthAuthorization).not.toHaveBeenCalled();
});

it("recovers after an accepted email code without asking for a second code", async () => {
  vi.mocked(loadAuthConfig).mockResolvedValue({ ...config, emailCodeEnabled: true });
  vi.mocked(requestEmailCode).mockResolvedValue(undefined);
  vi.mocked(verifyEmailCode).mockResolvedValue(session);
  vi.mocked(getOAuthAuthorization).mockRejectedValueOnce(new OAuthConsentError(503));
  await render();
  await click("Continue with email");
  await submitField("email", "new@example.test");
  await submitField("code", "123456");

  expect(host.querySelector("[role='alert']")?.textContent).toContain("Your code was accepted");
  expect(host.querySelector(".brand-launch-mark.is-busy")).toBeNull();
  const actions = [...host.querySelectorAll("main button, main a")];
  expect(actions.map((action) => action.textContent)).toEqual([
    "Retry without another code",
    "Sign in again",
  ]);
  expect(actions[1]?.getAttribute("href")).toBe("/agent/sign-in");
  await click("Retry without another code");

  expect(requestEmailCode).toHaveBeenCalledTimes(1);
  expect(verifyEmailCode).toHaveBeenCalledTimes(1);
  expect(getOAuthAuthorization).toHaveBeenCalledTimes(2);
  expect(getOAuthAuthorization).toHaveBeenLastCalledWith(expect.anything(), session, "fixture-authorization-12345");
  expect(host.querySelector("h1")?.textContent).toBe("Authorize access");
});

it("offers only email codes even when legacy providers are configured or a reset link was opened", async () => {
  window.history.replaceState({}, "", "/oauth/consent?authorization_id=fixture-authorization-12345#error_code=otp_expired");
  vi.mocked(consumeRecoveryRedirect).mockResolvedValue("expired");
  vi.mocked(loadAuthConfig).mockResolvedValue({
    ...config,
    emailCodeEnabled: true,
    turnstileSiteKey: "fixture-site-key",
    providers: { email: true, google: true, twitter: true },
  });
  await render();
  await click("Continue with email");
  const emailField = host.querySelector<HTMLInputElement>('input[name="email"]');
  expect(emailField?.getAttribute("autocomplete")).toBe("username");
  expect(emailField?.labels?.[0]?.textContent).toBe("Email address");
  expect(emailField?.labels?.[0]?.querySelector(".login-label")).toBeNull();
  const hintId = emailField?.getAttribute("aria-describedby");
  expect(host.querySelector(`#${hintId}`)?.textContent).toBe("We’ll email you a six-digit code.");
  expect(host.querySelector("h1")?.textContent).toBe("Continue with email");
  expect(host.querySelector('[name="password"]')).toBeNull();
  expect(host.textContent).not.toMatch(/password|Create account|Google|Continue with X/i);
  expect(consumeRecoveryRedirect).not.toHaveBeenCalled();
});

it("waits for an explicit resend and a fresh challenge, without interrupting code entry", async () => {
  vi.useFakeTimers();
  try {
    const codeConfig = { ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" };
    vi.mocked(loadAuthConfig).mockResolvedValue(codeConfig);
    vi.mocked(requestEmailCode).mockResolvedValue(undefined);
    await render();
    await click("Continue with email");
    const challenge = vi.mocked(mountTurnstile);
    expect(challenge).not.toHaveBeenCalled();
    await submitField("email", "new@example.test");
    await act(async () => challenge.mock.lastCall![2]("first-token"));
    expect(host.querySelector(".login-captcha")).toBeNull();
    await act(async () => { vi.advanceTimersByTime(59_000); });
    expect(host.textContent).toContain("Resend in 1s");
    await act(async () => { vi.advanceTimersByTime(1_000); });
    await click("Send another code");
    expect(requestEmailCode).toHaveBeenCalledTimes(1);
    await act(async () => challenge.mock.lastCall![3]());
    expect(requestEmailCode).toHaveBeenCalledTimes(1);
    await click("Retry");
    await act(async () => challenge.mock.lastCall![2]("fresh-token"));
    expect(requestEmailCode).toHaveBeenCalledTimes(2);
    expect(requestEmailCode).toHaveBeenLastCalledWith(codeConfig, "new@example.test", "fresh-token");
    expect(host.querySelector(".login-captcha")).toBeNull();
    expect(host.textContent).toContain("Resend in 60s");
  } finally {
    vi.useRealTimers();
  }
});

it("cancels the pending send when the email changes during verification", async () => {
  vi.mocked(loadAuthConfig).mockResolvedValue({ ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" });
  await render();
  await click("Continue with email");
  await submitField("email", "first@example.test");
  const input = host.querySelector<HTMLInputElement>('[name="email"]')!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, "second@example.test");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.querySelector(".login-captcha")).toBeNull();
  expect(requestEmailCode).not.toHaveBeenCalled();
  expect(input.value).toBe("second@example.test");
});

it("offers interactive access instead of restoring an old hosted session for Dev", async () => {
  vi.mocked(loadAuthConfig).mockResolvedValue({ ...config, emailCodeEnabled: true });
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  requireInteractiveLogin();
  await render();
  expect(restoreAuthSession).not.toHaveBeenCalled();
  expect(decideOAuthAuthorization).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Continue with passkey");
  expect(interactiveLoginRequested()).toBe(false);
});

it("welcomes a new visitor with the email that creates the account and a way back to sign-in", async () => {
  vi.mocked(loadAuthConfig).mockResolvedValue({ ...config, emailCodeEnabled: true, turnstileSiteKey: "fixture-site-key" });
  rememberSignupIntent(true);
  await render();
  expect(host.querySelector("h1")?.textContent).toBe("Create your account");
  expect(host.querySelector(".login-method")?.textContent).toBe("Continue with email");
  expect(host.textContent).not.toContain("passkey");
  await click("Sign in");
  expect(host.querySelector("h1")?.textContent).toBe("Sign in to Mycellios");
  expect(host.querySelector(".login-method")?.textContent).toBe("Continue with passkey");
  // jsdom has no passkeys: focus goes to the first method that can be used.
  expect(document.activeElement?.textContent).toBe("Continue with email");
  expect(host.textContent).not.toContain("Already have an account?");
  expect(signupIntended()).toBe(false);
});

it("forgets an abandoned registration after ten minutes", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
  rememberSignupIntent(true);
  now.mockReturnValue(1_000_000 + 9 * 60_000);
  expect(signupIntended()).toBe(true);
  now.mockReturnValue(1_000_000 + 10 * 60_000);
  expect(signupIntended()).toBe(false);
  now.mockRestore();
});

it("does not carry the new-account wording to a later sign-in in the same tab", async () => {
  vi.mocked(restoreAuthSession).mockResolvedValue(session);
  rememberSignupIntent(true);
  await act(async () => root.render(<OAuthConsent />));
  expect(signupIntended()).toBe(false);
});
