import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Disclosure, Input } from "@mycellios/ui-web";
import { ExamplePrompts, GuideDisclosures } from "./IntegrationGuideSections";
import { builtinGuide, builtinKey, builtinPrompts, checkComposioKey, type BuiltinIntegration } from "./builtin-integrations";

/** Body of the connect dialog for a built-in app: sign-in first, a personal key as the quiet alternative,
 * then the optional guide and example requests. */
export function BuiltinConnectBody({ app, busy, signingIn, appKey, error, onKeyChange, onSignIn, onCancelSignIn, onSubmitKey, onStartChat, withGuide = true }: {
  app: BuiltinIntegration;
  /** Any connection attempt is running. */
  busy: boolean;
  /** The running attempt is the browser sign-in (not the typed key). */
  signingIn: boolean;
  appKey: string;
  error: string | null;
  onKeyChange: (value: string) => void;
  onSignIn: () => void;
  /** Gives up the running browser sign-in so the key can be used instead. */
  onCancelSignIn?: () => void;
  onSubmitKey: () => void;
  /** Starts a new chat with the text; omitted when no Mico can receive it. */
  onStartChat?: (prompt: string) => void;
  /** Leave the summary, example requests and guide out when the app's own page already shows them. */
  withGuide?: boolean;
}) {
  const { t, i18n } = useLingui();
  const guide = withGuide ? builtinGuide(app) : undefined;
  const prompts = withGuide ? builtinPrompts(app) : [];
  const withSignIn = app.auth === "oauth-or-key";
  if (app.keyPage) {
    const check = checkComposioKey(appKey);
    const keyBusy = busy && !signingIn;
    const waiting = busy && signingIn;
    return (
      <div className="space-y-5" data-testid="builtin-connect-body">
        {guide ? <p className="text-sm text-muted-foreground">{guide.summary}</p> : null}
        <ol className="space-y-5">
          <li className="space-y-2">
            <p className="text-sm font-medium">{t`1. Get your key`}</p>
            <p className="text-xs text-muted-foreground">{t`Open Composio, go to Settings → Sessions & API Key and copy the key that starts with ck_.`}</p>
            <Button type="button" variant="outline" data-testid="builtin-open-key-page" onClick={() => window.open(app.keyPage, "_blank", "noopener,noreferrer")}>
              {t`Open ${app.name}`}
            </Button>
          </li>
          <li className="space-y-2">
            <form className="space-y-2" onSubmit={event => { event.preventDefault(); if (check === "ok") onSubmitKey(); }}>
              <label className="block space-y-2 text-sm font-medium"><span>{t`2. Paste it here`}</span>
                <Input type="password" autoComplete="off" value={appKey} onChange={event => onKeyChange(event.target.value)}
                  placeholder={builtinKey(app).placeholder} disabled={keyBusy} aria-invalid={check === "project-key"} />
              </label>
              {check === "project-key" ? <p role="alert" className="text-xs text-destructive" data-testid="builtin-project-key">{t`That is a project key (ak_). Use your personal key, which starts with ck_.`}</p> : null}
              {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
              <Button type="submit" className="w-full" disabled={check !== "ok" || busy}>
                {keyBusy ? t`Connecting…` : t`Connect`}
              </Button>
            </form>
          </li>
        </ol>
        {withSignIn ? (
          <Disclosure summary={t`Or sign in with ${app.name} instead`} summaryClassName="text-sm text-muted-foreground" data-testid="builtin-signin-disclosure">
            <div className="space-y-2 pt-3">
              <Button type="button" variant="outline" className="w-full" data-testid="builtin-sign-in" disabled={busy && !waiting} onClick={waiting ? onCancelSignIn : onSignIn}>
                {waiting ? t`Waiting for the sign-in window… Cancel` : t`Sign in with ${app.name}`}
              </Button>
            </div>
          </Disclosure>
        ) : null}
        <ExamplePrompts prompts={prompts} disabled={busy} onStartChat={onStartChat} />
        {guide ? <GuideDisclosures guide={guide} locale={i18n.locale} /> : null}
      </div>
    );
  }
  const keyForm = (
    <form className="space-y-3" onSubmit={event => { event.preventDefault(); onSubmitKey(); }}>
      <label className="block space-y-2 text-sm"><span>{t`API key`}</span>
        <Input type="password" autoComplete="off" value={appKey} onChange={event => onKeyChange(event.target.value)}
          placeholder={builtinKey(app).placeholder} required disabled={busy} />
      </label>
      {app.slug === "composio-connect" ? <p className="text-xs text-muted-foreground">{t`Use your own Composio Connect key that starts with ck_ (Composio → Settings → Sessions & API Key). A project key that starts with ak_ does not work here.`}</p> : null}
      <Button type="submit" variant={withSignIn ? "outline" : "default"} disabled={!appKey.trim() || busy}>
        {busy && !signingIn ? t`Connecting…` : t`Connect with key`}
      </Button>
    </form>
  );
  return (
    <div className="space-y-4" data-testid="builtin-connect-body">
      {guide ? <p className="text-sm text-muted-foreground">{guide.summary}</p> : null}
      {withSignIn ? (
        <Button type="button" className="w-full" data-testid="builtin-sign-in" disabled={busy} onClick={onSignIn}>
          {busy && signingIn ? t`Connecting…` : t`Sign in with ${app.name}`}
        </Button>
      ) : null}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {withSignIn
        ? <Disclosure summary={<Trans>Use an API key instead</Trans>} summaryClassName="text-sm text-muted-foreground" data-testid="builtin-key-disclosure">{<div className="pt-3">{keyForm}</div>}</Disclosure>
        : keyForm}
      <ExamplePrompts prompts={prompts} disabled={busy} onStartChat={onStartChat} />
      {guide ? <GuideDisclosures guide={guide} locale={i18n.locale} /> : null}
    </div>
  );
}
