import { MenuView } from "@expo/ui/community/menu";
import type {
  AssistanceView,
  AssistanceOffer,
  AssistanceUpdate,
  FollowUpSettings,
} from "@mycellios/contracts";
import { setStringAsync } from "expo-clipboard";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, ScrollView, TextInput, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { NativeSegmentedControl } from "../../components/native-segmented-control";
import { SettingsFooter, SettingsGroup, SettingsRow, SettingsSwitch } from "../../components/settings-group";
import { suggestionRead } from "../../lib/suggestion-notice";
import { captureApiRequestContext, rpc } from "../../lib/api";
import { useI18n } from "../../lib/i18n";
import { useMobileTokens, useResolvedAppearance } from "../../lib/native";
import { useSideInsets } from "../../lib/side-insets";

type Change = AssistanceUpdate["change"];
type Save = (change: Change) => void;
const credits = (n: number) => String(n / 1000000);
function Draft({ item, save, busy }: { item: AssistanceOffer; save: Save; busy: boolean }) {
  const { t } = useI18n(),
    tokens = useMobileTokens();
  const [text, setText] = useState(item.draft);
  const [notice, setNotice] = useState("");
  return (
    <SettingsGroup label={item.title} footer={notice || t("Edits stay on this screen. Nothing is sent.")}>
      {item.due && <SettingsRow title={t("Deadline")} value={new Date(item.due).toLocaleString()} />}
      {item.generated && <SettingsFooter>{t("AI draft · Private")}</SettingsFooter>}
      {item.sources.map((s) => (
        <SettingsRow
          key={s.id}
          title={s.id.startsWith("mail:") ? t("Mail") : t("Private chat")}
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
          disabled={busy || (action === "later" && !!item.laterUntil) || (action === "useful" && item.useful)}
          onPress={() => save({ kind: "rate", action, id: item.id })}
        />
      ))}
    </SettingsGroup>
  );
}
function Spending({
  view,
  change,
  busy,
}: {
  view: AssistanceView;
  change: (patch: Partial<AssistanceView["controls"]>) => void;
  busy: boolean;
}) {
  const { t } = useI18n(),
    tokens = useMobileTokens();
  const [limit, setLimit] = useState(view.controls.limit === null ? "" : credits(view.controls.limit));
  const [reserve, setReserve] = useState(credits(view.controls.reserve));
  const micros = (s: string) => Math.round(Number(s.replace(",", ".")) * 1000000);
  const valid = (s: string) => /^\d+(?:[.,]\d{1,6})?$/.test(s) && micros(s) <= 100000;
  const ok = (!limit || valid(limit)) && valid(reserve);
  return (
    <SettingsGroup
      label={t("Daily spending in Credits")}
      footer={
        ok
          ? t("Shared budget: {used} of {budget} Credits reserved. Resets at 00:00 UTC.", {
              used: credits(view.used),
              budget: credits(view.budget),
            })
          : t("Enter 0 to 0.1 Credits with up to six decimal places.")
      }
    >
      <SettingsRow title={t("Spent")} value={credits(view.spent)} />
      <SettingsRow title={t("Reserved")} value={credits(view.held)} />
      {(
        [
          [t("Daily limit"), limit, setLimit],
          [t("Keep for memory reviews"), reserve, setReserve],
        ] as const
      ).map(([label, value, set]) => (
        <SettingsRow
          key={label}
          title={label}
          trailing={
            <TextInput
              accessibilityLabel={label}
              keyboardType="decimal-pad"
              placeholder={t("Shared")}
              value={value}
              onChangeText={set}
              style={{ minWidth: 84, color: tokens.foreground }}
            />
          }
        />
      ))}
      <SettingsRow
        title={t("Save budget")}
        prominent
        disabled={!ok || busy}
        onPress={() =>
          change({
            limit: limit ? micros(limit) : null,
            reserve: micros(reserve),
          })
        }
      />
    </SettingsGroup>
  );
}
export default function Proactivity() {
  const { t } = useI18n(),
    scheme = useResolvedAppearance(),
    side = useSideInsets();
  const [view, setView] = useState<AssistanceView | null>(null);
  const [account, setAccount] = useState("");
  const [keyNotice, setKeyNotice] = useState("");
  const [expanded, setExpanded] = useState(false);
  const colors = useMobileTokens();
  const [queued, setQueued] = useState(false);
  const params = useLocalSearchParams();
  const spaceId =
    typeof params.spaceId === "string" && /^[a-zA-Z0-9_-]{1,160}$/.test(params.spaceId)
      ? params.spaceId
      : undefined;
  const [tab, setTab] = useState(params.followUps === "list" ? "list" : "topics");
  const pin = useCallback(
    async () =>
      spaceId
        ? { requestContext: await captureApiRequestContext(spaceId), skipSpaceAuthRecovery: true }
        : undefined,
    [spaceId],
  );
  const noticeId = view?.noticeId;
  useEffect(() => {
    if (tab !== "list" || !noticeId) return;
    suggestionRead(noticeId);
    void pin()
      .then((options) => rpc("preferences/followUpNotice", { action: "read", id: noticeId }, options))
      .catch(() => undefined);
  }, [tab, noticeId, pin]);
  const [busy, setBusy] = useState(false),
    [failed, setFailed] = useState(false);
  const request = useRef(0);
  const load = useCallback(
    async (update?: AssistanceUpdate) => {
      const id = ++request.current;
      setKeyNotice("");
      setBusy(true);
      setFailed(false);
      try {
        const next = await rpc<AssistanceView>(
          update ? "preferences/updateAssistance" : "preferences/assistance",
          update,
          ...(spaceId ? ([await pin()] as const) : []),
        );
        if (request.current === id) {
          setView(next);
          setQueued(update?.change.kind === "check");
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
      void load();
      return () => {
        request.current++;
      };
    }, [load]),
  );
  if (!view)
    return failed ? (
      <SettingsGroup>
        <SettingsRow title={t("Could not load preferences. Retry")} onPress={() => void load()} />
      </SettingsGroup>
    ) : (
      <ActivityIndicator />
    );
  const { controls, settings, primaryId, mailboxes, bots } = view;
  const activeWatches = view.watches?.filter((w) => !w.stopped && !w.closed && w.until > Date.now()).length ?? 0;
  const primary = bots.find((b) => b.id === primaryId);
  const save: Save = (change) => void load({ revision: view.revision, change });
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
        if (!busy) choose(event.nativeEvent.event);
      }}
    >
      <SettingsRow
        title={title}
        dimmed={busy}
        chevron="down"
        value={items.find((i) => i.id === value)?.title ?? t("Unavailable")}
      />
    </MenuView>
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
            label={t("Proactivity")}
            value={settings.enabled}
            disabled={busy}
            onChange={(enabled) => topics({ enabled })}
          />
        </SettingsGroup>
        {(!view.available || !settings.enabled) && (
          <SettingsFooter>{t("Checks are paused. Review your memory and Mico settings.")}</SettingsFooter>
        )}
        <NativeSegmentedControl<string>
          accessibilityLabel={t("Proactivity")}
          value={tab}
          onChange={setTab}
          options={[
            { value: "topics", label: t("Topics") },
            { value: "list", label: t("Follow-ups") },
            { value: "alerts", label: t("Alerts") },
            { value: "sources", label: t("Sources") },
          ]}
        />
        {tab === "topics" && (
          <>
            <SettingsGroup
              footer={t(
                "Changing your primary Mico clears feedback and mailbox access. Suggestions start in Follow-ups only.",
              )}
            >
              {menu(
                t("Primary Mico"),
                primary?.id ?? "none",
                [
                  { id: "none", title: t("None") },
                  ...bots.map((b) => ({
                    id: b.id,
                    title: b.name + " · " + b.model,
                  })),
                ],
                (id) => select(id === "none" ? "" : id),
              )}
              {view.confirm && (
                <SettingsRow
                  title={primary ? t("Confirm Mico") : t("Clear selection")}
                  onPress={() => select(primary?.id ?? "")}
                  disabled={busy}
                />
              )}
              {(["commitment", "waiting", "goal", "idea"] as const).map((k) => (
                <SettingsSwitch
                  key={k}
                  label={kinds[k]}
                  value={settings[k]}
                  disabled={busy}
                  onChange={(enabled) => topics({ [k]: enabled })}
                />
              ))}
            </SettingsGroup>
            {primary && !view.confirm && (
              <Spending key={primary.id} view={view} change={control} busy={busy} />
            )}
          </>
        )}
        {tab === "list" && (
          <>
            <SettingsGroup>
              {view.canCheck && (
                <SettingsRow title={t("Check now")} disabled={busy} onPress={() => save({ kind: "check" })} />
              )}
              {queued && <SettingsFooter>{t("Check queued. Refresh to see the result.")}</SettingsFooter>}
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
            {!view.offers.length && (
              <SettingsFooter>
                {primary ? t("No follow-ups right now.") : t("Choose a primary Mico in Topics.")}
              </SettingsFooter>
            )}
            {view.offers.map((item) => (
              <Draft key={item.id + ":" + !!item.generated} item={item} save={save} busy={busy} />
            ))}
            {view.history.length > 0 && (
              <SettingsGroup label={t("History · 14 days")}>
                {view.history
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
                <SettingsRow
                  title={t("Reset feedback and stopped types")}
                  disabled={busy}
                  onPress={() => save({ kind: "reset" })}
                />
              </SettingsGroup>
            )}
          </>
        )}
        {tab === "alerts" && (
          <SettingsGroup footer={t("Private alerts")}>
            {primary && !view.confirm && (
              <SettingsSwitch
                label={t("Send me suggestions")}
                value={controls.contact}
                disabled={busy}
                onChange={(contact) => control({ contact })}
              />
            )}
            {primary &&
              !view.confirm &&
              menu(
                t("Timing"),
                controls.pace,
                [
                  { id: "quiet", title: t("Quiet · 60 min") },
                  { id: "normal", title: t("Normal · 30 min") },
                  { id: "active", title: t("Active · 15 min") },
                ],
                (pace) => control({ pace: pace as typeof controls.pace }),
              )}
            {(["startHour", "endHour"] as const).map((k) =>
              menu(
                k === "startHour" ? t("Alerts from") : t("Alerts until"),
                String(settings[k]),
                Array.from({ length: 25 }, (_, n) => n)
                  .filter((n) => (k === "startHour" ? n < settings.endHour : n > settings.startHour))
                  .map((n) => ({
                    id: String(n),
                    title: String(n).padStart(2, "0") + ":00",
                  })),
                (v) => topics({ [k]: Number(v) }),
              ),
            )}
            {!primary || view.confirm ? (
              <SettingsRow title={t("Time zone")} value={view.zone} disabled />
            ) : menu(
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
          </SettingsGroup>
        )}
        {tab === "sources" && (
          <SettingsGroup
            footer={t(
              "Enable a proactive look first. Selecting Gmail allows read-only checks of matching threads and Sent. Nothing is sent.",
            )}
          >
            <SettingsRow title={t("Private chats")} value={primary?.name ?? t("None")} />
            {primary &&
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
            {primary && !view.confirm && (
              <>
                <SettingsSwitch
                  label={t("Private AI drafts")}
                  value={!!view.drafts}
                  disabled={busy || (!view.drafts && controls.limit === 0)}
                  onChange={(enabled) => save({ kind: "drafts", enabled })}
                />
                <SettingsFooter>
                  {t(
                    "Use your Mico’s model during budgeted reviews of new private chat messages. Mail stays out of the model. No extra requests.",
                  )}
                </SettingsFooter>
                {(settings.waiting || view.githubId) &&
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
                <SettingsFooter>
                  {t(
                    "Enable Replies and a proactive look. Watch up to five private chat links hourly for seven days. Read only.",
                  )}
                </SettingsFooter>
                {view.githubId && (
                  <SettingsRow
                    title={t("Disconnect GitHub checks")}
                    detail={
                      view.githubAvailable
                        ? t("GitHub connected")
                        : t("Check Replies, the proactive look and GitHub access.")
                    }
                    disabled={busy}
                    onPress={() => save({ kind: "github", id: null, version: null })}
                  />
                )}
                {[...mailboxes, ...(view.githubAccounts ?? [])].some((a) => a.personal) && (
                  <>
                    <SettingsFooter>
                      {t(
                        "Enter the connected account ID from Composio for the app you want to check. Only the assigned account is used.",
                      )}
                    </SettingsFooter>
                    <TextInput
                      style={{ padding: 16, color: colors.foreground }}
                      autoCapitalize="none"
                      autoCorrect={false}
                      accessibilityLabel={t("Connected account ID")}
                      placeholder="ca_…"
                      value={account}
                      onChangeText={(v) => setAccount(v.trim())}
                    />
                    {[...mailboxes, ...(view.githubAccounts ?? [])]
                      .filter((a) => a.personal)
                      .map((a) => (
                        <SettingsRow
                          key={a.id}
                          title={mailboxes.includes(a) ? t("Use Gmail") : t("Use GitHub")}
                          detail={a.name}
                          disabled={busy || !settings.waiting || !/^ca_[\w-]{1,120}$/.test(account)}
                          onPress={() => {
                            save({
                              kind: mailboxes.includes(a) ? "personalMail" : "github",
                              account,
                              id: a.id,
                              version: a.version,
                            });
                            setAccount("");
                          }}
                        />
                      ))}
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
                    <SettingsRow
                      title={view.signalEnabled ? t("Rotate key") : t("Create key")}
                      disabled={busy || view.mailStatus === "unavailable"}
                      onPress={() => save({ kind: "signal", enabled: true })}
                    />
                    <SettingsFooter>
                      {t(
                        "Configure your provider to POST an empty body to /api/v1/bots/inbox-signal with Authorization: Bearer <key> and a unique Idempotency-Key header. The key appears once. Active waits also check every two minutes.",
                      )}
                    </SettingsFooter>
                    {view.signalKey && (
                      <SettingsRow
                        title={t("Copy signal key")}
                        detail={keyNotice}
                        onPress={() =>
                          void setStringAsync(view.signalKey!).then(
                            (copied) => setKeyNotice(copied ? t("Copied") : t("Could not copy")),
                            () => setKeyNotice(t("Could not copy")),
                          )
                        }
                      />
                    )}
                    {view.signalEnabled && (
                      <SettingsRow
                        title={t("Disable instant signal")}
                        disabled={busy}
                        onPress={() => save({ kind: "signal", enabled: false })}
                      />
                    )}
                  </>
                )}
              </>
            )}
            <SettingsRow
              title={t("Mailbox status")}
              value={
                {
                  checked: t("Checked"),
                  off: t("Off"),
                  unavailable: t("Check Replies, the proactive look and Gmail access."),
                  pending: t("Pending"),
                }[view.mailStatus]
              }
            />
          </SettingsGroup>
        )}
        <View />
      </ScrollView>
    </SafeAreaView>
  );
}
