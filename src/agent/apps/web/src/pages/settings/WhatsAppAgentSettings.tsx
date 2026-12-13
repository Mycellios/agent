import { Trans, useLingui } from "@lingui/react/macro";
import type { WhatsAppAgent } from "@mycellios/contracts";
import { Button, Input, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useState } from "react";

import { useSpaceQueries } from "../../lib/query";
import { rpc } from "../../lib/rpc";

type Bot = { id: string; name: string };

/** While an agent is still connecting or has never been written to, its state changes by itself. */
const SETTLE_POLL_MS = 5_000;
/** The same bounds the server enforces on the pasted key. */
const KEY_MIN = 16;
const KEY_MAX = 2048;

/**
 * A person's own WhatsApp agent (Agent Platform), connected to one Mico
 * (specs/whatsapp-agent-platform/spec.md). The API key is sent once and never
 * shown again; the server keeps it sealed.
 */
export function WhatsAppAgentSettings({ bots }: { bots: Bot[] }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const listQuery = useQuery({
    ...queries.messaging.whatsappAgent.list.queryOptions(),
    // The state moves on its own (connecting, then connected; unlinked until the first message),
    // so follow it until every agent has settled.
    refetchInterval: (query) =>
      query.state.data?.agents.some((agent) => agent.state === "connecting" || !agent.linked)
        ? SETTLE_POLL_MS
        : false,
  });
  const [botId, setBotId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Older servers and deployments without the operator opt-in show nothing.
  if (!listQuery.data?.available) return null;
  const { agents, limit } = listQuery.data;
  const atLimit = agents.length >= limit;
  const selectedBotId = bots.find((bot) => bot.id === botId)?.id ?? bots[0]?.id ?? "";
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? "";

  /** The server's owner-correctable reasons, in the person's language. */
  function failure(cause: unknown): string {
    const message = cause instanceof Error ? cause.message : "";
    const known: Record<string, string> = {
      "Paste the API key shown for your WhatsApp agent": t`Paste the API key shown for your WhatsApp agent.`,
      "WhatsApp did not accept this API key": t`WhatsApp did not accept this API key.`,
      "Another app is already reading this agent's messages. Stop it and try again.": t`Another app is already reading this agent's messages. Stop it and try again.`,
      "WhatsApp is limiting requests. Wait a minute.": t`WhatsApp is limiting requests. Wait a minute.`,
      "WhatsApp could not check this key. Try again.": t`WhatsApp could not check this key. Try again.`,
      "That Mico is already linked to a chat app. Unlink it first.": t`This Mico is already linked to a chat app. Unlink it first.`,
      "That Mico already has a WhatsApp agent. Remove it first.": t`This Mico already has a WhatsApp agent. Remove it first.`,
      "This WhatsApp agent is already connected to another Mico.": t`This WhatsApp agent is already connected to another Mico.`,
    };
    if (message.startsWith("You can connect up to"))
      return t`You have reached the limit of WhatsApp agents.`;
    return known[message] ?? t`Couldn't update WhatsApp agents`;
  }

  async function run(key: string, action: () => Promise<void>) {
    setError(null);
    setPending(key);
    try {
      await action();
    } catch (cause) {
      setError(failure(cause));
    } finally {
      setPending(null);
      await listQuery.refetch().catch(() => undefined);
    }
  }

  function connect(event: FormEvent, replaceId?: string) {
    event.preventDefault();
    const length = apiKey.trim().length;
    if (length < KEY_MIN || length > KEY_MAX) {
      setError(t`Paste the API key shown for your WhatsApp agent.`);
      return;
    }
    void run("connect", async () => {
      await rpc.messaging.whatsappAgent.connect({
        botId: replaceId
          ? (agents.find((agent) => agent.id === replaceId)?.botId ?? selectedBotId)
          : selectedBotId,
        apiKey: apiKey.trim(),
        ...(replaceId ? { replaceId } : {}),
      });
      // The key stays on the server; clear it from the page at once.
      setApiKey("");
    });
  }

  function stateText(agent: WhatsAppAgent): string {
    switch (agent.state) {
      case "connecting":
        return t`Connecting`;
      case "limited":
        return t`WhatsApp is limiting requests; retrying`;
      case "refused":
        return t`WhatsApp no longer accepts this key.`;
      default:
        return t`Connected`;
    }
  }

  const shownError = error ?? (listQuery.isError ? t`Couldn't load WhatsApp agents` : null);
  const keyReady = apiKey.trim().length > 0;

  return (
    <section
      className="mt-8"
      data-testid="whatsapp-agent-settings"
      aria-labelledby="whatsapp-agent-title"
    >
      <h3 id="whatsapp-agent-title" className="text-[13px] font-medium text-muted-foreground">
        <Trans>WhatsApp (your own agent)</Trans>
      </h3>
      {shownError ? (
        <p role="alert" className="mt-3 text-[13px] text-destructive">
          {shownError}
        </p>
      ) : null}
      {agents.length ? (
        <ul className="mt-3 space-y-4">
          {agents.map((agent) => (
            <li key={agent.id} className="text-[14px] text-foreground/75">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 break-words">
                  <span className="text-foreground">{botName(agent.botId)}</span>
                  <span className="ml-2 text-[12px] text-muted-foreground">{stateText(agent)}</span>
                </span>
                <span className="flex shrink-0 flex-wrap gap-2">
                  {agent.state === "refused" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={!keyReady || pending !== null}
                      onClick={(event) => connect(event, agent.id)}
                    >
                      <Trans>Connect again</Trans>
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() =>
                      void run(`remove:${agent.id}`, async () => {
                        await rpc.messaging.whatsappAgent.remove({ id: agent.id });
                      })
                    }
                  >
                    <Trans>Disconnect</Trans>
                  </Button>
                </span>
              </div>
              {!agent.linked ? (
                <p className="mt-1 text-[12px] text-muted-foreground">
                  <Trans>Write to the agent in WhatsApp to start.</Trans>
                </p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={connect}>
        {bots.length > 1 ? (
          <NativeSelect
            aria-label={t`Mico that answers on WhatsApp`}
            value={selectedBotId}
            onChange={(event) => setBotId(event.target.value)}
          >
            {bots.map((bot) => (
              <NativeSelectOption key={bot.id} value={bot.id}>
                {bot.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        ) : null}
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="h-9 w-56 max-w-full"
          aria-label={t`WhatsApp agent API key`}
          placeholder={t`API key`}
          value={apiKey}
          onChange={(event) => setApiKey(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!selectedBotId || !keyReady || atLimit || pending !== null}
        >
          <Trans>Connect WhatsApp agent</Trans>
        </Button>
      </form>
      {atLimit ? (
        <p className="mt-2 text-[12px] text-muted-foreground">
          <Trans>You have reached the limit of WhatsApp agents.</Trans>
        </p>
      ) : null}
      <p className="mt-2 text-[12px] text-muted-foreground">
        <Trans>
          In WhatsApp, open Settings → Agents → Add an agent, then paste its API key here.
        </Trans>
      </p>
      <p className="mt-2 text-[12px] text-muted-foreground">
        <Trans>
          Only you can write to this agent in WhatsApp. Its messages are not end-to-end encrypted:
          Meta can read them, and Mycellios keeps them in your Mico's conversation.
        </Trans>
      </p>
    </section>
  );
}
