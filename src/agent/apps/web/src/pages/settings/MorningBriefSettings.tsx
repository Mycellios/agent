import { useEffect, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import {
  MORNING_BRIEF_DEFAULT_HOUR,
  MORNING_BRIEF_HOUR_MAX,
  MORNING_BRIEF_HOUR_MIN,
  type Bot,
  type MorningBriefDays,
  type MorningBriefState,
  type MorningBriefUpdate,
} from "@mycellios/contracts";
import { OptionSelect, Switch } from "@mycellios/ui-web";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { RpcClient } from "../../lib/rpc";

/** The server has no morning brief procedures (an older release). */
export function morningBriefMissing(cause: unknown): boolean {
  return Boolean(cause && typeof cause === "object" && "code" in cause && (cause as { code?: unknown }).code === "NOT_FOUND");
}

/** Only a Mico on the server's Pi loop can hold the brief's output ceiling; CLI engines cannot. */
export function morningBriefBotAllowed(bot: Pick<Bot, "agentEngine">): boolean {
  return (bot.agentEngine ?? "pi") === "pi";
}

const HOURS = Array.from({ length: MORNING_BRIEF_HOUR_MAX - MORNING_BRIEF_HOUR_MIN + 1 }, (_, index) => MORNING_BRIEF_HOUR_MIN + index);

/**
 * The person's morning brief (specs/proactive-micos, phase 3): one short message on weekday
 * mornings from the Mico they pick, about what needs them. Only this screen turns it on, changes
 * it or moves it to another Mico. Until it exists, the choices stay here and go with turning it on.
 */
export function MorningBriefSettings({
  bots,
  compact,
  alertZone,
  onBusyChange,
}: {
  bots: Bot[];
  compact?: boolean;
  alertZone?: string;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLingui(),
    client = useSpaceRpc();
  const brief = client.morningBrief;
  const [loaded, setLoaded] = useState<{ client: RpcClient; state: MorningBriefState } | null>(null);
  const [draft, setDraft] = useState<{ botId?: string; hour?: number; days?: MorningBriefDays }>({});
  const [error, setError] = useState(""), [saving, setSaving] = useState(false), lock = useRef(false);
  // An older server has no such procedure: the real client still has the property and answers
  // NOT_FOUND, so that answer hides the section instead of showing a lasting error.
  const [missing, setMissing] = useState<RpcClient | null>(null);
  const state = loaded?.client === client ? loaded.state : null;
  useEffect(() => {
    if (!brief) return;
    let gone = false; setError(""); setDraft({});
    void brief.status().then(
      (next) => { if (!gone) setLoaded({ client, state: next }); },
      (cause: unknown) => {
        if (gone) return;
        // The client is a callable proxy: store it through an updater, never call it as one.
        if (morningBriefMissing(cause)) setMissing(() => client);
        else setError(t`Could not load the morning brief.`);
      });
    return () => { gone = true; };
  }, [client]);
  useEffect(() => {
    onBusyChange?.(saving);
    return () => onBusyChange?.(false);
  }, [saving, onBusyChange]);
  if (!brief || bots.length === 0 || missing === client) return null;
  // The routine exists once the brief was turned on; before that the choices are kept here.
  const exists = state?.botId != null && bots.some((bot) => bot.id === state.botId);
  // Only Micos that answer with a model on the server can send it (the one sending it now stays listed).
  const senders = bots.filter((bot) => morningBriefBotAllowed(bot) || (exists && bot.id === state!.botId));
  const botId = exists ? state!.botId! : draft.botId && senders.some((bot) => bot.id === draft.botId) ? draft.botId : senders[0]?.id;
  const hour = exists ? state!.hour : draft.hour ?? state?.hour ?? MORNING_BRIEF_DEFAULT_HOUR;
  const days = exists ? state!.days : draft.days ?? state?.days ?? "weekdays";
  async function change(patch: Omit<MorningBriefUpdate, "botId"> & { botId?: string }) {
    if (lock.current || !state || !brief) return;
    // While the server has it off, the only change is turning an existing brief off (never on).
    if (!state.available && !(exists && patch.enabled === false)) return;
    if (!exists && patch.enabled !== true) { setDraft((current) => ({ ...current, ...patch })); return; }
    if (!botId) return;
    lock.current = true; setSaving(true); setError("");
    try {
      const input: MorningBriefUpdate = exists ? patch : { botId, hour, days, ...patch };
      setLoaded({ client, state: await brief.update(input) });
      setDraft({});
    } catch {
      setError(t`Could not save the morning brief. Try again.`);
    } finally { lock.current = false; setSaving(false); }
  }
  const available = state?.available ?? false;
  const locked = !state || saving || !available || state.unreadable;
  // The sending Mico now answers with a CLI: the server refuses a new time or days until the brief
  // goes to a Mico on the server's model (the "Sent by" choice stays open for that).
  const sender = exists ? bots.find((bot) => bot.id === state!.botId) : undefined;
  const senderOnCli = Boolean(sender && !morningBriefBotAllowed(sender));
  const scheduleLocked = locked || senderOnCli;
  const scheduleHint = senderOnCli ? t`Pick a Mico that answers with a model on the server to change the time or days.` : undefined;
  const timezone = state?.timezone ?? null;
  // Turning on needs the server's switches and a time zone; turning an existing brief off is always
  // possible, also while the server has it off, so it cannot start again unexpectedly later.
  const canSwitch = Boolean(state) && !saving && !state!.unreadable &&
    (state!.enabled ? available || exists : available && Boolean(timezone) && Boolean(botId) &&
      senders.some((bot) => bot.id === botId && morningBriefBotAllowed(bot)));
  const dayOptions: { value: MorningBriefDays; label: string }[] = [
    { value: "weekdays", label: t`Monday to Friday` },
    { value: "every_day", label: t`Every day` },
  ];
  if (compact && state && !state.available && !state.enabled && !state.unreadable) return null;
  const help = t`In the morning one Mico sends you one short message with what needs you and drafts a first step where it can. Nothing is sent to anyone else, and it stays quiet when nothing needs you or nothing changed.`;
  return <SettingsGroup title={compact ? undefined : t`Morning brief`}>
    <div className={compact ? "space-y-2 py-2 empty:hidden" : "space-y-3 px-4 py-3"} data-testid="morning-brief-settings">
      {!compact && <p className="text-sm text-muted-foreground">{help}</p>}
      {state && !available && <p role="status" className="text-sm text-muted-foreground">{t`The morning brief is turned off on this server.`}</p>}
      {state?.unreadable && <p role="status" className="text-sm text-muted-foreground">{t`This Mico's saved preferences could not be read, so they are not changed.`}</p>}
      {state && !timezone && <p role="status" className="text-sm">{t`Save your time zone in your profile so the brief arrives in your morning.`}</p>}
      {state?.pausedReason === "inactive" && <p role="status" className="text-sm">{t`Paused: you have not used Mycellios for two weeks. It starts again after your next message.`}</p>}
      {state?.pausedReason === "engine" && <p role="status" className="text-sm">{t`Paused: this Mico now answers with a CLI on a computer. Pick a Mico that answers with a model on the server.`}</p>}
      {state && senders.length === 0 && <p role="status" className="text-sm">{t`The morning brief needs a Mico that answers with a model on the server, not with a CLI on a computer.`}</p>}
    </div>
    <SettingsRow label={t`Send a morning brief`} layout="inline"
      help={compact ? { label: t`Morning brief`, description: help } : undefined}
      description={state && timezone !== alertZone ? (timezone ? t`Time zone: ${timezone}` : t`No time zone saved`) : undefined}
      control={<Switch aria-label={t`Send a morning brief`} checked={state?.enabled ?? false}
        disabled={!canSwitch} onCheckedChange={(enabled) => void change({ enabled })} />} />
    {senders.length > 1 && botId && <SettingsRow layout={compact ? "inline" : undefined} label={t`Sent by`}
      control={<OptionSelect aria-label={t`Sent by`} value={botId} disabled={locked}
        options={senders.map((bot) => ({ value: bot.id, label: bot.name }))} onValueChange={(value) => void change({ botId: value })} />} />}
    <SettingsRow layout={compact ? "inline" : undefined} label={t`Time`} description={scheduleHint}
      control={<OptionSelect aria-label={t`Time`} value={String(hour)} disabled={scheduleLocked}
        options={HOURS.map((value) => ({ value: String(value), label: `${value}:00` }))}
        onValueChange={(value) => { const next = HOURS.find((item) => String(item) === value); if (next !== undefined) void change({ hour: next }); }} />} />
    <SettingsRow layout={compact ? "inline" : undefined} label={t`Days`} description={scheduleHint}
      control={<OptionSelect className="rk-schedule-choice" aria-label={t`Days`} value={days} disabled={scheduleLocked}
        options={dayOptions} onValueChange={(value) => { const next = dayOptions.find((item) => item.value === value)?.value; if (next) void change({ days: next }); }} />} />
    {error && <div className="px-4 py-3"><p role="alert" className="text-sm text-destructive">{error}</p></div>}
  </SettingsGroup>;
}
