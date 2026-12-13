import { Trans, useLingui } from "@lingui/react/macro";
import { Button } from "@mycellios/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSpaceRpc } from "../../lib/space-rpc";

type Cause = "billing" | "usage" | "rate" | "auth" | "unavailable";

type Props = {
  userId: string;
  spaceId: string;
  /** Connection-aware name of a route's provider. */
  nameOf: (provider: string, credentialId: string) => string;
  onChanged?: () => void;
};

/**
 * Routes the Mico is skipping for now because their provider failed lately
 * (specs/model-failover/spec.md). "Try again now" lets the next turn use them again.
 */
export function RoutesAtRest({ userId, spaceId, nameOf, onChanged }: Props) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const queryKey = ["model-route-holds", userId, spaceId] as const;
  const holds = useQuery({
    queryKey,
    queryFn: () => rpc.models.routeHolds(undefined, { context: { spaceId } }),
    retry: false,
  });
  const retry = useMutation({
    mutationFn: () => rpc.models.retryRoutes(undefined, { context: { spaceId } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey });
      onChanged?.();
    },
  });
  // An older server has no list: nothing to show, nothing to break.
  const resting = holds.data ?? [];
  if (!resting.length) return null;
  const causeLabel = (cause: Cause) =>
    cause === "billing"
      ? t`out of balance`
      : cause === "usage"
        ? t`usage limit reached`
        : cause === "rate"
          ? t`too many requests`
          : cause === "auth"
            ? t`needs signing in again`
            : t`not responding`;
  const until = (iso: string) =>
    new Date(iso).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });
  return (
    <div className="mt-3 rounded-xl border border-border p-3" data-testid="routes-at-rest">
      <p className="text-sm font-medium text-foreground">
        <Trans>Resting for now</Trans>
      </p>
      <p className="mt-0.5 text-xs text-muted-foreground">
        <Trans>Your Mico skips these models until they recover, so it does not wait on a failing one.</Trans>
      </p>
      <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
        {resting.map((hold) => {
          const name = nameOf(hold.provider, hold.credentialId);
          const model = hold.modelId ? ` · ${hold.modelId}` : "";
          const cause = causeLabel(hold.cause);
          const when = until(hold.until);
          return (
            <li key={`${hold.provider}\n${hold.credentialId}\n${hold.modelId}`}>
              {t`${name}${model}: ${cause}, until ${when}`}
            </li>
          );
        })}
      </ul>
      <Button
        className="mt-2"
        variant="outline"
        size="sm"
        disabled={retry.isPending}
        onClick={() => retry.mutate()}
      >
        <Trans>Try again now</Trans>
      </Button>
    </div>
  );
}
