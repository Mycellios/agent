import { useState } from "react";
import { useLingui } from "@lingui/react/macro";
import type { AssistanceUpdate, AssistanceView } from "@mycellios/contracts";
import { Button, Disclosure, OptionSelect, Switch } from "@mycellios/ui-web";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";

type Change = AssistanceUpdate["change"];
type Props = {
  botId: string;
  view: AssistanceView;
  busy: boolean;
  save: (change: Change) => void;
  control: (patch: Partial<AssistanceView["controls"]>) => void;
};

export function PrimarySources({ botId, view, busy, save, control }: Props) {
  const { t } = useLingui();
  const [disconnecting, setDisconnecting] = useState(false);
  const bot = view.bots.find((b) => b.id === botId);
  if (!bot) return null;
  const { controls, mailboxes, githubAccounts = [], settings } = view;
  const personal = [...mailboxes, ...githubAccounts].filter((a) => a.personal);
  const canLink = !busy && settings.enabled && settings.waiting && view.available;
  const action = (source: (typeof personal)[number]) =>
    mailboxes.includes(source) ? t`Use Gmail` : t`Use GitHub`;
  const direct = (sources: typeof mailboxes, id?: string | null) =>
    sources.filter((a) => !a.personal || a.id === id).map((a) => ({ value: a.id, label: a.name }));
  const mailboxOptions = direct(mailboxes, controls.mailboxId);
  const githubOptions = direct(githubAccounts, view.githubId);
  return (
    <Disclosure
      collapsibleInSettings
      summary={t`Replies, drafts and GitHub`}
      summaryClassName="min-h-11 w-full justify-between text-sm font-medium"
    >
      {!view.primaryId ? (
        <SettingsRow
          label={bot.name}
          description={t`Allow suggestions from this private chat. Your alert preferences apply. Nothing is sent.`}
          control={
            <Button
              variant="secondary"
              size="sm"
              disabled={busy || !view.canConnectChat}
              onClick={() => save({ kind: "connectChat", botId, version: bot.version })}
            >{t`Allow`}</Button>
          }
        />
      ) : (
        <SettingsGroup>
          <SettingsRow
            layout="inline"
            label={t`Private AI drafts`}
            description={t`Use your Mico’s model during budgeted reviews of new private chat messages. Mail stays out of the model. No extra requests.`}
            control={
              <Switch
                aria-label={t`Private AI drafts`}
                disabled={busy || (!view.drafts && (!settings.enabled || controls.limit === 0))}
                checked={!!view.drafts}
                onCheckedChange={(enabled) => save({ kind: "drafts", enabled })}
              />
            }
          />
          {personal.length > 0 && view.canUseActiveAccount && settings.waiting && (
            <div className="space-y-3 py-3">
              <p className="text-sm text-muted-foreground">{t`Use the active account for read-only checks of replies, Sent or linked pull requests. Nothing is sent.`}</p>
              <div className="flex flex-wrap gap-2">
                {personal.map((a) => {
                  const linked = a.id === controls.mailboxId || a.id === view.githubId;
                  if (
                    linked &&
                    (mailboxes.includes(a)
                      ? view.mailStatus !== "unavailable"
                      : view.githubAvailable)
                  )
                    return null;
                  return (
                    <Button
                      key={a.id}
                      size="sm"
                      variant="secondary"
                      disabled={!canLink}
                      onClick={() => save({ kind: "activeAccount", id: a.id, version: a.version })}
                    >
                      {action(a)} · <span className="max-w-40 truncate">{a.name}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
          {(mailboxOptions.length > 0 || controls.mailboxId) && (
            <SettingsRow
              label={t`Read replies and approvals in Gmail`}
              description={
                controls.mailboxId
                  ? {
                      off: t`Off`,
                      pending: t`Waiting for a matching plan`,
                      checked: view.checkedAt
                        ? new Date(view.checkedAt).toLocaleString()
                        : t`Checked`,
                      unavailable: t`Source unavailable`,
                    }[view.mailStatus]
                  : undefined
              }
              control={
                controls.mailboxId &&
                !mailboxOptions.some((a) => a.value === controls.mailboxId) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => control({ mailboxId: null })}
                  >{t`Remove mailbox`}</Button>
                ) : (
                  <OptionSelect
                    aria-label={t`Read replies and approvals in Gmail`}
                    disabled={busy || (!canLink && !controls.mailboxId)}
                    value={controls.mailboxId ?? ""}
                    options={[{ value: "", label: t`Off` }, ...mailboxOptions]}
                    onValueChange={(id) => control({ mailboxId: id || null })}
                  />
                )
              }
            />
          )}
          {controls.mailboxId && (
            <>
              <SettingsRow
                layout="inline"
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
              {view.signalEnabled && (
                <Button
                  disabled={busy}
                  onClick={() => save({ kind: "signal", enabled: false })}
                >{t`Disable instant signal`}</Button>
              )}
            </>
          )}
          {(githubOptions.length > 0 || view.githubId) && (
            <SettingsRow
              label={t`GitHub checks`}
              description={
                view.githubId && !view.githubAvailable ? t`Source unavailable` : t`Read only`
              }
              control={
                view.githubId && !githubOptions.some((a) => a.value === view.githubId) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => save({ kind: "github", id: null, version: null })}
                  >{t`Disconnect GitHub checks`}</Button>
                ) : (
                  <OptionSelect
                    aria-label={t`GitHub checks`}
                    disabled={busy || (!canLink && !view.githubId)}
                    value={view.githubId ?? ""}
                    options={[{ value: "", label: t`Off` }, ...githubOptions]}
                    onValueChange={(id) =>
                      save({
                        kind: "github",
                        id: id || null,
                        version: githubAccounts.find((a) => a.id === id)?.version ?? null,
                      })
                    }
                  />
                )
              }
            />
          )}
          {view.linkedChat && (
            <SettingsRow
              label={t`Private chat`}
              description={
                disconnecting
                  ? t`Disconnecting clears feedback and linked permissions. Your chats stay intact.`
                  : bot.name
              }
              control={
                <>
                  {disconnecting && (
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => setDisconnecting(false)}
                    >{t`Cancel`}</Button>
                  )}
                  <Button
                    variant={disconnecting ? "destructive" : "ghost"}
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      if (!disconnecting) return setDisconnecting(true);
                      setDisconnecting(false);
                      save({ kind: "select", botId: null, version: null });
                    }}
                  >{t`Disconnect`}</Button>
                </>
              }
            />
          )}
        </SettingsGroup>
      )}
    </Disclosure>
  );
}
