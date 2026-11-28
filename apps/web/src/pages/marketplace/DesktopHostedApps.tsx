import { Trans, useLingui } from "@lingui/react/macro";
import type { DesktopInstalledHostedApp, HostedWebCard } from "@mycellios/contracts";
import { Button, DropdownMenuItem } from "@mycellios/ui-web";
import { AppWindow, Download, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge } from "../../lib/desktop";

/**
 * "Open as app", "Install" and the installed list for hosted apps in Mycellios Desktop
 * (specs/hosted-web-platform/spec.md, phase 5). Without the Desktop bridge (browsers, older
 * Desktop releases, floating chats) nothing renders. The installed list is local to this PC.
 */
export type DesktopHostedApps = {
  apps: DesktopInstalledHostedApp[];
  shortcuts: boolean;
  busy: boolean;
  error: string | null;
  installed: (siteId: string) => boolean;
  open: (space: string, siteId: string) => Promise<void>;
  install: (site: HostedWebCard) => Promise<void>;
  uninstall: (space: string, siteId: string) => Promise<void>;
};

export function useDesktopHostedApps(spaceId: string | null | undefined): DesktopHostedApps | null {
  const { t } = useLingui();
  const bridge = desktopBridge()?.hostedApps;
  const [apps, setApps] = useState<DesktopInstalledHostedApp[]>([]);
  const [shortcuts, setShortcuts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);
  const refresh = useCallback(async () => {
    if (!bridge) return;
    try {
      const state = await bridge.list();
      if (!alive.current) return;
      setApps(state.apps);
      setShortcuts(state.shortcuts);
    } catch {
      if (alive.current) setApps([]);
    }
  }, [bridge]);
  useEffect(() => { alive.current = true; void refresh(); }, [refresh]);
  const run = useCallback(async (work: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      await refresh();
    } catch {
      if (alive.current) setError(failure);
    } finally {
      if (alive.current) setBusy(false);
    }
  }, [refresh]);
  if (!bridge) return null;
  return {
    apps, shortcuts, busy, error,
    installed: siteId => apps.some(app => app.siteId === siteId && app.space === spaceId),
    open: (space, siteId) => run(() => bridge.open({ space, siteId }), t`The app window could not be opened. Try again.`),
    install: site => run(async () => {
      if (!spaceId) throw new Error("No Space");
      await bridge.install({
        space: spaceId, siteId: site.id, title: site.title,
        cover: site.coverPath && site.coverRevisionId
          ? { slug: site.slug, revisionId: site.coverRevisionId, path: site.coverPath } : null,
      });
    }, t`The app could not be installed on this computer. Try again.`),
    uninstall: (space, siteId) => run(() => bridge.uninstall({ space, siteId }),
      t`The app could not be removed from this computer. Try again.`),
  };
}

/** Buttons beside an open app in the Store. */
export function HostedAppDesktopActions({ desktop, site, spaceId }: {
  desktop: DesktopHostedApps | null;
  site: HostedWebCard;
  spaceId: string | null | undefined;
}) {
  if (!desktop || !spaceId || !site.published) return null;
  const installed = desktop.installed(site.id);
  return (
    <>
      <Button variant="secondary" disabled={desktop.busy} onClick={() => void desktop.open(spaceId, site.id)}>
        <AppWindow /> <Trans>Open as app</Trans>
      </Button>
      {installed ? (
        <Button variant="secondary" disabled={desktop.busy} onClick={() => void desktop.uninstall(spaceId, site.id)}>
          <Trash2 /> <Trans>Remove from this computer</Trans>
        </Button>
      ) : (
        <Button variant="secondary" disabled={desktop.busy} onClick={() => void desktop.install(site)}>
          <Download /> <Trans>Install</Trans>
        </Button>
      )}
    </>
  );
}

/** Items for an app card's options menu. */
export function HostedAppDesktopMenuItems({ desktop, site, spaceId }: {
  desktop: DesktopHostedApps | null;
  site: HostedWebCard;
  spaceId: string | null | undefined;
}) {
  if (!desktop || !spaceId || !site.published) return null;
  return (
    <>
      <DropdownMenuItem disabled={desktop.busy} onClick={() => void desktop.open(spaceId, site.id)}>
        <AppWindow size={15} /> <Trans>Open as app</Trans>
      </DropdownMenuItem>
      {desktop.installed(site.id) ? null : (
        <DropdownMenuItem disabled={desktop.busy} onClick={() => void desktop.install(site)}>
          <Download size={15} /> <Trans>Install</Trans>
        </DropdownMenuItem>
      )}
    </>
  );
}

/** The apps installed on this computer for the signed-in account, from every Space. */
export function InstalledHostedApps({ desktop }: { desktop: DesktopHostedApps | null }) {
  const { t } = useLingui();
  if (!desktop || desktop.apps.length === 0) return null;
  return (
    <section className="hw-installed" aria-labelledby="hw-installed-title">
      <h2 id="hw-installed-title"><Trans>Installed apps</Trans></h2>
      <p className="hw-caption">
        {desktop.shortcuts
          ? <Trans>Installed on this computer, with a shortcut in your apps menu.</Trans>
          : <Trans>Installed on this computer. Open them from here.</Trans>}
      </p>
      <ul>
        {desktop.apps.map(app => (
          <li key={`${app.space}:${app.siteId}`}>
            <span>{app.title}</span>
            <Button variant="secondary" size="sm" disabled={desktop.busy} aria-label={t`Open ${app.title}`}
              onClick={() => void desktop.open(app.space, app.siteId)}>
              <Trans>Open</Trans>
            </Button>
            <Button variant="ghost" size="sm" disabled={desktop.busy} aria-label={t`Remove ${app.title}`}
              onClick={() => void desktop.uninstall(app.space, app.siteId)}>
              <Trans>Remove</Trans>
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function DesktopHostedAppsError({ desktop }: { desktop: DesktopHostedApps | null }) {
  if (!desktop?.error) return null;
  return <p className="hw-error" role="alert">{desktop.error}</p>;
}
