import { finishInteractiveLogin, interactiveLoginRequested } from "../lib/dev-pair-reauth";
import { mountTurnstile } from "../../../../../contracts/browser-turnstile.mjs";
import { useEffect, useRef, useState } from "react";
import wordmark from "../../public/mycellios/mark.png";
import { BrandLaunch } from "../components/BrandLaunch";
import { desktopBridge } from "../lib/desktop";
import { rememberSignupIntent, signupIntended } from "../lib/signup-intent";
import { resolveUiLocale } from "../lib/ui-locale";
import { DesktopLoginUpdate } from "./DesktopLoginUpdate";
import { LoginMethods, browserCodePath } from "./LoginMethods";
import { LoginScene } from "./LoginScene";
import { launchText } from "./launch-copy";
import type { AuthSession, PasswordRecovery, PublicAuthConfig } from "./auth";
import {
  AuthServiceError,
  canRegisterPasskey,
  clearAuthSession,
  completePasswordReset,
  consumeRecoveryRedirect,
  EmailConfirmationRequired,
  isDefinitiveAuthFailure,
  loadAuthConfig,
  registerPasskey,
  requestEmailCode,
  requestPasswordReset,
  restoreAuthSession,
  signIn,
  signInWithOAuth,
  signInWithPasskey,
  supportsHostedPasskeys,
  signUp,
  validAuthSession,
  verifyEmailCode,
} from "./auth";
import type { FirstPartyClient } from "./first-party";
import {
  isFirstPartyAuthorization,
  isFirstPartyReturn,
  loadFirstPartyClients,
} from "./first-party";
import type { OAuthAuthorization } from "./oauth-consent";
import {
  authorizationId,
  decideOAuthAuthorization,
  getOAuthAuthorization,
  OAuthConsentError,
  restartExpiredAuthorization,
} from "./oauth-consent";

const sessionRejected = (error: unknown) => error instanceof OAuthConsentError && error.sessionRejected;

function focusEmailField(field: HTMLInputElement | null) {
  field?.focus();
}

export function OAuthConsent() {
  const [config, setConfig] = useState<PublicAuthConfig | null>(null);
  const [clients, setClients] = useState<FirstPartyClient[] | null>(null);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [pendingEnrollment, setPendingEnrollment] = useState<AuthSession | null>(null);
  const [details, setDetails] = useState<OAuthAuthorization | null>(null);
  const [error, setError] = useState("");
  const [expired, setExpired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [resume, setResume] = useState(0);
  const [mode, setMode] = useState<"sign-in" | "sign-up" | "reset-request" | "reset">("sign-in");
  const [interactive] = useState(interactiveLoginRequested);
  const helper = location.search === "?request_code=1";
  const [method, setMethod] = useState<"options" | "email" | "browser" | "passkey">(helper ? "email" : "options");
  const [newAccount, setNewAccount] = useState(() => !helper && signupIntended());
  const [email, setEmail] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const codeField = useRef<HTMLInputElement>(null);
  const [resendAt, setResendAt] = useState(0);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [pendingAddress, setPendingAddress] = useState("");
  useEffect(() => {
    if (!resendAt) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((resendAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (!remaining) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendAt]);

  function waitForResend() {
    setResendAt(Date.now() + 60_000);
    setSecondsLeft(60);
  }

  useEffect(() => {
    if (!busy && codeSent && !session) {
      codeField.current?.focus();
      if (error) codeField.current?.select();
    }
  }, [busy, codeSent, session, error]);

  const switchedToSignIn = useRef(false);
  useEffect(() => {
    // The pressed link is gone: keep keyboard users at the first method.
    if (!newAccount && switchedToSignIn.current) {
      switchedToSignIn.current = false;
      document.querySelector<HTMLButtonElement>(".login-method:enabled")?.focus();
    }
  }, [newAccount]);

  // The choice belongs to this sign-in only, not to a later one in the same tab.
  useEffect(() => {
    if (session) rememberSignupIntent(false);
  }, [session]);

  const emailCodeMode = config?.emailCodeEnabled === true;
  const captchaSiteKey = config?.turnstileSiteKey;
  const [captchaElement, setCaptchaElement] = useState<HTMLDivElement | null>(null);
  const [captchaToken, setCaptchaToken] = useState("");
  const [captchaFailed, setCaptchaFailed] = useState(false);
  const [captchaAttempt, setCaptchaAttempt] = useState(0);
  const [captchaInteractive, setCaptchaInteractive] = useState(false);
  const captchaReady = !captchaSiteKey || Boolean(captchaToken);

  useEffect(() => {
    setCaptchaToken("");
    setCaptchaFailed(false);
    setCaptchaInteractive(false);
    if (!captchaElement || !captchaSiteKey) return;
    return mountTurnstile(captchaElement, captchaSiteKey, (token) => {
      setCaptchaToken(token);
      setCaptchaFailed(false);
    }, () => {
      setCaptchaToken("");
      setCaptchaFailed(true);
    }, { size: "flexible", onInteractive: setCaptchaInteractive });
  }, [captchaElement, captchaSiteKey, captchaAttempt, mode, emailCodeMode]);

  function resetCaptcha() {
    setCaptchaToken("");
    setCaptchaAttempt((attempt) => attempt + 1);
  }

  const [recovery, setRecovery] = useState<PasswordRecovery | null>(null);
  const [resetSent, setResetSent] = useState(false);
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const [locale] = useState(() => resolveUiLocale());
  const text = (english: string, spanish: string) => (locale === "es" ? spanish : english);
  useEffect(() => {
    let active = true;
    void (async () => {
      const [c, allowed] = await Promise.all([loadAuthConfig(), loadFirstPartyClients()]);
      if (!c.enabled) throw new Error();
      // A reset link must be read before the ordinary session restore, which drops unknown fragments.
      const recovered = c.emailCodeEnabled ? null : await consumeRecoveryRedirect(c);
      const s = interactive || (helper && c.emailCodeEnabled) || (recovered && recovered !== "expired") ? null : await restoreAuthSession(c);
      if (active) {
        if (interactive) finishInteractiveLogin();
        setConfig(c);
        setClients(allowed);
        if (recovered === "expired") {
          setMode("reset-request");
          setError(
            text(
              "This reset link has expired or was already used. Request a new one.",
              "Este enlace ha caducado o ya se ha usado. Pide uno nuevo.",
            ),
          );
        } else if (recovered) {
          setRecovery(recovered);
          setMode("reset");
        }
        setSession(s);
      }
    })().catch(() => {
      if (active)
        setError(
          text(
            "Could not load sign-in. Please try again.",
            "No se ha podido cargar el acceso. Inténtalo de nuevo.",
          ),
        );
    });
    return () => {
      active = false;
    };
  }, [attempt, interactive]);

  useEffect(() => {
    if (!config || !session || !clients) return;
    let active = true;
    void (async () => {
      const authority = { ...config, url: location.origin };
      // An old bare consent link has no request to resume. Use the guarded restart.
      if (!new URLSearchParams(location.search).has("authorization_id")) throw new OAuthConsentError(400);
      const id = authorizationId(location.search);
      let s = await validAuthSession(config, session);
      let d: Awaited<ReturnType<typeof getOAuthAuthorization>> | null;
      try {
        d = await getOAuthAuthorization(authority, s, id);
      } catch (error) {
        if (!sessionRejected(error)) throw error;
        // A locally unexpired session can still be revoked by the authority
        // (for example after signing out elsewhere). Renew it once; if that is
        // refused too, forget it and show sign-in instead of looping here.
        d = null;
        try {
          s = await validAuthSession(config, s, true);
          d = await getOAuthAuthorization(authority, s, id);
        } catch (retry) {
          // Network errors keep the session and the retry screen.
          if (!sessionRejected(retry) && !isDefinitiveAuthFailure(retry)) throw retry;
        }
      }
      if (!active) return;
      if (!d) {
        clearAuthSession();
        setSession(null);
        setError(
          text(
            "Your session has ended. Sign in to continue.",
            "Tu sesión ha terminado. Inicia sesión para continuar.",
          ),
        );
        return;
      }
      if ("redirectUrl" in d) {
        if (!isFirstPartyReturn(d.redirectUrl, clients)) throw new Error();
        location.replace(d.redirectUrl);
      } else if (isFirstPartyAuthorization(d, clients)) {
        const next = await decideOAuthAuthorization(authority, s, d, "approve");
        if (!isFirstPartyReturn(next, clients)) throw new Error();
        if (active) location.replace(next);
      } else setDetails(d);
    })().catch((error) => {
      if (!active) return;
      if (error instanceof OAuthConsentError && error.authorizationGone) {
        // Ask Agent for a new authorization instead of a dead end; the guard
        // falls back to the explicit button if that one is refused too.
        if (restartExpiredAuthorization()) return;
        setExpired(true);
        setError(
          text(
            "This sign-in request has expired. Open Mycellios again.",
            "Este acceso ha caducado. Vuelve a entrar en Mycellios.",
          ),
        );
        return;
      }
      setExpired(false);
      setError(
        codeSent
          ? text(
              "Your code was accepted, but Mycellios couldn't finish signing you in.",
              "El código se ha aceptado, pero Mycellios no ha podido completar el acceso.",
            )
          : text(
              "Mycellios couldn't finish signing you in.",
              "Mycellios no ha podido completar el acceso.",
            ),
      );
    });
    return () => {
      active = false;
    };
  }, [config, session, clients, resume, codeSent]);

  async function decide(action: "approve" | "deny") {
    if (!config || !session || !details) return;
    setBusy(true);
    setError("");
    try {
      const s = await validAuthSession(config, session);
      location.assign(
        await decideOAuthAuthorization({ ...config, url: location.origin }, s, details, action),
      );
    } catch {
      setError(
        text(
          "Could not complete sign-in. Please try again.",
          "No se ha podido completar el acceso. Inténtalo de nuevo.",
        ),
      );
      setBusy(false);
    }
  }

  const signingIn = Boolean(config && session && !details && !error);
  const loading = !config && !error;
  const blocked = Boolean(error && (!config || (session && !details)));
  const canStartAgain = Boolean(blocked && session && !expired);
  const desktopUpdate = desktopBridge()?.update;
  const updateBlocked = busy || loading || signingIn || Boolean(recovery || details || pendingEnrollment);
  // This standalone page is outside DesktopUpdatesProvider, but the native menu
  // still asks its renderer to confirm that it is safe to restart.
  useEffect(() => desktopUpdate?.onPrepare?.(() => !updateBlocked), [desktopUpdate, updateBlocked]);
  // Each explicit send starts its own challenge. Editing either field cancels
  // the request so a delayed response cannot send to a different address.
  useEffect(() => {
    if (pendingAddress && captchaReady && !busy && !session) {
      void sendCode(pendingAddress);
    }
  }, [pendingAddress, captchaReady, busy, session]);
  useEffect(() => {
    if (method !== "passkey" || !captchaReady || !config || busy || session) return;
    setBusy(true);
    void signInWithPasskey(config, captchaToken).then(setSession).catch(() => {
      setError(text("Passkey sign-in didn’t finish. Try again or use email.",
        "No se completó el acceso con passkey. Reinténtalo o usa el correo."));
    }).finally(() => {
      resetCaptcha();
      setMethod("options");
      setBusy(false);
    });
  }, [method, captchaReady, config, busy, session, captchaToken]);
  if (signingIn || loading || blocked) {
    return (
      <BrandLaunch
        documentFrame
        wordAsLink
        busy={signingIn || loading}
        pending={signingIn || loading}
        attempt={attempt + resume}
        locale={locale}
        markSrc={wordmark}
        wordSrc={wordmark}
        status={error ? undefined : signingIn ? launchText(locale, "signingIn") : launchText(locale, "loading")}
        alert={error || undefined}
        slowHint={launchText(locale, "slow")}
        retryLabel={
          expired && session
            ? text("Sign in again", "Volver a iniciar sesión")
            : canStartAgain && codeSent
              ? text("Retry without another code", "Reintentar sin pedir otro código")
              : launchText(locale, "retry")
        }
        retryHref={expired && session ? "/agent/sign-in" : undefined}
        onRetry={
          expired && session
            ? undefined
            : () => {
                setError("");
                if (session) setResume((value) => value + 1);
                else setAttempt((value) => value + 1);
              }
        }
      >
        {canStartAgain ? (
          <a className="login-recovery-link" href="/agent/sign-in">
            {text("Sign in again", "Volver a iniciar sesión")}
          </a>
        ) : null}
        {desktopUpdate?.onPrepare && blocked && !session && <DesktopLoginUpdate update={desktopUpdate} locale={locale} disabled={updateBlocked} />}
      </BrandLaunch>
    );
  }

  if (!config) return null;
  const choosing = !session && emailCodeMode && method === "options";
  function changeMethod(next: typeof method) {
    setPendingAddress("");
    setCodeSent(false);
    setError("");
    resetCaptcha();
    setMethod(next);
  }
  function finishEnrollment(verified: AuthSession) {
    setError("");
    setPendingEnrollment(null);
    setSession(verified);
  }
  async function enrollPasskey() {
    if (!config || !pendingEnrollment || busy) return;
    setBusy(true);
    setError("");
    try {
      await registerPasskey(config, pendingEnrollment);
      finishEnrollment(pendingEnrollment);
    } catch {
      setError(text("Passkey setup didn’t finish. Try again or choose Not now.",
        "No se completó la creación de la passkey. Reinténtalo o elige Ahora no."));
    } finally {
      setBusy(false);
    }
  }
  function openBrowser() {
    window.open(browserCodePath, "_blank", "noopener,noreferrer");
    changeMethod("browser");
  }
  const providerButtons = (["google", "twitter"] as const)
              .filter((p) => (!captchaSiteKey || mode === "sign-in") && config.providers?.[p])
              .map((p) => (
                <button
                  type="button"
                  className="login-secondary"
                  key={p}
                  disabled={busy}
                  onClick={() => signInWithOAuth(config, p)}
                >
                  {text("Continue with", "Continuar con")} {p === "google" ? "Google" : "X"}
                </button>
              ));

  // Turnstile only appears when Cloudflare needs an interaction. A failure is explained
  // in place with a small retry, so the form keeps a single primary action.
  const captchaWidget = captchaSiteKey ? (
    <div className="login-captcha" data-visible={captchaInteractive || captchaFailed}>
      <div ref={setCaptchaElement} />
      {captchaFailed && (
        <div className="login-captcha-failed" role="alert">
          <span>
            {text(
              "The security check couldn’t be completed. Retry or restart sign-in from your app in your usual browser.",
              "No se ha podido completar la verificación de seguridad. Reinténtalo o vuelve a iniciar el acceso desde tu aplicación en tu navegador habitual.",
            )}
          </span>
          <button type="button" className="login-inline-action" onClick={resetCaptcha}>
            {text("Retry", "Reintentar")}
          </button>
        </div>
      )}
    </div>
  ) : null;
  // Silent verification in progress; an interactive challenge waits for the person instead.
  const waitingForCaptcha = Boolean(captchaSiteKey) && !captchaReady && !captchaFailed && !captchaInteractive;

  async function sendCode(address: string) {
    if (!config || busy || !captchaReady) return;
    setBusy(true);
    setError("");
    try {
      await requestEmailCode(config, address, captchaToken);
      setEmail(address);
      setCodeSent(true);
      waitForResend();
      if (codeField.current) codeField.current.value = "";
    } catch (error) {
      if (error instanceof AuthServiceError && error.status === 429) waitForResend();
      setError(error instanceof AuthServiceError && error.status === 429
        ? text("Wait a minute before requesting another code.", "Espera un minuto antes de pedir otro código.")
        : text("Could not send the code. Try again.", "No se ha podido enviar el código. Inténtalo de nuevo."));
    } finally {
      setPendingAddress("");
      resetCaptcha();
      setBusy(false);
    }
  }

  return (
    <main className={choosing || pendingEnrollment ? "oauth-consent login-options" : "oauth-consent"} lang={locale === "es" ? "es" : "en"}>
      <section>
        <header className="login-header">
        <LoginScene />
        <a className="login-brand" href="/" aria-label="Mycellios">
          <span className="login-mark-tile" aria-hidden="true">
            {/* The same mushroom geometry as public/mycellios/loader.svg, at rest. */}
            <svg className="login-mark" width="44" height="44" viewBox="0 0 64 64" fill="none" focusable="false">
              <path fill="#3f9f78" d="M26 30h12l3 21c.5 3.5-2 6-5.5 6h-7c-3.5 0-6-2.5-5.5-6l3-21Z" />
              <path fill="#3f9f78" d="M6 28C7 16 18 7 32 7s25 9 26 21c.3 4-2.5 7-6.5 7h-39C8.5 35 5.7 32 6 28Z" />
              <g fill="#1d2b23">
                <rect x="26" y="40" width="3.5" height="8" rx="1.75" />
                <rect x="34.5" y="40" width="3.5" height="8" rx="1.75" />
              </g>
            </svg>
          </span>
          <span>Mycellios</span>
        </a>
        <h1>
          {details
            ? text("Authorize access", "Autorizar acceso")
            : pendingEnrollment ? text("Create a passkey", "Crea una passkey")
            : emailCodeMode
              ? choosing ? newAccount ? text("Create your account", "Crea tu cuenta") : text("Sign in to Mycellios", "Entra en Mycellios")
              : method === "passkey" ? text("Use your passkey", "Usa tu passkey")
              : helper && codeSent ? text("Code sent", "Código enviado")
              : method === "browser" && !codeSent ? text("Return with your code", "Vuelve con tu código")
              : codeSent ? text("Check your email", "Revisa tu correo") : text("Continue with email", "Continuar con correo")
              : mode === "sign-up"
              ? text("Create your account", "Crear tu cuenta")
              : mode === "reset-request"
                ? text("Reset your password", "Restablecer la contraseña")
                : mode === "reset"
                  ? text("Choose a new password", "Elige una contraseña nueva")
                  : text("Sign in", "Iniciar sesión")}
        </h1>
        {pendingEnrollment ? (
          <p className="login-subtitle">
            {text("Next time, sign in to your verified account with your fingerprint, face or PIN.",
              "La próxima vez, accede a tu cuenta verificada con tu huella, tu rostro o tu PIN.")}
          </p>
        ) : choosing && newAccount ? (
          <p className="login-subtitle">
            {text("All you need is your email. No password.", "Solo necesitas tu correo. Sin contraseña.")}
          </p>
        ) : !details && !session && emailCodeMode && !choosing && method !== "passkey" ? (
          method === "browser" && !codeSent ? (
            <p id="login-email-hint" className="login-subtitle">
              {text("Request a code in the browser. Enter the same email here, then the code.",
                "Pide un código en el navegador. Introduce aquí el mismo correo y después el código.")}
            </p>
          ) : codeSent ? (
            <p role="status" className="login-subtitle">
              {text("We sent a code to", "Hemos enviado un código a")} <strong>{email}</strong>
            </p>
          ) : (
            <p id="login-email-hint" className="login-subtitle">
              {text("We’ll email you a six-digit code.", "Te enviaremos un código de seis dígitos.")}
            </p>
          )
        ) : null}
        </header>
        {error ? <p role="alert">{error}</p> : null}
        {error && session ? (
          <a className="login-button" href="/agent/sign-in">
            {text("Sign in again", "Volver a entrar")}
          </a>
        ) : null}
        {!session && !emailCodeMode && (mode === "reset-request" || mode === "reset") ? (
          <>
            {resetSent ? (
              <p role="status">
                {text(
                  "If an account uses that email, we sent it a link to reset the password.",
                  "Si hay una cuenta con ese correo, le hemos enviado un enlace para restablecer la contraseña.",
                )}
              </p>
            ) : (
              <form
                onSubmit={async (event) => {
                  event.preventDefault();
                  if (busy || (mode === "reset-request" && !captchaReady)) return;
                  setBusy(true);
                  setError("");
                  const data = new FormData(event.currentTarget);
                  try {
                    if (mode === "reset-request") {
                      await requestPasswordReset(config, String(data.get("email")), captchaToken);
                      setResetSent(true);
                    } else if (recovery) {
                      const next = await completePasswordReset(config, recovery, String(data.get("password")));
                      setRecovery(null);
                      setMode("sign-in");
                      setSession(next);
                    }
                  } catch (error) {
                    setError(
                      error instanceof AuthServiceError && error.code === "weak_password"
                        ? text(
                            "Choose a longer password that is harder to guess.",
                            "Elige una contraseña más larga y difícil de adivinar.",
                          )
                        : error instanceof AuthServiceError && error.code === "same_password"
                          ? text(
                              "Choose a password you have not used for this account.",
                              "Elige una contraseña que no hayas usado en esta cuenta.",
                            )
                          : error instanceof AuthServiceError && error.status === 429
                            ? text(
                                "Too many attempts. Wait a minute and try again.",
                                "Demasiados intentos. Espera un minuto y vuelve a intentarlo.",
                              )
                            : text(
                                "Could not reset the password. Please try again.",
                                "No se ha podido restablecer la contraseña. Inténtalo de nuevo.",
                              ),
                    );
                  } finally {
                    if (mode === "reset-request" && captchaSiteKey) resetCaptcha();
                    setBusy(false);
                  }
                }}
              >
                {mode === "reset-request" ? (
                  <label>
                    <span className="login-label">{text("Email address", "Correo electrónico")}</span>
                    <input
                      name="email"
                      type="email"
                      autoComplete="username"
                      placeholder={text("you@example.com", "tu@correo.com")}
                      required
                      disabled={busy}
                    />
                  </label>
                ) : (
                  <label>
                    <span className="login-label">{text("New password", "Contraseña nueva")}</span>
                    <input
                      name="password"
                      type="password"
                      autoComplete="new-password"
                      placeholder={text("New password", "Contraseña nueva")}
                      required
                      disabled={busy}
                    />
                  </label>
                )}
                {mode === "reset-request" && captchaWidget}
                <button type="submit" disabled={busy || (mode === "reset-request" && !captchaReady)}>
                  {busy
                    ? text("Please wait…", "Un momento…")
                    : mode === "reset-request"
                      ? text("Send reset link", "Enviar enlace")
                      : text("Save password", "Guardar contraseña")}
                </button>
              </form>
            )}
            {mode === "reset-request" ? (
              <p className="login-switcher">
                <button
                  type="button"
                  className="login-switch"
                  disabled={busy}
                  onClick={() => {
                    setMode("sign-in");
                    setError("");
                    setResetSent(false);
                  }}
                >
                  {text("Back to sign in", "Volver a iniciar sesión")}
                </button>
              </p>
            ) : null}
          </>
        ) : pendingEnrollment ? (
          <div className="login-methods" aria-busy={busy}>
            <button type="button" className="login-method" disabled={busy} onClick={enrollPasskey}>
              {text("Create passkey", "Crear passkey")}
            </button>
            <button type="button" className="login-method login-secondary" disabled={busy}
              onClick={() => finishEnrollment(pendingEnrollment)}>
              {text("Not now", "Ahora no")}
            </button>
          </div>
        ) : choosing ? (
          <>
            <LoginMethods es={locale === "es"} newAccount={newAccount} passkey={supportsHostedPasskeys(config)} busy={busy}
              onPasskey={() => changeMethod("passkey")} onEmail={() => changeMethod("email")} onBrowser={openBrowser} />
            {newAccount && <p className="login-switcher">
              <span>{text("Already have an account?", "¿Ya tienes cuenta?")}</span>
              <button type="button" className="login-switch" disabled={busy} onClick={() => {
                rememberSignupIntent(false);
                switchedToSignIn.current = true;
                setNewAccount(false);
                setError("");
              }}>{text("Sign in", "Entra")}</button>
            </p>}
          </>
        ) : !session && emailCodeMode && method === "passkey" ? (
          <>
            {captchaWidget}
            <p role="status">{text("Confirm on your device.", "Confirma en tu dispositivo.")}</p>
            <button type="button" className="login-switch" disabled={busy} onClick={() => changeMethod("options")}>{text("Back", "Volver")}</button>
          </>
        ) : !session && emailCodeMode && helper && codeSent ? (
          <p>{text("Go back to the window where you started and enter your code there.",
            "Vuelve a la ventana donde empezaste e introduce allí el código.")}</p>
        ) : !session && emailCodeMode ? (
          <>
            <form onSubmit={async (event) => {
              event.preventDefault();
              const data = new FormData(event.currentTarget);
              if (!codeSent) {
                if (busy || pendingAddress) return;
                setError("");
                const address = String(data.get("email")).trim();
                if (method === "browser") {
                  setEmail(address);
                  setCodeSent(true);
                } else setPendingAddress(address);
                return;
              }
              if (busy) return;
              setPendingAddress("");
              const code = String(data.get("code")).replace(/[\s-]/g, "");
              if (!/^\d{6}$/.test(code)) {
                setError(text("Enter the six-digit code.", "Introduce el código de seis dígitos."));
                return;
              }
              setBusy(true);
              setError("");
              try {
                const verified = await verifyEmailCode(config, email, code);
                if (canRegisterPasskey(config)) setPendingEnrollment(verified);
                else setSession(verified);
              } catch (error) {
                setError(error instanceof AuthServiceError && error.status === 429
                  ? text("Too many attempts. Try again in a minute.", "Demasiados intentos. Inténtalo en un minuto.")
                  : text("That code is invalid or expired. Check it or request a new one.", "El código no es válido o ha caducado. Revísalo o pide otro."));
              } finally {
                setBusy(false);
              }
            }}>
              {codeSent ? (
                <label className="login-code-field">
                  <span>{text("Six-digit code", "Código de seis dígitos")}</span>
                  <input
                    key="email-code"
                    ref={codeField}
                    onChange={(event) => {
                      const field = event.currentTarget;
                      const value = field.value.replace(/[\s-]/g, "");
                      if (error) setError("");
                      setPendingAddress("");
                      if (/^\d{6}$/.test(value)) {
                        field.value = value;
                        field.form?.requestSubmit();
                      }
                    }}
                    className="login-otp"
                    name="code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={16}
                    placeholder="000000"
                    required
                    disabled={busy}
                  />
                </label>
              ) : (
                <label className="login-code-field">
                  <span>{text("Email address", "Correo electrónico")}</span>
                  <input
                    key="email-address"
                    name="email"
                    type="email"
                    autoComplete="username"
                    placeholder={text("you@example.com", "tu@correo.com")}
                    ref={focusEmailField}
                    defaultValue={email}
                    onChange={(event) => {
                      setPendingAddress("");
                      setEmail(event.target.value);
                      setError("");
                    }}
                    aria-describedby="login-email-hint"
                    required
                    disabled={busy}
                  />
                </label>
              )}
              {pendingAddress ? captchaWidget : null}
              <button type="submit" disabled={busy || (!codeSent && Boolean(pendingAddress))}>
                {busy
                  ? text("Please wait…", "Un momento…")
                  : codeSent
                    ? text("Continue", "Continuar")
                    : method === "browser" ? text("Enter code", "Introducir código")
                    : pendingAddress && waitingForCaptcha
                      ? text("Verifying…", "Verificando…")
                      : text("Send code", "Enviar código")}
              </button>
            </form>
            <p className="login-switcher">
              {codeSent ? (
                <>
                  {method !== "browser" && <><button type="button" className="login-switch"
                    disabled={busy || secondsLeft > 0 || Boolean(pendingAddress)}
                    onClick={() => {
                      setError("");
                      setPendingAddress(email);
                    }}>
                    {secondsLeft > 0
                      ? text(`Resend in ${secondsLeft}s`, `Reenviar en ${secondsLeft} s`)
                      : pendingAddress && !captchaFailed
                        ? text("Verifying…", "Verificando…")
                        : text("Send another code", "Reenviar código")}
                  </button>
                  <span aria-hidden="true">·</span></>}
                  <button type="button" className="login-switch" disabled={busy} onClick={() => { setCodeSent(false); setPendingAddress(""); setError(""); }}>
                    {text("Change email", "Cambiar correo")}
                  </button>
                </>
              ) : (
                !helper && <>
                  {method === "browser" && <a className="login-switch" href={browserCodePath} target="_blank" rel="noopener noreferrer">
                    {text("Open again", "Volver a abrir")}
                  </a>}
                  {captchaFailed && <button type="button" className="login-switch" onClick={openBrowser}>{text("Open in browser", "Abrir en el navegador")}</button>}
                  <button type="button" disabled={busy} className="login-switch" onClick={() => changeMethod("options")}>{text("Back", "Volver")}</button>
                </>
              )}
            </p>
          </>
        ) : !session ? (
          <>
            {confirmationRequired ? (
              <p role="status">
                {text(
                  "Check your email to confirm your account, then sign in here to continue.",
                  "Confirma tu cuenta desde el correo y después inicia sesión aquí para continuar.",
                )}
              </p>
            ) : null}
            <form
              onSubmit={async (event) => {
                event.preventDefault();
                if (busy || !captchaReady) return;
                setBusy(true);
                setError("");
                setConfirmationRequired(false);
                const data = new FormData(event.currentTarget);
                try {
                  setSession(
                    await (mode === "sign-up" ? signUp : signIn)(
                      config,
                      String(data.get("email")),
                      String(data.get("password")),
                      captchaToken,
                    ),
                  );
                } catch (error) {
                  if (mode === "sign-up" && error instanceof EmailConfirmationRequired) {
                    setConfirmationRequired(true);
                    setMode("sign-in");
                  } else if (
                    mode === "sign-up" &&
                    error instanceof AuthServiceError &&
                    error.code === "user_already_exists"
                  ) {
                    setError(
                      text(
                        "This email already has a Mycellios account. Choose Sign in below to continue.",
                        "Este correo ya tiene una cuenta de Mycellios. Pulsa Iniciar sesión debajo para continuar.",
                      ),
                    );
                  } else if (
                    mode === "sign-up" &&
                    error instanceof AuthServiceError &&
                    error.code === "weak_password"
                  ) {
                    setError(
                      text(
                        "Choose a longer password that is harder to guess.",
                        "Elige una contraseña más larga y difícil de adivinar.",
                      ),
                    );
                  } else
                    setError(
                      mode === "sign-up"
                        ? text(
                            "Could not create your account. Check your email and password, or sign in if you already have an account.",
                            "No se ha podido crear la cuenta. Revisa el correo y la contraseña, o inicia sesión si ya tienes cuenta.",
                          )
                        : text(
                            "Check your email and password and try again.",
                            "Revisa el correo y la contraseña e inténtalo de nuevo.",
                          ),
                    );
                } finally {
                  if (captchaSiteKey) resetCaptcha();
                  setBusy(false);
                }
              }}
            >
              <label>
                <span className="login-label">{text("Email address", "Correo electrónico")}</span>
                <input
                  name="email"
                  type="email"
                  autoComplete="username"
                  defaultValue={email}
                  placeholder={text("you@example.com", "tu@correo.com")}
                  required
                  disabled={busy}
                />
              </label>
              <label>
                <span className="login-label">{text("Password", "Contraseña")}</span>
                <input
                  key={mode}
                  name="password"
                  type="password"
                  autoComplete={mode === "sign-up" ? "new-password" : "current-password"}
                  placeholder={text("Password", "Contraseña")}
                  required
                  disabled={busy}
                />
              </label>
              {captchaWidget}
              <button type="submit" disabled={busy || !captchaReady}>
                {busy
                  ? text("Please wait…", "Un momento…")
                  : mode === "sign-up"
                    ? text("Create account", "Crear cuenta")
                    : text("Sign in", "Entrar")}
              </button>
            </form>
            <p className="login-switcher">
              {mode === "sign-up"
                ? text("Already have an account?", "¿Ya tienes cuenta?")
                : text("New to Mycellios?", "¿Aún no tienes cuenta?")}
              <button
                type="button"
                className="login-switch"
                disabled={busy}
                onClick={() => {
                  setMode(mode === "sign-up" ? "sign-in" : "sign-up");
                  setError("");
                  setConfirmationRequired(false);
                }}
              >
                {mode === "sign-up"
                  ? text("Sign in", "Iniciar sesión")
                  : text("Create account", "Crear cuenta")}
              </button>
            </p>
            {/* Back shares this line: Desktop opens this page in its own window, with no browser Back button. */}
            <p className="login-switcher">
              {mode === "sign-in" ? (
                <>
                  <button
                    type="button"
                    className="login-switch"
                    disabled={busy}
                    onClick={() => {
                      setMode("reset-request");
                      setError("");
                      setConfirmationRequired(false);
                    }}
                  >
                    {text("Forgot your password?", "¿Has olvidado la contraseña?")}
                  </button>
                  <span aria-hidden="true">·</span>
                </>
              ) : null}
              <a className="login-switch" href="/agent/">
                {text("Back", "Volver")}
              </a>
            </p>
            {providerButtons}
          </>
        ) : details && !error ? (
          <>
            <p>
              <strong>{details.client.name}</strong>{" "}
              {text("requests access to your account.", "solicita acceso a tu cuenta.")}
            </p>
            <p>
              {text("Permissions:", "Permisos:")} {details.scope}
            </p>
            <button type="button" disabled={busy} onClick={() => void decide("approve")}>
              {text("Continue", "Continuar")}
            </button>
            <button
              type="button"
              className="login-secondary"
              disabled={busy}
              onClick={() => void decide("deny")}
            >
              {text("Cancel", "Cancelar")}
            </button>
          </>
        ) : null}
        {desktopUpdate?.onPrepare && !session && !details && <DesktopLoginUpdate update={desktopUpdate} locale={locale} disabled={updateBlocked} />}
      </section>
    </main>
  );
}
