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

const HOURS = Array.from({ length: MORNING_BRIEF_HOUR_MAX - MORNING_BRIEF_HOUR_MIN + 1 }, (_, index) => MORNING_BRIEF_HOUR_MIN + index);

/**
 * The person's morning brief (specs/proactive-micos, phase 3): one short message on weekday
 * mornings from the Mico they pick, about what needs them. Only this screen turns it on, changes
 * it or moves it to another Mico. Until it exists, the choices stay here and go with turning it on.
 */
export function MorningBriefSettings({ bots }: { bots: Bot[] }) {
  const { t } = useLingui(), client = useSpaceRpc();
  const brief = client.morningBrief;
  const [loaded, setLoaded] = useState<{ client: RpcClient; state: MorningBriefState } | null>(null);
  const [draft, setDraft] = useState<{ botId?: string; hour?: number; days?: MorningBriefDays }>({});
  const [error, setError] = useState(""), [saving, setSaving] = useState(false), lock = useRef(false);
  const state = loaded?.client === client ? loaded.state : null;
  useEffect(() => {
    if (!brief) return;
    let gone = false; setError(""); setDraft({});
    void brief.status().then(
      (next) => { if (!gone) setLoaded({ client, state: next }); },
      () => { if (!gone) setError(t`Could not load the morning brief.`); });
    return () => { gone = true; };
  }, [client]);
  if (!brief || bots.length === 0) return null;
  // The routine exists once the brief was turned on; before that the choices are kept here.
  const exists = state?.botId != null && bots.some((bot) => bot.id === state.botId);
  const botId = (exists ? state!.botId! : draft.botId && bots.some((bot) => bot.id === draft.botId) ? draft.botId : bots[0]!.id);
  const hour = exists ? state!.hour : draft.hour ?? state?.hour ?? MORNING_BRIEF_DEFAULT_HOUR;
  const days = exists ? state!.days : draft.days ?? state?.days ?? "weekdays";
  async function change(patch: Omit<MorningBriefUpdate, "botId"> & { botId?: string }) {
    if (lock.current || !state || !brief) return;
    if (!exists && patch.enabled !== true) { setDraft((current) => ({ ...current, ...patch })); return; }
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
  const timezone = state?.timezone ?? null;
  const dayOptions: { value: MorningBriefDays; label: string }[] = [
    { value: "weekdays", label: t`Monday to Friday` },
    { value: "every_day", label: t`Every day` },
  ];
  return <SettingsGroup title={t`Morning brief`}>
    <div className="space-y-3 px-4 py-3" data-testid="morning-brief-settings">
      <p className="text-sm text-muted-foreground">{t`In the morning one Mico sends you one short message with what needs you and drafts a first step where it can. Nothing is sent to anyone else, and it stays quiet when nothing needs you or nothing changed.`}</p>
      {state && !available && <p role="status" className="text-sm text-muted-foreground">{t`The morning brief is turned off on this server.`}</p>}
      {state?.unreadable && <p role="status" className="text-sm text-muted-foreground">{t`This Mico's saved preferences could not be read, so they are not changed.`}</p>}
      {state && !timezone && <p role="status" className="text-sm">{t`Save your time zone in your profile so the brief arrives in your morning.`}</p>}
      {state?.pausedReason === "inactive" && <p role="status" className="text-sm">{t`Paused: you have not used Mycellios for two weeks. It starts again after your next message.`}</p>}
    </div>
    <SettingsRow label={t`Send a morning brief`}
      description={state ? (timezone ? t`Time zone: ${timezone}` : t`No time zone saved`) : undefined}
      control={<Switch aria-label={t`Send a morning brief`} checked={state?.enabled ?? false}
        disabled={locked || (!state?.enabled && !timezone)} onCheckedChange={(enabled) => void change({ enabled })} />} />
    {bots.length > 1 && <SettingsRow label={t`Sent by`}
      control={<OptionSelect aria-label={t`Sent by`} value={botId} disabled={locked}
        options={bots.map((bot) => ({ value: bot.id, label: bot.name }))} onValueChange={(value) => void change({ botId: value })} />} />}
    <SettingsRow label={t`Time`}
      control={<OptionSelect aria-label={t`Time`} value={String(hour)} disabled={locked}
        options={HOURS.map((value) => ({ value: String(value), label: `${value}:00` }))}
        onValueChange={(value) => { const next = HOURS.find((item) => String(item) === value); if (next !== undefined) void change({ hour: next }); }} />} />
    <SettingsRow label={t`Days`}
      control={<OptionSelect aria-label={t`Days`} value={days} disabled={locked}
        options={dayOptions} onValueChange={(value) => { const next = dayOptions.find((item) => item.value === value)?.value; if (next) void change({ days: next }); }} />} />
    {error && <div className="px-4 py-3"><p role="alert" className="text-sm text-destructive">{error}</p></div>}
  </SettingsGroup>;
}
