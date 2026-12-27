import { useLingui } from "@lingui/react/macro";
import type {
  AssistanceOffer,
  AssistanceUpdate,
  AssistanceView,
  FollowUpSettings,
} from "@mycellios/contracts";
import { Button, Input, OptionSelect, Switch, Textarea } from "@mycellios/ui-web";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@mycellios/ui-web/components/ui/tabs";
import { useEffect, useRef, useState } from "react";
import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { useSpaceRpc } from "../../lib/space-rpc";
import { settingsMatch } from "./navigation";

type Change = AssistanceUpdate["change"];
type Save = (change: Change) => void;
const amount = (n: number) => String(n / 1000000);
function Budget({ view, save, busy }: { view: AssistanceView; save: Save; busy: boolean }) {
  const { t } = useLingui();
  const { controls, budget, spent, held, used } = view;
  const [limit, setLimit] = useState(controls.limit === null ? "" : amount(controls.limit));
  const [reserve, setReserve] = useState(amount(controls.reserve));
  const valid = (v: string) => /^\d+(?:[.,]\d{1,6})?$/.test(v) && micros(v) <= 100000;
  const micros = (v: string) => Math.round(Number(v.replace(",", ".")) * 1000000);
  const validInput = (!limit || valid(limit)) && valid(reserve);
  return (
    <SettingsGroup title={t`Daily spending`}>
      <SettingsRow
        label={t`Follow-up limit in Credits`}
        description={t`Leave blank to use the shared automatic memory budget. Zero allows local rules only.`}
        control={
          <Input
            className="w-28"
            inputMode="decimal"
            aria-label={t`Follow-up limit in Credits`}
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        }
      />
      <SettingsRow
        label={t`Keep for memory reviews`}
        description={t`Credits to leave untouched in the shared budget.`}
        control={
          <Input
            className="w-28"
            inputMode="decimal"
            aria-label={t`Keep for memory reviews`}
            value={reserve}
            onChange={(e) => setReserve(e.target.value)}
          />
        }
      />
      <div className="space-y-2 px-4 py-3 text-sm">
        <p>{t`Follow-ups today: ${amount(spent)} Credits spent, ${amount(held)} reserved.`}</p>
        <p>{t`Shared daily budget: ${amount(used)} of ${amount(budget)} Credits reserved. Resets at 00:00 UTC.`}</p>
        {!validInput ? (
          <p role="alert">{t`Enter 0 to 0.1 Credits with up to six decimal places.`}</p>
        ) : micros(reserve) + used >= budget || (limit !== "" && micros(limit) <= spent + held) ? (
          <p>{t`Only local rules can run with this budget.`}</p>
        ) : null}
        <Button
          size="sm"
          disabled={busy || !validInput}
          onClick={() =>
            save({
              kind: "controls",
              controls: {
                ...controls,
                limit: limit ? micros(limit) : null,
                reserve: micros(reserve),
              },
              mailboxVersion: view.mailboxes.find((b) => b.id === controls.mailboxId)?.version ?? null,
            })
          }
        >{t`Save budget`}</Button>
      </div>
    </SettingsGroup>
  );
}
function Offer({
  item,
  save,
  busy,
  zone,
}: {
  item: AssistanceOffer;
  save: Save;
  busy: boolean;
  zone: string;
}) {
  const { t } = useLingui();
  const [draft, setDraft] = useState(item.draft);
  const [message, setMessage] = useState("");
  const date = (x: string | number) => new Date(x).toLocaleString(undefined, { timeZone: zone });
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setMessage(t`Copied`);
    } catch {
      setMessage(t`Select the draft and copy it manually.`);
    }
  }
  return (
    <article className="min-w-0 space-y-3 rounded-xl border border-border p-4 text-sm">
      {item.generated && <p>{t`AI draft · Private`}</p>}
      <h3 className="break-words font-medium">{item.title}</h3>
      {(item.due || item.notBefore) && (
        <p>
          {date(item.due ?? item.notBefore!)} · {zone}
        </p>
      )}
      {item.laterUntil && <p>{t`Snoozed until ${date(item.laterUntil)}`}</p>}
      <details>
        <summary className="cursor-pointer">
          {t`Sources`} ({item.sources.length})
        </summary>
        {item.sources.map((s) => (
          <blockquote key={s.id} className="my-2 break-words border-l pl-3 text-muted-foreground">
            {s.id.startsWith("mail:") ? t`Mail` : t`Private chat`} · {date(s.at)}
            <p>{s.quote}</p>
          </blockquote>
        ))}
      </details>
      <Textarea
        aria-label={t`Private draft`}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setMessage("");
        }}
      />
      <p className="text-xs text-muted-foreground">{t`Edits stay here until you leave. Nothing is sent.`}</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={!draft.trim()} onClick={() => void copy()}>{t`Copy draft`}</Button>
        {(
          [
            ["later", t`Later · 2 hours`],
            ["useful", item.useful ? t`Marked useful` : t`Useful`],
            ["dismiss", t`Dismiss`],
            ["stop", t`Stop this type`],
          ] as const
        ).map(([action, label]) => (
          <Button
            key={action}
            size="sm"
            variant="ghost"
            disabled={
              busy || (action === "useful" && item.useful) || (action === "later" && !!item.laterUntil)
            }
            onClick={() => save({ kind: "rate", id: item.id, action })}
          >
            {label}
          </Button>
        ))}
      </div>
      <span role="status">{message}</span>
    </article>
  );
}
export function ProactivitySettings({
  openList = false,
  onLeaveList,
  searchTarget,
  onBusyChange,
}: {
  searchTarget?: string;
  onBusyChange?: (busy: boolean) => void;
  openList?: boolean;
  onLeaveList?: () => void;
}) {
  const { t } = useLingui();
  const client = useSpaceRpc();
  const [tab, setTab] = useState(openList ? "list" : "topics");
  useEffect(() => {
    if (openList) {
      setTab("list");
      return;
    }
    if (!searchTarget) return;
    const targets = [
      ["sources", [t`Sources`, t`Read replies and approvals in Gmail`, t`GitHub checks`, t`Private AI drafts`, "gmail github drafts mailbox composio fuentes buzón borradores"]],
      ["alerts", [t`Alerts`, t`Private alerts`, t`Send me suggestions`, t`Time zone`, "timing alerts suggestions horario avisos alertas sugerencias zona horaria"]],
      ["list", [t`Follow-ups`, t`Private follow-ups`, "history historial"]],
    ] as const;
    const match = targets.find(([, labels]) => settingsMatch({ label: labels.join(" ") }, searchTarget));
    setTab(match?.[0] ?? "topics");
  }, [openList, searchTarget]);
  const [loaded, setLoaded] = useState<{
    client: typeof client;
    view: AssistanceView;
  } | null>(null);
  const [account, setAccount] = useState("");
  const [queued, setQueued] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  async function refresh(change?: Change) {
    const current = ++request.current;
    setBusy(true);
    setError("");
    try {
      const view =
        change && loaded?.client === client
          ? await client.preferences.updateAssistance({
              revision: loaded.view.revision,
              change,
            })
          : await client.preferences.assistance();
      if (current === request.current) {
        setLoaded({ client, view });
        setQueued(change?.kind === "check");
      }
    } catch {
      if (current === request.current) {
        setError(t`Could not refresh proactivity. Reload to see the latest settings.`);
        setLoaded(null);
      }
    } finally {
      if (current === request.current) setBusy(false);
    }
  }
  useEffect(() => {
    void refresh();
    return () => {
      request.current++;
    };
  }, [client]);
  const view = loaded?.client === client ? loaded.view : null;
  const saving = busy && view !== null;
  useEffect(() => { onBusyChange?.(saving); }, [onBusyChange, saving]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  const noticeId = view?.noticeId;
  useEffect(() => {
    if (tab !== "list" || !noticeId) return;
    window.dispatchEvent(new CustomEvent("mycellios:follow-up-read", { detail: noticeId }));
    void client.preferences.followUpNotice({ action: "read", id: noticeId }).catch(() => undefined);
  }, [tab, noticeId, client]);
  if (error)
    return (
      <div role="alert">
        {error} <Button size="sm" onClick={() => void refresh()}>{t`Reload`}</Button>
      </div>
    );
  if (!view) return <LoadingSkeleton layout="settings" />;
  const { settings, controls, primaryId, mailboxes, bots } = view;
  const activeWatches = view.watches?.filter((w) => !w.stopped && !w.closed && w.until > Date.now()).length ?? 0;
  const primary = bots.find((b) => b.id === primaryId);
  const save: Save = (change) => void refresh(change);
  function topics(patch: Partial<FollowUpSettings>) {
    save({
      kind: "topics",
      settings: { ...settings, ...patch },
    });
  }
  function control(patch: Partial<AssistanceView["controls"]>) {
    const next = { ...controls, ...patch };
    save({
      kind: "controls",
      controls: next,
      mailboxVersion: mailboxes.find((m) => m.id === next.mailboxId)?.version ?? null,
    });
  }
  const labels = {
    commitment: t`Deadlines`,
    waiting: t`Replies`,
    goal: t`Next steps`,
    idea: t`Ideas to revisit`,
    conflict: t`Schedule conflicts`,
    unblocked: t`Approvals`,
  };
  const actions = {
    sent: t`Alert sent`,
    answered: t`Answered`,
    declined: t`Dismissed`,
    stop: t`Stopped`,
    later: t`Snoozed`,
    useful: t`Useful`,
    dismiss: t`Dismissed`,
  };
  const zones = Array.from(new Set([view.zone, "UTC", ...(Intl.supportedValuesOf?.("timeZone") ?? [])]));
  return (
    <div className="min-w-0 space-y-5" data-testid="proactivity-settings">
      <SettingsGroup>
        <SettingsRow
          label={t`Follow up across all Micos`}
          description={t`Pause reviews and alerts across your account. A primary Mico limits this Space to its own private chats.`}
          control={
            <Switch
              aria-label={t`Follow up across all Micos`}
              disabled={busy}
              checked={settings.enabled}
              onCheckedChange={(enabled) => topics({ enabled })}
            />
          }
        />
      </SettingsGroup>
      {(!settings.enabled || !view.available) && (
        <p role="status" className="text-sm text-muted-foreground">
          {!settings.enabled
            ? t`Proactivity is paused.`
            : t`Checks are paused. Review automatic memory, Mico permissions and server availability.`}
        </p>
      )}
      <Tabs
        className="@container min-w-0 gap-5"
        value={tab}
        onValueChange={(key) => {
          if (typeof key !== "string") return;
          setTab(key);
          if (openList && key !== "list") onLeaveList?.();
        }}
      >
        <TabsList aria-label={t`Proactivity`} className="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto @min-[560px]:grid-cols-4">
          {([
            ["topics", t`Topics`],
            ["list", t`Follow-ups`],
            ["alerts", t`Alerts`],
            ["sources", t`Sources`],
          ] as const).map(([key, label]) => (
            <TabsTrigger key={key} value={key} className="min-h-11 min-w-0 whitespace-normal wrap-anywhere">
              {label}
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent keepMounted value="topics" className="min-w-0 space-y-5">
          <SettingsGroup title={t`Topics`}>
            {(["commitment", "waiting", "goal", "idea"] as const).map((key) => (
              <SettingsRow
                key={key}
                label={labels[key]}
                control={
                  <Switch
                    aria-label={labels[key]}
                    disabled={busy}
                    checked={settings[key]}
                    onCheckedChange={(value) => topics({ [key]: value })}
                  />
                }
              />
            ))}
          </SettingsGroup>
          <SettingsGroup title={t`Primary Mico`}>
            <SettingsRow
              label={t`Mico for this Space`}
              description={t`Switching clears feedback and mailbox access. Suggestions start in Follow-ups only. Without a primary Mico, regular deadline reminders continue.`}
              control={
                <OptionSelect
                  aria-label={t`Primary Mico`}
                  disabled={busy}
                  value={primary?.id ?? ""}
                  options={[
                    { value: "", label: t`None` },
                    ...bots.map((b) => ({
                      value: b.id,
                      label: `${b.name} · ${b.model}`,
                    })),
                  ]}
                  onValueChange={(id) =>
                    save({
                      kind: "select",
                      botId: id || null,
                      version: bots.find((b) => b.id === id)?.version ?? null,
                    })
                  }
                />
              }
            />
            {view.confirm && (
              <div className="space-y-2 p-4">
                <p>{t`Your Mico or model changed. Confirm your selection to resume.`}</p>
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    save({
                      kind: "select",
                      botId: primary?.id ?? null,
                      version: primary?.version ?? null,
                    })
                  }
                >
                  {primary ? t`Confirm Mico` : t`Clear selection`}
                </Button>
              </div>
            )}
          </SettingsGroup>
          {primary && !view.confirm && (
            <Budget
              key={JSON.stringify([primaryId, controls.limit, controls.reserve])}
              view={view}
              save={save}
              busy={busy}
            />
          )}
          <p className="text-sm text-muted-foreground">{t`After a minute of inactivity, up to 12 main chat reviews per day share the automatic memory budget. Local checks compare recent private plans without additional model calls.`}</p>
        </TabsContent>
        <TabsContent keepMounted value="list" className="min-w-0 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p>{t`Private follow-ups`}</p>
            {view.canCheck && (
              <Button
                size="sm"
                disabled={busy}
                onClick={() => save({ kind: "check" })}
              >{t`Check now`}</Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void refresh()}
            >{t`Refresh`}</Button>
          </div>
          {queued && <p role="status">{t`Check queued. Refresh to see the result.`}</p>}
          {view.githubId && (
            <details>
              <summary>
                {t`Watched pull requests`} ·{" "}
                {activeWatches}/5
              </summary>
              {!view.watches?.length && (
                <p>{t`Share a GitHub pull request link in your private chat to start watching.`}</p>
              )}
              {view.watches?.map((w) => {
                const active = !w.stopped && w.until > Date.now();
                return (
                  <SettingsRow
                    key={w.id}
                    label={w.id}
                    description={
                      w.closed
                        ? t`Closed`
                        : !active
                          ? t`Stopped`
                          : w.error
                            ? t`Check repository access and reconnect GitHub.`
                            : w.next
                              ? t`Next check · ${new Date(w.next).toLocaleString()}`
                              : t`Pending`
                    }
                    control={
                      !w.closed && (
                        <Button
                          size="sm"
                          disabled={busy || (!active && activeWatches >= 5)}
                          onClick={() => save({ kind: "watch", id: w.id, enabled: !active })}
                        >
                          {active ? t`Stop watching` : t`Watch again for seven days`}
                        </Button>
                      )
                    }
                  />
                );
              })}
            </details>
          )}
          {!view.offers.length && (
            <p className="text-sm text-muted-foreground">
              {primary
                ? t`No follow-ups right now.`
                : t`Choose a primary Mico in Topics to see private suggestions.`}
            </p>
          )}
          {view.offers.map((item) => (
            <Offer key={`${item.id}:${!!item.generated}`} item={item} save={save} busy={busy} zone={view.zone} />
          ))}
          {view.history.length > 0 && (
            <SettingsGroup title={t`History · 14 days`}>
              {view.history
                .slice()
                .reverse()
                .map((r, i) => (
                  <SettingsRow
                    key={i}
                    label={labels[r.kind]}
                    description={new Date(r.at).toLocaleString(undefined, {
                      timeZone: view.zone,
                    })}
                    control={actions[r.action]}
                  />
                ))}
              <Button
                variant="ghost"
                disabled={busy}
                onClick={() => save({ kind: "reset" })}
              >{t`Reset feedback and stopped types`}</Button>
            </SettingsGroup>
          )}
        </TabsContent>
        <TabsContent value="alerts" className="min-w-0 space-y-5">
        <SettingsGroup title={t`Private alerts`}>
          {primary && !view.confirm && (
            <>
              <SettingsRow
                label={t`Send me suggestions`}
                description={
                  !view.notify
                    ? t`Notifications are paused for this Mico.`
                    : controls.contact
                      ? t`Messages go to your private main chat.`
                      : t`Follow-ups only`
                }
                control={
                  <Switch
                    aria-label={t`Send me suggestions`}
                    disabled={busy}
                    checked={controls.contact}
                    onCheckedChange={(contact) => control({ contact })}
                  />
                }
              />
              <SettingsRow
                label={t`Timing`}
                description={t`Urgent conflicts can arrive sooner. Feedback and unanswered suggestions adjust the wait.`}
                control={
                  <OptionSelect
                    aria-label={t`Timing`}
                    disabled={busy}
                    value={controls.pace}
                    options={[
                      { value: "quiet", label: t`Quiet · 60 min` },
                      { value: "normal", label: t`Normal · 30 min` },
                      { value: "active", label: t`Active · 15 min` },
                    ]}
                    onValueChange={(pace) => control({ pace: pace as typeof controls.pace })}
                  />
                }
              />
            </>
          )}
          {(
            [
              ["startHour", t`Alerts from`],
              ["endHour", t`Alerts until`],
            ] as const
          ).map(([key, label]) => (
            <SettingsRow
              key={key}
              label={label}
              control={
                <OptionSelect
                  aria-label={label}
                  disabled={busy}
                  value={String(settings[key])}
                  options={Array.from({ length: 25 }, (_, i) => i)
                    .filter((i) => (key === "startHour" ? i < settings.endHour : i > settings.startHour))
                    .map((i) => ({
                      value: String(i),
                      label: `${String(i).padStart(2, "0")}:00`,
                    }))}
                  onValueChange={(v) => topics({ [key]: Number(v) })}
                />
              }
            />
          ))}
          <SettingsRow
            label={t`Time zone`}
            control={
              <OptionSelect
                aria-label={t`Time zone`}
                disabled={busy || !primary || view.confirm}
                value={view.zone}
                options={zones.map((zone) => ({ value: zone, label: zone }))}
                onValueChange={(zone) => save({ kind: "topics", settings, zone })}
              />
            }
          />
        </SettingsGroup>
        </TabsContent>
        <TabsContent value="sources" className="min-w-0 space-y-5">
        <SettingsGroup title={t`Sources`}>
          <SettingsRow
            label={t`Private chats`}
            description={t`Only your own messages with the primary Mico. Shared and external chats are excluded.`}
            control={primary?.name ?? t`No primary Mico`}
          />
          <SettingsRow
            label={t`Read replies and approvals in Gmail`}
            description={t`Enable a proactive look for this Mico and connect Gmail first. Selecting a mailbox allows read-only checks of matching threads and Sent. Nothing is sent.`}
            control={
              <OptionSelect
                aria-label={t`Read replies and approvals in Gmail`}
                disabled={busy || !primary || view.confirm}
                value={controls.mailboxId ?? ""}
                options={[
                  { value: "", label: t`Off` },
                  ...mailboxes
                    .filter((b) => !b.personal || b.id === controls.mailboxId)
                    .map((b) => ({ value: b.id, label: b.name })),
                ]}
                onValueChange={(id) => control({ mailboxId: id || null })}
              />
            }
          />
          <SettingsRow
            label={t`Mailbox status`}
            description={view.checkedAt ? new Date(view.checkedAt).toLocaleString() : undefined}
            control={
              {
                off: t`Off`,
                pending: t`Waiting for a matching plan`,
                checked: t`Checked`,
                unavailable: t`Check Replies, the proactive look and Gmail access.`,
              }[view.mailStatus]
            }
          />
          {primary && !view.confirm && (
            <>
              <SettingsRow
                label={t`Private AI drafts`}
                description={t`Use your Mico’s model during budgeted reviews of new private chat messages. Mail stays out of the model. No extra requests.`}
                control={
                  <Switch
                    aria-label={t`Private AI drafts`}
                    disabled={busy || (!view.drafts && controls.limit === 0)}
                    checked={!!view.drafts}
                    onCheckedChange={(enabled) => save({ kind: "drafts", enabled })}
                  />
                }
              />
              <SettingsRow
                label={t`GitHub checks`}
                description={t`Enable Replies and a proactive look. Watch up to five private chat links hourly for seven days. Read only.`}
                control={
                  <OptionSelect
                    aria-label={t`GitHub checks`}
                    disabled={busy || (!settings.waiting && !view.githubId)}
                    options={[
                      { value: "", label: t`Off` },
                      ...(view.githubAccounts ?? [])
                        .filter((a) => !a.personal || a.id === view.githubId)
                        .map((a) => ({ value: a.id, label: a.name })),
                    ]}
                    value={view.githubId ?? ""}
                    onValueChange={(id) =>
                      save({
                        kind: "github",
                        id: id || null,
                        version: view.githubAccounts?.find((a) => a.id === id)?.version ?? null,
                      })
                    }
                  />
                }
              />
              {view.githubId && (
                <SettingsRow
                  label={
                    view.githubAvailable
                      ? t`GitHub connected`
                      : t`Check Replies, the proactive look and GitHub access.`
                  }
                  control={
                    <Button
                      disabled={busy}
                      onClick={() => save({ kind: "github", id: null, version: null })}
                    >{t`Disconnect GitHub checks`}</Button>
                  }
                />
              )}
              {[...mailboxes, ...(view.githubAccounts ?? [])].some((a) => a.personal) && (
                <>
                  <SettingsRow
                    label={t`Personal Composio`}
                    description={t`Enter the connected account ID from Composio for the app you want to check. Only the assigned account is used.`}
                    control={
                      <Input
                        aria-label={t`Connected account ID`}
                        placeholder="ca_…"
                        value={account}
                        onChange={(e) => setAccount(e.target.value.trim())}
                      />
                    }
                  />
                  {[...mailboxes, ...(view.githubAccounts ?? [])]
                    .filter((a) => a.personal)
                    .map((a) => (
                      <Button
                        key={a.id}
                        disabled={busy || !settings.waiting || !/^ca_[\w-]{1,120}$/.test(account)}
                        onClick={() => {
                          save({
                            kind: mailboxes.includes(a) ? "personalMail" : "github",
                            account,
                            id: a.id,
                            version: a.version,
                          });
                          setAccount("");
                        }}
                      >
                        {mailboxes.includes(a) ? t`Use Gmail` : t`Use GitHub`} · {a.name}
                      </Button>
                    ))}
                </>
              )}
              {controls.mailboxId && (
                <>
                  <SettingsRow
                    label={t`Find messages I owe a reply to`}
                    description={t`Check recent inbox messages and Sent. Only the subject appears in your private suggestions.`}
                    control={
                      <Switch
                        aria-label={t`Find messages I owe a reply to`}
                        checked={!!view.inbox}
                        disabled={busy || (!view.inbox && view.mailStatus === "unavailable")}
                        onCheckedChange={(enabled) => save({ kind: "inbox", enabled })}
                      />
                    }
                  />
                  <SettingsRow
                    label={t`Instant mailbox signal`}
                    description={t`Configure your provider to POST an empty body to /api/v1/bots/inbox-signal with Authorization: Bearer <key> and a unique Idempotency-Key header. The key appears once. Active waits also check every two minutes.`}
                    control={
                      <Button
                        disabled={busy || view.mailStatus === "unavailable"}
                        onClick={() => save({ kind: "signal", enabled: true })}
                      >
                        {view.signalEnabled ? t`Rotate key` : t`Create key`}
                      </Button>
                    }
                  />
                  {view.signalKey && (
                    <Input
                      aria-label={t`Signal key`}
                      readOnly
                      value={view.signalKey}
                      onFocus={(e) => e.target.select()}
                    />
                  )}
                  {view.signalEnabled && (
                    <Button
                      disabled={busy}
                      onClick={() => save({ kind: "signal", enabled: false })}
                    >{t`Disable instant signal`}</Button>
                  )}
                </>
              )}
            </>
          )}
          {controls.mailboxId && (
            <Button
              variant="ghost"
              disabled={busy || view.confirm}
              onClick={() => control({ mailboxId: null })}
            >{t`Remove mailbox`}</Button>
          )}
        </SettingsGroup>
        </TabsContent>
      </Tabs>
    </div>
  );
}
