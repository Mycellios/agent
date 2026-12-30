import { Trans, useLingui } from "@lingui/react/macro";
import type { McpServer } from "@mycellios/contracts";
import { Badge, Button } from "@mycellios/ui-web";
import { ChevronLeft } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import type { MicoAccessModel } from "../../lib/use-mico-access";
import { appCategory, appDescription } from "./catalog";
import { builtinConnection, builtinGuide, builtinPrompts, builtinServer, type BuiltinIntegration } from "./builtin-integrations";
import { BuiltinAccounts } from "./BuiltinAccounts";
import { BuiltinMicoAccess } from "./BuiltinMicoAccess";
import { ExamplePrompts, GuideSections } from "./IntegrationGuideSections";
import { CategoryName, ConnectorIcon } from "./parts";

function addressHost(endpoint: string): string {
  try { return new URL(endpoint).host; } catch { return endpoint; }
}

/** The page of a built-in app. It reads the same before and after connecting: what the app is, example
 * requests, its accounts and the actions that fit that state, which Micos may use it, then the guide. */
export function BuiltinDetail({ app, servers, busy, signingIn, access, onBack, onConnect, onAddAccount, onReconnect, onRename, onDisconnect, onDisconnectAll, onOpenMcp, onStartChat }: {
  app: BuiltinIntegration;
  /** Every account registered for the app, oldest first. */
  servers: readonly McpServer[];
  /** A connection attempt, rename or removal is running. */
  busy: boolean;
  /** The running attempt is the browser sign-in. */
  signingIn: boolean;
  /** Per-Mico access to the accounts; omitted where the page has no Space data (it then shows none). */
  access?: MicoAccessModel | undefined;
  onBack: () => void;
  /** Starts connecting from nothing. */
  onConnect: () => void;
  /** Registers one more account for the app. */
  onAddAccount: () => void;
  /** Signs in again, or replaces the saved key, of one account. */
  onReconnect: (server: McpServer) => void;
  onRename: (server: McpServer, label: string) => void;
  onDisconnect: (server: McpServer) => void;
  /** Removes every account of the app. */
  onDisconnectAll: () => void;
  /** Opens MCP servers, where each Mico's tools can be limited. */
  onOpenMcp?: (() => void) | undefined;
  onStartChat?: ((prompt: string) => void) | undefined;
}) {
  const { t, i18n } = useLingui();
  // A refresh may replace an account under the same id, or add one to the batch.
  // Keep the question open only for the exact accounts that the person saw.
  const accounts = JSON.stringify([
    app.slug,
    [...servers]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(({ spaceId, id, revision, name }) => [spaceId, id, revision, name]),
  ]);
  const [pendingDisconnect, setPendingDisconnect] = useState<{
    accounts: string;
    id: string | null;
  } | null>(null);
  const confirming = !busy && pendingDisconnect?.accounts === accounts ? pendingDisconnect : null;
  useEffect(() => {
    if (pendingDisconnect && !confirming) setPendingDisconnect(null);
  }, [pendingDisconnect, confirming]);
  const state = builtinConnection(app, builtinServer(app, servers));
  const guide = builtinGuide(app);
  const prompts = builtinPrompts(app);
  const name = app.name;
  const statusLabel = state.status === "connected" ? t`Connected` : state.status === "attention" ? t`Needs attention` : t`Not connected`;
  const idleText = app.auth === "oauth" ? t`Sign in with ${name} in your browser to connect it.`
    : app.auth === "key" ? t`Add your ${name} API key to connect it.` : t`Sign in with ${name}, or use an API key instead.`;
  const method = app.auth === "oauth" ? t`Sign-in` : app.auth === "key" ? t`API key` : t`Sign-in or API key`;
  const subtitle = guide?.summary ?? appDescription(app.slug);
  const links = [
    app.website ? { label: t`Website`, href: app.website } : null,
    app.privacyUrl ? { label: t`Privacy policy`, href: app.privacyUrl } : null,
    app.termsUrl ? { label: t`Terms`, href: app.termsUrl } : null,
  ].filter((link): link is { label: string; href: string } => link !== null);
  return (
    <div data-testid="builtin-detail" className="rk-integration-detail space-y-6">
      <div className="rk-integration-header flex flex-wrap items-start justify-between gap-3">
        <div className="rk-integration-identity flex min-w-0 items-start gap-3">
          <Button type="button" variant="ghost" size="icon-sm" className="mt-1 text-muted-foreground" aria-label={t`Back`} onClick={onBack}>
            <ChevronLeft />
          </Button>
          <ConnectorIcon name={name} logo={app.logo} large />
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-[17px] font-medium text-foreground">{name}</h1>
              <Badge variant={state.status === "attention" ? "destructive" : state.status === "connected" ? "default" : "secondary"} data-testid="builtin-status">{statusLabel}</Badge>
            </div>
            {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>
        {state.status === "idle" ? (
          <Button type="button" data-testid="builtin-detail-connect" disabled={busy} onClick={onConnect}>
            {busy ? t`Connecting…` : t`Connect`}
          </Button>
        ) : null}
      </div>

      <ExamplePrompts prompts={prompts} disabled={busy} onStartChat={onStartChat} />

      <section className="space-y-2" aria-labelledby="builtin-connection-title" data-testid="builtin-connection">
        <h2 id="builtin-connection-title" className="text-sm font-medium">{servers.length ? <Trans>Accounts</Trans> : <Trans>Connection</Trans>}</h2>
        {servers.length ? (
          <BuiltinAccounts
            app={app}
            servers={servers}
            busy={busy}
            signingIn={signingIn}
            confirming={confirming?.id ?? undefined}
            setConfirming={(id) => setPendingDisconnect(id === null ? null : { accounts, id })}
            onReconnect={onReconnect}
            onAdd={onAddAccount}
            onRename={onRename}
            onDisconnect={onDisconnect}
          />
        ) : (
          <div className="rounded-xl border border-border bg-card p-3"><p className="text-sm text-muted-foreground">{idleText}</p></div>
        )}
      </section>

      {access ? <BuiltinMicoAccess appName={name} servers={servers} access={access} onOpenMcp={onOpenMcp} />
        : onOpenMcp ? <Button type="button" variant="link" size="xs" className="px-0" onClick={onOpenMcp}><Trans>Manage Mico access</Trans></Button> : null}

      {guide ? <GuideSections guide={guide} locale={i18n.locale} /> : null}

      <section className="space-y-2" aria-labelledby="builtin-info-title" data-testid="builtin-information">
        <h2 id="builtin-info-title" className="text-sm font-medium"><Trans>Information</Trans></h2>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-1.5 rounded-xl border border-border bg-card p-3 text-sm">
          <dt className="text-muted-foreground"><Trans>Category</Trans></dt>
          <dd><CategoryName category={appCategory(app.slug)} /></dd>
          {app.version ? <><dt className="text-muted-foreground"><Trans>Version</Trans></dt><dd>{app.version}</dd></> : null}
          <dt className="text-muted-foreground"><Trans>Connects with</Trans></dt>
          <dd>{method}</dd>
          <dt className="text-muted-foreground"><Trans>Server address</Trans></dt>
          <dd className="break-all">{addressHost(app.endpoint)}</dd>
          {links.map(link => (
            <Fragment key={link.href}>
              <dt className="text-muted-foreground">{link.label}</dt>
              <dd className="break-all"><a href={link.href} target="_blank" rel="noopener noreferrer" className="text-foreground underline underline-offset-2">{link.href.replace(/^https:\/\//, "").replace(/\/$/, "")}</a></dd>
            </Fragment>
          ))}
        </dl>
      </section>

      {servers.length > 1 ? (
        <section className="space-y-2" aria-labelledby="builtin-disconnect-title" data-testid="builtin-disconnect">
          <h2 id="builtin-disconnect-title" className="text-sm font-medium"><Trans>Disconnect {name}</Trans></h2>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground"><Trans>Removes the saved sign-in or key. Micos lose access to {name} until you connect it again.</Trans></p>
            {confirming?.id === null ? (
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => setPendingDisconnect(null)}
                >
                  <Trans>Cancel</Trans>
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  data-testid="builtin-disconnect-all-confirm"
                  disabled={busy}
                  onClick={() => {
                    setPendingDisconnect(null);
                    onDisconnectAll();
                  }}
                >
                  <Trans>Confirm disconnect</Trans>
                </Button>
              </div>
            ) : (
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-testid="builtin-disconnect-all"
                disabled={busy}
                onClick={() => setPendingDisconnect({ accounts, id: null })}
              >
                <Trans>Disconnect all</Trans>
              </Button>
            )}
          </div>
        </section>
      ) : null}
    </div>
  );
}
