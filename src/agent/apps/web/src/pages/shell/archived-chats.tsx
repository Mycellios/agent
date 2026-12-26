import { Trans, useLingui } from "@lingui/react/macro";
import type { Bot, Group } from "@mycellios/contracts";
import { BotAvatar, Button, GroupAvatar } from "@mycellios/ui-web";
import type { ReactNode } from "react";
import { useState } from "react";
import { SettingsGroup, SettingsRow } from "../../components/SettingsRows";
import { errorText } from "../../lib/user-error";
import { DeleteBotDialog, DeleteItemDialog } from "./dialogs";

export type ArchivedChatsActions = {
  restoreBot: (bot: Bot) => Promise<void>;
  restoreGroup: (group: Group) => Promise<void>;
  deleteBot: (bot: Bot, deleteMemories: boolean) => Promise<void>;
  deleteGroup: (group: Group) => Promise<void>;
};

/** Settings → Archived chats. Its confirmations live here so they open above Settings. */
export function ArchivedChats({
  bots,
  groups,
  restoreBot,
  restoreGroup,
  deleteBot,
  deleteGroup,
}: { bots: Bot[]; groups: Group[] } & ArchivedChatsActions) {
  const { t } = useLingui();
  const [restoring, setRestoring] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingBot, setDeletingBot] = useState<Bot | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<Group | null>(null);

  async function restore(id: string, action: () => Promise<void>) {
    if (restoring) return;
    setRestoring(id);
    setError(null);
    try {
      await action();
    } catch (reason) {
      setError(errorText(reason, t`Could not restore this chat. Try again.`));
    } finally {
      setRestoring(null);
    }
  }

  const row = (id: string, name: string, avatar: ReactNode, onRestore: () => Promise<void>, onDelete: () => void) => (
    <SettingsRow
      key={id}
      label={
        <span className="flex min-w-0 items-center gap-3">
          {avatar}
          <span className="min-w-0 break-words" dir="auto">{name}</span>
        </span>
      }
      control={
        <>
          <Button
            variant="outline"
            size="sm"
            aria-label={t`Restore ${name}`}
            disabled={restoring !== null}
            onClick={() => void restore(id, onRestore)}
          >
            <Trans>Restore</Trans>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            aria-label={t`Delete ${name}`}
            disabled={restoring !== null}
            onClick={onDelete}
          >
            <Trans>Delete</Trans>
          </Button>
        </>
      }
    />
  );

  return (
    <div className="space-y-3" data-testid="archived-chats">
      {bots.length + groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t`No archived chats.`}</p>
      ) : (
        <SettingsGroup>
          {bots.map((bot) =>
            row(
              bot.id,
              bot.name,
              <BotAvatar color={bot.color} identity={bot.id} size={28} status={bot.status} />,
              () => restoreBot(bot),
              () => setDeletingBot(bot),
            ),
          )}
          {groups.map((group) =>
            row(
              group.id,
              group.name,
              <GroupAvatar members={group.members} size={28} />,
              () => restoreGroup(group),
              () => setDeletingGroup(group),
            ),
          )}
        </SettingsGroup>
      )}
      {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
      {deletingBot ? (
        <DeleteBotDialog
          bot={deletingBot}
          onCancel={() => setDeletingBot(null)}
          onConfirm={async (deleteMemories) => {
            await deleteBot(deletingBot, deleteMemories);
            setDeletingBot(null);
          }}
        />
      ) : null}
      {deletingGroup ? (
        <DeleteItemDialog
          item={deletingGroup}
          noun="group"
          onCancel={() => setDeletingGroup(null)}
          onConfirm={async () => {
            await deleteGroup(deletingGroup);
            setDeletingGroup(null);
          }}
        />
      ) : null}
    </div>
  );
}
