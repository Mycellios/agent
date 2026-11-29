import { Trans, useLingui } from "@lingui/react/macro";
import type { PrivateAttachment, PrivateMessage, PrivateMico, PrivateMicosBridge } from "@mycellios/contracts";
import { ATTACHMENT_MAX_COUNT } from "@mycellios/contracts";
import { ChatMarkdown, LinkFaviconsContext, RemoteImagesContext, type LinkFavicons } from "@mycellios/chat-ui/web";
import { Button, Textarea } from "@mycellios/ui-web";
import { ArrowUp, Paperclip, Square, X } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { withoutImages } from "../lib/guest-chat";
import { privateActivityText, privateErrorText } from "../lib/private-micos";

/** Nothing in a private chat asks a server about the sites a reply links to or shows. */
const noFavicons: LinkFavicons = { load: async () => ({ icon: null }) };

function AttachmentChips({ files, onRemove }: { files: PrivateAttachment[]; onRemove?(path: string): void }) {
  const { t } = useLingui();
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={t`Attached files`}>
      {files.map((file) => {
        const name = file.name;
        return (
          <li key={file.path} className="flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs" data-attachment={file.path}>
            <Paperclip className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{name}</span>
            {onRemove ? (
              <button type="button" className="shrink-0 rounded p-0.5 hover:bg-background" aria-label={t`Remove ${name}`} onClick={() => onRemove(file.path)}>
                <X className="size-3" aria-hidden />
              </button>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * A Private Mico's conversation (specs/private-mico/spec.md). It reads and writes only through
 * Desktop's private bridge: no RPC client, realtime stream or upload path is mounted here.
 * Attachments are picked in Desktop's own dialog and copied into the Mico's folder on this PC.
 */
export function PrivateMicoChat({ bridge, mico, conversationId }: { bridge: PrivateMicosBridge; mico: PrivateMico; conversationId: string }) {
  const { t } = useLingui();
  const [messages, setMessages] = useState<PrivateMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [files, setFiles] = useState<PrivateAttachment[]>([]);
  const [answer, setAnswer] = useState<string | null>(null);
  const [activity, setActivity] = useState("");
  const [state, setState] = useState<"queued" | "running" | "idle">("idle");
  const [error, setError] = useState("");
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setMessages([]);
    setAnswer(null);
    setState("idle");
    setError("");
    const add = (message: PrivateMessage) =>
      setMessages((list) => (list.some((item) => item.id === message.id) ? list : [...list, message].sort((a, b) => a.seq - b.seq)));
    const stop = bridge.onEvent((event) => {
      if (!current) return;
      if (event.type === "message" && event.message.conversationId === conversationId) {
        add(event.message);
        if (event.message.role === "assistant") setAnswer(null);
      } else if (event.type === "draft" && event.conversationId === conversationId) setAnswer(event.text);
      else if (event.type === "activity" && event.conversationId === conversationId) setActivity(event.text);
      else if (event.type === "state" && event.conversationId === conversationId) {
        setState(event.state);
        if (event.state === "idle") {
          setAnswer(null);
          setActivity("");
        }
        setError(event.error ? privateErrorText(new Error(event.error)) : "");
      }
    });
    void bridge
      .messages({ conversationId })
      .then((list) => { if (current) for (const message of list) add(message); })
      .catch((cause) => { if (current) setError(privateErrorText(cause)); });
    return () => {
      current = false;
      stop();
    };
  }, [bridge, conversationId]);

  useEffect(() => {
    transcript.current?.scrollTo?.({ top: transcript.current.scrollHeight });
  }, [messages, answer]);

  const busy = state !== "idle";
  const name = mico.name;

  async function send(event?: FormEvent) {
    event?.preventDefault();
    const text = draft.trim(), attached = files;
    if (!text && !attached.length) return;
    setDraft("");
    setFiles([]);
    setError("");
    try {
      await bridge.send({
        conversationId, text, clientId: crypto.randomUUID(),
        ...(attached.length ? { attachments: attached.map((file) => file.path) } : {}),
      });
    } catch (cause) {
      setDraft(text);
      setFiles(attached);
      setError(privateErrorText(cause));
    }
  }

  async function attach() {
    setError("");
    try {
      const picked = await bridge.attach(conversationId);
      setFiles((list) => [...list, ...picked.filter((file) => !list.some((item) => item.path === file.path))].slice(0, ATTACHMENT_MAX_COUNT));
    } catch (cause) {
      setError(privateErrorText(cause));
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  }

  return (
    <RemoteImagesContext.Provider value={false}>
      <LinkFaviconsContext.Provider value={noFavicons}>
        <div className="flex min-h-0 flex-1 flex-col" data-private-chat>
          <div ref={transcript} className="min-h-0 flex-1 overflow-y-auto" aria-live="polite">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-6">
              {messages.length === 0 && answer === null ? (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  <Trans>Everything you write here stays on this PC.</Trans>
                </p>
              ) : null}
              {messages.map((message) =>
                message.role === "user" ? (
                  <div key={message.id} className="ml-auto flex max-w-[85%] flex-col gap-2 whitespace-pre-wrap rounded-2xl bg-secondary px-4 py-2.5 text-sm" data-role="user">
                    {message.text ? <span>{message.text}</span> : null}
                    {message.attachments?.length ? <AttachmentChips files={message.attachments} /> : null}
                  </div>
                ) : (
                  <div key={message.id} className="max-w-full text-sm" data-role="assistant">
                    <ChatMarkdown>{withoutImages(message.text)}</ChatMarkdown>
                    {message.incomplete ? <p className="mt-1 text-xs text-muted-foreground"><Trans>Stopped before it finished.</Trans></p> : null}
                  </div>
                ),
              )}
              {busy ? (
                <div className="max-w-full text-sm" data-role="assistant" aria-busy="true">
                  {answer ? <ChatMarkdown streaming>{withoutImages(answer)}</ChatMarkdown> : (
                    <p className="text-muted-foreground">{activity ? privateActivityText(activity) : state === "queued" ? t`Waiting…` : t`${name} is thinking…`}</p>
                  )}
                </div>
              ) : null}
              {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
            </div>
          </div>
          <form onSubmit={(event) => void send(event)} className="border-t border-border px-4 pb-4 pt-3">
            {files.length ? (
              <div className="mx-auto mb-2 w-full max-w-3xl">
                <AttachmentChips files={files} onRemove={(path) => setFiles((list) => list.filter((file) => file.path !== path))} />
              </div>
            ) : null}
            <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
              <Button type="button" variant="ghost" size="icon-lg" aria-label={t`Attach files from this PC`} onClick={() => void attach()}>
                <Paperclip />
              </Button>
              <Textarea
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={onKeyDown}
                rows={1}
                placeholder={t`Message ${name}`}
                aria-label={t`Message ${name}`}
                className="max-h-48 min-h-11 resize-none"
              />
              {busy ? (
                <Button type="button" variant="secondary" size="icon-lg" aria-label={t`Stop`} onClick={() => void bridge.stop(conversationId).catch(() => undefined)}>
                  <Square />
                </Button>
              ) : null}
              <Button type="submit" size="icon-lg" aria-label={t`Send`} disabled={!draft.trim() && !files.length}>
                <ArrowUp />
              </Button>
            </div>
          </form>
        </div>
      </LinkFaviconsContext.Provider>
    </RemoteImagesContext.Provider>
  );
}
