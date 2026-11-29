import { Trans, useLingui } from "@lingui/react/macro";
import type { DiscordBotConnection } from "@mycellios/contracts";
import { Button, Disclosure, Input, NativeSelect, NativeSelectOption } from "@mycellios/ui-web";
import { useQuery } from "@tanstack/react-query";
import type { FormEvent } from "react";
import { useState } from "react";

import { useSpaceQueries } from "../../lib/query";
import { rpc } from "../../lib/rpc";

type Bot = { id: string; name: string };

/**
 * A person's own Discord bot, connected to one Mico (specs/agent-discord-channel/spec.md).
 * The token is sent once and never shown again; the server keeps it sealed.
 */
export function DiscordBotSettings({ bots }: { bots: Bot[] }) {
  const { t } = useLingui();
  const queries = useSpaceQueries();
  const listQuery = useQuery(queries.messaging.discord.list.queryOptions());
  const [botId, setBotId] = useState("");
  const [applicationId, setApplicationId] = useState("");
  const [botToken, setBotToken] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkCode, setLinkCode] = useState<{ code: string; name: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  // Older servers and deployments without the operator opt-in show nothing.
  if (!listQuery.data?.available) return null;
  const connections = listQuery.data.bots;
  const selectedBotId = bots.find((bot) => bot.id === botId)?.id ?? bots[0]?.id ?? "";
  const botName = (id: string) => bots.find((bot) => bot.id === id)?.name ?? "";

  /** The server's owner-correctable reasons, in the person's language. */
  function failure(cause: unknown): string {
    const message = cause instanceof Error ? cause.message : "";
    const known: Record<string, string> = {
      "Enter the application ID from the Discord portal": t`Enter the application ID from the Discord Developer Portal.`,
      "Enter the bot token from the Discord portal": t`Enter the bot token from the Discord Developer Portal.`,
      "Discord did not accept this bot token": t`Discord did not accept this bot token.`,
      "This bot token belongs to another application": t`This bot token belongs to another application.`,
      "Discord refused the /ask command for this bot": t`Discord refused the /ask command for this bot.`,
      "This Discord bot is already connected to another Mico.": t`This Discord bot is already connected to another Mico.`,
      "This is the deployment's own Discord bot": t`This is the deployment's own Discord bot.`,
      "That bot is already linked to a chat app; unlink it first.": t`This Mico is already linked to a chat app. Unlink it first.`,
    };
    return known[message] ?? t`Couldn't update Discord settings`;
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

  function connect(event: FormEvent) {
    event.preventDefault();
    void run("connect", async () => {
      await rpc.messaging.discord.connect({
        botId: selectedBotId,
        applicationId: applicationId.trim(),
        botToken: botToken.trim(),
      });
      // The token stays on the server; clear it from the page at once.
      setBotToken("");
      setApplicationId("");
    });
  }

  function linkDms(connection: DiscordBotConnection) {
    void run(`link:${connection.id}`, async () => {
      setLinkCode(null);
      const issued = await rpc.messaging.link.start({ botId: connection.botId });
      setLinkCode({ code: issued.code, name: connection.name });
    });
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
    } catch {
      setCopied(null);
    }
  }

  const shownError = error ?? (listQuery.isError ? t`Couldn't load Discord settings` : null);

  return (
    <section className="mt-8" data-testid="discord-bot-settings" aria-labelledby="discord-title">
      <h3 id="discord-title" className="text-[13px] font-medium text-muted-foreground">
        <Trans>Discord (your own bot)</Trans>
      </h3>
      {shownError ? (
        <p role="alert" className="mt-3 text-[13px] text-destructive">
          {shownError}
        </p>
      ) : null}
      {connections.length ? (
        <ul className="mt-3 space-y-4">
          {connections.map((connection) => (
            <li key={connection.id} className="text-[14px] text-foreground/75">
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                <span className="min-w-0 break-words">
                  <span className="text-foreground">{connection.name}</span>
                  <span className="ml-2 text-[12px] text-muted-foreground">
                    {botName(connection.botId)}
                  </span>
                </span>
                <span className="flex shrink-0 flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() => linkDms(connection)}
                  >
                    <Trans>Link DMs</Trans>
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending !== null}
                    onClick={() =>
                      void run(`remove:${connection.id}`, async () => {
                        await rpc.messaging.discord.remove({ id: connection.id });
                        setLinkCode(null);
                      })
                    }
                  >
                    <Trans>Disconnect</Trans>
                  </Button>
                </span>
              </div>
              <Disclosure
                summary={<Trans>Finish setup in Discord</Trans>}
                summaryClassName="mt-2 text-[12px] font-medium text-muted-foreground"
              >
                <ol className="mt-2 list-decimal space-y-2 pl-5 text-[13px]">
                  <li>
                    <Trans>
                      In the Discord Developer Portal, paste this address into Interactions Endpoint
                      URL:
                    </Trans>
                    <span className="mt-1 flex flex-wrap items-center gap-2">
                      <code className="break-all rounded bg-muted px-1.5 py-0.5 text-[12px]">
                        {connection.interactionsUrl}
                      </code>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => void copy(connection.interactionsUrl)}
                      >
                        {copied === connection.interactionsUrl ? (
                          <Trans>Copied</Trans>
                        ) : (
                          <Trans>Copy</Trans>
                        )}
                      </Button>
                    </span>
                  </li>
                  <li>
                    <Trans>
                      Add the bot to a server you are in, so you can open a direct message with it:
                    </Trans>{" "}
                    <a
                      className="text-foreground underline"
                      href={connection.inviteUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <Trans>Add to a server</Trans>
                    </a>
                  </li>
                  <li>
                    <Trans>
                      Choose Link DMs here, then send the code to the bot in a direct message, or
                      run /link with it.
                    </Trans>
                  </li>
                </ol>
              </Disclosure>
            </li>
          ))}
        </ul>
      ) : null}
      {linkCode ? <LinkCodeNotice code={linkCode.code} name={linkCode.name} /> : null}
      <form className="mt-4 flex flex-wrap items-center gap-2" onSubmit={connect}>
        {bots.length > 1 ? (
          <NativeSelect
            aria-label={t`Mico that answers on Discord`}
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
          inputMode="numeric"
          autoComplete="off"
          className="h-9 w-48 max-w-full"
          aria-label={t`Discord application ID`}
          placeholder={t`Application ID`}
          value={applicationId}
          onChange={(event) => setApplicationId(event.target.value)}
        />
        <Input
          type="password"
          autoComplete="off"
          spellCheck={false}
          className="h-9 w-56 max-w-full"
          aria-label={t`Discord bot token`}
          placeholder={t`Bot token`}
          value={botToken}
          onChange={(event) => setBotToken(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={!selectedBotId || !applicationId.trim() || !botToken.trim() || pending !== null}
        >
          <Trans>Connect Discord bot</Trans>
        </Button>
      </form>
      <p className="mt-2 text-[12px] text-muted-foreground">
        <Trans>
          The token is saved encrypted and never shown again. Your Mico answers direct messages to
          the bot and mentions of it in server channels you approve, with the same rules as your
          other chat apps. /new and /stop work in its direct messages.
        </Trans>
      </p>
    </section>
  );
}

function LinkCodeNotice({ code, name }: { code: string; name: string }) {
  return (
    <p role="status" className="mt-3 text-[14px] text-foreground/75">
      <Trans>
        Send <span className="font-mono text-foreground">/link {code}</span> to{" "}
        <span className="text-foreground">{name}</span> in Discord within 10 minutes.
      </Trans>
    </p>
  );
}
