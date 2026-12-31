import { Trans, useLingui } from "@lingui/react/macro";
import type { MessageReaction, ThreadMessage } from "@mycellios/contracts";
import { canReactToThreadMessage, MESSAGE_REACTIONS } from "@mycellios/contracts";
import { canMarkMessageUnread } from "@mycellios/core";
import {
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@mycellios/ui-web";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetTitle,
  SheetTrigger,
} from "@mycellios/ui-web/components/ui/sheet";
import {
  Brain,
  Repeat2,
  Copy,
  Hash,
  MessageSquareDot,
  MoreHorizontal,
  Pin,
  PinOff,
  Reply,
  Smile,
  Split,
  TextCursorInput,
  Trash2,
  Users,
  Volume2,
  Square,
  X,
} from "lucide-react";
import { useContext, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MessagePinsContext } from "../../components/PinnedMessages";
import { MemoryRecallChip, MemoryRecallCount, useMemoryRecall } from "../../components/memory/MemoryRecall";
import { SEND_TO_GROUP_MENU_LIMIT, SendToGroupContext } from "../../components/SendToGroup";
import { MessageHoverMetadata, MessageTime } from "../../components/MessageHoverMetadata";
import { writeClipboardText } from "../../lib/copy-text";
import { copyableMessageText } from "../../lib/message-text";
import { type ReplyPlayback, readableReplyText } from "../../lib/reply-playback";

type MessageActions = {
  message: ThreadMessage;
  playback?: ReplyPlayback;
  onReply: (message: ThreadMessage) => void;
  onMarkUnread: (message: ThreadMessage) => void;
  markedUnread?: boolean;
  onAddRoutine?: (name: string, prompt: string) => void;
  onReact: (message: ThreadMessage, reaction: MessageReaction) => Promise<void>;
  onDelete?: (message: ThreadMessage) => void;
};

function ReadReplyAction({
  message,
  playback,
  touch,
}: Pick<MessageActions, "message" | "playback"> & { touch?: boolean }) {
  const { t } = useLingui();
  const descriptionId = useId();
  if (!playback) return null;
  const text = readableReplyText(message);
  if (!text) return null;
  const speaking = playback.speakingMessageId === message.id;
  const warn = playback.provider && !speaking;
  const label = speaking ? t`Stop speaking` : t`Speak this reply`;
  const props = {
    "aria-label": label,
    "aria-describedby": warn ? descriptionId : undefined,
    onClick: () => playback.speak(message, text),
  };
  const content = (
    <>
      {speaking ? <Square size={15} aria-hidden /> : <Volume2 size={15} aria-hidden />}
      <span className="min-w-0 whitespace-normal text-start">
        {label}
        {warn && (
          <span
            id={descriptionId}
            className="mt-0.5 block max-w-56 text-xs font-normal text-muted-foreground"
          >
            {t`Reply text is sent to your connected voice provider, which may charge your account.`}
          </span>
        )}
      </span>
    </>
  );
  return touch ? (
    <SheetClose render={<Button variant="ghost" className="h-auto py-2" />} {...props}>
      {content}
    </SheetClose>
  ) : (
    <DropdownMenuItem {...props}>{content}</DropdownMenuItem>
  );
}

function copyMessage(message: ThreadMessage) {
  const text = copyableMessageText(message);
  if (text) void writeClipboardText(text);
}

/** The run that answered a message, or the message itself when it has none. */
function copyRequestId(message: ThreadMessage) {
  const id = message.runId ?? message.id;
  if (id) void writeClipboardText(id);
}

function SelectTextDialog({ text, onClose }: { text: string | null; onClose: () => void }) {
  const { t } = useLingui();
  return (
    <Dialog
      open={text !== null}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogTitle>{t`Select text`}</DialogTitle>
        <textarea
          readOnly
          value={text ?? ""}
          aria-label={t`Select text`}
          className="max-h-[55dvh] min-h-[8rem] w-full resize-none overflow-auto rounded-lg border border-border bg-background p-3 text-sm text-foreground"
        />
        <div className="flex justify-end">
          <DialogClose render={<Button variant="secondary" size="sm" />}>{t`Done`}</DialogClose>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function MessageMetadata({ message, onOpen }: { message: ThreadMessage; onOpen?: () => void }) {
  const { i18n } = useLingui();
  return (
    <div className="flex shrink-0 items-center gap-1 px-1">
      <MessageTime createdAt={message.createdAt} locale={i18n.locale} />
      {message.role === "bot" && !message.progress && !message.id.includes(":") ? (
        <MemoryRecallChip messageId={message.id} onOpen={onOpen} />
      ) : null}
    </div>
  );
}

export function MessageTouchActions({
  message,
  playback,
  onReply,
  onMarkUnread,
  markedUnread,
  onReact,
  onAddRoutine,
  onDelete,
  children,
}: MessageActions & { children: ReactNode }) {
  const { t } = useLingui();
  const sendToGroup = useContext(SendToGroupContext);
  const pins=useContext(MessagePinsContext);
  const pinnable=Boolean(pins && !message.id.includes(":") && (message.role==="user"||message.role==="bot"));
  const pinned=pins?.ids.has(message.id)??false;
  const [open, setOpen] = useState(false);
  const [selectText, setSelectText] = useState<string | null>(null);
  const text = copyableMessageText(message);
  // A pending touch hold blocks the browser's text selection so its own copy
  // toolbar cannot replace the actions sheet. While the sheet is open, the
  // message keeps that block: the browser's long press outlives the open.
  const [holding, setHolding] = useState(false);
  const pointer = useRef<"touch" | "mouse" | "pen" | null>(null);
  const press = useRef<{ timer: number; x: number; y: number } | null>(null);
  const cancelHold = () => {
    window.clearTimeout(press.current?.timer);
    press.current = null;
    setHolding(false);
  };
  useEffect(() => () => window.clearTimeout(press.current?.timer), []);
  const holdableTarget = (target: EventTarget | null) =>
    target instanceof Element &&
    !target.closest("a, button, input, textarea, select, summary, [role=button], [contenteditable=true]");
  const openActions = () => {
    // Drop a selection the long press started, or the browser keeps its menu up.
    window.getSelection()?.removeAllRanges();
    setOpen(true);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setHolding(false);
      }}
    >
      <div
        className="[&_[data-quote-message-id]]:[-webkit-touch-callout:none]"
        style={holding || open ? { userSelect: "none", WebkitUserSelect: "none" } : undefined}
        onPointerDown={(event) => {
          pointer.current = event.pointerType as typeof pointer.current;
          if (event.pointerType !== "touch" || !event.isPrimary || !holdableTarget(event.target)) return;
          if (window.getSelection()?.toString()) return;
          cancelHold();
          setHolding(true);
          press.current = {
            x: event.clientX,
            y: event.clientY,
            timer: window.setTimeout(() => {
              press.current = null;
              openActions();
            }, 450),
          };
        }}
        onPointerMove={(event) => {
          if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 10)
            cancelHold();
        }}
        onPointerUp={cancelHold}
        onPointerCancel={cancelHold}
        onPointerLeave={cancelHold}
        onContextMenu={(event) => {
          if (!holdableTarget(event.target)) return;
          // A touch long press is the message hold; never let the browser's
          // text-selection menu take it. A mouse right click keeps text
          // selection when the reader already selected something.
          if (pointer.current !== "touch" && window.getSelection()?.toString()) return;
          event.preventDefault();
          cancelHold();
          openActions();
        }}
      >
        {children}
        <SheetTrigger className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:bottom-0 focus-visible:z-20 focus-visible:rounded-md focus-visible:bg-popover focus-visible:p-2 focus-visible:text-sm">
          {t`Message actions`}
        </SheetTrigger>
      </div>
      <SheetContent side="bottom" showCloseButton={false} className="max-h-[80dvh] gap-2 overflow-y-auto overscroll-contain rounded-t-2xl px-5 pt-3 pb-[max(1.25rem,env(safe-area-inset-bottom))] motion-reduce:transition-none">
        <div className="flex min-h-12 items-center justify-between gap-2">
          <SheetTitle className="min-w-0 wrap-anywhere">{t`Message actions`}</SheetTitle>
          <MessageMetadata message={message} onOpen={() => setOpen(false)} />
          <SheetClose render={<Button variant="ghost" size="icon" className="size-12" aria-label={t`Close`} />}><X /></SheetClose>
        </div>
        {canReactToThreadMessage(message) ? (
          <div role="group" aria-label={t`Reactions`} className="flex flex-wrap gap-1">
            {MESSAGE_REACTIONS.map((emoji) => (
              <SheetClose key={emoji} aria-label={emoji} className="rk-emoji grid size-11 place-items-center rounded-lg text-2xl hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring" onClick={() => void onReact(message, emoji)}>
                {emoji}
              </SheetClose>
            ))}
          </div>
        ) : null}
        <div className="flex flex-col [&_button]:min-h-12 [&_button]:justify-start">
          {pinnable?<SheetClose render={<Button variant="ghost" disabled={pins!.busy} />} onClick={()=>pins!.set(message.id,!pinned)}>{pinned?<PinOff/>:<Pin/>}{pinned?t`Unpin message`:t`Pin message`}</SheetClose>:null}
          <SheetClose render={<Button variant="ghost" />} onClick={() => onReply(message)}><Reply />{t`Reply`}</SheetClose>
          {onAddRoutine && message.role === "user" && copyableMessageText(message) ? <SheetClose render={<Button variant="ghost" />} onClick={() => onAddRoutine(copyableMessageText(message).slice(0, 80), copyableMessageText(message))}><Repeat2 />{t`Repeat automatically`}</SheetClose> : null}
          {text ? <SheetClose render={<Button variant="ghost" />} onClick={() => copyMessage(message)}><Copy />{t`Copy`}</SheetClose> : null}
          <ReadReplyAction message={message} playback={playback} touch />
          {text ? <SheetClose render={<Button variant="ghost" />} onClick={() => setSelectText(text)}><TextCursorInput />{t`Select text`}</SheetClose> : null}
          <SheetClose render={<Button variant="ghost" />} onClick={() => copyRequestId(message)}><Hash />{t`Copy request ID`}</SheetClose>
          {sendToGroup && copyableMessageText(message) ? sendToGroup.groups.slice(0, SEND_TO_GROUP_MENU_LIMIT).map((group) => {
            const groupName = group.name;
            return <SheetClose key={group.id} render={<Button variant="ghost" />} onClick={() => sendToGroup.send(group.id, copyableMessageText(message))}><Users />{t`Send to ${groupName}`}</SheetClose>;
          }) : null}
          {canMarkMessageUnread(message) && !markedUnread ? (
            <SheetClose render={<Button variant="ghost" />} onClick={() => onMarkUnread(message)}><MessageSquareDot />{t`Mark as unread`}</SheetClose>
          ) : null}
          {onDelete ? <SheetClose render={<Button variant="ghost" className="text-destructive" />} onClick={() => onDelete(message)}>
            <Trash2 />{t`Delete`}
          </SheetClose> : null}
        </div>
      </SheetContent>
      <SelectTextDialog text={selectText} onClose={() => setSelectText(null)} />
    </Sheet>
  );
}

export function MessageHoverActions({
  message,
  playback,
  side,
  onReply,
  onMarkUnread,
  markedUnread = false,
  onReact,
  onAddRoutine,
  onDelete,
  onBranch,
  branchDisabled = false,
}: MessageActions & {
  side: "start" | "end";
  /** Offered on the last Mico message of a finished turn, on wide screens only. */
  onBranch?: (message: ThreadMessage) => void;
  /** The conversation works on a turn: branching waits until it ends. */
  branchDisabled?: boolean;
}) {
  const { t, i18n } = useLingui();
  const sendToGroup = useContext(SendToGroupContext);
  const pins=useContext(MessagePinsContext);
  const pinnable=Boolean(pins && !message.id.includes(":") && (message.role==="user"||message.role==="bot"));
  const pinned=pins?.ids.has(message.id)??false;
  const memoryRecall = useMemoryRecall();
  const recallable = Boolean(memoryRecall && message.role === "bot" && !message.id.includes(":") && !message.progress);
  const reactable = canReactToThreadMessage(message);
  const [moreOpen, setMoreOpen] = useState(false);
  // A narrow chat hides the time and notes beside the message (styles.css), so the menu shows them.
  const railMetadata = useRef<HTMLDivElement>(null);
  const [metadataInMenu, setMetadataInMenu] = useState(false);
  const [reactionsOpen, setReactionsOpen] = useState(false);
  const [selectText, setSelectText] = useState<string | null>(null);
  const text = copyableMessageText(message);

  // Streaming progress bubbles keep hover free for selection / stop clicks.
  if (message.id.startsWith("progress:")) return null;


  const iconButtonClass =
    "grid h-11 w-11 place-items-center text-muted-foreground transition-colors hover:text-foreground [@media(hover:hover)_and_(pointer:fine)]:h-7 [@media(hover:hover)_and_(pointer:fine)]:w-7";
  const directButtonClass = `${iconButtonClass} rk-message-direct-action`;

  return (
    <MessageHoverMetadata pinned={moreOpen || reactionsOpen} side={side}>
      <div ref={railMetadata} className="rk-message-rail-metadata"><MessageMetadata message={message} /></div>
      <div data-testid="message-hover-actions" data-recallable={recallable || undefined} className="flex items-center gap-0.5">
        {reactable ? (
          <Popover open={reactionsOpen} onOpenChange={setReactionsOpen}>
            <PopoverTrigger aria-label={t`React`} className={directButtonClass}>
              <Smile size={15} strokeWidth={1.7} />
            </PopoverTrigger>
            <PopoverContent
              align={side === "end" ? "start" : "end"}
              className="w-auto flex-row gap-0 rounded-2xl p-1.5"
              aria-label={t`Reactions`}
            >
              {MESSAGE_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={emoji}
                  className="rk-emoji grid h-11 w-11 place-items-center rounded-xl text-2xl hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => {
                    setReactionsOpen(false);
                    void onReact(message, emoji);
                  }}
                >
                  {emoji}
                </button>
              ))}
            </PopoverContent>
          </Popover>
        ) : null}
        <button
          type="button"
          aria-label={t`Reply`}
          onClick={() => onReply(message)}
          className={directButtonClass}
        >
          <Reply size={15} strokeWidth={1.7} />
        </button>
        <DropdownMenu open={moreOpen} onOpenChange={(open) => {
          if (open && railMetadata.current) setMetadataInMenu(getComputedStyle(railMetadata.current).display === "none");
          setMoreOpen(open);
        }}>
          <DropdownMenuTrigger aria-label={t`More`} className={iconButtonClass}>
            <MoreHorizontal size={15} strokeWidth={1.7} />
          </DropdownMenuTrigger>
          <DropdownMenuContent align={side === "end" ? "start" : "end"} className="w-auto">
            {metadataInMenu ? <div data-testid="message-menu-metadata" className="flex min-h-7 items-center px-1"><MessageTime createdAt={message.createdAt} locale={i18n.locale} /></div> : null}
            {pinnable?<DropdownMenuItem disabled={pins!.busy} onClick={()=>{setMoreOpen(false);pins!.set(message.id,!pinned);}}>{pinned?<PinOff size={14}/>:<Pin size={14}/>}<span>{pinned?t`Unpin message`:t`Pin message`}</span></DropdownMenuItem>:null}
            {reactable ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger><Smile size={14} /><Trans>Reactions</Trans></DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {MESSAGE_REACTIONS.map(emoji => (
                    <DropdownMenuItem key={emoji} className="rk-emoji" aria-label={emoji} onClick={() => {
                      setMoreOpen(false);
                      void onReact(message, emoji);
                    }}>{emoji}</DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                setMoreOpen(false);
                onReply(message);
              }}
            >
              <Reply size={14} strokeWidth={1.7} />
              <Trans>Reply</Trans>
            </DropdownMenuItem>
            {canMarkMessageUnread(message) && !markedUnread ? (
              <DropdownMenuItem
                onClick={() => {
                  setMoreOpen(false);
                  onMarkUnread(message);
                }}
              >
                <MessageSquareDot size={14} strokeWidth={1.7} />
                <Trans>Mark as unread</Trans>
              </DropdownMenuItem>
            ) : null}
            {onBranch ? <DropdownMenuItem disabled={branchDisabled}
              title={branchDisabled ? t`Wait until the current turn ends to branch this conversation.` : undefined}
              onClick={() => { setMoreOpen(false); onBranch(message); }}>
              <Split size={14} strokeWidth={1.7} />
              <Trans>Branch in new conversation</Trans>
            </DropdownMenuItem> : null}
            {recallable ? <DropdownMenuItem onClick={() => { setMoreOpen(false); memoryRecall!.show(message.id); }}>
              <Brain size={14} strokeWidth={1.7} />
              <Trans>Memory in context</Trans>
              {metadataInMenu ? <MemoryRecallCount messageId={message.id} /> : null}
            </DropdownMenuItem> : null}
            {onAddRoutine && message.role === "user" && copyableMessageText(message) ? <DropdownMenuItem onClick={() => { setMoreOpen(false); onAddRoutine(copyableMessageText(message).slice(0, 80), copyableMessageText(message)); }}>
              <Repeat2 size={14} /><Trans>Repeat automatically</Trans>
            </DropdownMenuItem> : null}
            <DropdownMenuItem onClick={() => copyMessage(message)}>
              <Copy size={14} strokeWidth={1.7} />
              <Trans>Copy</Trans>
            </DropdownMenuItem>
            <ReadReplyAction message={message} playback={playback} />
            {text ? (
              <DropdownMenuItem onClick={() => { setMoreOpen(false); setSelectText(text); }}>
                <TextCursorInput size={14} strokeWidth={1.7} />
                <Trans>Select text</Trans>
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={() => { setMoreOpen(false); copyRequestId(message); }}>
              <Hash size={14} strokeWidth={1.7} />
              <Trans>Copy request ID</Trans>
            </DropdownMenuItem>
            {sendToGroup?.groups.length && copyableMessageText(message) ? (
              <DropdownMenuSub>
                <DropdownMenuSubTrigger data-testid="send-to-group">
                  <Users size={14} strokeWidth={1.7} />
                  <Trans>Send to group</Trans>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {sendToGroup.groups.slice(0, SEND_TO_GROUP_MENU_LIMIT).map((group) => (
                    <DropdownMenuItem
                      key={group.id}
                      onClick={() => {
                        setMoreOpen(false);
                        sendToGroup.send(group.id, copyableMessageText(message));
                      }}
                    >
                      <span dir="auto" className="truncate">{group.name}</span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ) : null}
            {onDelete ? <DropdownMenuItem variant="destructive" onClick={() => onDelete(message)}>
              <Trash2 size={14} aria-hidden="true" /><Trans>Delete</Trans>
            </DropdownMenuItem> : null}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SelectTextDialog text={selectText} onClose={() => setSelectText(null)} />
    </MessageHoverMetadata>
  );
}
