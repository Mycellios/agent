export const browserCodePath = "/oauth/consent?request_code=1";

export function LoginMethods({ es, newAccount, passkey, busy, onPasskey, onEmail, onBrowser }: {
  es: boolean;
  /** A new visitor has no passkey yet, so only the email that creates the account is offered. */
  newAccount: boolean;
  passkey: boolean;
  busy: boolean;
  onPasskey: () => void;
  onEmail: () => void;
  onBrowser: () => void;
}) {
  const icon = (path: string) => (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} />
    </svg>
  );
  return (
    <div className="login-methods">
      {!newAccount && <button type="button" className="login-method" disabled={busy || !passkey}
        aria-describedby={passkey ? undefined : "passkey-unavailable"} onClick={onPasskey}>
        {icon("M21 8a5 5 0 0 1-6.8 4.7L11 16H8v3H5v2H2v-5l9.3-9.3A5 5 0 0 1 21 8ZM17 7h.1")}
        {es ? "Continuar con passkey" : "Continue with passkey"}
      </button>}
      {!newAccount && !passkey && <small id="passkey-unavailable">{es ? "Passkey no disponible en este acceso." : "Passkeys are unavailable for this sign-in."}</small>}
      <button type="button" className={passkey && !newAccount ? "login-method login-secondary" : "login-method"} disabled={busy} onClick={onEmail}>
        {icon("M3 5h18v14H3z M3 6l9 7 9-7")}
        {es ? "Continuar con correo" : "Continue with email"}
      </button>
      <button type="button" className="login-method login-external" disabled={busy} onClick={onBrowser}>
        {icon("M14 3h7v7M21 3 11 13 M10 5H4v15h15v-6")}
        {es ? "Abrir en el navegador" : "Open in browser"}
      </button>
    </div>
  );
}
