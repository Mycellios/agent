import { isStoreApp } from "../lib/store-app";
import { Trans, useLingui } from "@lingui/react/macro";
import { productBrand, SPORE_WELCOME_REWARD } from "@mycellios/contracts";
import {
  credentialIssue,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  signupRequiresEmailVerification,
} from "@mycellios/core";
import { Button, Input, InputOTP, InputOTPGroup, InputOTPSlot, Label } from "@mycellios/ui-web";
import { useCallback, useEffect, useRef, useState } from "react";
import { Lock } from "lucide-react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AuthMushroomMark } from "../components/AuthMushroom";
import { BrandLaunch } from "../components/BrandLaunch";
import { PasskeySignIn } from "../components/PasskeySignIn";
import { appPath } from "../lib/app-path";
import { authClient } from "../lib/auth";
import type { AuthCapabilities } from "../lib/auth-capabilities";
import { fetchAuthCapabilities } from "../lib/auth-capabilities";
import { signInDestination } from "../lib/sign-in-next";
import { rememberSignupIntent } from "../lib/signup-intent";
import { runSsoFlow } from "../lib/sso-flow";
import { authErrorText, credentialIssueText } from "../lib/user-error";
import { PRIVACY_URL, TERMS_URL } from "../lib/legal-links";
import "./auth.css";

type AuthMode = "in" | "up" | "forgot";

// When zoom leaves too little room for hints, show the translated field labels instead.
const fieldLabelClass = "wrap-anywhere leading-snug @min-[13rem]:sr-only";
const fieldClass =
  "mt-2 h-12 rounded-xl px-4 text-base md:text-base @max-[13rem]:placeholder:opacity-0";
const CODE_LENGTH = 6;
export const submitClass = "mt-3 h-12 w-full rounded-xl text-base";

export function AuthPage({ mode }: { mode: AuthMode }) {
  const { t } = useLingui();
  const [searchParams, setSearchParams] = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(() => {
    const code = searchParams.get("error");
    if (!code) return null;
    return authErrorText({ code }, t`Could not continue`);
  });
  const [pending, setPending] = useState(false);
  const sharedSignInStarted = useRef(false);
  const entering = useRef(false);
  // A second submit or OTP completion can arrive before React disables the form.
  const submitting = useRef(false);
  const [resetSent, setResetSent] = useState(false);
  // Signup triggers a session refresh that remounts the anonymous auth page.
  const sent = resetSent || searchParams.get("verify") === "email";
  const [reset, setReset] = useState<AuthCapabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState(false);
  const [capabilityAttempt, setCapabilityAttempt] = useState(0);
  const [codeSent, setCodeSent] = useState(false);
  const [code, setCode] = useState("");
  const useCode = Boolean(reset?.passwordAuth && reset.emailCode) && mode !== "forgot";
  // A blank password asks for an emailed code, so code-only accounts need no toggle.
  const codeMode = useCode && !password;
  const codeStep = useCode && codeSent;
  const passwordFieldId = mode === "in" ? "current-password" : "new-password";
  const title =
    sent || codeStep ? (
      <Trans>Check your email</Trans>
    ) : mode === "in" ? (
      <Trans>Sign in</Trans>
    ) : mode === "up" ? (
      <Trans>Create account</Trans>
    ) : (
      <Trans>Reset your password</Trans>
    );

  useEffect(() => {
    setReset(null);
    setCapabilityError(false);
    let active = true;
    void fetchAuthCapabilities()
      .then((capabilities) => {
        if (active) setReset(capabilities);
      })
      .catch(() => {
        if (active) setCapabilityError(true);
      });
    return () => {
      // Do not abort on unmount: a guard redirect that bounces through this
      // page only mounts it for a render or two, and the cancelled fetch then
      // surfaces as a failed request. `active` drops the result; the request
      // keeps its own time bound.
      active = false;
    };
  }, [mode, capabilityAttempt]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!reset?.passwordAuth || submitting.current || entering.current) return;
    if (codeStep) {
      // An unfinished code would spend one of the code's three attempts.
      if (code.length === CODE_LENGTH) await verifyCode(code);
      return;
    }
    const issue = credentialIssue({
      email,
      password: mode === "forgot" || codeMode ? undefined : password,
    });
    if (issue) {
      setError(credentialIssueText(issue));
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      if (mode === "forgot") {
        if (!reset?.passwordReset || !reset.resetUrl) {
          setError(t`Password recovery is not configured for this server`);
          return;
        }
        const result = await authClient.requestPasswordReset({
          email: email.trim(),
          redirectTo: reset.resetUrl,
        });
        if (result.error) {
          setError(authErrorText(result.error, t`Could not send reset email`));
          return;
        }
        setResetSent(true);
        return;
      }
      const trimmedEmail = email.trim();
      if (codeMode) {
        const request = await authClient.emailOtp.sendVerificationOtp({
          email: trimmedEmail,
          type: "sign-in",
        });
        if (request.error) {
          setError(authErrorText(request.error, t`Could not continue`));
          return;
        }
        setCode("");
        setCodeSent(true);
        return;
      }
      const result =
        mode === "up"
          ? await authClient.signUp.email({
              email: trimmedEmail,
              password,
              name: name || trimmedEmail.split("@")[0] || "User",
            })
          : await authClient.signIn.email({ email: trimmedEmail, password });
      if (result.error) {
        setError(authErrorText(result.error, t`Could not continue`));
        return;
      }
      if (mode === "up" && signupRequiresEmailVerification(result.data)) {
        setSearchParams({ verify: "email" });
        return;
      }
      enterApp();
    } catch {
      setError(t`Could not reach the server`);
    } finally {
      submitting.current = false;
      if (!entering.current) setPending(false);
    }
  }

  async function verifyCode(otp: string) {
    if (submitting.current || entering.current) return;
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const trimmedEmail = email.trim();
      const result = await authClient.signIn.emailOtp({
        email: trimmedEmail,
        otp,
        // Only used when this creates the account.
        name: mode === "up" ? name || trimmedEmail.split("@")[0] || "User" : undefined,
      });
      if (result.error) {
        setError(authErrorText(result.error, t`Could not continue`));
        setCode("");
        return;
      }
      enterApp();
    } catch {
      setError(t`Could not reach the server`);
    } finally {
      submitting.current = false;
      if (!entering.current) setPending(false);
    }
  }

  function enterApp() {
    // The routes move a signed-in user on once the session refetch lands. Navigating
    // first beats it, so the guards bounce through sign-in and the shell.
    entering.current = true;
    setPending(true);
  }

  function leaveCodeStep() {
    setCodeSent(false);
    setCode("");
    setError(null);
  }

  const signInWithSso = useCallback(async () => {
    // A manual retry consumes the automatic redirect before clearing a callback error.
    sharedSignInStarted.current = true;
    setError(null);
    rememberSignupIntent(mode === "up");
    try {
      const pairing = searchParams.get("next") === "dev-pair";
      const destination = signInDestination(searchParams.get("next"));
      const result = await runSsoFlow(
        (disableRedirect, callbackURL) =>
          authClient.signIn.social({
            disableRedirect,
            provider: "oidc",
            newUserCallbackURL: callbackURL(pairing ? destination : "/onboarding"),
            callbackURL: callbackURL(destination),
            errorCallbackURL: callbackURL(pairing ? "/sign-in?next=dev-pair" : "/sign-in"),
          }),
        ["/app", "/onboarding", "/integrations/setup", "/sign-in"],
        reset?.mycelliosAccount ? "same-window" : "popup",
      );
      if (result.error) setError(authErrorText(result.error, t`Could not continue`));
    } catch {
      setError(t`Could not continue`);
    }
  }, [mode, searchParams, reset?.mycelliosAccount, t]);

  useEffect(() => {
    // Mycellios owns both registration and login. The clone only establishes
    // its revocable app session after the existing first-party identity flow.
    // Web and Desktop navigate to the same first-party form in this window.
    // Failed/cancelled flows remain recoverable without a redirect loop.
    if (
      sharedSignInStarted.current ||
      error ||
      !reset?.mycelliosAccount ||
      reset.passwordAuth ||
      reset.sso?.availability !== "available"
    )
      return;
    void signInWithSso();
  }, [error, reset, signInWithSso]);

  if (!sent && !reset && !capabilityError) {
    return <div className="h-full bg-background" />;
  }

  if (reset?.mycelliosAccount && !reset.passwordAuth && reset.sso?.availability === "available" && !error) {
    return (
      <BrandLaunch
        surface="welcome"
        busy
        pending
        markSrc={appPath(productBrand.mascotPath)}
        wordSrc={appPath(productBrand.markPath)}
        status={t`Signing in…`}
        slowHint={t`This is taking a while.`}
        retryLabel={t`Retry`}
        onRetry={() => void signInWithSso()}
      />
    );
  }

  return (
    <AuthFrame credentials onSubmit={submit} title={title}>
      {sent ? (
        <div className="w-full text-center">
          <Link to="/sign-in" className="font-medium text-foreground">
            <Trans>Back to sign in</Trans>
          </Link>
        </div>
      ) : (
        <>
          {mode === "up" && !codeStep && reset?.passwordAuth ? (
            <p className="mb-4 text-center text-sm text-muted-foreground">
              <Trans>Create your account and get {SPORE_WELCOME_REWARD} Spore and 0.20 Credits.</Trans>
            </p>
          ) : null}
          {capabilityError ? (
            <div role="alert" className="w-full text-center">
              <p>
                <Trans>Could not load sign-in options</Trans>
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCapabilityAttempt((attempt) => attempt + 1)}
              >
                <Trans>Retry</Trans>
              </Button>
            </div>
          ) : null}
          {reset?.sso && !reset.passwordAuth && (mode !== "forgot" || reset.mycelliosAccount) ? (
            <Button
              type="button"
              disabled={pending}
              className={submitClass}
              onClick={() => void signInWithSso()}
            >
              <Trans>Continue with {reset.sso.name}</Trans>
            </Button>
          ) : null}
          {error && !reset?.passwordAuth ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          ) : null}
          {reset?.passwordAuth ? (
            <>
              {mode === "up" && !codeStep ? (
                <div className="mb-4 w-full">
                  <Label htmlFor="name" className={fieldLabelClass}>
                    <Trans>Name</Trans>
                  </Label>
                  <Input
                    id="name"
                    name="name"
                    autoComplete="name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t`Your name`}
                    className={fieldClass}
                  />
                </div>
              ) : null}
              {codeStep ? (
                <div dir="ltr" className="flex w-full justify-center">
                  <InputOTP
                    containerClassName="w-[calc(100%+1rem)] min-w-0 max-w-72 flex-none"
                    aria-label={t({ message: "Code", context: "email sign-in" })}
                    maxLength={CODE_LENGTH}
                    pattern={"^\\d+$"}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    value={code}
                    onChange={setCode}
                    onComplete={(value: string) => void verifyCode(value)}
                  >
                    <InputOTPGroup className="grid w-full grid-cols-6">
                      {[0, 1, 2, 3, 4, 5].map((index) => (
                        <InputOTPSlot
                          key={index}
                          index={index}
                          className="h-12 w-full min-w-0 text-lg first:rounded-l-xl last:rounded-r-xl"
                        />
                      ))}
                    </InputOTPGroup>
                  </InputOTP>
                </div>
              ) : (
                <div className="w-full">
                  <Label htmlFor="email" className={fieldLabelClass}>
                    <Trans>Email</Trans>
                  </Label>
                  <Input
                    id="email"
                    name="email"
                    autoComplete={mode === "in" ? "username webauthn" : "username"}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder={t`Your email address`}
                    type="email"
                    required
                    className={fieldClass}
                  />
                </div>
              )}
              {mode !== "forgot" && !codeStep ? (
                <div className="mt-4 w-full">
                  <Label htmlFor={passwordFieldId} className={fieldLabelClass}>
                    <Trans>Password</Trans>
                  </Label>
                  <Input
                    id={passwordFieldId}
                    name="password"
                    autoComplete={mode === "in" ? "current-password" : "new-password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={t`Password`}
                    type="password"
                    required={!useCode}
                    minLength={mode === "up" ? MIN_PASSWORD_LENGTH : undefined}
                    maxLength={MAX_PASSWORD_LENGTH}
                    className={fieldClass}
                  />
                  {mode === "in" && reset?.passwordReset ? (
                    <div className="mt-2 text-right text-sm">
                      <Link to="/forgot-password" className="font-medium text-foreground">
                        <Trans>Forgot password?</Trans>
                      </Link>
                    </div>
                  ) : null}
                </div>
              ) : null}
              {error ? (
                <p role="alert" className="mt-3 w-full text-sm text-destructive">
                  {error}
                </p>
              ) : null}
              <Button
                type="submit"
                size="lg"
                disabled={pending || (codeStep && code.length < CODE_LENGTH)}
                className={submitClass}
              >
                {pending ? (
                  <Trans>Working…</Trans>
                ) : codeMode ? (
                  <Trans>Continue</Trans>
                ) : mode === "in" ? (
                  <Trans>Sign in</Trans>
                ) : mode === "forgot" ? (
                  <Trans>Send reset link</Trans>
                ) : (
                  <Trans>Create account</Trans>
                )}
              </Button>
              {mode === "in" && !codeStep ? (
                <PasskeySignIn
                  disabled={pending}
                  className={submitClass}
                  onSignedIn={enterApp}
                  onError={setError}
                />
              ) : null}
              {codeStep ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  disabled={pending}
                  className="mt-3 text-muted-foreground"
                  onClick={leaveCodeStep}
                >
                  <Trans>Back</Trans>
                </Button>
              ) : null}
              {reset.sso && mode !== "forgot" && !codeStep ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  disabled={pending}
                  className="mt-3 text-muted-foreground"
                  onClick={() => void signInWithSso()}
                >
                  <Trans>Continue with {reset.sso.name}</Trans>
                </Button>
              ) : null}
              {codeStep ? null : (
                <p className="mt-8 text-muted-foreground">
                  {mode === "in" ? (
                    <>
                      <Trans>Don’t have an account?</Trans>{" "}
                      <Link to="/sign-up" className="font-medium text-foreground">
                        <Trans>Sign up</Trans>
                      </Link>
                    </>
                  ) : mode === "up" ? (
                    <>
                      <Trans>Already have an account?</Trans>{" "}
                      <Link to="/sign-in" className="font-medium text-foreground">
                        <Trans>Sign in</Trans>
                      </Link>
                    </>
                  ) : (
                    <Link to="/sign-in" className="font-medium text-foreground">
                      <Trans>Back to sign in</Trans>
                    </Link>
                  )}
                </p>
              )}
              {mode !== "forgot" && !codeStep ? (
                <p className="mt-8 flex max-w-[320px] items-start justify-center gap-1.5 text-center text-xs leading-relaxed text-muted-foreground">
                  <Lock className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
                  <Trans>Your data is used only to provide Mycellios. We never sell it.</Trans>
                </p>
              ) : null}
              {mode !== "forgot" && !codeStep ? (
                <p className="mt-3 max-w-[320px] text-center text-xs leading-relaxed text-muted-foreground">
                  <Trans>
                    By continuing, you accept the{" "}
                    <a href={TERMS_URL} target={isStoreApp() ? "_self" : "_blank"} rel="noreferrer" className="text-foreground underline underline-offset-2">
                      Terms of Service
                    </a>{" "}
                    and confirm you have read the{" "}
                    <a href={PRIVACY_URL} target={isStoreApp() ? "_self" : "_blank"} rel="noreferrer" className="text-foreground underline underline-offset-2">
                      Privacy Policy
                    </a>
                    .
                  </Trans>
                </p>
              ) : null}
            </>
          ) : null}
        </>
      )}
    </AuthFrame>
  );
}

export function PasswordResetPage() {
  const { t } = useLingui();
  const [params] = useSearchParams();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const submitting = useRef(false);
  const [complete, setComplete] = useState(false);
  const [error, setError] = useState<string | null>(
    params.get("error") || !params.get("token") ? t`This reset link is invalid or expired` : null,
  );

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const token = params.get("token");
    if (!token || submitting.current || complete) return;
    if (password !== confirmation) {
      setError(t`Passwords do not match`);
      return;
    }
    submitting.current = true;
    setPending(true);
    setError(null);
    try {
      const result = await authClient.resetPassword({ newPassword: password, token });
      if (result.error) {
        setError(authErrorText(result.error, t`Could not reset password`));
        return;
      }
      setComplete(true);
    } catch {
      setError(t`Could not reach the server`);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  }

  return (
    <AuthFrame credentials onSubmit={submit} title={<Trans>Choose a new password</Trans>}>
      {complete ? (
        <div role="status" className="w-full text-center">
          <p className="text-lg">
            <Trans>Password updated</Trans>
          </p>
          <Link to="/sign-in" className="mt-6 inline-block font-medium">
            <Trans>Sign in</Trans>
          </Link>
        </div>
      ) : (
        <>
          <PasswordField
            id="new-password"
            label={t`New password`}
            value={password}
            onChange={setPassword}
          />
          <PasswordField
            id="confirm-password"
            label={t`Confirm password`}
            value={confirmation}
            onChange={setConfirmation}
            className="mt-4"
          />
          {error ? (
            <p role="alert" className="mt-3 w-full text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <Button
            type="submit"
            size="lg"
            disabled={pending || !params.get("token")}
            className={submitClass}
          >
            {pending ? <Trans>Working…</Trans> : <Trans>Reset password</Trans>}
          </Button>
          <Link to="/sign-in" className="mt-6 font-medium">
            <Trans>Back to sign in</Trans>
          </Link>
        </>
      )}
    </AuthFrame>
  );
}

export function AuthFrame({
  credentials,
  title,
  onSubmit,
  children,
}: {
  credentials?: boolean;
  title: React.ReactNode;
  onSubmit: (event: React.FormEvent) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="flex min-h-full items-center justify-center bg-background px-6 py-16 text-foreground">
      <form
        data-mycellios-surface="auth"
        data-credential-form={credentials || undefined}
        onSubmit={onSubmit}
        className="flex w-full min-w-0 max-w-[380px] flex-col items-center"
      >
        <div data-auth-brand className="flex items-center gap-4">
          <div className="flex size-[72px] items-center justify-center rounded-[20px] bg-[#3f9f78]/15" aria-hidden="true">
            <AuthMushroomMark />
          </div>
          <span className="text-3xl font-semibold tracking-tight">Mycellios</span>
        </div>
        <h1 aria-live="polite" className="mb-7 mt-8 w-full break-words text-center text-[22px] font-semibold tracking-tight text-balance">
          {title}
        </h1>
        {children}
      </form>
    </div>
  );
}

function PasswordField({
  id,
  label,
  value,
  onChange,
  className = "",
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  return (
    <div className={`w-full ${className}`}>
      <Label htmlFor={id} className="wrap-anywhere leading-snug text-muted-foreground">
        {label}
      </Label>
      <Input
        id={id}
        name={id}
        autoComplete="new-password"
        type="password"
        required
        minLength={MIN_PASSWORD_LENGTH}
        maxLength={MAX_PASSWORD_LENGTH}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className={fieldClass}
      />
    </div>
  );
}
