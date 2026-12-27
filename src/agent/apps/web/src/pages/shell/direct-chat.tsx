import { useLingui } from "@lingui/react/macro";
import { CREDIT_MICROUNITS, type DirectModel } from "@mycellios/contracts";
import { Button, OptionSelect, Textarea } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Menu, RefreshCw } from "lucide-react";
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

const modelKey = (model: DirectModel) => JSON.stringify([model.provider, model.credentialId, model.id, model.billing]);
export const directListKey = (user: string, space: string) => ["direct-list", user, space];

export function DirectChat({ rpc, user, space, id, draft, projectId, onMenu, onConnect, onSaved, settingsOpen, headerAction }: {
  rpc: RpcClient; user: string; space: string; id: string; draft: boolean; projectId: string | null;
  onMenu(): void; onConnect(): void; onSaved(): void; settingsOpen: boolean; headerAction?: import("react").ReactNode;
}) {
  const { t, i18n } = useLingui();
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
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [error, setError] = useState("");
  const alive = useRef(true);
  const pending = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  useEffect(() => { bottom.current?.scrollIntoView?.({ block: "nearest" }); }, [history.data, busy]);
  const choices = models.data ?? [];
  const unavailableCatalog = choices[0]?.unavailableCatalog;
  const discoveryFailed = models.isError || !!unavailableCatalog;
  // Pin the initial choice once. A catalog refresh cannot change the payer.
  useEffect(() => {
    if (!draft || selection !== undefined || models.isFetching || settingsOpen) return;
    // After a failed discovery, even recovery requires a deliberate choice.
    if (discoveryFailed) return select("");
    const initial = models.data?.find(m => m.billing === "free") ?? models.data?.find(m => !m.billing);
    if (initial) select(modelKey(initial));
  }, [draft, models.data, models.isFetching, selection, discoveryFailed, settingsOpen]);
  const selected = selection ?? (history.data && modelKey(history.data.model));
  const model = choices.find(m => modelKey(m) === selected);
  const linked = choices.some(m => m.billing);
  const hasPaidModels = choices.some(m => m.billing === "credits");
  const wallet = useQuery({
    queryKey: ["direct-wallet", user, space, choices.find(m => m.billing)?.credentialId],
    queryFn: ({ signal }) => rpc.models.mycelliosAccount({ refresh: true }, { signal }),
    enabled: hasPaidModels && !settingsOpen, retry: false, gcTime: 0, refetchInterval: 60000,
  });
  const account = !wallet.isError && wallet.data?.contributionFundingSupported ? wallet.data : null;
  const balance = account ? Math.max(0, account.availableMicrounits ?? account.balanceMicrounits - (account.reservedMicrounits ?? 0)) : null;
  const blocked = awaitingReply || models.isError || (model?.billing === "credits" && (wallet.isFetching || !balance));
  const ready = draft || !!history.data;
  const messages = history.data?.messages ?? [];
  const full = messages.length >= 400;
  async function send() {
    if (!ready || full || blocked || !model || pending.current || !text.trim()) return;
    pending.current = true;
    const submission = beginComposerDraftSubmission(draftKey, text);
    setBusy(true);
    setError("");
    setAwaitingReply(false);
    try {
      const result = await rpc.development.directSend({
        id, projectId, model: { id: model.id, provider: model.provider, credentialId: model.credentialId, ...(model.billing ? { billing: model.billing } : {}) },
        revision: history.data?.revision ?? 0, text,
      });
      settleComposerDraftSubmission(draftKey, submission, true);
      void client.invalidateQueries({ queryKey: directListKey(user, space) });
      if (!alive.current) return;
      client.setQueryData(key, result);
      if (draft) onSaved();
    } catch (cause) {
      settleComposerDraftSubmission(draftKey, submission, false);
      if (!alive.current) return;
      if (cause && typeof cause === "object" && "code" in cause && cause.code === "DIRECT_PENDING") {
        setAwaitingReply(true);
        return;
      }
      setError(model.billing === "credits"
        ? t`The reply could not be confirmed. Check your Credits before sending again.`
        : t`Could not send the message. Check your connection and try again.`);
      if (!draft) void history.refetch();
    } finally {
      if (model.billing === "credits") {
        window.dispatchEvent(new Event("mycellios:wallet-changed"));
        if (alive.current) void wallet.refetch();
      }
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
          ...choices.map(m => ({ label: m.billing
            ? ["Mycellios", m.billing === "free" ? t`Free` : t`Credits`, m.label, m.priceLabel].filter(Boolean).join(" · ")
            : m.label, value: modelKey(m) }))]} />
        : <span className="text-sm font-medium">{models.isPending ? t`Loading…` : t`Choose a model`}</span>}
      {headerAction}
    </header>
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex min-h-full max-w-3xl flex-col gap-5 px-5 py-6">
        {!ready ? history.isError ? <Button className="m-auto" onClick={() => void history.refetch()}>{t`Try again`}</Button>
          : <p className="m-auto">{t`Loading…`}</p>
          : !messages.length && !busy && <h2 className="m-auto text-xl font-medium">{t`Write to start`}</h2>}
        {messages.map((message, index) => <p key={index} dir="auto"
          className={`whitespace-pre-wrap break-words text-[15px] leading-relaxed ${message.role === "user" ? "rk-direct-user-bubble ms-auto max-w-[85%] rounded-2xl bg-muted px-4 py-2" : ""}`}>{message.text}</p>)}
        {busy && <><p className="rk-direct-user-bubble ms-auto max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2">{text}</p>
          <span role="status">{t`Loading…`}</span></>}
        <div ref={bottom} />
      </div>
    </div>
    <form className="mx-auto w-full max-w-3xl px-4 pb-5" onSubmit={e => { e.preventDefault(); void send(); }}>
      {error && <p role="alert" className="mb-2 text-sm text-destructive">{error}</p>}
      {awaitingReply && <p role="status" className="mb-2 text-sm">{t`Mycellios is checking this request. The reply is pending. Do not resend it.`}</p>}
      {full && <p role="status">{t`Conversation limit reached. Start a new chat.`}</p>}
      <div className="mb-2 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {hasPaidModels ? <span role="status">Mycellios · {t`Credits`} · {wallet.isPending ? t`Loading…`
          : balance === null ? t`Balance unavailable`
          : new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 6 }).format(balance / CREDIT_MICROUNITS)}</span>
          : !linked && !discoveryFailed && !models.isPending && <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={onConnect}>{t`Use my credits`}</Button>}
        {model?.billing === "credits" && model.priceLabel && <span>{model.priceLabel}</span>}
        {!models.isPending && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onConnect}>{t`Connect provider`}</Button>}
        {!models.isPending && <Button type="button" size="icon" variant="ghost" className="size-7"
          aria-label={discoveryFailed || (hasPaidModels && !balance) ? t`Try again` : t`Refresh`}
          disabled={busy || models.isFetching || wallet.isFetching}
          onClick={() => { void models.refetch(); if (hasPaidModels) void wallet.refetch(); }}><RefreshCw size={14} /></Button>}
        {models.isError && <span role="alert">{t`Your providers could not be checked. Retry when the server is reachable.`}</span>}
        {!models.isError && unavailableCatalog && <span role="alert">{unavailableCatalog === "mycellios"
          ? t`Mycellios models are unavailable. Retry or choose a personal connection.`
          : t`Personal models are unavailable. Retry or choose a Mycellios model.`}</span>}
        {!awaitingReply && model?.billing === "credits" && balance === 0 && <span role="status">{t`No Credits available. Choose a free model or a personal provider.`}</span>}
      </div>
      <div className="rk-composer-surface flex items-end gap-2 rounded-3xl border bg-background p-2">
        <Textarea aria-label={t`Write to start`} placeholder={t`Write to start`} value={busy ? "" : text} maxLength={16000}
          disabled={busy || !ready || full} rows={1} className="max-h-48 min-h-10 flex-1 resize-none border-0 shadow-none"
          onChange={e => {
            setText(e.target.value);
            scheduleComposerDraft(draftKey, e.target.value);
          }} onKeyDown={e => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(); }
          }} />
        <Button type="submit" size="icon" className="rounded-full" aria-label={t`Send`}
          disabled={!model || blocked || !ready || full || busy || !text.trim()}><ArrowUp size={18} /></Button>
      </div>
    </form>
  </>;
}
