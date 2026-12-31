import { followUpOrigins, resumeFollowUpSync, syncAlertProfile } from "../../lib/follow-up-origins";
import { Fragment, useEffect, useRef, useState } from "react";
import { useLingui } from "@lingui/react/macro";
import type {
  AssistanceOffer,
  Bot,
  AssistanceUpdate,
  AssistanceView,
  FollowUpSettings,
} from "@mycellios/contracts";
import { globalPlanHistory, globalFollowUps, nextFollowUpChange, rateAtOrigin, type GlobalOffer, type FollowUpOrigin, toggleFollowUp } from "@mycellios/contracts";
import { Button, Disclosure, OptionSelect, Switch, Textarea } from "@mycellios/ui-web";
import { MicoChecks } from "./MicoChecks";
import { PrimarySources } from "./PrimarySources";
import { morningBriefMissing } from "./MorningBriefSettings";
import { settingsMatch, type ProactivityDestination } from "./navigation";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { LoadingSkeleton } from "../../components/LoadingSkeleton";
import { useSpaceRpc } from "../../lib/space-rpc";

type Change = AssistanceUpdate["change"];
type Save = (change: Change) => void;

function Offer({
  item,
  save,
  busy,
  zone,
  canPin,
}: {
  item: AssistanceOffer;
  save: Save;
  busy: boolean;
  zone: string;
  canPin?: boolean;
}) {
  const { t } = useLingui();
  const change = item.planChange;
  const [draft, setDraft] = useState(item.draft);
  const [message, setMessage] = useState("");
  const date = (x: string | number) =>
    new Date(x).toLocaleString(undefined, {
      timeZone: zone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  async function copy() {
    try {
      await navigator.clipboard.writeText(draft);
      setMessage(t`Copied`);
    } catch {
      setMessage(t`Select the draft and copy it manually.`);
    }
  }
  return (
    <Disclosure
      collapsibleInSettings
      className="min-w-0 text-sm"
      summaryClassName="min-h-12 w-full justify-between gap-3 py-3 [&>svg]:shrink-0"
      contentClassName="space-y-3 pb-4"
      summary={
        <span className="flex min-w-0 grow flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <span className="min-w-0 break-words text-start font-medium [overflow-wrap:anywhere]">
            {item.title}
          </span>
          {(item.laterUntil || item.due || item.notBefore) && (
            <span className="text-xs text-muted-foreground">
              {item.laterUntil
                ? t`Snoozed until ${date(item.laterUntil)}`
                : date(item.due ?? item.notBefore!)}
            </span>
          )}
        </span>
      }
    >
      {change && (
        <div className="space-y-1 [overflow-wrap:anywhere]">
          <p><span className="text-muted-foreground">{t`Before`} · </span>{change.before}</p>
          <p><span className="text-muted-foreground">{t`After`} · </span>{change.after}</p>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => save({ kind: "restore", id: change.id, version: change.version })}
          >{t`Undo`}</Button>
        </div>
      )}
      {item.generated && <p>{t`AI draft · Private`}</p>}
      <Disclosure
        collapsibleInSettings
        summaryClassName="min-h-10 text-muted-foreground"
        summary={
          <span>
            {t`Sources`} ({item.sources.length})
          </span>
        }
      >
        {item.sources.map((s) => (
          <blockquote key={s.id} className="my-2 break-words border-l pl-3 text-muted-foreground">
            {s.id.startsWith("calendar:") ? t`Calendar` : s.id.startsWith("mail:") ? t`Mail` : t`Private chat`} · {date(s.at)}
            <p>{s.quote}</p>
          </blockquote>
        ))}
      </Disclosure>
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
        <Button
          size="sm"
          disabled={!draft.trim()}
          onClick={() => void copy()}
        >{t`Copy draft`}</Button>
        {canPin && (
          <Button
            size="sm"
            variant="ghost"
            aria-pressed={!!item.pinned}
            disabled={busy}
            onClick={() => save({ kind: "pin", id: item.id, enabled: !item.pinned })}
          >{item.pinned ? t`Unpin` : t`Pin`}</Button>
        )}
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
              busy ||
              (action === "useful" && item.useful) ||
              (action === "later" && !!item.laterUntil)
            }
            onClick={() => save({ kind: "rate", id: item.id, action })}
          >
            {label}
          </Button>
        ))}
      </div>
      <span role="status">{message}</span>
    </Disclosure>
  );
}

type Section = "connections" | "alerts" | "list";
const summaryClass = "min-h-12 w-full justify-between text-sm font-medium";
const detailClass = "pb-2 text-sm";
const hour = (value: number) => String(value).padStart(2, "0") + ":00";

export function ProactivitySettings({
  bots: spaceBots = [],
  openList = false,
  searchTarget,
  onLeaveList,
  onOpenWorkspace,
  onBusyChange,
}: {
  bots?: Bot[];
  openList?: boolean;
  searchTarget?: string;
  onLeaveList?: () => void;
  onOpenWorkspace?: (id: string, target: ProactivityDestination) => void;
  onBusyChange?: (busy: boolean) => void;
}) {
  const { t } = useLingui();
  const client = useSpaceRpc();
  const [section, setSection] = useState<Section | null>(openList ? "list" : null);
  const [chosen, setChosen] = useState("");
  const [listClient, setListClient] = useState<typeof client | null>(null);

  const [loaded, setLoaded] = useState<{
    client: typeof client;
    view: AssistanceView;
  } | null>(null);
  const [legacy, setLegacy] = useState<{ client: typeof client; ids: Set<string> } | null>(null);
  const [error, setError] = useState("");
  const [fetching, setBusy] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [stale, setStale] = useState(false);
  const busy = fetching || updating || stale;
  useEffect(() => {
    onBusyChange?.(fetching || updating);
    return () => onBusyChange?.(false);
  }, [fetching, updating, onBusyChange]);
  const [sources, setSources] = useState<{ view: AssistanceView; others: FollowUpOrigin[] }>();
  const request = useRef(0);
  const pendingProfile = useRef<string | null>(null);
  function finishProfile(userId: string) {
    // Closing Settings cancels list discovery. A confirmed edit must still
    // reach the other signed-in servers, without keeping their lists open.
    void resumeFollowUpSync(client, userId, AbortSignal.timeout(8000)).catch(() => undefined);
  }
  async function refresh(change?: Change, origin?: FollowUpOrigin) {
    const current = ++request.current;
    setBusy(true);
    setError("");
    try {
      if (origin && change) await rateAtOrigin(origin, change);
      const view =
        !origin && change && loaded?.client === client
          ? await client.preferences.updateAssistance({
              revision: loaded.view.revision,
              change,
            })
          : await client.preferences.assistance();
      if (!origin && view.profileUserId && (change?.kind === "topics" || change?.kind === "alerts")) {
        if (current === request.current) pendingProfile.current = view.profileUserId;
        else finishProfile(view.profileUserId);
      }
      if (current === request.current) {
        setLoaded({ client, view });
        setStale(false);
      }
    } catch (cause) {
      // Servers from before private follow-ups can still manage existing
      // schedules. Only use their owner-scoped Mico list on NOT_FOUND.
      if (!change && !loaded && current === request.current && morningBriefMissing(cause)) {
        const micos = await client.preferences.micos().catch(() => null);
        if (micos && current === request.current) {
          setLegacy({ client, ids: new Set(micos.bots.map((item) => item.id)) });
          return;
        }
      }
      if (current === request.current) {
        setStale(true);
        setError(
          change?.kind === "activeAccount"
            ? t`Could not verify a single active account. Check the connection and reload.`
            : t`Could not refresh proactivity. Reload to see the latest settings.`,
        );
      }
    } finally {
      if (current === request.current) setBusy(false);
    }
  }
  useEffect(() => {
    setSection(openList ? "list" : null);
    setChosen("");
    setListClient(null);
    setLegacy(null);
    void refresh();
    return () => {
      request.current++;
      if (pendingProfile.current) finishProfile(pendingProfile.current);
      pendingProfile.current = null;
    };
  }, [client]);
  useEffect(() => {
    if (openList) {
      setSection("list");
      return;
    }
    if (!searchTarget) return;
    const targets = [
      ["connections", [t`Connections`, t`Sources`, "accounts apps gmail outlook calendar github drafts mailbox composio jarvis jmail jchat conexiones cuentas calendario correo fuentes buzón borradores"]],
      ["alerts", [t`Alerts`, t`Send me suggestions`, t`Time zone`, "timing alerts suggestions horario avisos alertas sugerencias zona horaria"]],
      ["list", [t`Pending items`, t`Private follow-ups`, "history historial pendientes seguimientos"]],
    ] as const;
    const match = targets.find(([, labels]) => settingsMatch({ label: labels.join(" ") }, searchTarget));
    setSection(match?.[0] ?? null);
  }, [client, openList, searchTarget]);
  const view = loaded?.client === client ? loaded.view : null;
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (!view) return;
    const now = Date.now();
    const next = nextFollowUpChange(view, sources?.view === view ? sources.others : [], now);
    if (!next) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(2_147_483_647, next - now));
    return () => clearTimeout(timer);
  }, [view, sources, clock]);
  useEffect(() => {
    if (!view || busy) return;
    let refreshing = false;
    const resume = () => {
      if (!refreshing && document.visibilityState === "visible") {
        refreshing = true;
        void refresh();
      }
    };
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("focus", resume);
    window.addEventListener("mycellios:follow-up-profile", resume);
    return () => {
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("focus", resume);
      window.removeEventListener("mycellios:follow-up-profile", resume);
    };
  }, [view, busy, client]);
  useEffect(() => {
    if (!view) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const current = request.current;
    const active = () => !controller.signal.aborted && current === request.current;
    void followUpOrigins(client, controller.signal, view.profileUserId).then(async others => {
      if (!active()) return;
      const fresh = await syncAlertProfile(view, others, controller.signal, client);
      if (!active()) return;
      pendingProfile.current = null;
      if (fresh) {
        setLoaded(previous => previous?.client === client && previous.view === view ? { client, view: fresh } : previous);
      } else setSources({ view, others });
    }).catch(() => undefined);
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [view, client]);
  const noticeId = view?.noticeId;
  const listVisible = section === "list" && !!view && !stale;
  useEffect(() => {
    if (!listVisible) return;
    setListClient(client);
    if (!noticeId) return;
    window.dispatchEvent(new CustomEvent("mycellios:follow-up-read", { detail: noticeId }));
    void client.preferences.followUpNotice({ action: "read", id: noticeId }).catch(() => undefined);
  }, [listVisible, noticeId, client]);
  const failure = error && (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-sm">
      {error}{" "}
      <Button size="sm" disabled={fetching} onClick={() => void refresh()}>{t`Reload`}</Button>
    </div>
  );
  if (!view && legacy?.client === client) {
    const bots = spaceBots.filter((bot) => legacy.ids.has(bot.id));
    return (
      <div className="rk-proactivity">
        <MicoChecks
          bots={bots}
          chosen={chosen}
          onChoose={setChosen}
          disabled={busy}
          onOpenWorkspace={onOpenWorkspace}
          onBusyChange={setUpdating}
          onRefresh={() => void refresh()}
        />
      </div>
    );
  }
  if (!view) return failure || <LoadingSkeleton layout="settings" />;
  const { settings, controls, primaryId, mailboxes, bots } = view;
  const activeWatches =
    view.watches?.filter((w) => !w.stopped && !w.closed && w.until > Date.now()).length ?? 0;
  const primary = bots.find((b) => b.id === primaryId);
  const save: Save = (change) => {
    if (!busy) void refresh(change);
  };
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
  const owned = spaceBots.filter((bot) => bots.some((item) => item.id === bot.id));
  const time = (value: string | number) =>
    new Date(value).toLocaleString(undefined, {
      timeZone: view.zone,
      dateStyle: "medium",
      timeStyle: "short",
    });
  const others = sources?.view === view ? sources.others : [];
  const planHistory = globalPlanHistory(view, others);
  const { first, more, later } = globalFollowUps(view, others, Date.now());
  const hasOffers = first.length + more.length + later.length > 0;
  const offer = ({item, key, origin}: GlobalOffer) => (
    <Offer
      key={JSON.stringify([key, item.planChange?.version])}
      item={item}
      save={origin ? change => void refresh(change, origin) : save}
      busy={busy}
      canPin={(origin?.view ?? view).canPin}
      zone={origin?.view.zone ?? view.zone}
    />
  );

  function expand(next: Section, open: boolean) {
    if (fetching || updating) return;
    setSection(open ? next : null);
    if (openList && (!open || next !== "list")) onLeaveList?.();
  }
  const showList =
    section === "list" ||
    !!noticeId ||
    hasOffers ||
    planHistory.length > 0 ||
    view.history.length > 0 ||
    !!view.watches?.length;
  const alerts = view.alertsEnabled ?? (!primary || controls.contact);
  const range = hour(settings.startHour) + " – " + hour(settings.endHour);
  return (
    <div className="rk-proactivity min-w-0 space-y-4" data-testid="proactivity-settings">
      {failure}
      <SettingsGroup>
        <SettingsRow
          layout="inline"
          label={t`Automatic follow-ups`}
          description={
            !settings.enabled
              ? t`Paused`
              : view.confirm
                ? undefined
                : !view.available
                  ? t`Checks are paused. Review automatic memory, Mico permissions and server availability.`
                  : primary && !view.includeOtherMicos
                    ? t`Private chats` + " · " + primary.name
                    : t`Your Micos spot deadlines and pending replies in private chats.`
          }
          control={
            <Switch
              aria-label={t`Automatic follow-ups`}
              disabled={busy}
              checked={settings.enabled}
              onCheckedChange={(enabled) => topics(toggleFollowUp(settings, "enabled", enabled))}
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

        {owned.length > 0 && (
          <Disclosure
            collapsibleInSettings
            open={section === "connections"}
            onOpenChange={(open) => expand("connections", open)}
            disabled={fetching || updating}
            summary={t`Connections`}
            summaryClassName={summaryClass}
            contentClassName={detailClass}
          >
            {section === "connections" && (
              <MicoChecks
                bots={owned}
                chosen={chosen}
                onChoose={setChosen}
                primaryId={primaryId}
                paused={!settings.enabled}
                disabled={fetching || stale}
                onOpenWorkspace={onOpenWorkspace}
                onBusyChange={setUpdating}
                onRefresh={() => void refresh()}
              >
                {(id) =>
                  !view.confirm &&
                  (primaryId || view.canConnectChat) && (
                    <PrimarySources
                      key={id}
                      botId={id}
                      view={view}
                      busy={busy}
                      save={save}
                      control={control}
                    />
                  )
                }
              </MicoChecks>
            )}
          </Disclosure>
        )}
        <Disclosure
          collapsibleInSettings
          open={section === "alerts"}
          onOpenChange={(open) => expand("alerts", open)}
          disabled={fetching || updating}
          summary={
            <span className="flex grow items-center justify-between gap-3">
              {t`Alerts`}
              {section !== "alerts" && (
                <span className="text-muted-foreground tabular-nums" dir="ltr">
                  {alerts ? range : t`Off`}
                </span>
              )}
            </span>
          }
          summaryClassName={summaryClass}
          contentClassName={detailClass}
        >
          {section === "alerts" && (
            <>
              {(view.alertsEnabled !== undefined || primary) && !view.confirm && (
                <SettingsRow
                  layout="inline"
                  label={t`Send me suggestions`}
                  description={
                    primary && settings.enabled && alerts && !view.notify
                      ? t`Notifications are paused for this Mico.`
                      : undefined
                  }
                  control={
                    <Switch
                      aria-label={t`Send me suggestions`}
                      disabled={busy}
                      checked={alerts}
                      onCheckedChange={(enabled) =>
                        view.alertsEnabled !== undefined
                          ? save({ kind: "alerts", enabled })
                          : control({ contact: enabled })
                      }
                    />
                  }
                />
              )}
              {alerts && (
                <>
                  <SettingsRow
                    label={t`Alert hours`}
                    layout="inline"
                    control={
                      <div className="rk-alert-hours flex min-w-0 items-center gap-2" dir="ltr">
                        {(
                          [
                            ["startHour", t`Alerts from`],
                            ["endHour", t`Alerts until`],
                          ] as const
                        ).map(([key, label]) => (
                          <Fragment key={key}>
                            {key === "endHour" && (
                              <span className="text-muted-foreground" aria-hidden="true">
                                –
                              </span>
                            )}
                            <OptionSelect
                              aria-label={label}
                              disabled={busy}
                              value={String(settings[key])}
                              options={Array.from({ length: 25 }, (_, i) => i)
                                .filter((i) =>
                                  key === "startHour"
                                    ? i < settings.endHour
                                    : i > settings.startHour,
                                )
                                .map((i) => ({
                                  value: String(i),
                                  label: String(i).padStart(2, "0") + ":00",
                                }))}
                              onValueChange={(v) => topics({ [key]: Number(v) })}
                            />
                          </Fragment>
                        ))}
                      </div>
                    }
                  />

                  {(primary || view.profileAt !== undefined) && !view.confirm && (
                    <SettingsRow
                      layout="inline"
                      label={t`Time zone`}
                      control={
                        <OptionSelect
                          aria-label={t`Time zone`}
                          disabled={busy}
                          value={view.zone}
                          options={Array.from(
                            new Set([
                              view.zone,
                              "UTC",
                              ...(Intl.supportedValuesOf?.("timeZone") ?? []),
                            ]),
                          ).map((zone) => ({ value: zone, label: zone }))}
                          onValueChange={(zone) => save({ kind: "topics", settings, zone })}
                        />
                      }
                    />
                  )}
                </>
              )}
            </>
          )}
        </Disclosure>
      </SettingsGroup>
      {showList && (
        <Disclosure
          collapsibleInSettings
          open={section === "list"}
          onOpenChange={(open) => expand("list", open)}
          disabled={fetching || updating}
          summary={
            <span className="flex grow items-center justify-between gap-3">
              {t`Pending items`}
              {first.length + more.length > 0 && (
                <span className="tabular-nums text-muted-foreground">
                  {first.length + more.length}
                </span>
              )}
            </span>
          }
          summaryClassName={summaryClass + " px-4"}
          contentClassName="min-w-0 space-y-3"
        >
          {(section === "list" || listClient === client) && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="grow truncate text-sm font-medium">
                  {[...first, ...more, ...later].some(row => row.origin || row.item.id.startsWith("meeting:") ||
                    (row.item.sourceBotId && row.item.sourceBotId !== primaryId))
                    ? t`Private follow-ups`
                    : primary?.name ?? t`Private follow-ups`}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void refresh()}
                >{t`Refresh`}</Button>
              </div>
              {view.githubId && (
                <Disclosure
                  collapsibleInSettings
                  summaryClassName="min-h-11 w-full justify-between"
                  summary={
                    <span>
                      {t`Watched pull requests`} · {activeWatches}/5
                    </span>
                  }
                >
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
                                  ? t`Next check · ${time(w.next)}`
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
                </Disclosure>
              )}
              {!hasOffers && (
                <p className="text-sm text-muted-foreground">{t`No follow-ups right now.`}</p>
              )}
              {first.length > 0 && <SettingsGroup>{first.map(offer)}</SettingsGroup>}
              {more.length > 0 && (
                <Disclosure
                  collapsibleInSettings
                  summaryClassName="min-h-11 w-full justify-between"
                  summary={
                    <span>
                      {t`More follow-ups`} · {more.length}
                    </span>
                  }
                >
                  <SettingsGroup>{more.map(offer)}</SettingsGroup>
                </Disclosure>
              )}
              {later.length > 0 && (
                <Disclosure
                  collapsibleInSettings
                  summaryClassName="min-h-11 w-full justify-between"
                  summary={
                    <span>
                      {t`Later`} · {later.length}
                    </span>
                  }
                >
                  <SettingsGroup>{later.map(offer)}</SettingsGroup>
                </Disclosure>
              )}
              {(planHistory.length > 0 || view.history.length > 0) && (
                <Disclosure
                  collapsibleInSettings
                  summaryClassName="min-h-11 w-full justify-between"
                  summary={t`History · 14 days`}
                >
                  <SettingsGroup>
                    {planHistory.map(({ change, origin, key }) => (
                      <SettingsRow
                        key={key}
                        label={change.title}
                        description={
                          <>
                            {change.kind === "cancelled" ? t`Cancelled` : t`Completed`} · {time(change.at)}
                            <br />
                            {change.before} → {change.after}
                          </>
                        }
                        control={
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy}
                            onClick={() => void refresh({ kind: "restore", id: change.id, version: change.version }, origin)}
                          >{t`Reopen`}</Button>
                        }
                      />
                    ))}
                    {view.history
                      .slice()
                      .reverse()
                      .map((r, i) => (
                        <SettingsRow
                          key={i}
                          label={labels[r.kind]}
                          description={time(r.at)}
                          control={actions[r.action]}
                        />
                      ))}
                    {view.history.length > 0 && (
                      <Button
                        variant="ghost"
                        disabled={busy}
                        onClick={() => save({ kind: "reset" })}
                      >{t`Reset feedback and stopped types`}</Button>
                    )}
                  </SettingsGroup>
                </Disclosure>
              )}
            </>
          )}
        </Disclosure>
      )}
    </div>
  );
}
