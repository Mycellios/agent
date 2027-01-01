import { useEffect, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import {
  OPEN_LOOPS_DEFAULT_HOUR,
  OPEN_LOOPS_HOUR_MAX,
  OPEN_LOOPS_HOUR_MIN,
  type Bot,
  type OpenLoopsState,
} from "@mycellios/contracts";
import { openLoopsMicoAllowed } from "@mycellios/core";
import { Button, OptionSelect, Switch } from "@mycellios/ui-web";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import type { RpcClient } from "../../lib/rpc";
import { morningBriefMissing } from "./MorningBriefSettings";

const HOURS = Array.from({ length: OPEN_LOOPS_HOUR_MAX - OPEN_LOOPS_HOUR_MIN + 1 }, (_, index) => OPEN_LOOPS_HOUR_MIN + index);

/**
 * A Mico's evening check of open loops (specs/proactive-micos, phase 5): once an evening it brings
 * back the questions and tasks it left open that the person did not pick up. On by default for every
 * Mico (made with its first open loop); this screen turns it off or back on, one Mico at a time,
 * changes its hour or runs it now. Each check that finds something is a model turn paid with the
 * owner's Credits; with nothing open it costs nothing.
 */
export function OpenLoopsSettings({
  bots,
  compact,
  disabled,
  onBusyChange,
  onAvailabilityChange,
}: {
  bots: Bot[];
  compact?: boolean;
  disabled?: boolean;
  onBusyChange?: (busy: boolean) => void;
  onAvailabilityChange?: () => void;
}) {
  const { t } = useLingui(), client = useSpaceRpc();
  const loops = client.openLoops;
  const [botId, setBotId] = useState(bots[0]?.id ?? "");
  const selected = bots.some((bot) => bot.id === botId) ? botId : bots[0]?.id ?? "";
  const [loaded, setLoaded] = useState<{ client: RpcClient; botId: string; state: OpenLoopsState } | null>(null);
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false), lock = useRef(false);
  // An older server has no such procedure and answers NOT_FOUND: the section hides itself.
  const [missing, setMissing] = useState<RpcClient | null>(null);
  const state = loaded?.client === client && loaded.botId === selected ? loaded.state : null;
  useEffect(() => {
    if (!loops || !selected) return;
    let gone = false; setError(""); setNotice("");
    void loops.status({ botId: selected }).then(
      (next) => { if (!gone) setLoaded({ client, botId: selected, state: next }); },
      (cause: unknown) => {
        if (gone) return;
        // The client is a callable proxy: store it through an updater, never call it as one.
        if (morningBriefMissing(cause)) setMissing(() => client);
        else setError(t`Could not load the evening check.`);
      });
    return () => { gone = true; };
  }, [client, selected]);
  useEffect(() => {
    onBusyChange?.(saving);
    return () => onBusyChange?.(false);
  }, [saving, onBusyChange]);
  if (!loops || bots.length === 0 || missing === client) return null;
  const bot = bots.find((item) => item.id === selected);
  // The server's own rule (Pi loop, and not a model that lives on the Mico's PC): a check that is off
  // is offered back only where it could run; turning it off stays possible while it is on.
  const onServer = bot ? openLoopsMicoAllowed({ agentEngine: bot.agentEngine, modelProvider: bot.modelProvider }) : false;
  const available = state?.available ?? false;
  const timezone = state?.timezone ?? null;
  async function change(patch: { enabled?: boolean; hour?: number }) {
    if (lock.current || !state || !loops) return;
    lock.current = true; setSaving(true); setError(""); setNotice("");
    try {
      setLoaded({ client, botId: selected, state: await loops.update({ botId: selected, ...patch }) });
      if (patch.enabled !== undefined) onAvailabilityChange?.();
    } catch {
      setError(t`Could not save the evening check. Try again.`);
    } finally { lock.current = false; setSaving(false); }
  }
  async function runNow() {
    if (lock.current || !state || !loops) return;
    lock.current = true; setSaving(true); setError(""); setNotice("");
    try {
      const result = await loops.runNow({ botId: selected });
      setNotice(result.nothing
        ? t`Nothing is open right now, so the check did not run and cost nothing.`
        : t`Check started. If something is still waiting for you, the Mico writes in its chat.`);
    } catch { setError(t`Could not start the check.`); }
    finally { lock.current = false; setSaving(false); }
  }
  // Turning on needs the server's switch, a time zone and a Mico on the server's model; turning off
  // works whenever the check is on. With the server's switch off the status is a fixed off state
  // (available and enabled both false), so nothing here can be changed or run.
  const canSwitch =
    Boolean(state) &&
    !disabled &&
    !saving &&
    !state!.unreadable &&
    (state!.enabled || (available && Boolean(timezone) && onServer));
  // On by default but not made yet (no saved setting, no routine): choosing an hour or Run now makes
  // it, which needs a time zone first.
  const notMadeYet = Boolean(state?.enabled && !state.routineId);
  // The server says it cannot run here (a model on the Mico's PC) or cannot be made yet (no free
  // routine slot, or another routine has its name): choosing an hour or Run now would only be refused.
  const blocked =
    state?.pausedReason === "engine" ||
    state?.pausedReason === "routine_limit" ||
    state?.pausedReason === "name_taken";
  const locked =
    disabled ||
    !state ||
    saving ||
    !available ||
    state.unreadable ||
    !onServer ||
    blocked ||
    (notMadeYet && !timezone);
  const lastCheck = state?.lastCheckAt
    ? new Date(state.lastCheckAt).toLocaleString(undefined, {
        timeZone: timezone ?? undefined,
        dateStyle: "medium",
        timeStyle: "short",
      })
    : null;
  const help = t`In the evening the Mico looks for questions it asked you, tasks it left open and problems you raised that were left unresolved when the conversation moved on, writes them down and sends you one short reminder. It only reads and takes notes; it never acts or writes to anyone else. Each check that finds something is a model turn paid with your Credits; when nothing is open it stays quiet and costs nothing.`;
  return <SettingsGroup title={compact ? undefined : t`Evening check of open loops`}>
    <div className={compact ? "space-y-2 py-2 empty:hidden" : "space-y-3 px-4 py-3"} data-testid="open-loops-settings">
      {!compact && <p className="text-sm text-muted-foreground">{help}</p>}
      {!compact && <p className="text-sm text-muted-foreground">{t`On by default for every Mico. Turn it off here whenever you want.`}</p>}
      {bots.length > 1 && <OptionSelect aria-label={t`Choose a Mico`} value={selected} disabled={saving}
        options={bots.map((item) => ({ value: item.id, label: item.name }))} onValueChange={(value) => setBotId(value)} />}
      {state && !available && <p role="status" className="text-sm text-muted-foreground">{t`The evening check is turned off on this server.`}</p>}
      {state?.unreadable && <p role="status" className="text-sm text-muted-foreground">{t`This Mico's saved preferences could not be read, so they are not changed.`}</p>}
      {state && available && !timezone && <p role="status" className="text-sm">{t`Save your time zone in your profile so the check runs in your evening.`}</p>}
      {state && available && (!onServer || state.pausedReason === "engine") && <p role="status" className="text-sm">{t`The evening check needs a Mico that answers with a model on the server, not with a CLI on a computer.`}</p>}
      {state?.pausedReason === "inactive" && <p role="status" className="text-sm">{t`Paused: you have not used Mycellios for two weeks. It starts again after your next message.`}</p>}
      {state?.pausedReason === "routine_limit" && <p role="status" className="text-sm">{t`Not set up yet: this Mico has reached its limit of active routines. Pause or delete one of its routines to make room for the evening check.`}</p>}
      {state?.pausedReason === "name_taken" && <p role="status" className="text-sm">{t`Not set up yet: another active routine of this Mico is already called "Open loops". Rename, pause or delete it to make room for the evening check.`}</p>}
    </div>
    <SettingsRow label={t`Check open loops in the evening`} layout="inline"
      help={compact ? { label: t`Evening check of open loops`, description: help } : undefined}
      description={compact && state?.available && timezone ? t`Uses Credits only when there is something to review.` : state && available ? (timezone ? t`Time zone: ${timezone}` : t`No time zone saved`) : undefined}
      control={<Switch aria-label={t`Check open loops in the evening`} checked={state?.enabled ?? false}
        disabled={!canSwitch} onCheckedChange={(enabled) => void change({ enabled })} />} />
    {(!compact || state?.enabled) && <SettingsRow label={t`Evening time`} layout="inline"
      description={compact && timezone ? timezone : undefined}
      control={<OptionSelect aria-label={t`Evening time`} value={String(state?.hour ?? OPEN_LOOPS_DEFAULT_HOUR)} disabled={locked}
        options={HOURS.map((value) => ({ value: String(value), label: `${value}:00` }))}
        onValueChange={(value) => { const next = HOURS.find((item) => String(item) === value); if (next !== undefined) void change({ hour: next }); }} />} />}
    <div className={compact ? "space-y-2 py-2 empty:hidden" : "space-y-3 px-4 py-3"}>
      {(!compact || state?.enabled) && <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{lastCheck ? t`Last evening check: ${lastCheck}` : t`Run now does not use up the evening check.`}</p>
        <Button size="sm" variant={compact ? "secondary" : "default"} disabled={disabled || saving || !state?.enabled || (!state.routineId && !timezone) || !available || !onServer || blocked} onClick={() => void runNow()}>{t`Run now`}</Button>
      </div>}
      {notice && <p role="status" className="text-sm text-muted-foreground">{notice}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  </SettingsGroup>;
}
