import { useLingui } from "@lingui/react/macro";
import type { DirectModel } from "@mycellios/contracts";
import { Button, OptionSelect, Textarea } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Menu } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  beginComposerDraftSubmission, readComposerDraft, scheduleComposerDraft,
  settleComposerDraftSubmission, subscribeComposerDraftAccepted,
} from "../../lib/composer-draft";
import type { RpcClient } from "../../lib/rpc";

// The event bridge only authorizes its provisioned Mico.
export function canUseDirectChat(user: string | undefined, guest: boolean) {
  return !!user && !guest && !user.startsWith("ed_");
}

const modelKey = (model: DirectModel) => JSON.stringify([model.provider, model.credentialId, model.id]);
export const directListKey = (user: string, space: string) => ["direct-list", user, space];

export function DirectChat({ rpc, user, space, id, draft, projectId, onMenu, onConnect, onSaved, settingsOpen }: {
  rpc: RpcClient; user: string; space: string; id: string; draft: boolean; projectId: string | null;
  onMenu(): void; onConnect(): void; onSaved(): void; settingsOpen: boolean;
}) {
  const { t } = useLingui();
  const client = useQueryClient();
  const key = ["direct-history", user, space, id];
  const history = useQuery({ queryKey: key, queryFn: ({ signal }) => rpc.development.directRead({ id }, { signal }),
    enabled: !draft, retry: false, gcTime: 0 });
  const models = useQuery({ queryKey: ["direct-models", user, space],
    queryFn: ({ signal }) => rpc.development.directModels({}, { signal }), enabled: !settingsOpen, staleTime: 0, retry: false });
  const [selection, select] = useState<string>();
  const draftKey = JSON.stringify(["direct", user, space, id]);
  const [text, setText] = useState(() => readComposerDraft(draftKey));
  useEffect(() => subscribeComposerDraftAccepted(draftKey, sent => {
    setText(current => current === sent ? "" : current);
  }), [draftKey]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const pending = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "nearest" }); }, [history.data, busy]);
  const choices = models.data ?? [];
  const selected = selection ?? (history.data ? modelKey(history.data.model) : choices[0] && modelKey(choices[0]));
  const model = choices.find(m => modelKey(m) === selected);
  const ready = draft || !!history.data;
  const messages = history.data?.messages ?? [];
  const full = messages.length >= 400;
  async function send() {
    if (!ready || full || !model || pending.current || !text.trim()) return;
    pending.current = true;
    const submission = beginComposerDraftSubmission(draftKey, text);
    setBusy(true);
    setError("");
    try {
      const result = await rpc.development.directSend({
        id, projectId, model: { id: model.id, provider: model.provider, credentialId: model.credentialId },
        revision: history.data?.revision ?? 0, text,
      });
      settleComposerDraftSubmission(draftKey, submission, true);
      void client.invalidateQueries({ queryKey: directListKey(user, space) });
      if (!alive.current) return;
      client.setQueryData(key, result);
      if (draft) onSaved();
    } catch {
      settleComposerDraftSubmission(draftKey, submission, false);
      if (!alive.current) return;
      setError(t`Could not send the message. Check your connection and try again.`);
      if (!draft) void history.refetch();
    } finally {
      pending.current = false;
      if (alive.current) setBusy(false);
    }
  }
  return <>
    <header className="rk-conversation-header rk-window-buttons-clear flex h-[51px] shrink-0 items-center gap-2 border-b px-3">
      <Button className="md:hidden" variant="ghost" size="icon" aria-label={t`Open navigation`} onClick={onMenu}><Menu size={18} /></Button>
      {choices.length ? <OptionSelect aria-label={t`Model`} className="min-w-0 max-w-sm" disabled={busy || !ready}
        value={model ? selected! : ""} onValueChange={select}
        options={[...(!model ? [{ label: t`Choose a model`, value: "", disabled: true }] : []),
          ...choices.map(m => ({ label: m.label, value: modelKey(m) }))]} />
        : <span className="text-sm font-medium">{models.isPending ? t`Loading…` : t`Choose a model`}</span>}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-5 px-5 py-6">
        {!ready ? history.isError ? <Button className="m-auto" onClick={() => void history.refetch()}>{t`Try again`}</Button>
          : <p className="m-auto">{t`Loading…`}</p>
          : !messages.length && !busy && <h2 className="m-auto text-xl font-medium">{t`Write to start`}</h2>}
        {messages.map((message, index) => <p key={index} dir="auto"
          className={`whitespace-pre-wrap break-words text-[15px] leading-relaxed ${message.role === "user" ? "ms-auto max-w-[85%] rounded-2xl bg-muted px-4 py-2" : ""}`}>{message.text}</p>)}
        {busy && <><p className="ms-auto max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2">{text}</p>
          <span role="status">{t`Loading…`}</span></>}
        <div ref={bottom} />
      </div>
    </div>
    <form className="mx-auto w-full max-w-3xl px-4 pb-5" onSubmit={e => { e.preventDefault(); void send(); }}>
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      {full && <p role="status">{t`Conversation limit reached. Start a new chat.`}</p>}
      {models.isError ? <Button type="button" variant="ghost" onClick={() => void models.refetch()}>{t`Try again`}</Button>
        : !models.isPending && !model && <Button type="button" variant="ghost" onClick={onConnect}>{t`Connect provider`}</Button>}
      <div className="flex items-end gap-2 rounded-3xl border bg-background p-2">
        <Textarea aria-label={t`Write to start`} placeholder={t`Write to start`} value={busy ? "" : text} maxLength={16000}
          disabled={busy || !ready || full} rows={1} className="max-h-48 min-h-10 flex-1 resize-none border-0 shadow-none"
          onChange={e => {
            setText(e.target.value);
            scheduleComposerDraft(draftKey, e.target.value);
          }} onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
          }} />
        <Button type="submit" size="icon" className="rounded-full" aria-label={t`Send`}
          disabled={!model || !ready || full || busy || !text.trim()}><ArrowUp size={18} /></Button>
      </div>
    </form>
  </>;
}
