import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useLingui } from "@lingui/react/macro";
import {
  proactiveConnectionChoices,
  type Bot,
  type JarvisSource,
  type ProactiveEventSource,
  type ProactiveLookState,
  type ProactiveLookUpdate,
} from "@mycellios/contracts";
import { Button, OptionSelect, Switch } from "@mycellios/ui-web";
import { SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { ProactivityDestination } from "./navigation";

type Props = {
  /** Already filtered to the current owner's private Micos. */
  bots: Bot[];
  chosen: string;
  onChoose: (id: string) => void;
  primaryId?: string | null;
  paused?: boolean;
  disabled: boolean;
  onOpenWorkspace?: (id: string, target: ProactivityDestination) => void;
  onRefresh: () => void;
  onBusyChange: (busy: boolean) => void;
  children?: (id: string) => ReactNode;
};

/** Read permissions belong to the selected Mico's Jarvis connection. */
export function JarvisSourceChoices({
  state,
  disabled,
  onChange,
}: {
  state: ProactiveLookState;
  disabled: boolean;
  onChange: (sources: JarvisSource[]) => void;
}) {
  const { t } = useLingui();
  const id = useId();
  const saved = state.jarvisSources ?? [];
  if (!state.jarvisName && !saved.length) return null;
  return (
    <fieldset className="min-w-0 divide-y divide-border">
      <legend className="w-full break-words px-4 py-2 text-sm font-medium" dir="auto">
        {state.jarvisName || "Jarvis"}
      </legend>
      {(["jmail", "jchat"] as const).map((source) => {
        const checked = saved.includes(source);
        const hasAccess = state.jarvisAvailable?.includes(source) ?? false;
        const name = source === "jmail" ? "JMail" : "JChat";
        const descriptionId = `${id}-${source}`;
        return (
          <SettingsRow
            key={source}
            layout="inline"
            label={name}
            description={
              !hasAccess && <span id={descriptionId}>{t`Check read access in Jarvis.`}</span>
            }
            control={
              <Switch
                className="max-md:after:-inset-y-[13px]"
                aria-label={name}
                aria-describedby={hasAccess ? undefined : descriptionId}
                checked={checked}
                disabled={disabled || (!checked && !hasAccess)}
                onCheckedChange={(on) =>
                  onChange(on ? [...saved, source] : saved.filter((item) => item !== source))
                }
              />
            }
          />
        );
      })}
    </fieldset>
  );
}

export function MicoChecks({
  bots,
  chosen,
  onChoose,
  primaryId,
  paused,
  disabled,
  onOpenWorkspace,
  onBusyChange,
  onRefresh,
  children,
}: Props) {
  const { t } = useLingui();
  const client = useSpaceRpc();
  const selected =
    bots.find((b) => b.id === chosen) ?? bots.find((b) => b.id === primaryId) ?? bots[0];
  const botId = selected?.id;
  const [loaded, setLoaded] = useState<{
    client: typeof client;
    botId: string;
    state: ProactiveLookState;
  } | null>(null);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [saving, setSaving] = useState(false);
  const epoch = useRef(0);
  const lock = useRef(false);
  const state = loaded?.client === client && loaded.botId === botId ? loaded.state : null;
  const busy = disabled || saving;

  useEffect(() => {
    onBusyChange(saving);
    return () => onBusyChange(false);
  }, [saving, onBusyChange]);

  useEffect(() => {
    const current = ++epoch.current;
    setError("");
    setLoaded(null);
    setSaving(false);
    lock.current = false;
    if (botId && client.proactive)
      void client.proactive.status({ botId, includeAccounts: true }).then(
        (next) => {
          if (current === epoch.current) setLoaded({ client, botId, state: next });
        },
        () => {
          if (current === epoch.current) setError(t`Could not load connections.`);
        },
      );
    return () => {
      epoch.current++;
    };
  }, [client, botId, reload]);

  async function change(patch: Omit<ProactiveLookUpdate, "botId">) {
    if (busy || lock.current || !botId || !state || !client.proactive) return;
    const current = epoch.current;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      const withAccounts =
        state.accountOptions && (patch.enabled !== undefined || patch.jarvisSources !== undefined);
      const next = await client.proactive.update({
        botId,
        ...patch,
        ...(withAccounts ? { includeAccounts: true } : {}),
      });
      if (current !== epoch.current) return;
      setLoaded({ client, botId, state: next });
      if (state.enabled !== next.enabled && botId === primaryId) onRefresh();
    } catch {
      if (current === epoch.current) setError(t`Could not save changes. Try again.`);
    } finally {
      if (current === epoch.current) {
        lock.current = false;
        setSaving(false);
      }
    }
  }

  if (!selected)
    return <p className="py-3 text-sm text-muted-foreground">{t`Create a Mico to get started.`}</p>;
  const { showSchedule, sources } = state
    ? proactiveConnectionChoices(state, paused)
    : { showSchedule: false, sources: [] };
  const names: Record<ProactiveEventSource, string> = {
    gmail: t`Gmail`,
    calendar: t`Google Calendar`,
    outlook_mail: "Outlook · " + t`Mail`,
    outlook_calendar: "Outlook · " + t`Calendar`,
  };

  return (
    <div className="min-w-0">
      {bots.length > 1 && (
        <SettingsRow
          layout="inline"
          label={t`Mico`}
          control={
            <OptionSelect
              aria-label={t`Choose a Mico`}
              value={selected.id}
              disabled={busy}
              options={bots.map((item) => ({ value: item.id, label: item.name }))}
              onValueChange={onChoose}
            />
          }
        />
      )}
      {onOpenWorkspace && (
        <div className="flex flex-wrap items-center gap-2 py-2">
          {(
            [
              ["mail", t`Mail`],
              ["calendar", t`Calendar`],
              ["apps", t`All apps`],
            ] as const
          ).map(([target, label]) => (
            <Button
              key={target}
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => onOpenWorkspace(selected.id, target)}
            >
              {label}
            </Button>
          ))}
        </div>
      )}
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
        >
          {error}
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => setReload((v) => v + 1)}
          >{t`Reload`}</Button>
        </div>
      )}
      {!state && !error && client.proactive && (
        <div
          role="status"
          className="min-h-11 py-2 text-sm text-muted-foreground"
        >{t`Loading…`}</div>
      )}
      {state?.unreadable ? (
        <p className="py-2 text-sm">{t`This Mico's saved preferences could not be read, so they are not changed.`}</p>
      ) : (
        state && (
          <>
            {showSchedule && (
              <SettingsRow
                layout="inline"
                label={state.eventsOnly ? t`Changes` : t`Scheduled reviews`}
                description={state.pausedReason ? t`Paused` : undefined}
                control={
                  <Switch
                    aria-label={state.eventsOnly ? t`Changes` : t`Scheduled reviews`}
                    disabled={busy || !!error || (!state.enabled && (paused || !state.available))}
                    checked={state.enabled}
                    onCheckedChange={(enabled) => void change({ enabled })}
                  />
                }
              />
            )}
            {(sources.length > 0 || state.jarvisName || !!state.jarvisSources?.length) && (
              <>
                <p className="pb-1 pt-3 text-[13px] leading-snug text-muted-foreground">
                  {state.accountOptions || !sources.length
                    ? t`Reads permitted sources. Each review may use Credits.`
                    : t`Choose up to four sources. Reviewing changes may use Credits.`}
                </p>
                {sources.map((choice) => {
                  const { source, accountId, label, checked, disabled, unavailable } = choice;
                  const name = label ? `${names[source]} · ${label}` : names[source];
                  return (
                    <SettingsRow
                      key={accountId ? `${source}:${accountId}` : source}
                      layout="inline"
                      label={name}
                      description={unavailable ? t`Source unavailable` : undefined}
                      control={
                        <Switch
                          aria-label={name}
                          checked={checked}
                          disabled={busy || !!error || disabled}
                          onCheckedChange={() => void change(choice.change)}
                        />
                      }
                    />
                  );
                })}
                <JarvisSourceChoices
                  state={state}
                  disabled={
                    busy ||
                    !!error ||
                    !!paused ||
                    !state.available ||
                    !!state.pausedReason ||
                    (showSchedule && !state.enabled)
                  }
                  onChange={(jarvisSources) => void change({ jarvisSources })}
                />
              </>
            )}
          </>
        )
      )}
      {(!primaryId || botId === primaryId) && children?.(selected.id)}
    </div>
  );
}
