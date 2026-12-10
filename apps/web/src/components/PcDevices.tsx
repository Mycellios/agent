import { useLingui } from "@lingui/react/macro";
import type { DesktopDeviceState, ServerEnrollmentClaim } from "@mycellios/contracts";
import { Button } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Server, Terminal } from "lucide-react";
import { useState } from "react";
import { useSpaceQueries } from "../lib/query";
import { formatRelativeTime } from "../lib/relative-time";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";
import { SettingsGroup, SettingsRow } from "./SettingsRows";

/**
 * The Devices panel (specs/pc-away-work/spec.md §5 & specs/headless-linux-server/spec.md):
 * each of the owner's PCs and headless Linux servers in this Space with its state, next wake,
 * Micos and waiting work, plus one-time enrollment for a headless Linux server and credential
 * revocation for enrolled servers.
 */
export function PcDevices() {
  const { t, i18n } = useLingui();
  const queries = useSpaceQueries();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const devices = useQuery({
    ...queries.computer.devices.queryOptions(),
    refetchOnMount: "always",
    refetchInterval: 30_000,
  });
  const bots = useQuery(queries.bots.list.queryOptions());
  const list = devices.data?.devices ?? [];
  const names = new Map((bots.data ?? []).map((bot) => [bot.id, bot.name]));

  const [creatingClaim, setCreatingClaim] = useState(false);
  const [claim, setClaim] = useState<ServerEnrollmentClaim | null>(null);
  const [claimError, setClaimError] = useState("");
  const [copied, setCopied] = useState(false);

  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState("");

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
    const wake = new Date(iso).toLocaleString(i18n.locale || "en", {
      weekday: "short",
      hour: "numeric",
      minute: "2-digit",
    });
    return t`Wakes for a routine ${wake}`;
  };

  async function requestLinuxServerClaim() {
    if (creatingClaim) return;
    setCreatingClaim(true);
    setClaimError("");
    setCopied(false);
    try {
      const issued = await rpc.computer.createServerClaim();
      setClaim(issued);
    } catch (error) {
      setClaimError(errorText(error, t`Could not create a Linux server setup command. Try again.`));
    } finally {
      setCreatingClaim(false);
    }
  }

  async function copyCommand() {
    if (!claim) return;
    try {
      await navigator.clipboard.writeText(claim.command);
      setCopied(true);
    } catch {
      setClaimError(t`Could not copy to the clipboard. Select and copy the command manually.`);
    }
  }

  async function revokeServer(deviceKey: string) {
    if (revoking) return;
    setRevoking(deviceKey);
    setRevokeError("");
    try {
      await rpc.computer.revokeDevice({ deviceKey });
      setConfirmRevoke(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queries.computer.devices.queryKey() }),
        queryClient.invalidateQueries({
          predicate: (query) => JSON.stringify(query.queryKey).includes('"homes"'),
        }),
      ]);
    } catch (error) {
      setRevokeError(errorText(error, t`Could not revoke this server. Try again.`));
    } finally {
      setRevoking(null);
    }
  }

  return (
    <SettingsGroup title={t`Your PCs`} data-testid="pc-devices">
      {list.map((device) => {
        const micos = device.micos
          .map((mico) => names.get(mico.botId))
          .filter((name): name is string => Boolean(name));
        const micoNames = micos.join(", ");
        const count = device.waiting;
        const isConfirming = confirmRevoke === device.deviceKey;
        const isRevoking = revoking === device.deviceKey;
        return (
          <SettingsRow
            key={device.deviceKey}
            label={
              <span className="inline-flex items-center gap-1.5 font-medium">
                {device.revocable ? <Server aria-hidden size={14} className="text-muted-foreground" /> : null}
                <span>{device.name ?? t`A PC without a name`}</span>
              </span>
            }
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
                  <span className="text-foreground">
                    {count === 1 ? t`1 item waits for it` : t`${count} items wait for it`}
                  </span>
                ) : null}
              </span>
            }
            control={
              device.revocable ? (
                isConfirming ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      variant="destructive"
                      size="sm"
                      disabled={isRevoking}
                      data-testid="confirm-revoke-device"
                      onClick={() => void revokeServer(device.deviceKey)}
                    >
                      {isRevoking ? t`Revoking…` : t`Confirm revoke`}
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={isRevoking}
                      onClick={() => setConfirmRevoke(null)}
                    >
                      {t`Cancel`}
                    </Button>
                  </div>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={revoking !== null}
                    data-testid="revoke-device-button"
                    onClick={() => {
                      setRevokeError("");
                      setConfirmRevoke(device.deviceKey);
                    }}
                  >
                    {t`Revoke`}
                  </Button>
                )
              ) : undefined
            }
          />
        );
      })}
      <SettingsRow
        label={
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Terminal aria-hidden size={14} className="text-muted-foreground" />
            <span>{t`Add Linux server`}</span>
          </span>
        }
        description={t`Run Micos on a headless Debian 13 or Ubuntu 24.04+ server (x86_64, systemd) over the outbound relay without opening public ports.`}
        control={
          <Button
            variant="outline"
            size="sm"
            disabled={creatingClaim}
            data-testid="add-linux-server-button"
            onClick={() => void requestLinuxServerClaim()}
          >
            {creatingClaim ? t`Generating…` : claim ? t`New command` : t`Add Linux server`}
          </Button>
        }
      >
        {claim ? (
          <div className="mt-3 space-y-2 rounded-lg border border-border bg-muted/40 p-3" data-testid="linux-server-claim-panel">
            <p className="text-xs text-muted-foreground">
              {t`Run this command once on your Linux server. The enrollment token works once, expires in 15 minutes, and is passed on stdin so sudo logs and ps do not record it.`}
            </p>
            <pre
              className="overflow-x-auto rounded-md border border-border bg-background px-3 py-2 font-mono text-xs text-foreground select-all"
              data-testid="linux-server-command"
            >
              <code>{claim.command}</code>
            </pre>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                data-testid="copy-linux-server-command"
                onClick={() => void copyCommand()}
              >
                {copied ? <Check aria-hidden size={14} /> : <Copy aria-hidden size={14} />}
                <span>{copied ? t`Copied` : t`Copy command`}</span>
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setClaim(null);
                  setCopied(false);
                }}
              >
                {t`Hide`}
              </Button>
            </div>
          </div>
        ) : null}
        {claimError ? (
          <p role="alert" className="mt-2 text-xs text-destructive" data-testid="linux-server-error">
            {claimError}
          </p>
        ) : null}
        {revokeError ? (
          <p role="alert" className="mt-2 text-xs text-destructive" data-testid="revoke-device-error">
            {revokeError}
          </p>
        ) : null}
      </SettingsRow>
    </SettingsGroup>
  );
}
