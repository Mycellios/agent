import { MenuView } from "@expo/ui/community/menu";
import { SPACE_ID_HEADER, proactiveConnectionChoices, globalPlanHistory, globalFollowUps, nextFollowUpChange, rateAtOrigin, type GlobalOffer, type FollowUpOrigin, toggleFollowUp } from "@mycellios/contracts";
import type {
  SpaceNavigation,
  AssistanceView,
  AssistanceOffer,
  AssistanceUpdate,
  FollowUpSettings,
  ProactiveLookState,
  ProactiveLookUpdate,
} from "@mycellios/contracts";
import { setStringAsync } from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState, ActivityIndicator, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  SettingsFooter,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "../../components/settings-group";
import { syncFollowUpProfile } from "../../lib/follow-up-sync";
import { currentSessionGeneration } from "../../lib/session";
import { suggestionRead } from "../../lib/suggestion-notice";
import { captureApiRequestContext, rpc, selectedSpaceId } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native";
import { useSideInsets } from "../../lib/side-insets";

type Change = AssistanceUpdate["change"];
type Save = (change: Change) => void;
function Draft({ item, save, busy, canPin }: {
  item: AssistanceOffer;
  save: Save;
  busy: boolean;
  canPin?: boolean;
}) {
  const change = item.planChange;
  const { t } = useI18n(),
    tokens = useMobileTokens();
  const [text, setText] = useState(item.draft);
  const [notice, setNotice] = useState("");
  const [open, setOpen] = useState(false);
  const date = item.laterUntil || item.due || item.notBefore;
  return (
    <SettingsGroup
      footer={open ? notice || t("Edits stay on this screen. Nothing is sent.") : undefined}
    >
      <SettingsRow
        title={item.title}
        detail={
          date
            ? new Date(date).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })
            : undefined
        }
        chevron={open ? "down" : "right"}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((value) => !value)}
      />
      {open && (
        <>
          {change && (
            <>
              <SettingsRow title={t("Before")} detail={change.before} />
              <SettingsRow title={t("After")} detail={change.after} />
              <SettingsRow
                title={t("Undo")}
                disabled={busy}
                onPress={() => save({ kind: "restore", id: change.id, version: change.version })}
              />
            </>
          )}
          {item.generated && <SettingsFooter>{t("AI draft · Private")}</SettingsFooter>}
          {item.sources.map((s) => (
            <SettingsRow
              key={s.id}
              title={s.id.startsWith("calendar:") ? t("Calendar") : s.id.startsWith("mail:") ? t("Mail") : t("Private chat")}
              detail={s.quote}
            />
          ))}
          <TextInput
            accessibilityLabel={t("Private draft")}
            style={{ padding: 16, color: tokens.foreground }}
            multiline
            value={text}
            onChangeText={(value) => {
              setText(value);
              setNotice("");
            }}
          />
          <SettingsRow
            prominent
            title={t("Copy draft")}
            disabled={!text.trim()}
            onPress={() =>
              void setStringAsync(text).then(
                () => setNotice(t("Copied")),
                () => setNotice(t("Could not copy")),
              )
            }
          />
          {canPin && (
            <SettingsRow
              title={item.pinned ? t("Unpin") : t("Pin")}
              disabled={busy}
              onPress={() => save({ kind: "pin", id: item.id, enabled: !item.pinned })}
            />
          )}
          {(
            [
              [
                "later",
                item.laterUntil
                  ? t("Snoozed until {time}", {
                      time: new Date(item.laterUntil).toLocaleString(),
                    })
                  : t("Later · 2 hours"),
              ],
              ["useful", item.useful ? t("Marked useful") : t("Useful")],
              ["dismiss", t("Dismiss")],
              ["stop", t("Stop this type")],
            ] as const
          ).map(([action, title]) => (
            <SettingsRow
              key={action}
              title={title}
              disabled={
                busy ||
                (action === "later" && !!item.laterUntil) ||
                (action === "useful" && item.useful)
              }
              onPress={() => save({ kind: "rate", action, id: item.id })}
            />
          ))}
        </>
      )}
    </SettingsGroup>
  );
}

type Section = "list" | "alerts" | "connections";
const hour = (value: number) => String(value).padStart(2, "0") + ":00";
export default function Proactivity() {
  const { t } = useI18n(),
    scheme = useResolvedAppearance(),
    side = useSideInsets();
  const [view, setView] = useState<AssistanceView | null>(null);
  const router = useRouter();
  const [chosen, setChosen] = useState("");
  const [showAccounts, setShowAccounts] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [moreVisible, setMoreVisible] = useState(false);
  const [laterVisible, setLaterVisible] = useState(false);
  const [historyVisible, setHistoryVisible] = useState(false);
  const params = useLocalSearchParams();
  const spaceId =
    typeof params.spaceId === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(params.spaceId)
      ? params.spaceId
      : undefined;
  const [tab, setTab] = useState<Section | null>(params.followUps === "list" ? "list" : null);
  useEffect(() => {
    setTab(params.followUps === "list" ? "list" : null);
    setChosen("");
    setShowAccounts(false);
  }, [spaceId, params.followUps]);
  const pin = useCallback(
    async () =>
      spaceId
        ? { requestContext: await captureApiRequestContext(spaceId), skipSpaceAuthRecovery: true }
        : undefined,
    [spaceId],
  );
  useEffect(() => {
    if (!view) return;
    let alive = true;
    async function collect(local: AssistanceView) {
      const session = await captureApiRequestContext(spaceId);
      const nav = await rpc<SpaceNavigation>("spaces/list", {}, { requestContext: session, skipSpaceAuthRecovery: true });
      if (!nav.spaces.some(space => space.id === nav.current.id)) return;
      const rows = await Promise.allSettled(nav.spaces.filter(space => space.id !== nav.current.id).map(async space => {
        const requestContext = { ...session, headers: { ...session.headers, [SPACE_ID_HEADER]: space.id } };
        const options = { requestContext, skipSpaceAuthRecovery: true };
        return {
          server: "", spaceId: space.id, name: space.name,
          view: await rpc<AssistanceView>("preferences/assistance", undefined, options),
          update: (input: AssistanceUpdate) => rpc("preferences/updateAssistance", input, options),
        };
      }));
      if (alive) setSources({ view: local, others: rows.flatMap(row => row.status === "fulfilled" ? [row.value] : []) });
    }
    void collect(view).catch(() => undefined);
    return () => { alive = false; };
  }, [view, spaceId]);
  const noticeId = view?.noticeId;
  useEffect(() => {
    if (tab !== "list" || !noticeId) return;
    suggestionRead(noticeId);
    void pin()
      .then((options) =>
        rpc("preferences/followUpNotice", { action: "read", id: noticeId }, options),
      )
      .catch(() => undefined);
  }, [tab, noticeId, pin]);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const [sources, setSources] = useState<{ view: AssistanceView; others: FollowUpOrigin[] }>();
  const [clock, setClock] = useState(0);
  useEffect(() => {
    if (!view) return;
    const now = Date.now();
    const next = nextFollowUpChange(view, sources?.view === view ? sources.others : [], now);
    if (!next) return;
    const timer = setTimeout(() => setClock(value => value + 1), Math.min(2_147_483_647, next - now));
    return () => clearTimeout(timer);
  }, [view, sources, clock]);
  const request = useRef(0);
  const load = useCallback(
    async (update?: AssistanceUpdate, origin?: FollowUpOrigin) => {
      const id = ++request.current;
      setBusy(true);
      setFailed(false);
      try {
        const generation = currentSessionGeneration();
        if (!update) {
          await syncFollowUpProfile();
          if (request.current !== id || generation !== currentSessionGeneration()) return;
        }
        if (origin && update) {
          await rateAtOrigin(origin, update.change);
          update = undefined;
        }
        const next = await rpc<AssistanceView>(
          update ? "preferences/updateAssistance" : "preferences/assistance",
          update,
          ...(spaceId ? ([await pin()] as const) : []),
        );
        if (generation !== currentSessionGeneration()) return;
        if (update?.change.kind === "alerts" || update?.change.kind === "topics")
          void syncFollowUpProfile(true);
        if (request.current === id) {
          setView(next);
          if (update?.change.kind === "select") {
            setMoreVisible(false);
            setLaterVisible(false);
            setHistoryVisible(false);
            setExpanded(false);
          }
        }
      } catch {
        if (request.current === id) {
          setFailed(true);
          setView(null);
        }
      } finally {
        if (request.current === id) setBusy(false);
      }
    },
    [spaceId, pin],
  );
  useFocusEffect(
    useCallback(() => {
      setView(null);
      setMoreVisible(false);
      setLaterVisible(false);
      setHistoryVisible(false);
      setExpanded(false);
      void load();
      const subscription = AppState.addEventListener("change", state => {
        if (state === "active") void load();
      });
      return () => {
        subscription.remove();
        request.current++;
      };
    }, [load]),
  );
  const bot =
    view?.bots.find((b) => b.id === chosen) ??
    view?.bots.find((b) => b.id === view.primaryId) ??
    view?.bots[0];
  const botId = tab === "connections" ? bot?.id : undefined;
  const [look, setLook] = useState<ProactiveLookState | null>(null);
  const [connectionError, setConnectionError] = useState(false);
  const [changing, setChanging] = useState(false);
  const sourceRequest = useRef(0);
  const loadSources = useCallback(
    async (patch?: Omit<ProactiveLookUpdate, "botId">) => {
      if (!botId) return;
      const id = ++sourceRequest.current;
      setConnectionError(false);
      setChanging(!!patch);
      try {
        const state = await rpc<ProactiveLookState>(
          patch ? "proactive/update" : "proactive/status",
          patch ? { botId, ...patch } : { botId, includeAccounts: true },
          ...(spaceId ? ([await pin()] as const) : []),
        );
        if (id !== sourceRequest.current) return;
        setLook(state);
        if (patch && botId === view?.primaryId) await load();
      } catch {
        if (id === sourceRequest.current) setConnectionError(true);
      } finally {
        if (id === sourceRequest.current) setChanging(false);
      }
    },
    [botId, pin, spaceId, load, view?.primaryId],
  );
  useEffect(() => {
    setShowAccounts(false);
  }, [botId]);
  useEffect(() => {
    setLook(null);
    setChanging(false);
    setDisconnecting(false);
    void loadSources();
    return () => {
      sourceRequest.current++;
    };
  }, [loadSources]);
  if (!view)
    return failed ? (
      <SettingsGroup>
        <SettingsRow title={t("Could not load preferences. Retry")} onPress={() => void load()} />
      </SettingsGroup>
    ) : (
      <ActivityIndicator />
    );
  const { controls, settings, primaryId, mailboxes, bots } = view;
  const activeWatches =
    view.watches?.filter((w) => !w.stopped && !w.closed && w.until > Date.now()).length ?? 0;
  const primary = bots.find((b) => b.id === primaryId);
  const save: Save = (change) => void load({ revision: view.revision, change });
  const others = sources?.view === view ? sources.others : [];
  const planHistory = globalPlanHistory(view, others);
  const { first, more, later } = globalFollowUps(view, others, Date.now());
  const hasOffers = first.length + more.length + later.length > 0;
  const draft = ({item,key,origin}: GlobalOffer) => (
    <Draft
      key={JSON.stringify([key, item.planChange?.version])}
      item={item}
      canPin={(origin?.view ?? view).canPin}
      save={origin ? change => void load({ revision: origin.view.revision, change }, origin) : save}
      busy={busy}
    />
  );
  const topics = (patch: Partial<FollowUpSettings>) =>
    save({
      kind: "topics",
      settings: { ...settings, ...patch },
    });
  const control = (patch: Partial<typeof controls>) => {
    const next = { ...controls, ...patch };
    save({
      kind: "controls",
      controls: next,
      mailboxVersion: mailboxes.find((b) => b.id === next.mailboxId)?.version ?? null,
    });
  };
  const select = (id: string) =>
    save({
      kind: "select",
      botId: id || null,
      version: bots.find((b) => b.id === id)?.version ?? null,
    });
  const menu = (
    title: string,
    value: string,
    items: { id: string; title: string }[],
    choose: (v: string) => void,
  ) => (
    <MenuView
      key={title}
      title={title}
      colorScheme={scheme}
      actions={items.map((item) => ({
        ...item,
        state: item.id === value ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={(event) => {
        if (!busy && !changing) choose(event.nativeEvent.event);
      }}
    >
      <SettingsRow
        title={title}
        dimmed={busy || changing}
        chevron="down"
        value={items.find((i) => i.id === value)?.title ?? t("Unavailable")}
      />
    </MenuView>
  );
  const alerts = view.alertsEnabled ?? (!primary || controls.contact);
  const range = hour(settings.startHour) + " – " + hour(settings.endHour);
  const choices = look && proactiveConnectionChoices(look, !settings.enabled);
  const names = {
    gmail: "Gmail",
    calendar: "Google Calendar",
    outlook_mail: "Outlook · " + t("Mail"),
    outlook_calendar: "Outlook · " + t("Calendar"),
  };
  const disclosure = (section: Section, title: string, value?: string) => (
    <SettingsRow
      title={title}
      value={value}
      disabled={busy || changing}
      accessibilityState={{ expanded: tab === section }}
      chevron={tab === section ? "down" : "right"}
      onPress={() => setTab(tab === section ? null : section)}
    />
  );
  const kinds = {
    commitment: t("Deadlines"),
    waiting: t("Replies"),
    goal: t("Next steps"),
    idea: t("Ideas to revisit"),
    conflict: t("Schedule conflicts"),
    unblocked: t("Approvals"),
  };
  const actions = {
    sent: t("Alert sent"),
    answered: t("Answered"),
    declined: t("Dismissed"),
    stop: t("Stopped"),
    later: t("Snoozed"),
    useful: t("Useful"),
    dismiss: t("Dismissed"),
  };
  return (
    <SafeAreaView edges={["bottom"]} style={{ flex: 1 }}>
      <ScrollView
        style={side}
        contentInsetAdjustmentBehavior="automatic"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: 16, gap: 16 }}
      >
        <SettingsGroup>
          <SettingsSwitch
            label={t("Automatic follow-ups")}
            detail={
              !settings.enabled
                ? t("Paused")
                : view.confirm
                  ? t("Your Mico or model changed. Confirm your selection to resume.")
                  : !view.available
                    ? t("Checks are paused. Review your memory and Mico settings.")
                    : primary && !view.includeOtherMicos
                      ? t("Private chats") + " · " + primary.name
                      : t("Your Micos spot deadlines and pending replies in private chats.")
            }
            value={settings.enabled}
            disabled={busy || changing}
            onChange={(enabled) => topics(toggleFollowUp(settings, "enabled", enabled))}
          />
          {view.confirm && (
            <SettingsRow
              title={primary ? t("Confirm Mico") : t("Clear selection")}
              onPress={() => select(primary?.id ?? "")}
              disabled={busy}
            />
          )}
          {disclosure("connections", t("Connections"))}
          {disclosure("alerts", t("Alerts"), alerts ? range : t("Off"))}
        </SettingsGroup>
        {tab === "connections" && (
          <SettingsGroup>
            {(!spaceId || selectedSpaceId() === spaceId) && (
              <SettingsRow
                title={t("Integrations")}
                disabled={busy || changing}
                chevron="right"
                onPress={() => router.push("/integrations")}
              />
            )}
            {bot &&
              bots.length > 1 &&
              menu(
                t("Mico"),
                bot.id,
                bots.map((b) => ({ id: b.id, title: b.name })),
                setChosen,
              )}
            {connectionError && (
              <SettingsRow
                title={t("Could not load preferences. Retry")}
                onPress={() => void loadSources()}
              />
            )}
            {botId && !look && !connectionError && <ActivityIndicator />}
            {look?.unreadable ? (
              <SettingsFooter>{t("Could not load connections.")}</SettingsFooter>
            ) : (
              look &&
              choices && (
                <>
                  {choices.showSchedule && (
                    <SettingsSwitch
                      label={look.eventsOnly ? t("Changes") : t("Scheduled reviews")}
                      value={look.enabled}
                      disabled={
                        busy ||
                        changing ||
                        connectionError ||
                        (!look.enabled && (!settings.enabled || !look.available))
                      }
                      onChange={(enabled) => void loadSources({ enabled, ...(look?.accountOptions ? { includeAccounts: true } : {}) })}
                    />
                  )}
                  {!!choices.sources.length && (
                    <SettingsFooter>
                      {look?.accountOptions
                        ? t("Reads permitted sources. Each review may use Credits.")
                        : t("Choose up to four sources. Reviewing changes may use Credits.")}
                    </SettingsFooter>
                  )}
                  {choices.sources.map((choice) => {
                    const { source, accountId, label, checked, unavailable, disabled } = choice;
                    return (
                      <SettingsSwitch
                        key={accountId ? `${source}:${accountId}` : source}
                        label={label ? `${names[source]} · ${label}` : names[source]}
                        value={checked}
                        detail={unavailable ? t("Source unavailable") : undefined}
                        disabled={busy || changing || disabled || connectionError}
                        onChange={() => void loadSources(choice.change)}
                      />
                    );
                  })}
                </>
              )
            )}
            {(view.canConnectChat || (primary && botId === primary.id)) && !view.confirm && (
              <SettingsRow
                title={t("Replies, drafts and GitHub")}
                chevron={showAccounts ? "down" : "right"}
                disabled={busy || changing}
                accessibilityState={{ expanded: showAccounts }}
                onPress={() => {
                  setDisconnecting(false);
                  setShowAccounts(!showAccounts);
                }}
              />
            )}
          </SettingsGroup>
        )}
        {tab === "connections" && bot && view.canConnectChat && showAccounts && !changing && (
          <SettingsGroup>
            <SettingsRow
              title={bot.name}
              detail={t(
                "Allow suggestions from this private chat. Your alert preferences apply. Nothing is sent.",
              )}
            />
            <SettingsRow
              title={t("Allow")}
              disabled={busy}
              onPress={() => save({ kind: "connectChat", botId: bot.id, version: bot.version })}
            />
          </SettingsGroup>
        )}
        {tab === "connections" &&
          primary &&
          botId === primary.id &&
          showAccounts &&
          !view.confirm &&
          !changing && (
            <SettingsGroup>
              {(controls.mailboxId || mailboxes.some((a) => !a.personal)) &&
                !view.confirm &&
                menu(
                  t("Read replies and approvals in Gmail"),
                  controls.mailboxId ?? "off",
                  [
                    { id: "off", title: t("Off") },
                    ...mailboxes
                      .filter((b) => !b.personal || b.id === controls.mailboxId)
                      .map((b) => ({ id: b.id, title: b.name })),
                  ],
                  (id) => control({ mailboxId: id === "off" ? null : id }),
                )}
              <SettingsSwitch
                label={t("Private AI drafts")}
                value={!!view.drafts}
                disabled={busy || (!view.drafts && (!settings.enabled || controls.limit === 0))}
                onChange={(enabled) => save({ kind: "drafts", enabled })}
              />
              <SettingsFooter>
                {t(
                  "Use your Mico’s model during budgeted reviews of new private chat messages. Mail stays out of the model. No extra requests.",
                )}
              </SettingsFooter>
              {(view.githubAccounts?.some((a) => !a.personal) || view.githubId) &&
                menu(
                  t("GitHub checks"),
                  view.githubId ?? "off",
                  [
                    { id: "off", title: t("Off") },
                    ...(view.githubAccounts ?? [])
                      .filter((a) => !a.personal || a.id === view.githubId)
                      .map((a) => ({ id: a.id, title: a.name })),
                  ],
                  (id) =>
                    save({
                      kind: "github",
                      id: id === "off" ? null : id,
                      version: view.githubAccounts?.find((a) => a.id === id)?.version ?? null,
                    }),
                )}
              {[...mailboxes, ...(view.githubAccounts ?? [])].some((a) => a.personal) && (
                <>
                  {view.canUseActiveAccount && (
                    <>
                      {[...mailboxes, ...(view.githubAccounts ?? [])]
                        .filter((a) => a.personal)
                        .map((a) => (
                          <SettingsRow
                            key={a.id}
                            title={mailboxes.includes(a) ? t("Use Gmail") : t("Use GitHub")}
                            detail={a.name}
                            disabled={
                              busy ||
                              !settings.enabled ||
                              !settings.waiting ||
                              !view.available ||
                              (a.id === controls.mailboxId && view.mailStatus !== "unavailable") ||
                              (a.id === view.githubId && view.githubAvailable)
                            }
                            onPress={() =>
                              save({ kind: "activeAccount", id: a.id, version: a.version })
                            }
                          />
                        ))}
                    </>
                  )}
                </>
              )}
              {controls.mailboxId && (
                <>
                  <SettingsSwitch
                    label={t("Find messages I owe a reply to")}
                    value={!!view.inbox}
                    disabled={busy || (!view.inbox && view.mailStatus === "unavailable")}
                    onChange={(enabled) => save({ kind: "inbox", enabled })}
                  />
                  <SettingsFooter>
                    {t(
                      "Check recent inbox messages and Sent. Only the subject appears in your private suggestions.",
                    )}
                  </SettingsFooter>
                  {view.signalEnabled && (
                    <SettingsRow
                      title={t("Disable instant signal")}
                      disabled={busy}
                      onPress={() => save({ kind: "signal", enabled: false })}
                    />
                  )}
                </>
              )}
              {view.linkedChat && (
                <SettingsRow
                  title={t("Disconnect")}
                  detail={
                    disconnecting
                      ? t(
                          "Disconnecting clears feedback and linked permissions. Your chats stay intact.",
                        )
                      : primary.name
                  }
                  disabled={busy}
                  destructive={disconnecting}
                  onPress={() => {
                    if (!disconnecting) return setDisconnecting(true);
                    setDisconnecting(false);
                    select("");
                  }}
                />
              )}
              {disconnecting && (
                <SettingsRow
                  title={t("Cancel")}
                  disabled={busy}
                  onPress={() => setDisconnecting(false)}
                />
              )}
            </SettingsGroup>
          )}
        {tab === "alerts" && (
          <SettingsGroup>
            {(view.alertsEnabled !== undefined || primary) && !view.confirm && (
              <SettingsSwitch
                label={t("Send me suggestions")}
                value={alerts}
                disabled={busy}
                onChange={(enabled) =>
                  view.alertsEnabled !== undefined
                    ? save({ kind: "alerts", enabled })
                    : control({ contact: enabled })
                }
              />
            )}
            {alerts && (
              <>
                {(["startHour", "endHour"] as const).map((k) =>
                  menu(
                    k === "startHour" ? t("Alerts from") : t("Alerts until"),
                    String(settings[k]),
                    Array.from({ length: 25 }, (_, n) => n)
                      .filter((n) =>
                        k === "startHour" ? n < settings.endHour : n > settings.startHour,
                      )
                      .map((n) => ({
                        id: String(n),
                        title: String(n).padStart(2, "0") + ":00",
                      })),
                    (v) => topics({ [k]: Number(v) }),
                  ),
                )}
                {(primary || view.profileAt !== undefined) &&
                  !view.confirm &&
                  menu(
                    t("Time zone"),
                    view.zone,
                    Array.from(
                      new Set([
                        view.zone,
                        "UTC",
                        Intl.DateTimeFormat().resolvedOptions().timeZone,
                        ...(Intl.supportedValuesOf?.("timeZone") ?? []),
                      ]),
                    ).map((id) => ({ id, title: id })),
                    (zone) => save({ kind: "topics", settings, zone }),
                  )}
              </>
            )}
          </SettingsGroup>
        )}
        {(tab === "list" ||
          noticeId ||
          hasOffers ||
          planHistory.length > 0 ||
          view.history.length > 0 ||
          !!view.watches?.length) && (
          <SettingsGroup>
            {disclosure(
              "list",
              t("Pending items"),
              first.length + more.length ? String(first.length + more.length) : undefined,
            )}
          </SettingsGroup>
        )}
        {tab === "list" && (
          <>
            <SettingsGroup>
              <SettingsRow title={t("Refresh")} disabled={busy} onPress={() => void load()} />
            </SettingsGroup>
            {view.githubId && (
              <SettingsGroup>
                <SettingsRow
                  title={t("Watched pull requests")}
                  value={String(activeWatches) + "/5"}
                  onPress={() => setExpanded(!expanded)}
                />
                {expanded && !view.watches?.length && (
                  <SettingsFooter>
                    {t("Share a GitHub pull request link in your private chat to start watching.")}
                  </SettingsFooter>
                )}
                {expanded &&
                  view.watches?.map((w) => {
                    const active = !w.stopped && w.until > Date.now();
                    return (
                      <View key={w.id}>
                        <SettingsRow
                          title={w.id}
                          detail={
                            w.closed
                              ? t("Closed")
                              : !active
                                ? t("Stopped")
                                : w.error
                                  ? t("Check repository access and reconnect GitHub.")
                                  : w.next
                                    ? t("Next check") + " · " + new Date(w.next).toLocaleString()
                                    : t("Pending")
                          }
                        />
                        {!w.closed && (
                          <SettingsRow
                            title={active ? t("Stop watching") : t("Watch again for seven days")}
                            disabled={busy || (!active && activeWatches >= 5)}
                            onPress={() => save({ kind: "watch", id: w.id, enabled: !active })}
                          />
                        )}
                      </View>
                    );
                  })}
              </SettingsGroup>
            )}
            {!hasOffers && (
              <SettingsFooter>{t("No follow-ups right now.")}</SettingsFooter>
            )}
            {first.map(draft)}
            {more.length > 0 && (
              <SettingsGroup>
                <SettingsRow
                  title={moreVisible ? t("Show less") : t("Show more")}
                  value={String(more.length)}
                  chevron={moreVisible ? "down" : "right"}
                  accessibilityState={{ expanded: moreVisible }}
                  onPress={() => setMoreVisible((value) => !value)}
                />
              </SettingsGroup>
            )}
            {moreVisible && more.map(draft)}
            {later.length > 0 && (
              <SettingsGroup>
                <SettingsRow
                  title={t("Snoozed")}
                  value={String(later.length)}
                  chevron={laterVisible ? "down" : "right"}
                  accessibilityState={{ expanded: laterVisible }}
                  onPress={() => setLaterVisible((value) => !value)}
                />
              </SettingsGroup>
            )}
            {laterVisible && later.map(draft)}
            {(planHistory.length > 0 || view.history.length > 0) && (
              <SettingsGroup>
                <SettingsRow
                  title={t("History · 14 days")}
                  chevron={historyVisible ? "down" : "right"}
                  accessibilityState={{ expanded: historyVisible }}
                  onPress={() => setHistoryVisible((value) => !value)}
                />
                {historyVisible && planHistory.map(({ change, origin, key }) => (
                  <SettingsRow
                    key={key}
                    title={change.title}
                    value={t("Reopen")}
                    detail={
                      (change.kind === "cancelled" ? t("Cancelled") : t("Completed")) +
                      " · " + new Date(change.at).toLocaleString() + "\n" +
                      change.before + " → " + change.after
                    }
                    disabled={busy}
                    onPress={() => void load({
                      revision: (origin?.view ?? view).revision,
                      change: { kind: "restore", id: change.id, version: change.version },
                    }, origin)}
                  />
                ))}
                {historyVisible &&
                  view.history
                    .slice()
                    .reverse()
                    .map((r, i) => (
                      <SettingsRow
                        key={i}
                        title={kinds[r.kind]}
                        value={actions[r.action]}
                        detail={new Date(r.at).toLocaleString()}
                      />
                    ))}
                {historyVisible && view.history.length > 0 && (
                  <SettingsRow
                    title={t("Reset feedback and stopped types")}
                    disabled={busy}
                    onPress={() => save({ kind: "reset" })}
                  />
                )}
              </SettingsGroup>
            )}
          </>
        )}
        <View />
      </ScrollView>
    </SafeAreaView>
  );
}
