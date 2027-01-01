import { LoadingSkeleton } from "../components/LoadingSkeleton";
import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ModelBackupChoice,
  ModelCredential,
  ModelRole,
  ModelRoleChoice,
  ModelRoleSettings as ModelRoleSettingsValue,
  SettingsScope,
  ThinkingLevel,
} from "@mycellios/contracts";
import {
  canonicalPiProviderId,
  connectedBackupOptions,
  isOpenAiCompatibleProvider,
  MAX_MODEL_BACKUPS,
  modelRoleChoiceKey,
  routeCostClass,
  type RouteCostClass,
} from "@mycellios/contracts";
import { createModelRoleSettings } from "@mycellios/core";
import {
  Button,
  Switch,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@mycellios/ui-web";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Coins, LockKeyhole, Trash2, GripVertical, MoreHorizontal, Plus, SlidersHorizontal } from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ProviderLogo } from "../components/ProviderLogo";
import { InfoTooltip } from "../components/InfoTooltip";
import { thinkingLevelLabel } from "../lib/model-catalog";
import { spaceQueries } from "../lib/query";
import { errorText } from "../lib/user-error";
import { useSpaceRpc } from "../lib/space-rpc";
import type { ConnectableProvider, RoleModelOption } from "./model-settings/role-model-picker";
import { modelDisplayName } from "./model-settings/model-display-name";
import { RoleModelPicker } from "./model-settings/role-model-picker";
import { useCompatibleRoleCatalog } from "./model-settings/use-compatible-role-catalog";
import { enableCompatibleModel } from "./model-settings/enable-compatible-model";
import { RoutesAtRest } from "./model-settings/routes-at-rest";
import { sameOrder, suggestBackupOrder } from "./model-settings/suggest-backup-order";

export type ModelRoleConnectIntent = {
  /** Connecting from a role picker keeps this false until a model is explicitly chosen. */
  makeDefault: boolean;
  onConnected: (choice: ModelRoleChoice) => Promise<void>;
};

type Props = {
  userId: string;
  spaceId: string;
  /** The account's list, or the Space's own when it overrides models. */
  scope: SettingsScope;
  credentials: ModelCredential[];
  modelRole?: ModelRole;
  /** Keep the approval override out of the ordinary model setup. */
  advancedApproval?: boolean;
  compactPrimary?: boolean;
  refreshToken?: number;
  externalLoadError?: boolean;
  title: string;
  /** What runs when the first slot is empty. */
  defaultLabel: string;
  providers: ConnectableProvider[];
  /** Connection-aware names, such as "Claude subscription" or a compatible server's host. */
  providerLabel: (provider: string) => string;
  onConnect: (provider: ConnectableProvider, intent: ModelRoleConnectIntent) => void;
  /** Opens one connection's dialog. */
  onManage: (provider: string, credentialId: string) => void;
  /** Offer effort for the first row when its model can think. */
  thinking?: boolean;
  onChanged?: () => void;
  onBackupSettings?: () => void;
  /** The connection form, when it was opened from this list. */
  panel?: ReactNode;
};

const sameChoice = (left: ModelRoleChoice, right: ModelRoleChoice) =>
  modelRoleChoiceKey(left) === modelRoleChoiceKey(right);

const choiceOf = (option: RoleModelOption): ModelRoleChoice => ({
  provider: option.provider,
  modelId: option.id,
  ...(option.credentialId ? { credentialId: option.credentialId } : {}),
});

function useModelPreferences(userId: string, spaceId: string, enabled: boolean, onChanged?: () => void) {
  const rpc = useSpaceRpc();
  const cache = useQueryClient();
  const queryKey = ["automatic-backup", userId, spaceId] as const;
  const read = useQuery({
    queryKey,
    enabled,
    queryFn: async () => {
      const { revision, defaults } = await rpc.preferences.micos();
      return { revision, automaticModel: defaults.automaticModel, enabled: defaults.automaticBackup, limit: defaults.pendingBackupDailyMicros ?? 0 };
    },
    retry: false,
    staleTime: 0,
    gcTime: 0,
  });
  const write = useMutation({
    mutationFn: ({ revision, patch }: { revision: number; patch: { automaticModel: boolean } | { automaticBackup: boolean } | { pendingBackupDailyMicros: number } }) =>
      rpc.preferences.updateMicos({ kind: "defaults", revision, patch }),
    onSuccess: async ({ revision, defaults }, { patch }) => {
      await cache.cancelQueries({ queryKey });
      cache.setQueryData(queryKey, { revision, automaticModel: defaults.automaticModel, enabled: defaults.automaticBackup, limit: defaults.pendingBackupDailyMicros ?? 0 });
      if ("automaticModel" in patch) onChanged?.();
    },
    onError: () => cache.invalidateQueries({ queryKey }),
  });
  return { read, write };
}

function AutomaticBackup({ read, write, automatic }: ReturnType<typeof useModelPreferences> & { automatic: boolean }) {
  const { t, i18n } = useLingui();
  const label = automatic ? t`Try other connections if this model fails` : t`Use Automatic if none are available`;
  const dailyLabel = (credits: number) => {
    const amount = credits.toLocaleString(i18n.locale || "en", { maximumFractionDigits: 6 });
    return credits === 1 ? t`1 Credit/day` : t`${amount} Credits/day`;
  };
  return (
    <div className="rk-model-backup">
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <span className="text-sm">{label}</span>
        {read.data ? <Switch aria-label={label} checked={read.data.enabled}
          disabled={read.isFetching || read.isError || write.isPending}
          onCheckedChange={enabled => write.mutate({ revision: read.data.revision, patch: { automaticBackup: enabled } })} /> : null}
      </div>
      {read.data?.enabled && <div className="flex w-full flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="flex items-center gap-1">
          <Coins aria-hidden className="me-1 size-4" />
          {t`Use Credits for backups`}
          <InfoTooltip label={t`Use Credits for backups`} icon="info">
            {t`In Automatic, a Mico can use paid Mycellios models when your subscriptions and Mycellios Free cannot answer. It can also try another model if the first charge is unconfirmed; both requests may be charged. All Micos share the daily limit. Each attempt counts at its maximum cost until 00:00 UTC.`}
          </InfoTooltip>
        </span>
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="sm" className="h-auto min-h-7 gap-1 rounded-full bg-secondary px-2 text-sm font-normal tabular-nums text-secondary-foreground" disabled={read.isFetching || read.isError || write.isPending} />}>
            {read.data.limit ? dailyLabel(read.data.limit / 1_000_000) : t`Do not use Credits`}
            <ChevronDown className="size-3.5 text-muted-foreground" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-[13rem] tabular-nums">
            <div className="px-2 py-1.5 text-xs text-muted-foreground">{t`Shared by all Micos`}</div>
            <DropdownMenuRadioGroup value={String(read.data.limit)} onValueChange={value =>
              write.mutate({ revision: read.data.revision, patch: { pendingBackupDailyMicros: Number(value) } })}>
              <DropdownMenuRadioItem value="0">{t`Do not use Credits`}</DropdownMenuRadioItem>
              <DropdownMenuSeparator />
              {[0.25, 0.5, 1, 2, 5, 10].map(amount =>
                <DropdownMenuRadioItem key={amount} value={String(amount * 1_000_000)}>{dailyLabel(amount)}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>}
    </div>
  );
}

/** One ordered list per model purpose: the first row runs, the rest take over in order. */
export function ModelRoleSettings({
  userId,
  spaceId,
  scope,
  credentials,
  modelRole: role = "main",
  advancedApproval = false,
  compactPrimary = false,
  refreshToken = 0,
  externalLoadError = false,
  title,
  defaultLabel,
  providers,
  providerLabel,
  onConnect,
  onManage,
  thinking,
  onChanged,
  onBackupSettings,
  panel,
}: Props) {
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const { t } = useLingui();
  const controller = useMemo(() => {
    // The last load is cached per user, space, scope, and role, so a revisit shows it while
    // refreshing. Which models a role can use does not depend on the scope.
    const queries = spaceQueries(userId, spaceId);
    const catalogInput = { role, expectedUserId: userId };
    const input = { ...catalogInput, scope };
    const settingsKey = queries.models.role.queryKey({ input });
    const catalogKey = queries.models.forRole.queryKey({ input: catalogInput });
    const settings = queryClient.getQueryData(settingsKey);
    const catalog = queryClient.getQueryData(catalogKey);
    return createModelRoleSettings(
      {
        load: () =>
          queryClient.fetchQuery({
            queryKey: settingsKey,
            queryFn: () => rpc.models.role(input, { context: { spaceId } }),
            staleTime: 0,
          }),
        catalog: () =>
          queryClient.fetchQuery({
            queryKey: catalogKey,
            queryFn: () => rpc.models.forRole(catalogInput, { context: { spaceId } }),
            staleTime: 0,
          }),
        save: async (patch) => {
          const saved = await rpc.models.setRole({ ...input, ...patch }, { context: { spaceId } });
          queryClient.setQueryData(settingsKey, saved);
          return saved;
        },
      },
      JSON.stringify([window.location.origin, userId, spaceId, scope, role]),
      settings && catalog ? { settings, catalog } : undefined,
    );
  }, [queryClient, rpc, userId, spaceId, scope, role]);
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  const [dragging, setDragging] = useState<number | null>(null);
  const [catalogOpen, setCatalogOpen] = useState(false);
  const [selectionError, setSelectionError] = useState<string | null>(null);
  const discovered = useCompatibleRoleCatalog(credentials, userId, spaceId, catalogOpen);
  // After a connection the slot's picker reopens on that provider's models.
  const [reopen, setReopen] = useState<{
    slot: "primary" | number | "add";
    query: string;
    key: number;
  } | null>(null);
  useEffect(() => {
    void controller.load();
  }, [controller, credentials, refreshToken]);

  const preferences = useModelPreferences(userId, spaceId, compactPrimary, onChanged);
  const { read, write } = preferences;
  const settings = state.settings;
  const primary = settings?.primary ?? null;
  const backups = settings?.backups ?? [];
  const rows = primary ? [primary, ...backups] : backups;
  const automatic = read.data?.automaticModel ?? (rows.length === 0);
  const showList = !compactPrimary || Boolean(settings && read.data && !automatic);
  const entryFor = (choice: ModelBackupChoice) =>
    state.catalog.find(
      (entry) =>
        canonicalPiProviderId(entry.provider) === canonicalPiProviderId(choice.provider) &&
        entry.id === choice.modelId,
    );
  const thinkingLevels =
    thinking && primary
      ? (entryFor(primary)?.thinkingLevels ?? []).filter((level) => level !== "off")
      : [];
  // Grouped by the connection that runs them.
  const options: RoleModelOption[] = connectedBackupOptions(state.catalog, discovered.credentials).map(
    (choice) => {
      const entry = entryFor(choice);
      return {
        ...(entry ?? { provider: choice.provider, id: choice.modelId, billing: "" }),
        label: modelDisplayName(choice.modelId, entry?.label ?? choice.label),
        providerName: choice.credentialId ? choice.connectionName : providerLabel(choice.provider),
        ...(choice.credentialId ? { credentialId: choice.credentialId } : {}),
      };
    },
  );
  // A pinned row runs on its connection; others on the provider's newest.
  const connectionFor = (choice: ModelRoleChoice) =>
    choice.credentialId
      ? credentials.find((entry) => entry.id === choice.credentialId)
      : credentials.find(
          (entry) =>
            canonicalPiProviderId(entry.provider) === canonicalPiProviderId(choice.provider),
        );
  const costClassLabel = (costClass: RouteCostClass) =>
    costClass === "included" ? t`Included` : costClass === "credits" ? t`Credits` : t`Pay per use`;
  const costOf = (choice: ModelRoleChoice) => {
    const connection = connectionFor(choice);
    return routeCostClass({
      provider: choice.provider,
      modelId: choice.modelId,
      authKind: connection?.authKind,
      managed: !connection && entryFor(choice)?.managed === true,
    });
  };
  const providerName = (choice: ModelRoleChoice) =>
    (choice.credentialId &&
      options.find((option) => option.credentialId === choice.credentialId)?.providerName) ||
    providerLabel(choice.provider);
  // What runs when the member chose no first model; named in the empty row and offered to
  // return to from the picker.
  const deployment = advancedApproval ? null : settings?.deploymentPrimary ?? null;
  const modelLabel = (choice: ModelBackupChoice) => modelDisplayName(choice.modelId, entryFor(choice)?.label);
  const busy = state.busy || state.stale || !settings;
  // Picks build their change from the settings loaded when they save, so a reload in flight
  // does not lock them; moves and removals use the rows on screen and wait for it.
  const pickerLocked = state.stale || !settings;

  async function save(
    update: (current: ModelRoleSettingsValue) => Partial<ModelRoleSettingsValue>,
  ) {
    await controller.save(update);
    onChanged?.();
  }
  // The first row is the primary; moving a fallback there promotes it. When the primary
  // goes, the next fallback takes over, or the deployment's default runs.
  const orderedPatch = (current: ModelRoleSettingsValue, next: ModelRoleChoice[]) =>
    compactPrimary ? { primary: next[0] ?? null, backups: next.slice(1) } : listPatch(current, next);
  const commit = (next: ModelRoleChoice[]) => save((current) => orderedPatch(current, next));
  const canMove = (index: number, target: number) =>
    target >= 0 && target < rows.length && target !== index;
  // A replaced row is found by its model in the loaded list, since a reload may reorder it.
  async function prepareChoice(choice: ModelRoleChoice) {
    const connection = connectionFor(choice);
    if (!connection || !isOpenAiCompatibleProvider(connection.provider)) return;
    // Enable only the model explicitly chosen above, retaining the saved key,
    // endpoint, capabilities and current main model. Compatible catalogs can
    // be larger than the connection's bounded enabled-model list.
    await enableCompatibleModel(rpc, spaceId, connection, choice.modelId, t`This connection has reached its enabled model limit.`);
  }
  async function pickAndSave(choice: ModelRoleChoice | null, update: (current: ModelRoleSettingsValue) => Partial<ModelRoleSettingsValue>) {
    setSelectionError(null);
    try {
      if (choice) await prepareChoice(choice);
      await save(update);
    } catch {
      setSelectionError(t`Could not select this model. Try again.`);
    }
  }
  const place = (slot: ModelRoleChoice | "add", choice: ModelRoleChoice) =>
    pickAndSave(choice, (current) => {
      const list = current.primary ? [current.primary, ...current.backups] : current.backups;
      // A pick made from rows that were still catching up may already be in the loaded
      // list; it keeps its place rather than moving and displacing the main model.
      if (list.some((item) => sameChoice(item, choice))) return {};
      const at = slot === "add" ? -1 : list.findIndex((item) => sameChoice(item, slot));
      return orderedPatch(
        current,
        at < 0 ? [...list, choice] : list.map((item, index) => (index === at ? choice : item)),
      );
    });
  const setThinking = (level: ThinkingLevel | null) =>
    save((current) => ({
      primary: current.primary && { ...current.primary, thinkingLevel: level },
    }));
  const setPrimary = (choice: ModelRoleChoice | null) =>
    pickAndSave(choice, (current) => ({
      primary: choice,
      backups: choice
        ? current.backups.filter((item) => !sameChoice(item, choice))
        : current.backups,
    }));
  // Included routes first, then pay per use, then Credits; adds a model for each connection
  // that has none. The main model stays where it is.
  const suggested = suggestBackupOrder({
    rows,
    hasPrimary: Boolean(primary),
    options: options.map(choiceOf),
    costOf,
  });
  const suggestionDiffers = role === "main" && rows.length > 0 && !sameOrder(suggested, rows);
  const move = (index: number, target: number) => {
    if (!canMove(index, target)) return;
    const next = [...rows];
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item!);
    void commit(next);
  };
  const remove = (index: number) => void commit(rows.filter((_, item) => item !== index));
  const connectFor = (slot: "primary" | number | "add") => (provider: ConnectableProvider) =>
    onConnect(provider, {
      makeDefault: false,
      onConnected: async (choice) => {
        await controller.load();
        onChanged?.();
        setReopen({ slot, query: providerName(choice), key: Date.now() });
      },
    });
  const reopenFor = (slot: "primary" | number | "add") =>
    reopen?.slot === slot ? { query: reopen.query, key: reopen.key } : undefined;
  const catalogProps = {
    loading: discovered.loading,
    catalogError: discovered.failed ? t`Some model catalogs could not be loaded. Close and reopen the selector to retry.` : undefined,
    onOpenChange: setCatalogOpen,
  };

  const addLabel = compactPrimary ? t`Add model` : t`Add fallback`;
  const canAdd = backups.length < MAX_MODEL_BACKUPS;
  // Order only means something once there is more than one row.
  const ordered = compactPrimary ? rows.length > 1 : rows.length + (primary ? 0 : 1) > 1;
  const rowClass = compactPrimary ? "flex min-h-16 items-center gap-1 px-1.5 py-2 hover:bg-muted/50 @sm:gap-2 @sm:px-3" : `flex min-h-[52px] items-center gap-2.5 py-2 pe-2 ${ordered ? "ps-2" : "ps-3"}`;
  const number = (index: number) => (
    <span className="grid size-5 shrink-0 place-items-center rounded-md bg-accent text-[12px] text-muted-foreground">
      {index + 1}
    </span>
  );
  const pickerTrigger = (label: string, sub?: string) => (
    <button
      type="button"
      className="flex min-w-0 flex-1 flex-col items-start rounded-md py-1 text-start outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      <span className="max-w-full wrap-anywhere text-sm text-foreground">{label}</span>
      {sub ? <span className="max-w-full wrap-anywhere text-xs text-muted-foreground">{sub}</span> : null}
    </button>
  );

  return (
    <section className={advancedApproval ? "mb-0" : "mb-8"} data-testid={compactPrimary ? "default-provider" : `model-role-${role}`}>
      {compactPrimary ? <>
        <h3 className="rk-settings-heading">{t`For all your Micos`}</h3>
        <div data-slot="settings-group-content" className="rk-model-mode">
          <div className="flex flex-wrap items-center justify-between gap-3 px-3 py-2">
            <span className="text-sm">{title}</span>
            <fieldset aria-label={title} className="rk-model-choices flex min-w-0 rounded-lg border-0 bg-muted p-1">
              {[true, false].map(value => (
                <Button key={String(value)} size="sm" variant="ghost"
                  className="flex-1 rounded-md px-3 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm"
                  aria-pressed={Boolean(settings && read.data && automatic === value)}
                  disabled={busy || !read.data || read.isFetching || read.isError || write.isPending}
                  onClick={() => {
                    if (read.data && automatic !== value) write.mutate({ revision: read.data.revision, patch: { automaticModel: value } });
                  }}>
                  {value ? t`Automatic` : t`Custom`}
                </Button>
              ))}
            </fieldset>
          </div>
          {settings && read.data && automatic ? (
            <p className="px-3 pb-2 text-[13px] leading-[17px] text-muted-foreground">
              {t`Mycellios chooses a model from your subscriptions based on the task and availability. Without a subscription, it keeps your default model. Your custom list stays saved.`}
            </p>
          ) : null}
        </div>
        {read.isError ? <div role="alert" className="w-full text-sm text-destructive">
          {t`Could not load Mico preferences.`} <Button size="sm" variant="ghost" onClick={() => void read.refetch()}>{t`Retry`}</Button>
        </div> : write.isError ? <p role="alert" className="w-full text-sm text-destructive">{t`Could not save. Preferences may have changed elsewhere. Review them and try again.`}</p> : null}
      </> : <div className="mb-2.5 flex items-center gap-2">
        <h3 className="text-heading3 font-medium text-foreground">{title}</h3>
        {role === "main" && (
          <InfoTooltip label={title} icon="info">{t`This model answers your messages and carries out tasks. Fallback models are tried in order if the selected model fails.`}</InfoTooltip>
        )}
        {role === "approval" && (
          <InfoTooltip label={title} icon="info">
            {t`In Auto mode, this model checks that actions match what you asked for. For example, searching for flights can continue, but buying a ticket should ask for permission. These checks can use additional tokens.`}
          </InfoTooltip>
        )}
      </div>}
      {selectionError ? <p role="alert" className="mb-3 text-sm text-destructive">{selectionError}</p> : null}
      {advancedApproval && (
        <p className="mb-3 text-sm text-muted-foreground" data-testid="approval-model-summary">
          {primary ? t`Custom model: ${modelLabel(primary)}` : t`Uses the main model automatically`}
        </p>
      )}
      {advancedApproval && (primary || backups.length > 0) && (
        <Button className="mb-3" variant="ghost" disabled={busy} onClick={() => void save(() => ({ primary: null, backups: [] }))}>
          <Trans>Use main model</Trans>
        </Button>
      )}
      {compactPrimary && showList && <p className="my-3 text-[13px] text-muted-foreground">
        {t`Drag to reorder. If the first model fails, your Micos will try the next one.`}
      </p>}
      {showList && <ol className={compactPrimary ? "@container divide-y divide-border/60 overflow-hidden rounded-xl border border-border" : "divide-y divide-border rounded-xl border border-border"}>
        {primary || compactPrimary ? null : (
          <li className={`${rowClass} ${ordered ? "ps-8" : ""}`} data-testid="model-role-default">
            {ordered ? number(0) : null}
            <RoleModelPicker
              {...catalogProps}
              trigger={pickerTrigger(
                deployment ? modelLabel(deployment) : defaultLabel,
                deployment ? providerName(deployment) : undefined,
              )}
              label={t`Change ${title}`}
              options={options}
              providers={providers}
              disabled={pickerLocked}
              onPick={(option) => (option ? void setPrimary(choiceOf(option)) : null)}
              onConnect={connectFor("primary")}
              reopen={reopenFor("primary")}
              onReopened={() => setReopen(null)}
            />
          </li>
        )}
        {rows.map((choice, index) => {
          const isPrimary = Boolean(primary) && index === 0;
          const name = modelLabel(choice);
          const offset = compactPrimary || primary ? 0 : 1;
          const connection = connectionFor(choice);
          const costClass = costOf(choice);
          return (
            <li
              key={modelRoleChoiceKey(choice)}
              className={`${rowClass} ${dragging === index ? "opacity-50" : ""}`}
              data-testid={`model-role-row-${index + offset + 1}`}
              draggable={rows.length > 1 && !busy}
              onDragStart={(event) => {
                event.dataTransfer.effectAllowed = "move";
                setDragging(index);
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(event) => {
                if (dragging !== null) event.preventDefault();
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragging !== null) move(dragging, index);
                setDragging(null);
              }}
            >
              {compactPrimary || ordered ? (
                <>
                  <GripVertical aria-hidden className={`size-4 shrink-0 text-muted-foreground/60 ${rows.length > 1 ? "cursor-grab" : "invisible"}`} />
                  {!compactPrimary && number(index + offset)}
                </>
              ) : null}
              <RoleModelPicker
                {...catalogProps}
                trigger={compactPrimary ? (
                  <Button variant="ghost" className="h-auto min-w-0 flex-1 justify-start gap-2 px-0 py-1 text-start hover:bg-transparent" title={`${name} · ${providerName(choice)}`}>
                    <ProviderLogo name={providerName(choice)} providerId={choice.provider} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center gap-1.5 @max-sm:flex-wrap @max-sm:gap-y-0">
                        <span className="truncate text-sm font-medium">{name}</span>
                        {index === 0 && <span className="shrink-0 rounded-md bg-success/10 px-1.5 py-0.5 text-xs font-medium text-success-text @max-sm:py-0">{t`Default`}</span>}
                      </span>
                      <span className="block truncate text-xs font-normal text-muted-foreground @max-sm:whitespace-normal @max-sm:wrap-anywhere">
                        {providerName(choice)} · <span data-testid={`model-role-cost-${costClass}`}>{costClassLabel(costClass)}</span>
                        {isPrimary && thinkingLevels.length && choice.thinkingLevel ? ` · ${thinkingLevelLabel(choice.thinkingLevel)}` : null}
                      </span>
                    </span>
                  </Button>
                ) : pickerTrigger(name, providerName(choice))}
                label={t`Change ${name}`}
                options={options}
                defaultOption={
                  isPrimary && role !== "main" && deployment ? modelLabel(deployment) : undefined
                }
                providers={providers}
                disabled={pickerLocked}
                onPick={(option) =>
                  option
                    ? void (isPrimary
                        ? setPrimary(choiceOf(option))
                        : place(choice, choiceOf(option)))
                    : void setPrimary(null)
                }
                onConnect={connectFor(isPrimary ? "primary" : index)}
                reopen={reopenFor(isPrimary ? "primary" : index)}
                onReopened={() => setReopen(null)}
              />
              {role === "main" && ordered && !compactPrimary ? (
                <span
                  className="shrink-0 rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                  data-testid={`model-role-cost-${costClass}`}
                >
                  {costClassLabel(costClass)}
                </span>
              ) : null}
              {compactPrimary && <div className="flex shrink-0 items-center text-muted-foreground">
                <Button size="icon-sm" variant="ghost" aria-label={t`Move ${name} up`} disabled={busy || !canMove(index, index - 1)} onClick={() => move(index, index - 1)}><ArrowUp aria-hidden /></Button>
                <Button size="icon-sm" variant="ghost" aria-label={t`Move ${name} down`} disabled={busy || !canMove(index, index + 1)} onClick={() => move(index, index + 1)}><ArrowDown aria-hidden /></Button>
                <Button size="icon-sm" variant="ghost" className="hover:text-destructive" aria-label={t`Remove ${name}`} disabled={busy} onClick={() => remove(index)}><Trash2 aria-hidden /></Button>
              </div>}
              {!compactPrimary && isPrimary && thinkingLevels.length && choice.thinkingLevel ? (
                <span className="shrink-0 rounded-full bg-accent px-2 py-0.5 text-[12.5px] text-muted-foreground">
                  <Trans>Thinking: {thinkingLevelLabel(choice.thinkingLevel)}</Trans>
                </span>
              ) : null}
              {(!compactPrimary || connection || (isPrimary && thinkingLevels.length > 0)) && <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="shrink-0 text-muted-foreground"
                      aria-label={t`${name} options`}
                      disabled={busy}
                    />
                  }
                >
                  <MoreHorizontal />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-[200px]">
                  {isPrimary && thinkingLevels.length ? (
                    <>
                      <DropdownMenuSub>
                        <DropdownMenuSubTrigger>
                          <Trans>Thinking</Trans>
                        </DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <DropdownMenuRadioGroup
                            value={choice.thinkingLevel ?? ""}
                            onValueChange={(value) =>
                              void setThinking((value || null) as ThinkingLevel | null)
                            }
                          >
                            <DropdownMenuRadioItem value="">
                              <Trans>Default</Trans>
                            </DropdownMenuRadioItem>
                            {thinkingLevels.map((level) => (
                              <DropdownMenuRadioItem key={level} value={level}>
                                {thinkingLevelLabel(level)}
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuRadioGroup>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuSeparator />
                    </>
                  ) : null}
                  {!compactPrimary && (canMove(index, index - 1) || canMove(index, index + 1)) ? (
                    <>
                      <DropdownMenuItem
                        disabled={!canMove(index, index - 1)}
                        onClick={() => move(index, index - 1)}
                      >
                        <Trans>Move up</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        disabled={!canMove(index, index + 1)}
                        onClick={() => move(index, index + 1)}
                      >
                        <Trans>Move down</Trans>
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                    </>
                  ) : null}
                  {connection ? (
                    <DropdownMenuItem onClick={() => onManage(connection.provider, connection.id)}>
                      <Trans>Manage {providerName(choice)}</Trans>
                    </DropdownMenuItem>
                  ) : null}
                  {!compactPrimary && <DropdownMenuItem variant="destructive" onClick={() => remove(index)}>
                    <Trans>Remove</Trans>
                  </DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>}
            </li>
          );
        })}
        {canAdd ? (
          <li>
            <RoleModelPicker
              {...catalogProps}
              trigger={
                <button
                  type="button"
                  className={compactPrimary ? "flex w-full items-center justify-center gap-1.5 py-3 text-sm font-medium hover:bg-muted/50" : "flex w-full items-center gap-2 rounded-xl px-3 py-3 text-start text-[14px] text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"}
                >
                  <Plus className="size-4" aria-hidden />
                  {addLabel}
                </button>
              }
              label={addLabel}
              options={options.filter((option) =>
                rows.every((row) => !sameChoice(row, choiceOf(option))),
              )}
              providers={providers}
              disabled={pickerLocked}
              onPick={(option) => (option ? void place("add", choiceOf(option)) : null)}
              onConnect={connectFor("add")}
              reopen={reopenFor("add")}
              onReopened={() => setReopen(null)}
            />
          </li>
        ) : null}
      </ol>}
      {compactPrimary && (
        <div data-slot="settings-group-content" className="rk-model-options mt-3">
          {settings && read.data && <AutomaticBackup {...preferences} automatic={automatic} />}
          <p className="flex items-center gap-2 px-3 py-2 text-[13px] text-muted-foreground">
            <LockKeyhole aria-hidden className="size-3.5 shrink-0" />
            {t`Your Micos will only use Credits with your permission.`}
          </p>
          {scope === "account" && onBackupSettings ? (
            <Button variant="ghost" size="sm" className="h-auto min-h-11 w-full justify-start gap-2 px-3 text-sm font-normal" onClick={onBackupSettings}>
              <SlidersHorizontal aria-hidden className="size-3.5" /> {t`Customize by Mico`} <ChevronRight aria-hidden className="ms-auto size-3.5" />
            </Button>
          ) : null}
        </div>
      )}
      {!compactPrimary && suggestionDiffers ? (
        <div className="mt-2 flex flex-wrap items-center gap-3">
          <Button variant="outline" size="sm" disabled={busy} onClick={() => void commit(suggested)}>
            <Trans>Suggest an order</Trans>
          </Button>
          <p className="text-xs text-muted-foreground">
            <Trans>Models you already pay for go first, then pay per use, then Credits.</Trans>
          </p>
        </div>
      ) : null}
      {role === "main" && settings ? (
        <RoutesAtRest
          userId={userId}
          spaceId={spaceId}
          nameOf={(provider, credentialId) =>
            options.find((option) => option.credentialId === credentialId)?.providerName ??
            providerLabel(provider)
          }
          onChanged={onChanged}
        />
      ) : null}
      {panel}
      {state.busy && !settings ? (
        <LoadingSkeleton className="mt-3" label={t`Loading model catalog…`} layout="settings" />
      ) : null}
      {state.error && !externalLoadError ? (
        <div role="alert" className="mt-2 text-sm text-destructive">
          {errorText(new Error(state.error), t`Could not load models`)}
          <Button variant="ghost" disabled={state.busy} onClick={() => void controller.load()}>
            <Trans>Retry</Trans>
          </Button>
        </div>
      ) : null}
    </section>
  );
}

function listPatch(
  current: ModelRoleSettingsValue,
  list: ModelRoleChoice[],
): Partial<ModelRoleSettingsValue> {
  return current.primary ? { primary: list[0] ?? null, backups: list.slice(1) } : { backups: list };
}
