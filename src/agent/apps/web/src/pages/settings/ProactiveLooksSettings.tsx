import { useEffect, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import { PROACTIVE_FOCUS_MAX_LENGTH, type Bot, type ProactiveFrequency, type ProactiveLookState } from "@mycellios/contracts";
import { Button, Input, OptionSelect, Switch } from "@mycellios/ui-web";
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
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const selected = bots.some((bot) => bot.id === botId) ? botId : bots[0]?.id ?? "";
  const [loaded, setLoaded] = useState<{ client: RpcClient; botId: string; state: ProactiveLookState } | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false), lock = useRef(false);
  // An unsaved edit of the focus; null while the saved text is shown.
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const state = loaded?.client === client && loaded.botId === selected ? loaded.state : null;
  useEffect(() => {
    if (!proactive || !selected) return;
    let gone = false; setError(""); setNotice(""); setFocusDraft(null);
    void proactive.status({ botId: selected }).then(
      (next) => { if (!gone) setLoaded({ client, botId: selected, state: next }); },
      () => { if (!gone) setError(t`Could not load the proactive look.`); });
    return () => { gone = true; };
  }, [client, selected]);
  if (!proactive || bots.length === 0) return null;
  async function change(patch: { enabled?: boolean; every?: ProactiveFrequency; focus?: string }) {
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
    <SettingsRow label={t`Look on its own`}
      description={state ? t`${looksToday} of ${dailyLimit} looks used in the last 24 hours. Run now does not count.` : undefined}
      control={<Switch aria-label={t`Look on its own`} checked={state?.enabled ?? false} disabled={!state || saving || !available || state.unreadable}
        onCheckedChange={(enabled) => void change({ enabled })} />} />
    <SettingsRow label={t`How often`}
      control={<OptionSelect aria-label={t`How often`} value={state?.every ?? "daily"} disabled={!state || saving || !available || state.unreadable}
        options={frequencies} onValueChange={(value) => { const every = frequencies.find((item) => item.value === value)?.value; if (every) void change({ every }); }} />} />
    <div className="space-y-3 px-4 py-3">
      <Input aria-label={t`What to watch (optional)`} placeholder={t`My inbox, customers waiting for a reply`} value={focus}
        maxLength={PROACTIVE_FOCUS_MAX_LENGTH} disabled={!state || saving || !available || state.unreadable}
        onChange={(event) => setFocusDraft(event.target.value)} />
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
