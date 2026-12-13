import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Input, Label } from "@mycellios/ui-web";
import { useState } from "react";
import { authClient } from "../lib/auth";
import { clearSpaceSelection } from "../lib/rpc";
import { authErrorText } from "../lib/user-error";
import { AuthFrame, submitClass } from "./Auth";

export const QA_SIGN_IN_API_PATH = "/sign-in/qa-password";

const fieldClass = "mt-2 h-12 rounded-xl px-4 text-base md:text-base";

/**
 * Sign-in for the one dedicated release QA account, so the release QA runner can open signed-in
 * pages. The server accepts only that account's long random password and answers 404 when the
 * deployment has no QA account; everyone else signs in on /sign-in as usual.
 */
export function QaSignInPage() {
  const { t } = useLingui();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      const result = await authClient.$fetch(QA_SIGN_IN_API_PATH, {
        method: "POST",
        body: { email: email.trim(), password },
      });
      if (result.error) {
        setError(authErrorText(result.error, t`Could not continue`));
        setPending(false);
        return;
      }
      clearSpaceSelection();
      // `$fetch` does not signal the session store like the named actions; the refetched
      // session moves the route on to the app.
      authClient.$store.notify("$sessionSignal");
    } catch {
      setError(t`Could not reach the server`);
      setPending(false);
    }
  }

  return (
    <div className="h-full" data-qa="qa-sign-in">
      <AuthFrame onSubmit={(event) => void submit(event)} title={<Trans>Sign in</Trans>}>
        <div className="w-full">
          <Label htmlFor="qa-email" className="sr-only">
            <Trans>Email</Trans>
          </Label>
          <Input
            id="qa-email"
            name="email"
            type="email"
            autoComplete="username"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t`Your email address`}
            className={fieldClass}
            data-qa="qa-sign-in-email"
          />
        </div>
        <div className="mt-4 w-full">
          <Label htmlFor="qa-password" className="sr-only">
            <Trans>Password</Trans>
          </Label>
          <Input
            id="qa-password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t`Password`}
            className={fieldClass}
            data-qa="qa-sign-in-password"
          />
        </div>
        {error ? (
          <p
            role="alert"
            className="mt-3 w-full text-sm text-destructive"
            data-qa="qa-sign-in-error"
          >
            {error}
          </p>
        ) : null}
        <Button
          type="submit"
          size="lg"
          disabled={pending}
          className={submitClass}
          data-qa="qa-sign-in-submit"
        >
          {pending ? <Trans>Working…</Trans> : <Trans>Sign in</Trans>}
        </Button>
      </AuthFrame>
    </div>
  );
}
