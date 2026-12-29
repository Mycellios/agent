import { sendEmailCode } from "../../../../../contracts/email-code-auth.mjs";
import { captchaPayload } from "../../../../../contracts/browser-turnstile.mjs";

const SESSION_KEY = "mycellios.auth.session";
const OAUTH_STATE_KEY = "mycellios.auth.oauth-state";
const OAUTH_STATE_PARAM = "mycellios_oauth_state";
const OAUTH_STATE_MAX_AGE_MS = 10 * 60_000;
const SESSION_REFRESH_MARGIN_MS = 90_000;
const refreshInFlight = new Map<string, Promise<AuthSession>>();

export interface PublicAuthConfig {
  enabled: boolean;
  url?: string;
  anonKey?: string;
  turnstileSiteKey?: string;
  emailCodeEnabled?: boolean;
  passkeysEnabled?: boolean;
  providers?: {
    email: boolean;
    google: boolean;
    twitter: boolean;
    web3?: boolean;
  };
  apiAccessEnabled?: boolean;
  publicApiBaseUrl?: string;
  starterTokens?: number;
  limits?: {
    requestsPerMinute: number;
    maxConcurrent: number;
    maxActiveKeys: number;
  };
}

export interface AuthSession {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  user: { id: string; email: string | null };
}

export interface NetworkIdentity {
  id: string;
  email: string | null;
  role: "owner" | "admin" | "operator" | "viewer" | null;
}

export class AuthServiceError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: string,
  ) {
    super(message);
    this.name = "AuthServiceError";
  }
}

export class EmailConfirmationRequired extends Error {
  constructor() {
    super("Check your email to confirm the account, then sign in.");
    this.name = "EmailConfirmationRequired";
  }
}

export function isDefinitiveAuthFailure(error: unknown): boolean {
  return (
    error instanceof AuthServiceError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429
  );
}

export function sessionSurvivesRefreshFailure(
  session: Pick<AuthSession, "expiresAt">,
  error: unknown,
  now = Date.now(),
): boolean {
  return session.expiresAt > now && !isDefinitiveAuthFailure(error);
}

export type OAuthProvider = "google" | "twitter";

export async function loadAuthConfig(resolveProviders = true): Promise<PublicAuthConfig> {
  const response = await fetch("/public/v1/auth-config", {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return { enabled: false };
  const config = (await response.json()) as PublicAuthConfig;
  return resolveProviders ? loadAuthProviders(config) : config;
}

export async function loadAuthProviders(config: PublicAuthConfig): Promise<PublicAuthConfig> {
  if (!config.enabled || !config.url || !config.anonKey) return config;
  try {
    const settingsUrl = new URL("/auth/v1/settings", config.url);
    const settingsResponse = await fetch(settingsUrl, {
      cache: "no-store",
      signal: AbortSignal.timeout(6_000),
      headers: {
        apikey: config.anonKey,
        authorization: `Bearer ${config.anonKey}`,
      },
    });
    if (!settingsResponse.ok) return config;
    const settings = (await settingsResponse.json()) as {
      passkeys_enabled?: boolean;
      external?: Partial<Record<"email" | OAuthProvider, boolean>>;
    };
    return {
      ...config,
      passkeysEnabled: settings.passkeys_enabled === true,
      providers: {
        email: settings.external?.email !== false,
        google: settings.external?.google === true,
        twitter: settings.external?.twitter === true,
        web3: config.providers?.web3 === true,
      },
    };
  } catch {
    return config;
  }
}

export function storedAuthSession(): AuthSession | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(SESSION_KEY) ?? "null") as unknown;
    return isAuthSession(value) ? value : null;
  } catch {
    return null;
  }
}

export async function restoreAuthSession(config: PublicAuthConfig): Promise<AuthSession | null> {
  const redirected = await consumeOAuthRedirect(config);
  if (redirected) return redirected;
  const current = storedAuthSession();
  if (!current || !config.enabled || !config.url || !config.anonKey) return null;
  if (current.expiresAt > Date.now() + SESSION_REFRESH_MARGIN_MS) return current;
  try {
    const refreshed = await refreshAuthSession(config, current);
    const stored = storedAuthSession();
    return stored?.refreshToken === refreshed.refreshToken
      ? refreshed
      : stored && stored.expiresAt > Date.now()
        ? stored
        : null;
  } catch (error) {
    const stored = storedAuthSession();
    if (stored?.refreshToken !== current.refreshToken) {
      return stored && stored.expiresAt > Date.now() ? stored : null;
    }
    if (isDefinitiveAuthFailure(error)) {
      clearAuthSession();
      return null;
    }
    return sessionSurvivesRefreshFailure(current, error) ? current : null;
  }
}

export function authSessionNeedsRefresh(session: AuthSession, now = Date.now()): boolean {
  return session.expiresAt <= now + SESSION_REFRESH_MARGIN_MS;
}

export async function refreshAuthSession(
  config: PublicAuthConfig,
  session: AuthSession,
  force = false,
): Promise<AuthSession> {
  const stored = storedAuthSession();
  const freshest =
    stored?.user.id === session.user.id && stored.expiresAt > session.expiresAt ? stored : session;
  if (!force && !authSessionNeedsRefresh(freshest)) return freshest;
  const pending = refreshInFlight.get(freshest.refreshToken);
  if (pending) return pending;
  const request = authRequest(
    config,
    "/auth/v1/token?grant_type=refresh_token",
    {
      refresh_token: freshest.refreshToken,
    },
    freshest.refreshToken,
  ).finally(() => {
    if (refreshInFlight.get(freshest.refreshToken) === request)
      refreshInFlight.delete(freshest.refreshToken);
  });
  refreshInFlight.set(freshest.refreshToken, request);
  return request;
}

export async function validAuthSession(
  config: PublicAuthConfig,
  session: AuthSession,
  forceRefresh = false,
): Promise<AuthSession> {
  const stored = storedAuthSession();
  const freshest =
    stored?.user.id === session.user.id && stored.expiresAt > session.expiresAt ? stored : session;
  return forceRefresh || authSessionNeedsRefresh(freshest)
    ? refreshAuthSession(config, freshest, forceRefresh)
    : freshest;
}

export function subscribeAuthSession(listener: (session: AuthSession | null) => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SESSION_KEY) listener(storedAuthSession());
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}

export function signIn(
  config: PublicAuthConfig,
  email: string,
  password: string,
  captchaToken?: string,
): Promise<AuthSession> {
  return authRequest(config, "/auth/v1/token?grant_type=password", { email, password, ...captchaPayload(config.turnstileSiteKey, captchaToken) });
}

/**
 * Asks the identity service to email a password reset link that returns to this
 * page. The service answers the same way whether or not the account exists.
 */
export async function requestPasswordReset(config: PublicAuthConfig, email: string, captchaToken?: string): Promise<void> {
  assertAuthConfig(config);
  const url = new URL("/auth/v1/recover", config.url);
  url.searchParams.set("redirect_to", recoveryRedirectTarget());
  const response = await authTimedFetch(
    url,
    {
      method: "POST",
      headers: { apikey: config.anonKey, "content-type": "application/json" },
      body: JSON.stringify({ email, ...captchaPayload(config.turnstileSiteKey, captchaToken) }),
    },
    20_000,
    "Password reset",
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error_code?: unknown } | null;
    throw new AuthServiceError(
      `Password reset failed (HTTP ${response.status}).`,
      response.status,
      typeof payload?.error_code === "string" ? payload.error_code : undefined,
    );
  }
}

/** A verified reset link, held in memory until the person chooses a new password. */
export interface PasswordRecovery {
  session: AuthSession;
}

/**
 * Reads a reset link returned by the identity service (`type=recovery`). The
 * session is verified but not stored: it becomes the signed-in session only
 * after `completePasswordReset`. Expired or used links return "expired".
 */
export async function consumeRecoveryRedirect(
  config: PublicAuthConfig,
): Promise<PasswordRecovery | "expired" | null> {
  const params = new URLSearchParams(window.location.hash.slice(1));
  const recovery = params.get("type") === "recovery" && params.has("access_token");
  const expired = params.get("error_code") === "otp_expired";
  if (!recovery && !expired) return null;
  window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  if (expired) return "expired";
  assertAuthConfig(config);
  const accessToken = params.get("access_token")!;
  const refreshToken = params.get("refresh_token");
  if (!refreshToken) return "expired";
  const response = await authTimedFetch(
    new URL("/auth/v1/user", config.url),
    { headers: { apikey: config.anonKey, authorization: `Bearer ${accessToken}` } },
    10_000,
    "Identity verification",
  );
  const user = (await response.json().catch(() => null)) as { id?: unknown; email?: unknown } | null;
  if (!response.ok || typeof user?.id !== "string") return "expired";
  return {
    session: {
      accessToken,
      refreshToken,
      expiresAt: Date.now() + Number(params.get("expires_in") ?? 3600) * 1_000,
      user: { id: user.id, email: typeof user.email === "string" ? user.email : null },
    },
  };
}

/** Saves the new password with the reset link's session, then keeps that session. */
export async function completePasswordReset(
  config: PublicAuthConfig,
  recovery: PasswordRecovery,
  password: string,
): Promise<AuthSession> {
  assertAuthConfig(config);
  const response = await authTimedFetch(
    new URL("/auth/v1/user", config.url),
    {
      method: "PUT",
      headers: {
        apikey: config.anonKey,
        authorization: `Bearer ${recovery.session.accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ password }),
    },
    20_000,
    "Password update",
  );
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as { error_code?: unknown } | null;
    throw new AuthServiceError(
      `Password update failed (HTTP ${response.status}).`,
      response.status,
      typeof payload?.error_code === "string" ? payload.error_code : undefined,
    );
  }
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(recovery.session));
  return recovery.session;
}

function recoveryRedirectTarget(): string {
  const redirect = new URL(`${window.location.pathname}${window.location.search}`, window.location.origin);
  redirect.searchParams.delete(OAUTH_STATE_PARAM);
  return redirect.toString();
}

export async function requestEmailCode(
  config: PublicAuthConfig,
  email: string,
  captchaToken: string,
): Promise<void> {
  assertAuthConfig(config);
  if (!config.emailCodeEnabled || !config.turnstileSiteKey) throw new Error("Email code sign-in is unavailable.");
  const response = await sendEmailCode(config, email, captchaToken);
  if (!response.ok) throw new AuthServiceError("Could not send a sign-in code.", response.status);
}

export function verifyEmailCode(config: PublicAuthConfig, email: string, code: string): Promise<AuthSession> {
  return authRequest(config, "/auth/v1/verify", { email, token: code, type: "email" });
}

export async function signUp(
  config: PublicAuthConfig,
  email: string,
  password: string,
  captchaToken?: string,
): Promise<AuthSession> {
  return authRequest(config, "/auth/v1/signup", { email, password, ...captchaPayload(config.turnstileSiteKey, captchaToken) });
}

export function signInWithOAuth(config: PublicAuthConfig, provider: OAuthProvider): void {
  assertAuthConfig(config);
  assertOAuthProviderEnabled(config, provider);
  const authorizeUrl = new URL("/auth/v1/authorize", config.url);
  authorizeUrl.searchParams.set("provider", provider);
  authorizeUrl.searchParams.set("redirect_to", oauthRedirectTarget());
  window.location.assign(authorizeUrl);
}

export function signInWithGoogle(config: PublicAuthConfig): void {
  signInWithOAuth(config, "google");
}

export function signInWithX(config: PublicAuthConfig): void {
  signInWithOAuth(config, "twitter");
}

export async function linkOAuthIdentity(
  config: PublicAuthConfig,
  session: Pick<AuthSession, "accessToken">,
  provider: OAuthProvider,
): Promise<void> {
  assertAuthConfig(config);
  assertOAuthProviderEnabled(config, provider);
  const authorizeUrl = new URL("/auth/v1/user/identities/authorize", config.url);
  authorizeUrl.searchParams.set("provider", provider);
  authorizeUrl.searchParams.set("redirect_to", oauthRedirectTarget());
  authorizeUrl.searchParams.set("skip_http_redirect", "true");
  try {
    const response = await authTimedFetch(
      authorizeUrl,
      {
        cache: "no-store",
        headers: {
          apikey: config.anonKey,
          authorization: `Bearer ${session.accessToken}`,
        },
      },
      15_000,
      "Account linking",
    );
    const payload = (await response.json().catch(() => null)) as {
      url?: unknown;
      message?: unknown;
      error_description?: unknown;
    } | null;
    if (!response.ok || typeof payload?.url !== "string") {
      const message = payload?.message ?? payload?.error_description;
      throw new Error(
        typeof message === "string"
          ? message
          : `Could not link ${provider} (HTTP ${response.status}).`,
      );
    }
    window.location.assign(safeOAuthLink(payload.url, config.url));
  } catch (error) {
    window.sessionStorage.removeItem(OAUTH_STATE_KEY);
    throw error;
  }
}

export async function signInWithMetaMask(config: PublicAuthConfig, captchaToken?: string): Promise<AuthSession> {
  assertAuthConfig(config);
  const ethereum = (
    window as Window & {
      ethereum?: { request: (request: { method: string; params?: unknown[] }) => Promise<unknown> };
    }
  ).ethereum;
  if (!ethereum) throw new Error("MetaMask is not installed in this browser.");

  const accounts = await ethereum.request({ method: "eth_requestAccounts" });
  const address = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : null;
  if (!address) throw new Error("MetaMask did not provide an Ethereum account.");
  const rawChainId = await ethereum.request({ method: "eth_chainId" });
  const chainId = typeof rawChainId === "string" ? Number.parseInt(rawChainId, 16) : Number.NaN;
  if (!Number.isSafeInteger(chainId)) throw new Error("MetaMask returned an invalid chain ID.");

  const uri = `${window.location.origin}${window.location.pathname}`;
  const nonce = [...crypto.getRandomValues(new Uint8Array(8))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  const message = `${window.location.host} wants you to sign in with your Ethereum account:\n${address}\n\nSign in to Mycellios.\n\nURI: ${uri}\nVersion: 1\nChain ID: ${chainId}\nNonce: ${nonce}\nIssued At: ${new Date().toISOString()}`;
  const encodedMessage = `0x${[...new TextEncoder().encode(message)]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`;
  const signature = await ethereum.request({
    method: "personal_sign",
    params: [encodedMessage, address],
  });
  if (typeof signature !== "string") throw new Error("MetaMask did not return a valid signature.");
  return authRequest(config, "/auth/v1/token?grant_type=web3", {
    ...captchaPayload(config.turnstileSiteKey, captchaToken),
    chain: "ethereum",
    message,
    signature,
  });
}

export async function loadNetworkIdentity(accessToken: string): Promise<NetworkIdentity> {
  const response = await fetch("/v1/auth/me", {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
    headers: { authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok)
    throw new Error(
      response.status === 401 || response.status === 403
        ? "Your Mycellios session is no longer valid."
        : `Network permissions could not be verified (HTTP ${response.status}).`,
    );
  const body = (await response.json()) as { user: NetworkIdentity };
  return body.user;
}

export async function signOut(config: PublicAuthConfig, session: AuthSession): Promise<void> {
  clearAuthSession();
  if (!config.url || !config.anonKey) return;
  await fetch(new URL("/auth/v1/logout", config.url), {
    method: "POST",
    signal: AbortSignal.timeout(8_000),
    headers: {
      apikey: config.anonKey,
      authorization: `Bearer ${session.accessToken}`,
    },
  }).catch(() => undefined);
}

export function sessionHasRecentAal2(
  session: Pick<AuthSession, "accessToken">,
  now = Date.now(),
): boolean {
  const [, payload] = session.accessToken.split(".");
  if (!payload) return false;
  try {
    const claims = JSON.parse(atob(payload.replaceAll("-", "+").replaceAll("_", "/"))) as {
      aal?: unknown;
      auth_time?: unknown;
      amr?: unknown;
    };
    const amrTimes = Array.isArray(claims.amr)
      ? claims.amr.flatMap((entry) => {
          if (!entry || typeof entry !== "object") return [];
          const record = entry as Record<string, unknown>;
          return typeof record.timestamp === "number" && record.method !== "token_refresh"
            ? [record.timestamp]
            : [];
        })
      : [];
    const authenticationTimes = [
      ...(typeof claims.auth_time === "number" ? [claims.auth_time] : []),
      ...amrTimes,
    ];
    const authenticationTime =
      authenticationTimes.length > 0 ? Math.max(...authenticationTimes) : null;
    return (
      claims.aal === "aal2" &&
      typeof authenticationTime === "number" &&
      authenticationTime * 1_000 <= now + 30_000 &&
      authenticationTime * 1_000 >= now - 5 * 60_000
    );
  } catch {
    return false;
  }
}

export async function verifyTotpStepUp(
  config: PublicAuthConfig,
  session: AuthSession,
  code: string,
): Promise<AuthSession> {
  assertAuthConfig(config);
  const headers = {
    apikey: config.anonKey,
    authorization: `Bearer ${session.accessToken}`,
    "content-type": "application/json",
  };
  const factorsResponse = await authTimedFetch(
    new URL("/auth/v1/factors", config.url),
    { headers, cache: "no-store" },
    10_000,
    "MFA factor lookup",
  );
  const factorsPayload = (await factorsResponse.json().catch(() => null)) as {
    totp?: Array<{ id?: unknown; status?: unknown }>;
    all?: Array<{ id?: unknown; factor_type?: unknown; status?: unknown }>;
    message?: unknown;
  } | null;
  if (!factorsResponse.ok)
    throw new Error(authPayloadMessage(factorsPayload, "Could not load MFA factors."));
  const factor =
    factorsPayload?.totp?.find((candidate) => candidate.status === "verified") ??
    factorsPayload?.all?.find(
      (candidate) => candidate.factor_type === "totp" && candidate.status === "verified",
    );
  if (typeof factor?.id !== "string")
    throw new Error("No verified TOTP factor is enrolled for this account.");
  const challengeResponse = await authTimedFetch(
    new URL(`/auth/v1/factors/${encodeURIComponent(factor.id)}/challenge`, config.url),
    {
      method: "POST",
      headers,
      body: "{}",
    },
    15_000,
    "MFA challenge",
  );
  const challenge = (await challengeResponse.json().catch(() => null)) as {
    id?: unknown;
    message?: unknown;
  } | null;
  if (!challengeResponse.ok || typeof challenge?.id !== "string") {
    throw new Error(authPayloadMessage(challenge, "Could not start MFA verification."));
  }
  const verifyResponse = await authTimedFetch(
    new URL(`/auth/v1/factors/${encodeURIComponent(factor.id)}/verify`, config.url),
    {
      method: "POST",
      headers,
      body: JSON.stringify({ challenge_id: challenge.id, code: code.trim() }),
    },
    20_000,
    "MFA verification",
  );
  const verified = (await verifyResponse.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    message?: unknown;
  } | null;
  if (!verifyResponse.ok || typeof verified?.access_token !== "string") {
    throw new Error(authPayloadMessage(verified, "MFA verification failed."));
  }
  const elevated: AuthSession = {
    ...session,
    accessToken: verified.access_token,
    refreshToken:
      typeof verified.refresh_token === "string" ? verified.refresh_token : session.refreshToken,
    expiresAt:
      Date.now() + (typeof verified.expires_in === "number" ? verified.expires_in : 3600) * 1_000,
  };
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(elevated));
  return elevated;
}

function authPayloadMessage(payload: { message?: unknown } | null, fallback: string): string {
  return typeof payload?.message === "string" ? payload.message : fallback;
}

async function authTimedFetch(
  input: RequestInfo | URL,
  init: RequestInit,
  timeoutMs: number,
  label: string,
): Promise<Response> {
  try {
    return await fetch(input, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError")
      throw new Error(`${label} took too long. Try again.`);
    throw error;
  }
}

function safeOAuthLink(value: string, authOrigin: string): string {
  let destination: URL;
  try {
    destination = new URL(value);
  } catch {
    throw new Error("The identity provider returned an invalid link.");
  }
  const auth = new URL(authOrigin);
  const localAuth =
    destination.origin === auth.origin &&
    ["localhost", "127.0.0.1", "[::1]"].includes(destination.hostname);
  if (
    (destination.protocol !== "https:" && !(destination.protocol === "http:" && localAuth)) ||
    destination.username ||
    destination.password
  ) {
    throw new Error("The identity provider returned an unsafe link.");
  }
  return destination.toString();
}

export function clearAuthSession(): void {
  window.localStorage.removeItem(SESSION_KEY);
}

function assertAuthConfig(
  config: PublicAuthConfig,
): asserts config is PublicAuthConfig & { url: string; anonKey: string } {
  if (!config.enabled || !config.url || !config.anonKey) {
    throw new Error("Mycellios accounts are not available yet.");
  }
}

function assertOAuthProviderEnabled(config: PublicAuthConfig, provider: OAuthProvider): void {
  if (config.providers && !config.providers[provider]) {
    throw new Error(`${provider === "twitter" ? "X" : "Google"} sign-in is not configured yet.`);
  }
}

function oauthRedirectTarget(): string {
  const state = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
  window.sessionStorage.setItem(OAUTH_STATE_KEY, JSON.stringify({ state, startedAt: Date.now() }));
  const redirect = new URL(
    `${window.location.pathname}${window.location.search}`,
    window.location.origin,
  );
  redirect.searchParams.set(OAUTH_STATE_PARAM, state);
  return redirect.toString();
}

async function consumeOAuthRedirect(config: PublicAuthConfig): Promise<AuthSession | null> {
  if (!window.location.hash.includes("access_token=") && !window.location.hash.includes("error="))
    return null;
  const params = new URLSearchParams(window.location.hash.slice(1));
  const oauthError = params.get("error_description") ?? params.get("error");
  const query = new URLSearchParams(window.location.search);
  const returnedState = query.get(OAUTH_STATE_PARAM);
  query.delete(OAUTH_STATE_PARAM);
  window.history.replaceState(
    null,
    "",
    `${window.location.pathname}${query.size > 0 ? `?${query}` : ""}`,
  );
  const savedState = window.sessionStorage.getItem(OAUTH_STATE_KEY);
  window.sessionStorage.removeItem(OAUTH_STATE_KEY);
  let initiated = false;
  try {
    const pending = JSON.parse(savedState ?? "null") as {
      state?: unknown;
      startedAt?: unknown;
    } | null;
    initiated =
      typeof pending?.state === "string" &&
      pending.state === returnedState &&
      typeof pending.startedAt === "number" &&
      Date.now() - pending.startedAt >= 0 &&
      Date.now() - pending.startedAt <= OAUTH_STATE_MAX_AGE_MS;
  } catch {
    /* Ignore an invalid or stale browser state. */
  }
  if (!initiated) return null;
  if (oauthError) throw new Error(oauthError);
  assertAuthConfig(config);
  const accessToken = params.get("access_token");
  const refreshToken = params.get("refresh_token");
  if (!accessToken || !refreshToken)
    throw new Error("The identity provider did not return a valid Mycellios session.");
  const response = await authTimedFetch(
    new URL("/auth/v1/user", config.url),
    {
      headers: { apikey: config.anonKey, authorization: `Bearer ${accessToken}` },
    },
    10_000,
    "Identity verification",
  );
  const user = (await response.json().catch(() => null)) as {
    id?: unknown;
    email?: unknown;
  } | null;
  if (!response.ok || typeof user?.id !== "string")
    throw new Error("The identity provider returned an invalid Mycellios identity.");
  const session: AuthSession = {
    accessToken,
    refreshToken,
    expiresAt: Date.now() + Number(params.get("expires_in") ?? 3600) * 1_000,
    user: { id: user.id, email: typeof user.email === "string" ? user.email : null },
  };
  window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session;
}

export function supportsHostedPasskeys(config: PublicAuthConfig) {
  return config.passkeysEnabled === true && window.isSecureContext &&
    typeof PublicKeyCredential !== "undefined" &&
    typeof PublicKeyCredential.parseRequestOptionsFromJSON === "function" &&
    typeof PublicKeyCredential.prototype.toJSON === "function" &&
    typeof navigator.credentials?.get === "function";
}

export async function signInWithPasskey(config: PublicAuthConfig, token: string) {
  assertAuthConfig(config);
  if (!supportsHostedPasskeys(config)) throw new Error("Passkeys unavailable");
  const response = await fetch(new URL("/auth/v1/passkeys/authentication/options", config.url), {
    method: "POST",
    redirect: "error",
    cache: "no-store",
    headers: { apikey: config.anonKey, "content-type": "application/json" },
    body: JSON.stringify(captchaPayload(config.turnstileSiteKey, token)),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new AuthServiceError("Passkey unavailable", response.status);
  const { challenge_id, options } = await response.json();
  if (typeof challenge_id !== "string" || !challenge_id) throw new Error("Missing challenge");
  const credential = await navigator.credentials.get({
    publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options),
    signal: AbortSignal.timeout(120_000),
  });
  if (!(credential instanceof PublicKeyCredential)) throw new Error("No passkey selected");
  return authRequest(config, "/auth/v1/passkeys/authentication/verify", {
    challenge_id, credential: credential.toJSON(),
  });
}

async function authRequest(
  config: PublicAuthConfig,
  path: string,
  body: Record<string, unknown>,
  expectedRefreshToken?: string,
  persist = true,
): Promise<AuthSession> {
  assertAuthConfig(config);
  let response: Response;
  try {
    response = await fetch(new URL(path, config.url), {
      method: "POST",
      headers: { apikey: config.anonKey, "content-type": "application/json" },
      body: JSON.stringify(body),
      ...(!persist && { credentials: "omit" as const, redirect: "error" as const }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") {
      throw new Error("The account service did not respond. Try again.");
    }
    throw error;
  }
  const payload = (await response.json().catch(() => null)) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    id?: unknown;
    user?: { id?: unknown; email?: unknown };
    msg?: unknown;
    message?: unknown;
    error_description?: unknown;
    error_code?: unknown;
  } | null;
  if (!response.ok) {
    const message = payload?.msg ?? payload?.message ?? payload?.error_description;
    throw new AuthServiceError(
      typeof message === "string" ? message : `Authentication failed (HTTP ${response.status}).`,
      response.status,
      typeof payload?.error_code === "string" ? payload.error_code : undefined,
    );
  }
  if (
    typeof payload?.access_token !== "string" ||
    typeof payload.refresh_token !== "string" ||
    typeof payload.user?.id !== "string"
  ) {
    if (path === "/auth/v1/signup" && (typeof payload?.user?.id === "string" || typeof payload?.id === "string")) {
      throw new EmailConfirmationRequired();
    }
    throw new Error("The account service returned an incomplete session. Try again.");
  }
  const session: AuthSession = {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt:
      Date.now() + (typeof payload.expires_in === "number" ? payload.expires_in : 3600) * 1_000,
    user: {
      id: payload.user.id,
      email: typeof payload.user.email === "string" ? payload.user.email : null,
    },
  };
  if (persist && (!expectedRefreshToken || storedAuthSession()?.refreshToken === expectedRefreshToken)) {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  }
  return session;
}

function isAuthSession(value: unknown): value is AuthSession {
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<AuthSession>;
  return (
    typeof session.accessToken === "string" &&
    typeof session.refreshToken === "string" &&
    typeof session.expiresAt === "number" &&
    typeof session.user?.id === "string"
  );
}

export function canRegisterPasskey(config: PublicAuthConfig): boolean {
  return supportsHostedPasskeys(config) &&
    typeof PublicKeyCredential.parseCreationOptionsFromJSON === "function" &&
    typeof navigator.credentials.create === "function";
}

/** Both calls use the same freshly verified hosted account, never Agent's local session. */
export async function registerPasskey(config: PublicAuthConfig, session: AuthSession): Promise<void> {
  const confirm = await prepareRegistration(config, session, () => {
    if (storedAuthSession()?.accessToken !== session.accessToken) throw new Error("Sign-in changed");
  });
  await confirm();
}

export interface EnrollmentIdentity { subject: string; email: string }
type EnrollmentProof = Pick<AuthSession, "accessToken" | "expiresAt" | "user">;

export async function sendEnrollmentCode(config: PublicAuthConfig, email: string, captcha: string) {
  assertAuthConfig(config);
  if (!config.emailCodeEnabled || !config.turnstileSiteKey || !captcha) throw new Error("Email verification unavailable");
  const response = await fetch(new URL("/auth/v1/otp", config.url), {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { apikey: config.anonKey, "content-type": "application/json" },
    body: JSON.stringify({ email, create_user: false, ...captchaPayload(config.turnstileSiteKey, captcha) }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new AuthServiceError("Could not send code", response.status);
}

export async function verifyEnrollmentCode(config: PublicAuthConfig, identity: EnrollmentIdentity, code: string): Promise<EnrollmentProof> {
  const session = await authRequest(config, "/auth/v1/verify", { email: identity.email, token: code, type: "email" }, undefined, false);
  if (session.user.id !== identity.subject || session.user.email?.toLowerCase() !== identity.email.toLowerCase()) {
    throw new Error("Sign-in changed");
  }
  return { accessToken: session.accessToken, user: session.user, expiresAt: Math.min(session.expiresAt, Date.now() + 300_000) };
}

export function prepareSettingsPasskey(config: PublicAuthConfig, proof: EnrollmentProof, identity: EnrollmentIdentity,
  checkAccount: () => Promise<void>, signal: AbortSignal) {
  if (proof.user.id !== identity.subject || proof.user.email?.toLowerCase() !== identity.email.toLowerCase()) throw new Error("Sign-in changed");
  return prepareRegistration(config, proof, checkAccount, signal);
}

async function prepareRegistration(config: PublicAuthConfig, session: EnrollmentProof,
  checkAccount: () => void | Promise<void>, signal?: AbortSignal): Promise<() => Promise<void>> {
  assertAuthConfig(config);
  if (!canRegisterPasskey(config)) throw new Error("Passkeys unavailable");
  const origin = config.url;
  const headers = {
    apikey: config.anonKey,
    authorization: `Bearer ${session.accessToken}`,
    "content-type": "application/json",
  };
  async function post(step: "options" | "verify", body: object) {
    await checkAccount();
    signal?.throwIfAborted();
    if (!session.accessToken || session.expiresAt <= Date.now()) {
      throw new Error("Sign-in changed");
    }
    const response = await fetch(new URL(`/auth/v1/passkeys/registration/${step}`, origin), {
      method: "POST", headers, body: JSON.stringify(body),
      redirect: "error", credentials: "omit", cache: "no-store",
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new AuthServiceError("Passkey registration failed", response.status);
    return response.json();
  }

  const { challenge_id, options } = await post("options", {});
  if (typeof challenge_id !== "string" || !challenge_id) throw new Error("Missing challenge");
  const publicKey = PublicKeyCredential.parseCreationOptionsFromJSON(options);
  return async () => {
    signal?.throwIfAborted();
    if (session.expiresAt <= Date.now()) throw new Error("Verification expired");
    const credential = await navigator.credentials.create({
      publicKey,
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(120_000)]) : AbortSignal.timeout(120_000),
    });
    if (!(credential instanceof PublicKeyCredential)) throw new Error("No passkey created");
    const result = await post("verify", { challenge_id, credential: credential.toJSON() });
    if (typeof result?.id !== "string" || !result.id) throw new Error("Missing passkey confirmation");
  };
}
