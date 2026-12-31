import { useEffect, useId, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import {
  PROACTIVE_EVENT_FILTER_MAX_LENGTH,
  PROACTIVE_EVENT_SOURCE_LIMIT,
  PROACTIVE_FOCUS_MAX_LENGTH,
  type Bot,
  type LookEventSource,
  type ProactiveEventSource,
  type ProactiveFrequency,
  type ProactiveLookState,
  type ProactiveLookUpdate,
} from "@mycellios/contracts";
import { Button, Disclosure, Input, OptionSelect, Switch, Textarea } from "@mycellios/ui-web";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { RpcClient } from "../../lib/rpc";
import { JarvisSourceChoices } from "./MicoChecks";

type Props = {
  bots: Bot[];
  disabled?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onAvailabilityChange?: () => void;
  onConnect?: (source: "gmail" | "googlecalendar" | "outlook") => void;
};

/** Single owner-controlled schedule. A saved focus is distinct from a source filter. */
export function ProactiveLooksSettings({
  bots,
  disabled,
  onDirtyChange,
  onBusyChange,
  onAvailabilityChange,
  onConnect,
}: Props) {
  const { t } = useLingui();
  const client = useSpaceRpc();
  const proactive = client.proactive;
  const filterId = useId(),
    focusId = useId();
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const selected = bots.some((bot) => bot.id === botId) ? botId : (bots[0]?.id ?? "");
  const [loaded, setLoaded] = useState<{
    client: RpcClient;
    botId: string;
    state: ProactiveLookState;
  } | null>(null);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const lock = useRef(false),
    epoch = useRef(0);
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const [filterDraft, setFilterDraft] = useState<string | null>(null);
  const state = loaded?.client === client && loaded.botId === selected ? loaded.state : null;
  const focusDirty = !!state && focusDraft !== null && focusDraft.trim() !== state.focus;
  const filterDirty = !!state && filterDraft !== null && filterDraft !== (state.eventFilter ?? "");
  const dirty = focusDirty || filterDirty;
  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onBusyChange?.(saving);
    return () => onBusyChange?.(false);
  }, [saving, onBusyChange]);
  useEffect(() => {
    if (!proactive || !selected) return;
    const current = ++epoch.current;
    setError("");
    setNotice("");
    setFocusDraft(null);
    setFilterDraft(null);
    lock.current = false;
    setSaving(false);
    void proactive.status({ botId: selected }).then(
      (next) => {
        if (current === epoch.current) setLoaded({ client, botId: selected, state: next });
      },
      () => {
        if (current === epoch.current) setError(t`Could not load the proactive look.`);
      },
    );
    return () => {
      epoch.current++;
    };
  }, [client, selected]);
  if (!proactive || bots.length === 0) return null;
  const busy = saving || !!disabled;
  async function change(patch: Omit<ProactiveLookUpdate, "botId">) {
    if (lock.current || disabled || !state) return;
    const current = epoch.current;
    lock.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await proactive.update({ botId: selected, ...patch });
      if (current !== epoch.current) return;
      setLoaded({ client, botId: selected, state: next });
      if (patch.focus !== undefined) setFocusDraft(null);
      if (patch.eventFilter !== undefined) setFilterDraft(null);
      if (patch.enabled !== undefined || !state.routineId) onAvailabilityChange?.();
    } catch {
      if (current === epoch.current) setError(t`Could not save the proactive look. Try again.`);
    } finally {
      if (current === epoch.current) {
        lock.current = false;
        setSaving(false);
      }
    }
  }
  async function runNow() {
    if (lock.current || disabled || !state) return;
    const current = epoch.current;
    lock.current = true;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await proactive.runNow({ botId: selected, clientNonce: crypto.randomUUID() });
      if (current === epoch.current)
        setNotice(t`Look started. The result appears in the chat if something needs you.`);
    } catch {
      if (current === epoch.current) setError(t`Could not start the look.`);
    } finally {
      if (current === epoch.current) {
        lock.current = false;
        setSaving(false);
      }
    }
  }
  const locked = busy || !state?.available || state.unreadable;
  const looksToday = state?.looksToday ?? 0,
    dailyLimit = state?.dailyLimit ?? 0;
  const eventSources = state?.eventSources;
  const hasJarvis = !!state?.jarvisName || !!state?.jarvisSources?.length;
  const paused = !state?.enabled || !!state.pausedReason;
  // Older servers know only the two Google sources.
  const supported = state?.supportedEventSources ?? (["gmail", "calendar"] as const);
  const sourceNames: Record<LookEventSource, string> = {
    jmail: "JMail",
    jchat: "JChat",
    gmail: t`Gmail`,
    calendar: t`Google Calendar`,
    outlook_mail: "Outlook · " + t`Mail`,
    outlook_calendar: "Outlook · " + t`Calendar`,
  };
  const unavailable = (source: ProactiveEventSource) =>
    state?.recentEvents?.find((event) => event.source === source)?.outcome === "unavailable";
  const sourceSummary = eventSources?.some(unavailable)
    ? t`Source unavailable`
    : eventSources?.map((source) => sourceNames[source]).join(", ");
  const outcomeNames = {
    baseline: t`Starting point recorded`,
    changed: t`Change detected`,
    unchanged: t`No change`,
    unavailable: t`Source unavailable`,
    filtered: t`Skipped by filter`,
  };
  const frequencies: { value: ProactiveFrequency; label: string }[] = [
    { value: "hourly", label: t`Every hour` },
    { value: "every_4h", label: t`Every 4 hours` },
    { value: "twice_daily", label: t`Twice a day (8:00 and 18:00)` },
    { value: "daily", label: t`Once a day (8:00)` },
  ];
  const clock = new Intl.DateTimeFormat(undefined, {
    timeZone: state?.timezone,
    dateStyle: "medium",
    timeStyle: "short",
  });
  const otherZone =
    state?.timezone && state.timezone !== Intl.DateTimeFormat().resolvedOptions().timeZone;
  const next = state?.nextRunAt
    ? clock.format(new Date(state.nextRunAt)) + (otherZone ? " · " + state.timezone : "")
    : null;
  const pause = state?.unreadable
    ? t`This Mico's saved preferences could not be read, so they are not changed.`
    : state && !state.available
      ? t`Proactive looks are turned off on this server.`
      : state?.pausedReason === "inactive"
        ? t`Paused: you have not used Mycellios for two weeks. Turn it on again when you want it back.`
        : state?.pausedReason === "unanswered"
          ? t`Paused: the last two messages got no answer. Turn it on again when you want it back.`
          : null;
  const settings = (
    <>
      <SettingsRow
        layout="inline"
        label={t`How often`}
        control={
          <OptionSelect
            className="rk-schedule-choice"
            aria-label={t`How often`}
            value={state?.every ?? "daily"}
            disabled={locked}
            options={frequencies}
            onValueChange={(every) => void change({ every })}
          />
        }
      />
      <div className="space-y-2 py-3">
        <label htmlFor={focusId} className="block text-sm">{t`What to watch (optional)`}</label>
        <Textarea
          rows={1}
          id={focusId}
          className="min-h-9 max-h-36 resize-y max-md:min-h-11"
          aria-label={t`What to watch (optional)`}
          value={focusDraft ?? state?.focus ?? ""}
          placeholder={t`For example, changes to tomorrow’s meetings`}
          maxLength={PROACTIVE_FOCUS_MAX_LENGTH}
          disabled={locked}
          onChange={(event) => setFocusDraft(event.target.value)}
        />
      </div>
      {state && ((eventSources && supported.length > 0) || hasJarvis) && (
        <Disclosure
          collapsibleInSettings
          defaultOpen={supported.length <= PROACTIVE_EVENT_SOURCE_LIMIT}
          summaryClassName="min-h-11 w-full text-sm"
          contentClassName="pb-3"
          summary={
            <span className="flex grow flex-wrap items-baseline justify-between gap-x-3 py-2">
              <span>{t`Look when something changes`}</span>
              {sourceSummary && (
                <span className="rk-look-summary text-xs text-muted-foreground">
                  {sourceSummary}
                </span>
              )}
            </span>
          }
        >
          {supported.length > PROACTIVE_EVENT_SOURCE_LIMIT && (
            <p className="pb-1 text-xs text-muted-foreground">{t`Choose up to four sources.`}</p>
          )}
          <div className="grid gap-x-6 sm:grid-cols-2">
            {eventSources &&
              supported.map((source) => {
                const active = eventSources.includes(source);
                const atLimit = !active && eventSources.length >= PROACTIVE_EVENT_SOURCE_LIMIT;
                return (
                  <div key={source} className="flex min-h-11 items-center gap-2 text-sm">
                    <span className="min-w-0 grow break-words">{sourceNames[source]}</span>
                    {active &&
                      unavailable(source) &&
                      (onConnect ? (
                        <Button
                          variant="link"
                          size="sm"
                          disabled={busy}
                          onClick={() =>
                            onConnect(
                              source === "gmail"
                                ? "gmail"
                                : source === "calendar"
                                  ? "googlecalendar"
                                  : "outlook",
                            )
                          }
                        >{t`Connect`}</Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">{t`Source unavailable`}</span>
                      ))}
                    <Switch
                      aria-label={sourceNames[source]}
                      checked={active}
                      disabled={locked || paused || filterDirty || atLimit}
                      onCheckedChange={(on) =>
                        void change({
                          eventSources: on
                            ? [...eventSources, source]
                            : eventSources.filter((current) => current !== source),
                        })
                      }
                    />
                  </div>
                );
              })}
          </div>
          {hasJarvis && (
            <JarvisSourceChoices
              state={state}
              disabled={locked || paused || filterDirty}
              onChange={(jarvisSources) => void change({ jarvisSources })}
            />
          )}
          {paused && (!!eventSources?.length || !!state.jarvisSources?.length) && (
            <p className="py-2 text-sm text-muted-foreground">{t`Event checks are paused while proactive looks are off.`}</p>
          )}
          {(!!eventSources?.length || !!state.jarvisSources?.length || filterDirty) && (
            <div className="space-y-2 pt-2">
              <label
                htmlFor={filterId}
                className="block text-sm"
              >{t`Event filter (optional)`}</label>
              <Input
                id={filterId}
                value={filterDraft ?? state?.eventFilter ?? ""}
                maxLength={PROACTIVE_EVENT_FILTER_MAX_LENGTH}
                disabled={locked || paused}
                className="max-md:min-h-11"
                onChange={(event) => setFilterDraft(event.target.value)}
              />
            </div>
          )}
        </Disclosure>
      )}
      {dirty && (
        <div className="flex flex-wrap justify-end gap-2 py-2">
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              setFocusDraft(null);
              setFilterDraft(null);
            }}
          >{t`Discard`}</Button>
          <Button
            size="sm"
            disabled={locked || (filterDirty && paused)}
            onClick={() =>
              void change({
                ...(focusDirty ? { focus: focusDraft ?? "" } : {}),
                ...(filterDirty ? { eventFilter: filterDraft ?? "" } : {}),
              })
            }
          >
            {filterDirty && !focusDirty ? t`Save filter` : t`Save`}
          </Button>
        </div>
      )}
      {state?.routineId && (
        <div className="flex flex-wrap items-center justify-between gap-2 py-2">
          {state.recentEvents ? (
            <Disclosure
              collapsibleInSettings
              key={selected}
              className="min-w-0 grow basis-48"
              summaryClassName="min-h-11 text-sm"
              summary={t`Recent event checks`}
            >
              {state.recentEvents.length ? (
                <ul className="divide-y divide-border">
                  {state.recentEvents.map((event, index) => (
                    <li
                      key={`${event.at}-${event.source}-${index}`}
                      className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-sm"
                    >
                      <span>
                        {sourceNames[event.source]} · {outcomeNames[event.outcome]}
                      </span>
                      <time className="text-xs text-muted-foreground" dateTime={event.at}>
                        {clock.format(new Date(event.at))}
                      </time>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="py-2 text-sm text-muted-foreground">{t`No event checks yet.`}</p>
              )}
            </Disclosure>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            disabled={locked || dirty}
            onClick={() => void runNow()}
          >{t`Run now`}</Button>
        </div>
      )}
    </>
  );
  return (
    <SettingsGroup data-testid="proactive-looks-settings">
      {bots.length > 1 && (
        <SettingsRow
          label={t`Choose a Mico`}
          control={
            <OptionSelect
              aria-label={t`Choose a Mico`}
              value={selected}
              disabled={busy || dirty}
              options={bots.map((bot) => ({ value: bot.id, label: bot.name }))}
              onValueChange={setBotId}
            />
          }
        />
      )}
      <SettingsRow
        layout="inline"
        label={t`Look on its own`}
        description={
          next && !paused
            ? t`Next check · ${next}`
            : t`Reads permitted sources. Each review may use Credits.`
        }
        help={
          state
            ? {
                label: t`Proactive look`,
                description: t`${looksToday} of ${dailyLimit} looks used in the last 24 hours. Run now does not count.`,
              }
            : undefined
        }
        control={
          <Switch
            aria-label={t`Look on its own`}
            checked={state?.enabled ?? false}
            disabled={locked || dirty}
            onCheckedChange={(enabled) => void change({ enabled })}
          />
        }
      />
      {pause && (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          {pause}
        </p>
      )}
      {state &&
        (paused ? (
          <Disclosure
            collapsibleInSettings
            summary={t`Schedule and focus`}
            summaryClassName="min-h-11 text-sm"
            contentClassName="divide-y divide-border"
          >
            {settings}
          </Disclosure>
        ) : (
          settings
        ))}
      {notice && (
        <p role="status" className="py-2 text-sm text-muted-foreground">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="py-2 text-sm text-destructive">
          {error}
        </p>
      )}
    </SettingsGroup>
  );
}
