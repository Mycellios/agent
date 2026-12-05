import { useLingui } from "@lingui/react/macro";
import type { DesktopDeviceState } from "@mycellios/contracts";
import { useQuery } from "@tanstack/react-query";
import { formatRelativeTime } from "../lib/relative-time";
import { useSpaceQueries } from "../lib/query";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/**
 * The Devices panel (specs/pc-away-work/spec.md §5): each of the owner's PCs in this Space with
 * its state and why it left, its next wake, the Micos that live on it and what waits for it.
 * Read-only: moving a Mico stays in that Mico's own PC choice.
 */
export function PcDevices() {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const devices = useQuery({ ...queries.computer.devices.queryOptions(), refetchOnMount: "always", refetchInterval: 30_000 });
  const bots = useQuery(queries.bots.list.queryOptions());
  const list = devices.data?.devices ?? [];
  if (!list.length) return null;
  const names = new Map((bots.data ?? []).map((bot) => [bot.id, bot.name]));

  const stateText = (device: DesktopDeviceState) => {
    if (device.state === "online") return t`Online`;
    const when = device.since ? formatRelativeTime(device.since) : "";
    if (device.state === "away") return when ? t`Away · ${when}` : t`Away`;
    if (device.reason === "sleep") return when ? t`Asleep · ${when}` : t`Asleep`;
    if (device.reason === "update") return when ? t`Installing an update · ${when}` : t`Installing an update`;
    if (device.reason === "quit") return when ? t`Closed · ${when}` : t`Closed`;
    return when ? t`Offline · ${when}` : t`Offline`;
  };
  const wakeText = (iso: string) => {
    const wake = new Date(iso).toLocaleString(i18n.locale || "en", { weekday: "short", hour: "numeric", minute: "2-digit" });
    return t`Wakes for a routine ${wake}`;
  };

  return (
    <SettingsGroup title={t`Your PCs`} data-testid="pc-devices">
      {list.map((device) => {
        const micos = device.micos.map((mico) => names.get(mico.botId)).filter((name): name is string => Boolean(name));
        const micoNames = micos.join(", ");
        const count = device.waiting;
        return (
          <SettingsRow
            key={device.deviceKey}
            label={<span className="font-medium">{device.name ?? t`A PC without a name`}</span>}
            description={
              <span className="flex flex-col gap-0.5" data-testid="pc-device-details">
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={`inline-block size-1.5 rounded-full ${device.state === "online" ? "bg-success" : "bg-muted-foreground"}`}
                  />
                  {stateText(device)}
                </span>
                {device.nextWakeAt ? <span>{wakeText(device.nextWakeAt)}</span> : null}
                <span>{micos.length ? t`Micos: ${micoNames}` : t`No Micos live on this PC`}</span>
                {count > 0 ? (
                  <span className="text-foreground">{count === 1 ? t`1 item waits for it` : t`${count} items wait for it`}</span>
                ) : null}
              </span>
            }
          />
        );
      })}
    </SettingsGroup>
  );
}
