import { Trans, useLingui } from "@lingui/react/macro";
import type { DesktopHomeDevice } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { formatRelativeTime } from "../lib/relative-time";
import { useSpaceQueries } from "../lib/query";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

/**
 * The PC a Desktop Mico stays on (specs/desktop-mico-ownership/spec.md): its home, online or
 * not, and the owner's other PCs with an explicit move. Sending from another PC never moves it.
 */
export function MicoHomePc({ botId, onlyWithHome = false }: { botId: string; onlyWithHome?: boolean }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const options = queries.computer.homes.queryOptions({ input: { botId } });
  const homes = useQuery({ ...options, refetchOnMount: "always", refetchInterval: 30_000 });
  const [moving, setMoving] = useState<string | null>(null);
  const [error, setError] = useState("");
  const data = homes.data;
  // Team Micos show this only once a PC holds them; a server computer never has one.
  if (!data || (!data.home && (onlyWithHome || data.devices.length === 0))) return null;
  const home = data.devices.find((device) => device.deviceKey === data.home);
  const others = data.devices.filter((device) => device.deviceKey !== data.home);

  async function move(device: DesktopHomeDevice) {
    if (moving) return;
    setMoving(device.deviceKey);
    setError("");
    try {
      await rpc.computer.moveHome({ botId, deviceKey: device.deviceKey });
      await queryClient.invalidateQueries({ queryKey: options.queryKey });
    } catch (cause) {
      setError(errorText(cause, t`Could not move this Mico. Try again.`));
    } finally {
      setMoving(null);
    }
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

  return (
    <div className="mt-3 space-y-2 text-sm" data-testid="mico-home-pc">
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
