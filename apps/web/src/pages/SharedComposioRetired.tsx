import { Trans } from "@lingui/react/macro";
import type { Connection } from "@mycellios/contracts";
import { Badge, Button } from "@mycellios/ui-web";

/** Connections made through the deployment's shared Composio account, which no longer serves people. */
export const retiredSharedConnections = (rows: readonly Connection[] | undefined) =>
  (rows ?? []).filter((row) => row.sharedRetired && row.status !== "revoked");

/**
 * Integrations state for those connections (specs/composio-x-extension-parity, phase 3): they are kept, but
 * their tools are refused until the person connects their own Composio account.
 */
export function SharedComposioRetired({ rows, onReconnect }: { rows: readonly Connection[] | undefined; onReconnect: () => void }) {
  const retired = retiredSharedConnections(rows);
  if (retired.length === 0) return null;
  return (
    <section className="mb-6 space-y-3" aria-label="Composio" data-testid="shared-composio-retired">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-medium"><Trans>Composio apps from the shared account</Trans></h2>
          <p className="text-sm text-muted-foreground">
            <Trans>The shared Composio account is no longer available, so these apps stopped working for your Micos. Your connections are kept: reconnect with your own Composio account to use them again.</Trans>
          </p>
        </div>
        <Button size="sm" onClick={onReconnect} data-testid="shared-composio-reconnect"><Trans>Reconnect with your own Composio</Trans></Button>
      </div>
      <ul className="flex flex-wrap gap-2">
        {retired.map((row) => (
          <li key={row.id}><Badge variant="secondary" data-testid="shared-composio-row">{row.displayName || row.provider}</Badge></li>
        ))}
      </ul>
    </section>
  );
}
