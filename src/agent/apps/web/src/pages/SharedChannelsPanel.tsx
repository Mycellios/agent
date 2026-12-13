import { useLingui } from "@lingui/react/macro";
import type { MicoShare, SpacePerson } from "@mycellios/contracts";
import { isRetryableError, retryDelayMs } from "@mycellios/core";
import { Button, Input, NativeSelect, NativeSelectOption, Textarea } from "@mycellios/ui-web";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { SettingsGroup } from "../components/SettingsRows";
import type { RpcClient } from "../lib/rpc";
import { useSpaceRpc } from "../lib/space-rpc";
import { errorText } from "../lib/user-error";

type ChannelPage = Awaited<ReturnType<RpcClient["sharedChannels"]["messages"]>>;

export function SharedChannelsPanel({ spaceId, userId, owner }: {
  spaceId: string;
  userId: string;
  owner: boolean;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const listKey = ["shared-channels", userId, spaceId] as const;
  const channels = useQuery({
    queryKey: listKey,
    queryFn: ({ signal }) => rpc.sharedChannels.list(undefined, { signal }),
    refetchInterval: 15_000,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: listKey }); };
  const active = channels.data?.find((channel) => channel.id === selected);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-medium">{t`Shared channels`}</h2>
        {owner && <Button size="sm" variant="outline" onClick={() => setCreating(!creating)}>
          {creating ? t`Cancel` : t`New channel`}
        </Button>}
      </div>
      {creating && <NewChannel spaceId={spaceId} userId={userId} onCreated={(id) => {
        setCreating(false);
        setSelected(id);
        refresh();
      }} />}
      {channels.isPending && <p role="status">{t`Loading channels…`}</p>}
      {channels.error && <p className="text-sm text-destructive" role="alert">{errorText(channels.error)}</p>}
      {channels.data?.length === 0 && !creating && (
        <p className="text-sm text-muted-foreground">{t`No shared channels yet.`}</p>
      )}
      {channels.data && channels.data.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label={t`Shared channels`}>
          {channels.data.map((channel) => (
            <Button key={channel.id} size="sm" variant={active?.id === channel.id ? "default" : "outline"}
              aria-pressed={active?.id === channel.id} onClick={() => setSelected(channel.id)}>
              {channel.name}
              {channel.unread && <span className="text-xs">· {t`Unread`}</span>}
            </Button>
          ))}
        </div>
      )}
      {selected && !channels.error && (
        <ChannelConversation key={selected} channelId={selected} spaceId={spaceId} userId={userId}
          owner={owner} onLeave={() => { setSelected(null); refresh(); }} />
      )}
    </section>
  );
}

function NewChannel({ spaceId, userId, onCreated }: {
  spaceId: string;
  userId: string;
  onCreated: (id: string) => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const setup = useQuery({
    queryKey: ["shared-channel-setup", userId, spaceId],
    queryFn: async ({ signal }) => {
      const [members, shares] = await Promise.all([
        rpc.spaces.members.list(undefined, { signal }),
        rpc.spaces.shares.list(undefined, { signal }),
      ]);
      return { people: members.people.filter((person) => !person.you), shares };
    },
    staleTime: 0,
    refetchOnMount: "always",
  });
  const [name, setName] = useState("");
  const [botId, setBotId] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const attempt = useRef<{ signature: string; key: string } | null>(null);

  const eligible = (share: MicoShare, person: SpacePerson) =>
    share.audience === "everyone" || share.userIds.includes(person.userId);
  const shares = setup.data?.shares.filter((share) =>
    setup.data?.people.some((person) => eligible(share, person)),
  ) ?? [];
  const mico = shares.find((share) => share.botId === botId);
  const people = setup.data?.people.filter((person) => mico && eligible(mico, person)) ?? [];
  const selected = picked.filter((id) => people.some((person) => person.userId === id));

  async function create() {
    if (!name.trim() || !mico || !selected.length || busy) return;
    const signature = JSON.stringify([name.trim(), mico.botId, selected]);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, key: crypto.randomUUID() };
    setBusy(true);
    setError(null);
    try {
      const { id } = await rpc.sharedChannels.create({
        name, botId: mico.botId, people: selected, requestKey: attempt.current.key,
      });
      onCreated(id);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsGroup>
      <form className="space-y-3 p-3" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        <label className="grid gap-1 text-sm">
          {t`Channel name`}
          <Input value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
        </label>
        <label className="grid gap-1 text-sm">
          {t`Mico`}
          <NativeSelect value={botId} disabled={busy} onChange={(event) => {
            setBotId(event.target.value);
            setPicked([]);
          }}>
            <NativeSelectOption value="">{t`Choose a Mico`}</NativeSelectOption>
            {shares.map((share) => <NativeSelectOption key={share.botId} value={share.botId}>{share.name}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        {setup.data && !shares.length && (
          <p className="text-sm text-muted-foreground">{t`In Members, invite someone and share a Mico with them first.`}</p>
        )}
        {people.length > 0 && <fieldset className="space-y-1">
          <legend className="text-sm">{t`Participants`}</legend>
          <div className="flex flex-wrap gap-2">
            {people.map((person) => {
              const added = selected.includes(person.userId);
              return <Button key={person.userId} type="button" size="sm" aria-pressed={added}
                variant={added ? "default" : "outline"} disabled={busy} onClick={() => setPicked(
                  (ids) => added ? ids.filter((id) => id !== person.userId) : [...ids, person.userId],
                )}>
                {person.name || person.email || t`Member`}
              </Button>;
            })}
          </div>
        </fieldset>}
        <Button type="submit" size="sm" disabled={busy || !mico || !name.trim() || !selected.length}>{t`Create channel`}</Button>
        {setup.error || error ? <p role="alert" className="text-sm text-destructive">{error ?? errorText(setup.error)}</p> : null}
      </form>
    </SettingsGroup>
  );
}

function ChannelConversation({ channelId, spaceId, userId, owner, onLeave }: {
  channelId: string;
  spaceId: string;
  userId: string;
  owner: boolean;
  onLeave: () => void;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const queryClient = useQueryClient();
  const snapshot = useQuery({
    queryKey: ["shared-channel", userId, spaceId, channelId],
    queryFn: ({ signal }) => rpc.sharedChannels.get({ channelId }, { signal }),
    retry: (count, cause) => count < 2 && isRetryableError(cause),
    refetchInterval: 15_000,
  });
  const { refetch } = snapshot;
  const after = useRef<number | null>(null);
  const cursor = snapshot.data?.cursor;
  const ready = cursor !== undefined;
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [older, setOlder] = useState<ChannelPage | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [showPeople, setShowPeople] = useState(false);
  const log = useRef<HTMLDivElement | null>(null);
  const [atEnd, setAtEnd] = useState(true);
  const attempt = useRef<{ signature: string; nonce: string } | null>(null);

  useEffect(() => {
    if (cursor !== undefined) after.current = Math.max(after.current ?? -1, cursor);
  }, [cursor]);

  useEffect(() => {
    if (!ready) return;
    const connection = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      while (!connection.signal.aborted) {
        let failure: unknown;
        try {
          const stream = await rpc.sharedChannels.subscribe(
            { channelId, cursor: after.current ?? -1 }, { signal: connection.signal },
          );
          for await (const event of stream) {
            if (connection.signal.aborted) return;
            if (event.cursor <= (after.current ?? -1)) continue;
            after.current = event.cursor;
            // Await the read to coalesce bursts of durable run events into one snapshot.
            await refetch({ cancelRefetch: false });
          }
        } catch (cause) {
          failure = cause;
        }
        if (connection.signal.aborted) return;
        await refetch();
        if (!isRetryableError(failure)) return;
        await new Promise<void>((resolve) => {
          const finish = () => {
            connection.signal.removeEventListener("abort", finish);
            resolve();
          };
          clearTimeout(retry);
          retry = setTimeout(finish, retryDelayMs(failure, 1_000));
          connection.signal.addEventListener("abort", finish, { once: true });
        });
      }
    })();
    return () => {
      clearTimeout(retry);
      connection.abort();
    };
  }, [channelId, ready, refetch, rpc]);

  const lastMessageSeq = snapshot.error ? undefined : snapshot.data?.lastMessageSeq;
  useEffect(() => {
    if (lastMessageSeq === undefined || lastMessageSeq < 0 || !atEnd) return;
    const view = log.current;
    if (view) view.scrollTop = view.scrollHeight;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      void rpc.sharedChannels.markRead({ channelId, through: lastMessageSeq }).then(
        () => queryClient.invalidateQueries({ queryKey: ["shared-channels", userId, spaceId] }),
        () => undefined,
      );
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [atEnd, channelId, lastMessageSeq, queryClient, rpc, spaceId, userId]);

  async function send(askMico: boolean) {
    if (!text.trim() || sending || snapshot.error) return;
    const signature = JSON.stringify([text.trim(), askMico]);
    if (attempt.current?.signature !== signature)
      attempt.current = { signature, nonce: crypto.randomUUID() };
    setSending(true);
    setError(null);
    try {
      await rpc.sharedChannels.send({ channelId, text, askMico, clientNonce: attempt.current.nonce });
      attempt.current = null;
      setText("");
      await refetch();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setSending(false);
    }
  }

  async function stop() {
    setError(null);
    try {
      await rpc.sharedChannels.stop({ channelId });
      await refetch();
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function remove(personId: string) {
    setError(null);
    try {
      await rpc.sharedChannels.remove({ channelId, userId: personId });
      if (personId === userId) onLeave();
      else await refetch();
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  if (snapshot.error) return <p role="alert" className="text-sm text-destructive">{errorText(snapshot.error)}</p>;
  const channel = snapshot.data;
  if (!channel) return <p role="status">{t`Loading conversation…`}</p>;
  const before = older ? older.olderCursor : channel.page.olderCursor;
  const messages = [...new Map([...(older?.messages ?? []), ...channel.page.messages]
    .map((message) => [message.id, message])).values()].sort((a, b) => a.seq - b.seq);
  async function loadEarlier() {
    if (before === null || loadingHistory) return;
    setLoadingHistory(true);
    try {
      const page = await rpc.sharedChannels.messages({ channelId, before });
      setOlder((previous) => ({ ...page, messages: [...page.messages, ...(previous?.messages ?? [])] }));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoadingHistory(false);
    }
  }

  return (
    <SettingsGroup>
      <div className="space-y-3 p-3">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="break-words font-medium">{channel.name} · {channel.micoName}</h3>
          <Button size="sm" variant="ghost" aria-expanded={showPeople} onClick={() => setShowPeople(!showPeople)}>{t`Participants`}</Button>
        </header>
        {showPeople && <ul className="space-y-1 text-sm">
          {channel.people.map((person) => (
            <li key={person.userId} className="flex flex-wrap items-center gap-2">
              <span>{person.name || t`Member`}</span>
              {owner && person.userId !== userId && (
                <Button size="sm" variant="ghost" onClick={() => void remove(person.userId)}>
                  {t`Remove ${person.name}`}
                </Button>
              )}
            </li>
          ))}
          {!owner && <li><Button size="sm" variant="outline" onClick={() => void remove(userId)}>{t`Leave channel`}</Button></li>}
        </ul>}
        <div ref={log} className="max-h-[45vh] space-y-3 overflow-auto" role="log" aria-label={channel.name}
          onScroll={({ currentTarget: view }) => setAtEnd(view.scrollHeight - view.scrollTop - view.clientHeight < 32)}>
          {before !== null && <Button size="sm" variant="ghost" disabled={loadingHistory} onClick={() => void loadEarlier()}>{t`Load earlier messages`}</Button>}
          {messages.map((message) => (
            <article key={message.id} className="space-y-1 text-sm">
              <p className="font-medium">
                {message.role === "bot" ? channel.micoName : message.authorName || t`Member`}
              </p>
              <p dir="auto" className="whitespace-pre-wrap break-words">{message.text}</p>
            </article>
          ))}
        </div>
        {channel.busy && <p role="status" className="text-sm text-muted-foreground">{t`The Mico is working…`}</p>}
        {channel.failed && <p role="status" className="text-sm text-destructive">{t`The Mico could not finish its last reply.`}</p>}
        <form className="space-y-2" onSubmit={(event) => { event.preventDefault(); void send(false); }}>
          <Textarea aria-label={t`Message`} value={text} onChange={(event) => setText(event.target.value)}
            disabled={sending} maxLength={32_000} rows={2} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" variant="outline" disabled={sending || !text.trim()}>{t`Send`}</Button>
            {channel.canStop && <Button type="button" size="sm" variant="outline" disabled={sending}
              onClick={() => void stop()}>{t`Stop`}</Button>}
            {channel.canAsk && <Button type="button" size="sm" disabled={sending || channel.busy || !text.trim()} onClick={() => void send(true)}>{t`Ask Mico`}</Button>}
          </div>
        </form>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    </SettingsGroup>
  );
}
