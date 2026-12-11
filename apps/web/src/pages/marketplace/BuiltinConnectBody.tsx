import { Trans, useLingui } from "@lingui/react/macro";
import { Button, Disclosure, Input } from "@mycellios/ui-web";
import { ExamplePrompts, GuideDisclosures } from "./IntegrationGuideSections";
import { builtinGuide, builtinKey, builtinPrompts, type BuiltinIntegration } from "./builtin-integrations";

/** Body of the connect dialog for a built-in app: sign-in first, a personal key as the quiet alternative,
 * then the optional guide and example requests. */
export function BuiltinConnectBody({ app, busy, signingIn, appKey, error, onKeyChange, onSignIn, onSubmitKey, onStartChat, withGuide = true }: {
  app: BuiltinIntegration;
  /** Any connection attempt is running. */
  busy: boolean;
  /** The running attempt is the browser sign-in (not the typed key). */
  signingIn: boolean;
  appKey: string;
  error: string | null;
  onKeyChange: (value: string) => void;
  onSignIn: () => void;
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
