import { appPath } from "../lib/app-path";
import { finishInteractiveLogin, requireInteractiveLogin } from "../lib/dev-pair-reauth";
import { useLingui } from "@lingui/react/macro";
import { Button, Input, Label } from "@mycellios/ui-web";
import { useEffect, useState } from "react";
import { authClient } from "../lib/auth";
import { guestChatEligible } from "../lib/guest-chat";
import { signInDestination } from "../lib/sign-in-next";
import { runSsoFlow } from "../lib/sso-flow";
import { AuthFrame, submitClass } from "./Auth";

type Decision = "approve" | "deny";
type State = "checking" | "unavailable" | "ready" | "pending" | "failed" | "reauth" | Decision;

async function request(action: "status" | Decision, userCode?: string): Promise<State> {
  const response = await fetch(`/agent/api/auth/dev-pair/${action}`, {
    cache: "no-store",
    redirect: "error",
    referrerPolicy: "no-referrer",
    signal: AbortSignal.timeout(15000),
    ...(action !== "status" && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userCode }),
    }),
  });
  if (response.status === 401) return "reauth";
  const failure = action === "status" ? "unavailable" : "failed";
  if (response.status === 403) {
    const error = await response.json();
    return error?.code === "REAUTHENTICATION_REQUIRED" ? "reauth" : "unavailable";
  }
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json"))
    return failure;
  const body = await response.json();
  if (action === "status") return body?.enabled === true ? "ready" : failure;
  return body?.ok === true ? action : failure;
}

export function DevPairPage({ account }: { account: { id: string; email: string } }) {
  const { i18n } = useLingui();
  const es = i18n.locale.startsWith("es");
  const [callbackFailed] = useState(() =>
    new URLSearchParams(window.location.search).has("error"),
  );
  const [loginFailed, setLoginFailed] = useState(callbackFailed);
  const [code, setCode] = useState("");
  const [state, setState] = useState<State>("checking");
  const [attempt, setAttempt] = useState(0);
  const valid = /^[A-Z0-9]{8}$/.test(code);
  const pending = state === "pending";

  useEffect(() => {
    if (
      window.location.origin !== "https://www.mycellios.com" ||
      window.top !== window ||
      !guestChatEligible()
    ) {
      setState("unavailable");
      return;
    }
    let active = true;
    void request("status")
      .catch(() => "unavailable" as const)
      .then((result) => {
        if (active) setState(result === "ready" && callbackFailed ? "reauth" : result);
      });
    return () => {
      active = false;
    };
  }, [attempt, callbackFailed]);

  async function decide(action: Decision) {
    if (!valid || (state !== "ready" && state !== "failed")) return;
    setState("pending");
    try {
      // The active account may have changed in another tab since the prompt opened.
      const session = await authClient.getSession({ query: { disableCookieCache: true } });
      const result = session.data?.user.id === account.id ? await request(action, code) : "reauth";
      if (result !== "failed") setCode("");
      setState(result);
    } catch {
      setState("failed");
    }
  }

  const [signingIn, setSigningIn] = useState(false);
  async function confirmAccount() {
    setSigningIn(true);
    const destination = signInDestination("dev-pair");
    try {
      requireInteractiveLogin();
      const result = await runSsoFlow(
        (disableRedirect, callbackURL) =>
          authClient.signIn.social({
            provider: "oidc",
            disableRedirect,
            additionalData: { reauthenticate: true, devPairing: true },
            callbackURL: callbackURL(destination),
            newUserCallbackURL: callbackURL(destination),
            errorCallbackURL: callbackURL(destination),
          }),
        [destination],
        "same-window",
      );
      if (result.error && "status" in result.error && result.error.status === 401) {
        window.location.replace(appPath("/sign-in?next=dev-pair"));
        return;
      }
      if (result.error || !result.data?.url) throw new Error();
    } catch {
      finishInteractiveLogin();
      setLoginFailed(true);
      setSigningIn(false);
    }
  }

  return (
    <AuthFrame
      title={es ? "Conectar Mycellios Dev" : "Connect Mycellios Dev"}
      onSubmit={(event) => event.preventDefault()}
    >
      <p className="-mt-5 mb-6 w-full text-center text-sm font-medium [overflow-wrap:anywhere]">
        {account.email}
      </p>
      {state === "checking" ? (
        <p role="status">{es ? "Comprobando disponibilidad…" : "Checking availability…"}</p>
      ) : state === "unavailable" ? (
        <>
          <p role="alert">
            {es ? "La conexión con Dev no está disponible." : "Dev pairing is unavailable."}
          </p>
          <Button
            type="button"
            className={submitClass}
            onClick={() => {
              setState("checking");
              setAttempt((value) => value + 1);
            }}
          >
            {es ? "Reintentar" : "Retry"}
          </Button>
        </>
      ) : state === "reauth" ? (
        <>
          <p role="alert">
            {loginFailed
              ? es
                ? "No se pudo confirmar tu cuenta. Vuelve a iniciar sesión."
                : "Could not confirm your account. Sign in again."
              : es
                ? "Vuelve a iniciar sesión para confirmar tu cuenta."
                : "Sign in again to confirm your account."}
          </p>
          <Button
            type="button"
            className={submitClass}
            disabled={signingIn}
            onClick={confirmAccount}
          >
            {es ? "Iniciar sesión" : "Sign in"}
          </Button>
        </>
      ) : state === "approve" || state === "deny" ? (
        <p role="status">
          {state === "approve"
            ? es
              ? "Acceso autorizado. Vuelve a Dev."
              : "Access authorized. Return to Dev."
            : es
              ? "Acceso denegado. Puedes cerrar esta pestaña."
              : "Access denied. You can close this tab."}
        </p>
      ) : (
        <div className="w-full" aria-busy={pending}>
          <p className="mb-5 text-sm" id="dev-warning">
            {es
              ? "Dev tendrá acceso a los datos reales de esta cuenta. Introduce el código que ves en tu aplicación Dev. Nunca uses códigos de terceros."
              : "Dev will have access to real data in this account. Enter the code shown in your own Dev app. Never use someone else’s code."}
          </p>
          <Label htmlFor="dev-code">
            {es ? "Código de Dev (8 letras o dígitos)" : "Dev code (8 letters or digits)"}
          </Label>
          <Input
            id="dev-code"
            aria-describedby="dev-warning"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            maxLength={8}
            disabled={pending}
            value={code}
            className="mt-2 h-12 rounded-xl text-center font-mono text-lg tracking-widest md:text-lg"
            onChange={(event) => {
              setCode(event.target.value.replace(/[a-z]/g, (letter) => letter.toUpperCase()));
              if (state === "failed") setState("ready");
            }}
          />
          {pending && (
            <p role="status" className="sr-only">
              {es ? "Enviando…" : "Sending…"}
            </p>
          )}
          {state === "failed" && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {es
                ? "No se pudo confirmar la solicitud. Comprueba el código en Dev."
                : "Could not confirm the request. Check the code in Dev."}
            </p>
          )}
          <Button
            type="button"
            className={submitClass}
            disabled={!valid || pending}
            onClick={() => decide("approve")}
          >
            {es ? "Autorizar acceso" : "Authorize access"}
          </Button>
          <Button
            type="button"
            variant="outline"
            className={submitClass}
            disabled={!valid || pending}
            onClick={() => decide("deny")}
          >
            {es ? "Denegar" : "Deny"}
          </Button>
        </div>
      )}
    </AuthFrame>
  );
}
