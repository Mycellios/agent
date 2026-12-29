import { useEffect, useId, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import { PROACTIVE_FOCUS_MAX_LENGTH, type Bot, type ProactiveFrequency, type ProactiveLookState, type ProactiveLookUpdate } from "@mycellios/contracts";
import { Button, Disclosure, Input, OptionSelect, Switch } from "@mycellios/ui-web";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { RpcClient } from "../../lib/rpc";

/**
 * A Mico's proactive look: the person turns it on, picks how often and, if they like, what to
 * watch. Only this screen turns it on or back on after a pause (specs/proactive-micos, phase 2).
 */
export function ProactiveLooksSettings({ bots }: { bots: Bot[] }) {
  const { t } = useLingui(), client = useSpaceRpc();
  const proactive = client.proactive;
  const filterId = useId(), focusId = useId(), jarvisId = useId();
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const selected = bots.some((bot) => bot.id === botId) ? botId : bots[0]?.id ?? "";
  const [loaded, setLoaded] = useState<{ client: RpcClient; botId: string; state: ProactiveLookState } | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false), lock = useRef(false);
  // An unsaved edit of the focus; null while the saved text is shown.
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const [filterDraft, setFilterDraft] = useState<string | null>(null);
  const state = loaded?.client === client && loaded.botId === selected ? loaded.state : null;
  useEffect(() => {
    if (!proactive || !selected) return;
    let gone = false; setError(""); setNotice(""); setFocusDraft(null); setFilterDraft(null);
    void proactive.status({ botId: selected }).then(
      (next) => { if (!gone) setLoaded({ client, botId: selected, state: next }); },
      () => { if (!gone) setError(t`Could not load the proactive look.`); });
    return () => { gone = true; };
  }, [client, selected]);
  if (!proactive || bots.length === 0) return null;
  async function change(patch: Omit<ProactiveLookUpdate, "botId">) {
    if (lock.current || !state) return false;
    lock.current = true; setSaving(true); setError(""); setNotice("");
    try {
      const next = await proactive.update({ botId: selected, ...patch });
      setLoaded({ client, botId: selected, state: next });
      return true;
    } catch {
      setError(t`Could not save the proactive look. Try again.`);
      return false;
    } finally { lock.current = false; setSaving(false); }
  }
  async function runNow() {
    if (lock.current || !state) return;
    lock.current = true; setSaving(true); setError(""); setNotice("");
    try {
      await proactive.runNow({ botId: selected, clientNonce: crypto.randomUUID() });
      setNotice(t`Look started. The result appears in the chat if something needs you.`);
    } catch { setError(t`Could not start the look.`); }
    finally { lock.current = false; setSaving(false); }
  }
  const available = state?.available ?? false;
  const looksToday = state?.looksToday ?? 0, dailyLimit = state?.dailyLimit ?? 0;
  const focus = focusDraft ?? state?.focus ?? "";
  const focusDirty = state !== null && focusDraft !== null && focusDraft.trim() !== state.focus;
  const eventSources = state?.eventSources;
  const jarvisSources = state?.jarvisSources ?? [];
  const showJarvis = Boolean(state?.jarvisName || jarvisSources.length);
  const paused = !state?.enabled || !!state.pausedReason;
  const eventDisabled = saving || !available || !!state?.unreadable || paused;
  const sourceNames = { gmail: t`Gmail`, calendar: t`Calendar`, jmail: "JMail", jchat: "JChat" };
  const outcomeNames = {
    baseline: t`Starting point recorded`, changed: t`Change detected`, unchanged: t`No change`,
    unavailable: t`Source unavailable`, filtered: t`Skipped by filter`,
  };
  const frequencies: { value: ProactiveFrequency; label: string }[] = [
    { value: "hourly", label: t`Every hour` },
    { value: "every_4h", label: t`Every 4 hours` },
    { value: "twice_daily", label: t`Twice a day (8:00 and 18:00)` },
    { value: "daily", label: t`Once a day (8:00)` },
  ];
  return <SettingsGroup title={t`Proactive look`}>
    <div className="space-y-3 px-4 py-3" data-testid="proactive-looks-settings">
      <p className="text-sm text-muted-foreground">{t`A Mico can look at what it is allowed to read and write to you only when something needs you. While it looks it cannot change anything outside its own notes.`}</p>
      {bots.length > 1 && <OptionSelect aria-label={t`Choose a Mico`} value={selected} disabled={saving}
        options={bots.map((bot) => ({ value: bot.id, label: bot.name }))} onValueChange={(value) => setBotId(value)} />}
      {state && !available && <p role="status" className="text-sm text-muted-foreground">{t`Proactive looks are turned off on this server.`}</p>}
      {state?.unreadable && <p role="status" className="text-sm text-muted-foreground">{t`This Mico's saved preferences could not be read, so they are not changed.`}</p>}
      {state?.pausedReason === "inactive" && <p role="status" className="text-sm">{t`Paused: you have not used Mycellios for two weeks. Turn it on again when you want it back.`}</p>}
      {state?.pausedReason === "unanswered" && <p role="status" className="text-sm">{t`Paused: the last two messages got no answer. Turn it on again when you want it back.`}</p>}
    </div>
    <SettingsRow layout="inline" label={t`Look on its own`}
      description={state ? t`${looksToday} of ${dailyLimit} looks used in the last 24 hours. Run now does not count.` : undefined}
      control={<Switch aria-label={t`Look on its own`} checked={state?.enabled ?? false} disabled={!state || saving || !available || state.unreadable}
        onCheckedChange={(enabled) => void change({ enabled })} />} />
    <SettingsRow label={t`How often`}
      control={<OptionSelect aria-label={t`How often`} value={state?.every ?? "daily"} disabled={!state || saving || !available || state.unreadable}
        options={frequencies} onValueChange={(value) => { const every = frequencies.find((item) => item.value === value)?.value; if (every) void change({ every }); }} />} />
    {(eventSources || showJarvis) && <>
      <div className="space-y-1 px-4 py-3">
        <h4 className="text-sm font-medium">{t`Look when something changes`}</h4>
        <p className="text-sm text-muted-foreground">{paused ? t`Event checks are paused while proactive looks are off.` :
          t`Choose which sources this Mico can check for changes.`}</p>
      </div>
      {eventSources && (["gmail", "calendar"] as const).map(source => <SettingsRow key={source} layout="inline" label={sourceNames[source]} control={
        <Switch className="max-md:after:-inset-y-[13px]" aria-label={sourceNames[source]} checked={eventSources.includes(source)}
          disabled={eventDisabled} onCheckedChange={on => void change({
            eventSources: on ? [...eventSources, source] : eventSources.filter(current => current !== source),
          })} />} />)}
      {showJarvis && <fieldset className="min-w-0 divide-y divide-border">
        <legend className="w-full break-words px-4 py-2 text-sm font-medium" dir="auto">{state?.jarvisName || "Jarvis"}</legend>
        {(["jmail", "jchat"] as const).map(source => {
          const checked = jarvisSources.includes(source);
          const hasAccess = state?.jarvisAvailable?.includes(source) ?? false;
          const descriptionId = `${jarvisId}-${source}`;
          return <SettingsRow key={source} layout="inline" label={sourceNames[source]}
            description={!hasAccess && <span id={descriptionId}>{t`Check read access in Jarvis.`}</span>}
            control={<Switch className="max-md:after:-inset-y-[13px]" aria-label={sourceNames[source]}
              aria-describedby={hasAccess ? undefined : descriptionId} checked={checked}
              disabled={eventDisabled || (!hasAccess && !checked)} onCheckedChange={on => void change({
                jarvisSources: on ? [...jarvisSources, source] : jarvisSources.filter(current => current !== source),
              })} />} />;
        })}
      </fieldset>}
      <div className="space-y-2 px-4 py-3">
        <label htmlFor={filterId} className="block text-sm">
          {t`Event filter (optional)`}
          <Input id={filterId} value={filterDraft ?? state?.eventFilter ?? ""} maxLength={200} disabled={eventDisabled}
            className="mt-1 max-md:min-h-11" onChange={event => setFilterDraft(event.target.value)} />
        </label>
        {filterDraft !== null && filterDraft !== (state?.eventFilter ?? "") && <div className="flex flex-wrap gap-2">
          <Button variant="ghost" size="sm" className="max-md:min-h-11" disabled={saving} onClick={() => setFilterDraft(null)}>{t`Discard`}</Button>
          <Button size="sm" className="max-md:min-h-11" disabled={eventDisabled}
            onClick={() => void change({ eventFilter: filterDraft }).then(saved => { if (saved) setFilterDraft(null); })}>{t`Save filter`}</Button>
        </div>}
      </div>
    </>}
    {state?.recentEvents && <Disclosure collapsibleInSettings key={selected} className="px-4 py-2" summaryClassName="min-h-11" summary={t`Recent event checks`}>
      {state.recentEvents.length ? <ul className="divide-y divide-border">
        {state.recentEvents.map((event, index) => <li key={`${event.at}-${event.source}-${index}`} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2 text-sm">
          <span>{sourceNames[event.source]} · {outcomeNames[event.outcome]}</span>
          <time className="text-xs text-muted-foreground" dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>
        </li>)}
      </ul> : <p className="py-2 text-sm text-muted-foreground">{t`No event checks yet.`}</p>}
    </Disclosure>}
    <div className="space-y-3 px-4 py-3">
      <label htmlFor={focusId} className="block text-sm">{t`What to watch (optional)`}
        <Input id={focusId} className="mt-1 max-md:min-h-11" aria-label={t`What to watch (optional)`} value={focus}
        maxLength={PROACTIVE_FOCUS_MAX_LENGTH} disabled={!state || saving || !available || state.unreadable}
        onChange={(event) => setFocusDraft(event.target.value)} />
      </label>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" size="sm" disabled={saving || !focusDirty} onClick={() => setFocusDraft(null)}>{t`Discard`}</Button>
        <Button variant="ghost" size="sm" disabled={saving || !focusDirty || !available}
          onClick={() => void change({ focus: focusDraft ?? "" }).then((saved) => { if (saved) setFocusDraft(null); })}>{t`Save`}</Button>
        <Button size="sm" disabled={saving || !state?.routineId || !available} onClick={() => void runNow()}>{t`Run now`}</Button>
      </div>
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  </SettingsGroup>;
}
