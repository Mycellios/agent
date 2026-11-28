import { Plural, Trans, useLingui } from "@lingui/react/macro";
import type { Bot } from "@mycellios/contracts";
import {
  BotAvatar,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@mycellios/ui-web";
import { useMemo } from "react";
import { sharedDraftText, type SharedContent } from "../../lib/shared-content";

/**
 * "Share to…" for content from the phone's share sheet. Choosing a Mico only fills its
 * composer draft and pending attachments; the person still reviews and presses Send.
 */
export function ShareToMicoDialog({
  bots,
  initialBotId,
  content,
  onCancel,
  onChoose,
}: {
  bots: readonly Pick<Bot, "id" | "name" | "color" | "status">[];
  initialBotId?: string | null;
  content: SharedContent;
  onCancel: () => void;
  onChoose: (botId: string) => void;
}) {
  const { t } = useLingui();
  const ordered = useMemo(() => {
    const recent = bots.find((bot) => bot.id === initialBotId);
    return recent ? [recent, ...bots.filter((bot) => bot.id !== recent.id)] : [...bots];
  }, [bots, initialBotId]);
  const preview = sharedDraftText(content);
  const fileCount = content.files.length;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent showCloseButton={false} data-testid="share-to-mico">
        <DialogHeader>
          <DialogTitle>
            <Trans>Share to…</Trans>
          </DialogTitle>
          <DialogDescription>
            <Trans>It opens as a draft. Nothing is sent until you choose Send.</Trans>
          </DialogDescription>
        </DialogHeader>
        {preview || fileCount ? (
          <div className="rounded-md bg-muted px-3 py-2 text-[13px] text-muted-foreground">
            {preview ? <p className="line-clamp-3 break-words whitespace-pre-line">{preview}</p> : null}
            {fileCount ? (
              <p className={preview ? "mt-1" : undefined}>
                <Plural value={fileCount} one="# file" other="# files" />
              </p>
            ) : null}
          </div>
        ) : null}
        {ordered.length ? (
          <ul aria-label={t`Micos`} className="-mx-1 max-h-[min(50vh,320px)] overflow-y-auto">
            {ordered.map((bot) => (
              <li key={bot.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2.5 rounded-md px-2 py-2 text-left text-[14px] text-foreground hover:bg-accent"
                  onClick={() => onChoose(bot.id)}
                >
                  <BotAvatar color={bot.color} identity={bot.id} size={24} status={bot.status} />
                  <span className="min-w-0 flex-1 truncate">{bot.name}</span>
                  {bot.id === initialBotId ? (
                    <span className="shrink-0 text-[12px] text-muted-foreground">
                      <Trans>Last used</Trans>
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[13.5px] text-muted-foreground">
            <Trans>Create a Mico in this Space first, then share again.</Trans>
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            <Trans>Cancel</Trans>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
