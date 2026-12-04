import { useLingui } from "@lingui/react/macro";
import { Button, Textarea } from "@mycellios/ui-web";
import type { FormEvent, KeyboardEvent, ReactElement } from "react";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { appPath } from "../lib/app-path";
import { authClient } from "../lib/auth";
import { desktopBridge } from "../lib/desktop";
import type { QuickAskBot } from "../lib/quick-ask";
import { chooseQuickAskBot } from "../lib/quick-ask";
import { rpc } from "../lib/rpc";

const QUICK_ASK_LIMIT = 8000;

/**
 * Desktop's Quick Ask prompt. The question goes through the normal thread send, so the
 * answer stays in that Mico's chat, which the main window then shows.
 */
export function QuickAskPage(): ReactElement {
  const { t } = useLingui();
  const userId = authClient.useSession().data?.user?.id ?? "";
  const [params] = useSearchParams();
  const requested = params.get("bot");
  const [bots, setBots] = useState<QuickAskBot[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const delivered = useRef(false);
  const nonce = useRef("");
  if (!nonce.current) nonce.current = crypto.randomUUID();
  const bot = bots ? chooseQuickAskBot(bots, requested) : null;
  const name = bot?.name ?? "";
  const label = bot ? t`Ask ${name}` : t`Ask a Mico`;

  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    setBots(null);
    setLoadFailed(false);
    void rpc.bots.list().then(
      (list) => {
        if (cancelled) return;
        setBots(list.map(({ id, name, archivedAt, pinned }) => ({ id, name, archivedAt, pinned })));
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [userId, attempt]);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") void desktopBridge()?.quickAsk?.close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function openConversation(botId: string): Promise<void> {
    const quickAsk = desktopBridge()?.quickAsk;
    if (quickAsk) await quickAsk.sent(botId);
    else window.location.assign(appPath(`/app/${encodeURIComponent(botId)}`));
  }

  async function submit(event?: FormEvent): Promise<void> {
    event?.preventDefault();
    const question = text.trim();
    if (!bot || !question || sending || delivered.current) return;
    setSending(true);
    setError("");
    try {
      // A retry keeps the same nonce, so an uncertain first send is never delivered twice.
      await rpc.threads.send({ botId: bot.id, text: question, clientNonce: nonce.current });
      delivered.current = true;
      await openConversation(bot.id);
    } catch {
      setError(delivered.current ? t`Could not open the chat.` : t`Could not send. Try again.`);
    } finally {
      setSending(false);
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit();
    }
  }

  return (
    <main
      data-quick-ask=""
      className="app-drag flex h-full flex-col justify-center gap-2 bg-background px-3 text-foreground"
    >
      {!userId ? (
        <p className="app-no-drag">{t`Sign in to ask a Mico.`}</p>
      ) : loadFailed ? (
        <div className="app-no-drag flex items-center justify-between gap-3">
          <p>{t`Could not load Micos.`}</p>
          <Button type="button" onClick={() => setAttempt((value) => value + 1)}>{t`Retry`}</Button>
        </div>
      ) : bots && !bot ? (
        <p className="app-no-drag">{t`No Mico yet.`}</p>
      ) : (
        <form className="app-no-drag flex items-end gap-2" onSubmit={(event) => void submit(event)}>
          <Textarea
            autoFocus
            value={text}
            maxLength={QUICK_ASK_LIMIT}
            placeholder={label}
            aria-label={label}
            disabled={!bot || sending || delivered.current}
            className="min-h-16 flex-1"
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
          />
          <Button type="submit" disabled={!bot || sending || delivered.current || !text.trim()}>
            {sending ? t`Sending…` : t`Ask`}
          </Button>
        </form>
      )}
      {error ? (
        <p className="app-no-drag text-sm text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </main>
  );
}
