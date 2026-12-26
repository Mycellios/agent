import { Trans, useLingui } from "@lingui/react/macro";
import type { McpServer } from "@mycellios/contracts";
import { Button, Switch } from "@mycellios/ui-web";
import type { MicoAccessModel } from "../../lib/use-mico-access";

/** Each account is its own connector. One Mico can use the work account and not the personal one. */
export function BuiltinMicoAccess({ appName: name, servers, access, onOpenMcp }: {
  appName: string;
  servers: readonly McpServer[];
  access: MicoAccessModel;
  onOpenMcp?: (() => void) | undefined;
}) {
  const { t } = useLingui();
  const many = servers.length > 1;
  const locked = !access.ready || access.busyKey !== null;
  return (
    <section className="space-y-2" aria-labelledby="builtin-access-title" data-testid="builtin-mico-access">
      <h2 id="builtin-access-title" className="text-sm font-medium"><Trans>Mico access</Trans></h2>
      <div className="space-y-3 rounded-xl border border-border bg-card p-3">
        {access.error ? <p role="alert" className="text-sm text-destructive">{access.error}</p> : null}
        {!servers.length ? (
          <p className="text-sm text-muted-foreground"><Trans>Connect {name} to choose which Micos may use it.</Trans></p>
        ) : !access.micos.length ? (
          <p className="text-sm text-muted-foreground"><Trans>You have no Micos yet.</Trans></p>
        ) : (
          <>
            {servers.some(server => access.isShared(server.id)) ? (
              <p className="text-xs text-muted-foreground"><Trans>Exceptions apply only to the listed Micos. They do not affect other projects or new Micos.</Trans></p>
            ) : (
              <p className="text-xs text-muted-foreground"><Trans>Connecting {name} does not give any Mico access. You choose which Micos may use it.</Trans></p>
            )}
            {servers.map(server => server.networkId ? null : (
              <label key={server.id} className="flex min-h-11 items-center justify-between gap-3 text-sm">
                <span className="min-w-0 break-words">
                  <Trans>All Micos by default</Trans>{many ? <span className="text-muted-foreground"> · {server.name}</span> : null}
                </span>
                <Switch size="sm" aria-label={`${t`All Micos by default`} · ${many ? server.name : name}`} data-testid={`mico-access-all-${server.id}`}
                  checked={access.isShared(server.id)}
                  disabled={locked || (!server.enabled && !access.isShared(server.id))}
                  onCheckedChange={checked => access.setShared(server.id, checked)} />
              </label>
            ))}
            <ul className="divide-y divide-border">
              {access.micos.map(mico => (
                <li key={mico.id} role="group" aria-label={mico.name} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2" data-testid={`mico-access-${mico.id}`}>
                  <span className="min-w-0 break-words text-sm">{mico.name}</span>
                  <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
                    {servers.map(server => {
                      const micoName = mico.name;
                      const accountName = server.name;
                      const label = many ? t`${micoName} can use ${accountName}` : t`${micoName} can use ${name}`;
                      const permission = access.accessFor(mico.id, server.id);
                      const limited = permission === "limited";
                      return (
                        <label key={server.id} className="flex min-h-8 min-w-0 items-center gap-2 text-xs text-muted-foreground">
                          {many ? <span className="min-w-0 break-words">{server.name}</span> : null}
                          {limited ? <span><Trans>Selected tools only. Turning access back on grants all tools.</Trans></span> : null}
                          <Switch size="sm" aria-label={limited ? `${label} · ${t`Selected tools only. Turning access back on grants all tools.`}` : label} data-testid={`mico-access-switch-${mico.id}-${server.id}`}
                            checked={permission !== "none"}
                            aria-busy={access.busyKey === `${mico.id}:${server.id}`}
                            disabled={locked || (!server.enabled && permission === "none")}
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
