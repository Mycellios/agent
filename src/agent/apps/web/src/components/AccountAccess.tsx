import { Trans, useLingui } from "@lingui/react/macro";
import type { AccountSecurity } from "@mycellios/contracts";
import { Button, Input, Label } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import { fetchAccountSecurity, requestAccountDeletionCode, requestMycelliosDeletion } from "../lib/account-security";
import { appPath } from "../lib/app-path";
import { authClient } from "../lib/auth";
import { runSsoFlow } from "../lib/sso-flow";
import { authErrorText } from "../lib/user-error";

export function AccountAccess({
  onSecurity,
}: {
  onSecurity?: (security: AccountSecurity) => void;
}) {
  const { t, i18n } = useLingui();
  const es = i18n.locale.startsWith("es");
  const [security, setSecurity] = useState<AccountSecurity | null>(null);
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [central, setCentral] = useState<"idle" | "confirm" | "sent" | "failed">("idle");
  const [sent, setSent] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(() => {
    const code = new URLSearchParams(window.location.search).get("error");
    return code ? authErrorText({ code }, t`Could not continue`) : null;
  });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void fetchAccountSecurity()
      .then((value) => {
        if (active) {
          setSecurity(value);
          onSecurity?.(value);
        }
      })
      .catch(() => {
        if (active) setError(t`Could not continue`);
      });
    return () => {
      active = false;
    };
  }, [attempt, onSecurity]);
  async function action(run: () => Promise<unknown>, sso = false) {
    if (!sso) setPending(true);
    setError(null);
    try {
      await run();
    } catch (error) {
      setError(error instanceof Error ? error.message : t`Could not continue`);
    } finally {
      if (!sso) setPending(false);
    }
  }
  return (
    <div className="space-y-3">
      {security?.sso && !security.ssoLinked ? (
        <Button
          variant="outline"
          disabled={pending}
          onClick={() =>
            void action(async () => {
              const result = await runSsoFlow(
                (disableRedirect, callbackURL) =>
                  authClient.linkSocial({
                    disableRedirect,
                    provider: "oidc",
                    callbackURL: callbackURL(window.location.href),
                    errorCallbackURL: callbackURL(window.location.href),
                  }),
                [window.location.href],
              );
              if (result.error) throw new Error(authErrorText(result.error, t`Could not continue`));
            }, true)
          }
        >
          <Trans>Link SSO</Trans>
        </Button>
      ) : null}
      <Button
        variant="outline"
        type="button"
        aria-expanded={open}
        className="block text-destructive hover:text-destructive"
        disabled={pending}
        onClick={() => {
          setOpen(!open);
          setPassword("");
          setCode("");
          if (central !== "sent") setCentral("idle");
        }}
      >
        <Trans>Delete account</Trans>
      </Button>
      {open ? (
        <div className="space-y-3">
          <p className="text-sm">
            {es
              ? "Se eliminarán de forma permanente tu cuenta de Agent y sus datos. Tu identidad central de Mycellios (SSO) se conservará."
              : "This permanently deletes your Agent account and its data. Your central Mycellios identity (SSO) will remain."}
          </p>
          {security?.ssoLinked && (
            <div className="space-y-2 text-sm">
              <p>{es
                ? "Para eliminar también tu cuenta central, solicita primero su revisión. El equipo de privacidad recibirá tu correo verificado. Borrar Agent no cancela suscripciones."
                : "To delete your central account too, request a review first. The privacy team will receive your verified email. Deleting Agent does not cancel subscriptions."}</p>
              {central === "sent" ? (
                <p role="status">{es ? "Solicitud enviada. El borrado central está pendiente de revisión." : "Request sent. Central account deletion is pending review."}</p>
              ) : central === "confirm" ? (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" disabled={pending} onClick={() => void action(async () => {
                    setCentral(await requestMycelliosDeletion() ? "sent" : "failed");
                  })}>{es ? "Enviar solicitud de borrado" : "Send deletion request"}</Button>
                  <Button type="button" variant="outline" disabled={pending} onClick={() => setCentral("idle")}>
                    {es ? "Cancelar" : "Cancel"}
                  </Button>
                </div>
              ) : (
                <Button type="button" variant="outline" disabled={pending} onClick={() => setCentral("confirm")}>
                  {es ? "Solicitar borrado de Mycellios" : "Request Mycellios deletion"}
                </Button>
              )}
              {central === "failed" && (
                <p role="alert">{es
                  ? "No se pudo confirmar el envío. Usa el contacto de la política de privacidad."
                  : "Delivery could not be confirmed. Use the contact in the privacy policy."}</p>
              )}
            </div>
          )}
          {!security ? (
            <Button variant="outline" onClick={() => setAttempt((value) => value + 1)}>
              <Trans>Retry</Trans>
            </Button>
          ) : security.hasPassword ? (
            <div>
              <Label htmlFor="delete-password">
                <Trans>Current password</Trans>
              </Label>
              <Input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
              />
            </div>
          ) : (
            <>
              {security.sso ? (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    void action(async () => {
                      const result = await runSsoFlow(
                        (disableRedirect, callbackURL) =>
                          authClient.signIn.social({
                            disableRedirect,
                            provider: "oidc",
                            additionalData: { reauthenticate: true },
                            callbackURL: callbackURL(window.location.href),
                            errorCallbackURL: callbackURL(window.location.href),
                          }),
                        [window.location.href],
                      );
                      if (result.error)
                        throw new Error(authErrorText(result.error, t`Could not continue`));
                    }, true)
                  }
                >
                  <Trans>Sign in again</Trans>
                </Button>
              ) : null}
              {security.emailDeletion ? (
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    void action(async () => {
                      await requestAccountDeletionCode();
                      setSent(true);
                    })
                  }
                >
                  <Trans>Send deletion code</Trans>
                </Button>
              ) : null}
              {sent ? (
                <div>
                  <Label htmlFor="deletion-code">
                    <Trans>Deletion code</Trans>
                  </Label>
                  <Input
                    id="deletion-code"
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </div>
              ) : null}
            </>
          )}
          <Button
            variant="destructive"
            disabled={
              pending ||
              central === "confirm" ||
              !security ||
              (security.hasPassword && !password) ||
              (!security.hasPassword && !security.freshOidcAuth && !code.trim())
            }
            onClick={() =>
              void action(async () => {
                const current = await fetchAccountSecurity();
                setSecurity(current);
                onSecurity?.(current);
                if (!current.hasPassword && !current.freshOidcAuth && !code.trim()) return;
                if (current.hasPassword && !password) return;
                const result = await authClient.deleteUser(
                  current.hasPassword ? { password } : code.trim() ? { token: code.trim() } : {},
                );
                if (result.error)
                  throw new Error(authErrorText(result.error, t`Could not continue`));
                window.location.assign(appPath("/sign-in"));
              })
            }
          >
            {es ? "Confirmar borrado en Agent" : "Confirm deletion in Agent"}
          </Button>
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
