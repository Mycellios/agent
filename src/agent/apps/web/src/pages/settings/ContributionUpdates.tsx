import { useLingui } from "@lingui/react/macro";
import { Button, Label, Switch } from "@mycellios/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { desktopBridge } from "../../lib/desktop";
import { needsContributionRepair, readDesktopContribution, type ContributionRuntime } from "../../lib/desktop-contribution";
import { rpc } from "../../lib/rpc";

async function readUpdateState(runtime: ContributionRuntime, signal: AbortSignal) {
  const local = await readDesktopContribution(runtime);
  if (!local?.supported || needsContributionRepair(local)) return null;
  const node = local.nodeId ? await rpc.models.contributionStatus({ nodeId: local.nodeId }, { signal }) : null;
  return { node, canUpgrade: Boolean(local.upgradeAvailable && runtime.upgrade), installing: Boolean(local.installing) };
}

type Command = { type: "automatic"; nodeId: string; enabled: boolean } | { type: "upgrade" };

function ContributionUpdateControls({ ownerId, runtime }: { ownerId: string; runtime: ContributionRuntime }) {
  const { t } = useLingui();
  const id = useId();
  const client = useQueryClient();
  const queryKey = ["contribution-update-settings", ownerId];
  const committing = useRef(false);
  const action = useMutation({
    onMutate: () => client.cancelQueries({ queryKey }),
    mutationFn: async (command: Command) => {
      if (command.type === "automatic") {
        return rpc.models.contributionAutoUpdate({ nodeId: command.nodeId, enabled: command.enabled });
      }
      if (!runtime.upgrade) throw new Error("Contribution runtime upgrade unavailable");
      await runtime.upgrade();
      return null;
    },
    onSuccess: (node) => {
      if (!node) {
        void client.invalidateQueries({ queryKey });
        return;
      }
      client.setQueryData<Awaited<ReturnType<typeof readUpdateState>>>(queryKey, current =>
        current?.node?.nodeId === node.nodeId ? { ...current, node } : current);
    },
  });
  const state = useQuery({
    queryKey,
    queryFn: ({ signal }) => readUpdateState(runtime, signal),
    enabled: !action.isPending,
    refetchInterval: 10_000,
    gcTime: 0,
  });
  function apply(command: Command) {
    if (committing.current) return;
    committing.current = true;
    action.mutate(command, { onSettled: () => { committing.current = false; } });
  }
  const device = state.data;
  const node = device?.node;
  const updates = node?.updates;
  const busy = action.isPending || Boolean(device?.installing);
  if (node && updates?.runtime === "ready") {
    const saveFailed = action.isError && action.variables?.type === "automatic";
    const message = saveFailed ? t`Automatic updates could not be changed. Try again.`
      : updates.automatic === null || state.isError ? t`Automatic updates are not available right now.`
      : updates.updating ? t`Installing a verified update…`
      : updates.failed ? t`The update did not finish. This computer keeps its current version.`
      : t`Updates install when your computers are idle.`;
    return (
      <SettingsGroup title={t`Contribution engine`} data-testid="contribution-update-settings">
        <SettingsRow
          label={<Label htmlFor={id}>{t`Automatic updates`}</Label>}
          description={<span id={id + "-description"} role={saveFailed ? "alert" : undefined}>{message}</span>}
          control={updates.automatic === null ? undefined : <Switch id={id} aria-describedby={id + "-description"}
            checked={updates.automatic} disabled={busy || state.isError}
            onCheckedChange={enabled => apply({ type: "automatic", nodeId: node.nodeId, enabled })} />}
        />
      </SettingsGroup>
    );
  }
  if (!device?.canUpgrade) return null;
  return (
    <SettingsGroup title={t`Contribution engine`} data-testid="contribution-update-settings">
      <SettingsRow
        label={t`Update this computer`}
        description={action.isError && action.variables?.type === "upgrade" ? <span role="alert">{t`Could not update this computer. Try again.`}</span>
          : t`Required once for verified updates.`}
        control={<Button type="button" variant="outline" size="sm" disabled={busy || state.isError}
          onClick={() => apply({ type: "upgrade" })}>{busy ? t`Updating this computer…` : t`Update`}</Button>}
      />
    </SettingsGroup>
  );
}

export function ContributionUpdates({ ownerId }: { ownerId?: string }) {
  const runtime = desktopBridge()?.runtime;
  if (!runtime || !ownerId) return null;
  return <ContributionUpdateControls key={ownerId} ownerId={ownerId} runtime={runtime} />;
}
