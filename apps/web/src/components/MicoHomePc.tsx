import { Trans, useLingui } from "@lingui/react/macro";
import type { DesktopHomeDevice } from "@mycellios/contracts";
import { Button, Checkbox } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { formatRelativeTime } from "../lib/relative-time";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/**
 * The PC a Desktop Mico stays on (specs/desktop-mico-ownership/spec.md): its home, online or
 * not, and the owner's other PCs with an explicit move. Sending from another PC never moves it.
 * While the home is offline, the other Micos waiting for that same PC can move with it.
 */
export function MicoHomePc({ botId, onlyWithHome = false, focusRequest = 0 }: {
  botId: string;
  onlyWithHome?: boolean;
  /** A new value scrolls this choice into view once it has loaded. */
  focusRequest?: number;
}) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const options = queries.computer.homes.queryOptions({ input: { botId } });
  const homes = useQuery({ ...options, refetchOnMount: "always", refetchInterval: 30_000 });
  const alertOptions = queries.computer.homeAlerts.queryOptions();
  const alerts = useQuery({ ...alertOptions, refetchOnMount: "always" });
  const [moving, setMoving] = useState<string | null>(null);
  const [moveWaiting, setMoveWaiting] = useState(false);
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLDivElement>(null);
  const shownRequest = useRef(0);
  const waitingId = useId();
  const data = homes.data;
  const visible = Boolean(data && (data.home || (!onlyWithHome && data.devices.length > 0)));
  useEffect(() => {
    if (!focusRequest || !visible || shownRequest.current === focusRequest) return;
    shownRequest.current = focusRequest;
    rootRef.current?.scrollIntoView?.({ block: "center" });
  }, [focusRequest, visible]);
  // Team Micos show this only once a PC holds them; a server computer never has one.
  if (!data || !visible) return null;
  const home = data.devices.find((device) => device.deviceKey === data.home);
  const others = data.devices.filter((device) => device.deviceKey !== data.home);
  // The other Micos stuck on this same offline home, which this move can take along.
  const waiting = !home?.online && data.home
    ? (alerts.data?.blocked ?? []).filter((entry) => entry.home === data.home && entry.botId !== botId)
    : [];

  async function move(device: DesktopHomeDevice) {
    if (moving) return;
    setMoving(device.deviceKey);
    setError("");
    const ids = [botId, ...(moveWaiting ? waiting.map((entry) => entry.botId) : [])];
    let failed = 0;
    let firstError: unknown;
    // One at a time: each move checks that Mico's own work and owner.
    for (const id of ids) {
      try {
        await rpc.computer.moveHome({ botId: id, deviceKey: device.deviceKey });
      } catch (cause) {
        failed++;
        firstError ??= cause;
      }
    }
    if (failed) {
      const reason = errorText(firstError, t`Could not move this Mico. Try again.`);
      const total = ids.length;
      setError(total === 1 ? reason : t`${failed} of ${total} Micos did not move. ${reason}`);
    }
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: options.queryKey }),
      // Every view of the alerts (the sidebar's Space-level one too), not only this scope's.
      queryClient.invalidateQueries({ predicate: (query) => JSON.stringify(query.queryKey).includes('"homeAlerts"') }),
      ...ids.filter((id) => id !== botId).map((id) =>
        queryClient.invalidateQueries({ queryKey: queries.computer.homes.queryKey({ input: { botId: id } }) })),
    ]);
    setMoving(null);
  }

  const label = (device: DesktopHomeDevice | undefined) =>
    device?.name ?? (device?.online ? t`A PC without a name` : t`A PC that has not connected recently`);
  const state = (device: DesktopHomeDevice | undefined) => {
    if (device?.online) return t`Online`;
    if (!device?.lastSeenAt) return t`Offline`;
    const seen = formatRelativeTime(device.lastSeenAt);
    return t`Offline · seen ${seen}`;
  };
  const homeName = label(home);
  const waitingCount = waiting.length;

  return (
    <div ref={rootRef} className="mt-3 space-y-2 text-sm" data-testid="mico-home-pc">
      {data.home ? (
        <div className="flex min-h-11 items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-foreground">
              <Trans>Runs on {homeName}</Trans>
            </p>
            <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
              <span
                aria-hidden
                className={`inline-block size-1.5 rounded-full ${home?.online ? "bg-success" : "bg-muted-foreground"}`}
              />
              {state(home)}
            </p>
          </div>
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <Trans>No PC chosen yet. The first PC you use it from keeps it.</Trans>
        </p>
      )}
      {data.home && !home?.online && others.some((device) => device.online) ? (
        <p className="text-xs text-foreground" data-testid="mico-home-pc-waiting">
          <Trans>This Mico cannot work until {homeName} is back online, or until you move it to another PC.</Trans>
        </p>
      ) : null}
      {others.length ? (
        <ul className="space-y-1" aria-label={t`Your other PCs`}>
          {others.map((device) => (
            <li key={device.deviceKey} className="flex min-h-11 items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate text-foreground">{label(device)}</p>
                <p className="text-xs text-muted-foreground">{state(device)}</p>
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                disabled={moving !== null}
                aria-busy={moving === device.deviceKey}
                onClick={() => void move(device)}
              >
                {moving === device.deviceKey ? t`Moving…` : t`Move here`}
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
      {waitingCount && others.length ? (
        <label htmlFor={waitingId} className="flex min-h-11 items-center gap-2 text-xs text-foreground">
          <Checkbox
            id={waitingId}
            checked={moveWaiting}
            disabled={moving !== null}
            onCheckedChange={(checked) => setMoveWaiting(checked === true)}
          />
          <span>
            {waitingCount === 1
              ? t`Also move the other Mico waiting for ${homeName}`
              : t`Also move the other ${waitingCount} Micos waiting for ${homeName}`}
          </span>
        </label>
      ) : null}
      <p className="text-xs text-muted-foreground">
        <Trans>Messages from another PC run on this one. It moves only when you move it.</Trans>
      </p>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}
