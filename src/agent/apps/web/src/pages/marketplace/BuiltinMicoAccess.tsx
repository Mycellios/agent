import { Trans, useLingui } from "@lingui/react/macro";
import type { McpServer } from "@mycellios/contracts";
import { Button, Switch } from "@mycellios/ui-web";
import type { MicoAccessModel } from "../../lib/use-mico-access";

/** Which Micos may use the app. Connecting an app never turns any of them on; each switch is the person's own choice.
 * With several accounts every Mico has one switch per account, so a Mico can use the work account and not the personal one. */
export function BuiltinMicoAccess({ appName: name, servers, access, onOpenMcp }: {
  appName: string;
  /** The app's registered accounts. */
  servers: readonly McpServer[];
  access: MicoAccessModel;
  /** Opens MCP servers, where a Mico's individual tools can be limited. */
  onOpenMcp?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const many = servers.length > 1;
  return (
    <section className="space-y-2" aria-labelledby="builtin-access-title" data-testid="builtin-mico-access">
      <h2 id="builtin-access-title" className="text-sm font-medium"><Trans>Mico access</Trans></h2>
      <div className="space-y-3 rounded-xl border border-border bg-card p-3">
        <p className="text-xs text-muted-foreground"><Trans>Connecting {name} does not give any Mico access. You choose which Micos may use it.</Trans></p>
        {access.error ? <p role="alert" className="text-sm text-destructive">{access.error}</p> : null}
        {!servers.length ? (
          <p className="text-sm text-muted-foreground"><Trans>Connect {name} to choose which Micos may use it.</Trans></p>
        ) : !access.micos.length ? (
          <p className="text-sm text-muted-foreground"><Trans>You have no Micos yet.</Trans></p>
        ) : (
          <>
          {servers.map(server => {
            const accountName = server.name;
            return (
            <label key={server.id} className="flex items-center justify-between gap-3 text-sm">
              <span>
                <Trans>All Micos</Trans>{many ? <span className="text-muted-foreground"> · {server.name}</span> : null}
                <span className="block text-xs text-muted-foreground"><Trans>Every Mico can use it. Turn it off to choose which ones.</Trans></span>
              </span>
              <Switch size="sm" aria-label={many ? t`All Micos can use ${accountName}` : t`All Micos can use ${name}`} data-testid={`mico-access-all-${server.id}`}
                checked={access.isShared(server.id)}
                disabled={!access.ready || access.busyKey !== null || !server.enabled}
                onCheckedChange={checked => access.setShared(server.id, checked)} />
            </label>
            );
          })}
          <ul className="divide-y divide-border">
            {access.micos.map(mico => (
              <li key={mico.id} role="group" aria-label={mico.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2" data-testid={`mico-access-${mico.id}`}>
                <span className="min-w-0 break-words text-sm">{mico.name}</span>
                <div className="flex flex-wrap items-center gap-3">
                  {servers.map(server => {
                    const micoName = mico.name;
                    const accountName = server.name;
                    const label = many ? t`${micoName} can use ${accountName}` : t`${micoName} can use ${name}`;
                    return (
                      <label key={server.id} className="flex items-center gap-2 text-xs text-muted-foreground">
                        {many ? <span>{server.name}</span> : null}
                        <Switch size="sm" aria-label={label} data-testid={`mico-access-switch-${mico.id}-${server.id}`}
                          checked={access.isAllowed(mico.id, server.id)}
                          disabled={!access.ready || access.busyKey !== null || !server.enabled || access.isShared(server.id)}
                          onCheckedChange={checked => access.setAllowed(mico.id, server.id, checked)} />
                      </label>
                    );
                  })}
                </div>
              </li>
            ))}
          </ul>
          </>
        )}
        {onOpenMcp ? <Button type="button" variant="link" size="xs" className="px-0" onClick={onOpenMcp}><Trans>Manage Mico access</Trans></Button> : null}
      </div>
    </section>
  );
}
